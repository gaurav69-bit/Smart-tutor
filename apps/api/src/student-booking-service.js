import { normalizeInterval } from './tutor-availability-service.js';
import { authenticateProfileUser } from './profile-session-adapter.js';

const validId = value => Number.isSafeInteger(value) && value > 0;
const fail = (code, message) => Object.assign(new Error(message), { code });
const requestFields = new Set(['preferred_tutor_id', 'subject_id', 'starts_at', 'duration_minutes', 'goals']);

export function createStudentBookingService(db, { clock = Date.now } = {}) {
  // Read after the student lock so a waiting MySQL transaction sees prior creates.
  const createOptions = db.client.dialect === 'mysql' ? { isolationLevel: 'read committed' } : undefined;

  async function student(trx, context) {
    const actor = await authenticateProfileUser(trx, context);
    if (!actor || !(await trx('users').where({ id: actor.id, role: 'student' }).first('id'))) {
      throw fail('FORBIDDEN', 'Student sign-in required');
    }
    return actor.id;
  }

  return {
    async request(context, input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !requestFields.has(key)) ||
          !validId(input.preferred_tutor_id) || !validId(input.subject_id) ||
          typeof input.starts_at !== 'string' ||
          !Number.isInteger(input.duration_minutes) || input.duration_minutes < 1 ||
          input.duration_minutes > 1440 || typeof input.goals !== 'string' ||
          !input.goals.trim() || input.goals.length > 2000) {
        throw fail('VALIDATION_ERROR', 'Invalid booking request');
      }
      const start = Date.parse(input.starts_at);
      const end = new Date(start + input.duration_minutes * 60_000);
      if (!Number.isFinite(end.getTime())) throw fail('VALIDATION_ERROR', 'Invalid booking start');
      const interval = normalizeInterval({
        starts_at: input.starts_at,
        ends_at: end.toISOString()
      });
      return db.transaction(async trx => {
        const studentId = await student(trx, context);
        if (interval.starts_ms <= clock()) throw fail('VALIDATION_ERROR', 'Future booking time required');
        const tutor = await trx('users')
          .join('profile_subjects', 'users.id', 'profile_subjects.user_id')
          .where({
            'users.id': input.preferred_tutor_id, 'users.role': 'tutor',
            'users.approval_status': 'approved', 'profile_subjects.subject_id': input.subject_id
          }).whereNotNull('users.email_verified_at').first('users.id');
        if (!tutor) throw fail('VALIDATION_ERROR', 'Tutor is unavailable for this subject');

        const existing = await trx('booking_requests').where({
          student_id: studentId, preferred_tutor_id: input.preferred_tutor_id,
          subject_id: input.subject_id, status: 'pending', ...interval
        }).first('id');
        if (existing) throw fail('CONFLICT', 'Matching booking request is already pending');
        const [id] = await trx('booking_requests').insert({
          student_id: studentId, preferred_tutor_id: input.preferred_tutor_id,
          subject_id: input.subject_id, goals: input.goals.trim(), status: 'pending',
          created_ms: clock(), ...interval
        });
        return { id, status: 'pending' };
      }, createOptions);
    },

    async withdraw(context, id) {
      if (!validId(id)) throw fail('VALIDATION_ERROR', 'Invalid booking request ID');
      return db.transaction(async trx => {
        // Same booking-row-first order as assignment in the scheduling draft.
        const booking = await trx('booking_requests').where({ id }).forUpdate().first();
        const studentId = await student(trx, context);
        if (!booking || Number(booking.student_id) !== Number(studentId)) {
          throw fail('NOT_FOUND', 'Booking request not found');
        }
        if (booking.status !== 'pending') throw fail('CONFLICT', 'Only pending requests can be withdrawn');
        await trx('booking_requests').where({ id }).update({ status: 'withdrawn' });
        return { id, status: 'withdrawn' };
      });
    }
  };
}
