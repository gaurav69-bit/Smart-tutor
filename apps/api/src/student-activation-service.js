import { hashPassword } from './auth/password.js';
import { hashVerificationToken } from './auth/verification-token.js';
import { saveRegistrationDetails } from './registration-details.js';

export const STUDENT_ACTIVATION_PURPOSE = 'student_activation';
const tokenPattern = /^[0-9a-f]{64}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createStudentActivationService(db, { clock = Date.now } = {}) {
  return async function activateEnrolledStudent({ email, token, password, terms } = {}) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (email.length > 200 || !emailPattern.test(email) || typeof token !== 'string' || !tokenPattern.test(token) ||
        typeof password !== 'string' || password.length < 10 || password.length > 128 ||
        terms !== true) return null;

    const token_hash = hashVerificationToken(token);
    const purpose = STUDENT_ACTIVATION_PURPOSE;
    const candidate = await db('auth_tokens').where({ token_hash, purpose }).first('user_id');
    if (!candidate) return null;

    // Resolve only the intended identity before spending time hashing a password.
    const intended = await db('users').where({ id: candidate.user_id, email, role: 'student' }).first('id');
    if (!intended) return null;
    const passwordHash = await hashPassword(password);

    return db.transaction(async trx => {
      const user = await trx('users').where({ id: intended.id, email, role: 'student' }).forUpdate().first();
      if (!user || user.approval_status !== 'pending' || user.email_verified_at != null) return null;
      const enrollment = await trx('student_enrolments').where({ user_id: user.id }).first();
      if (!enrollment) return null;

      const now = new Date(clock());
      const changed = await trx('auth_tokens')
        .where({ user_id: user.id, token_hash, purpose, used_at: null })
        .where('expires_at', '>', now).update({ used_at: now });
      if (changed !== 1) return null;

      const ids = JSON.parse(enrollment.subject_ids);
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 ||
          !ids.every(id => Number.isSafeInteger(id) && id > 0) || new Set(ids).size !== ids.length) {
        throw new Error('Enrolment subjects are invalid');
      }
      const subjects = await trx('subjects').whereIn('id', ids).select('id', 'name');
      if (subjects.length !== ids.length) throw new Error('Enrolment subjects are unavailable');
      const subject = subjects.find(item => item.id === ids[0]);
      if (!subject) throw new Error('Enrolment subject is unavailable');

      await trx('account_secrets').insert({ user_id: user.id, password_hash: passwordHash });
      await trx('account_profiles').insert({ user_id: user.id });
      await saveRegistrationDetails(trx, user.id, 'student', {
        username: enrollment.username, subject: subject.name, dob: enrollment.date_of_birth,
        address: enrollment.address, terms
      }, { existingReservation: true });
      await trx('profile_subjects').insert(ids.map(subject_id => ({ user_id: user.id, subject_id })));
      await trx('users').where({ id: user.id }).update({ email_verified_at: now });

      // Approval is a separate decision. Activation never creates a session.
      return { id: user.id, role: user.role, verified: true, approvalStatus: user.approval_status };
    });
  };
}
