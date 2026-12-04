// ST-109: isolated persistence service. Never mount until the authentication
// owner supplies a trusted, server-validated recent-authentication context.
const fail = (code, message) => Object.assign(new Error(message), { code });
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const publicStatus = value => value === 'approved' ? 'active' : value;

export function createAdminAccountService(db, { authenticateAdmin, validateSubjects } = {}) {
  if (typeof authenticateAdmin !== 'function') throw new TypeError('Trusted admin authentication adapter required');
  async function authorize(trx, context, recent) {
    // Context is opaque to this service, not a request body or claimed role.
    const identity = await authenticateAdmin(trx, context, { recent });
    if (!positiveId(identity?.id)) throw fail('FORBIDDEN', 'Administrator required');
    const actor = await trx('users').where({ id: identity.id }).forUpdate().first();
    if (!actor || actor.role !== 'admin' || actor.approval_status !== 'approved' ||
        actor.email_verified_at == null) throw fail('FORBIDDEN', 'Administrator required');
    if (recent && identity.recent !== true) throw fail('REAUTH_REQUIRED', 'Confirm identity first');
    return actor.id;
  }

  return {
    // Pending identity only. Never create a password, verification timestamp,
    // session, or terms record on behalf of the student. Activation is separate.
    async enrolStudent(context, input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(key => !['name', 'email', 'username', 'dob', 'address', 'subjects'].includes(key))) {
        throw fail('VALIDATION_ERROR', 'Invalid enrolment fields');
      }
      const field = (value, max) => typeof value === 'string' && value.trim() &&
        value.trim().length <= max ? value.trim() : null;
      const name = field(input.name, 100);
      const email = field(input.email, 200)?.toLowerCase();
      const username = field(input.username, 40)?.toLowerCase();
      const address = field(input.address, 300);
      const dob = input.dob;
      const date = typeof dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dob)
        ? new Date(dob + 'T00:00:00Z') : null;
      if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          !username || !/^[a-z0-9_]{3,40}$/.test(username) || !address ||
          !date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dob ||
          dob < '1900-01-01' || dob > new Date().toISOString().slice(0, 10) ||
          !Array.isArray(input.subjects) || input.subjects.length < 1 || input.subjects.length > 50 ||
          !input.subjects.every(positiveId) || new Set(input.subjects).size !== input.subjects.length) {
        throw fail('VALIDATION_ERROR', 'Invalid student enrolment');
      }
      try {
        return await db.transaction(async trx => {
          const actorId = await authorize(trx, context, true);
          if (typeof validateSubjects !== 'function') throw fail('SERVICE_UNAVAILABLE', 'Subject catalogue unavailable');
          if (await validateSubjects(trx, input.subjects) !== true) throw fail('VALIDATION_ERROR', 'Invalid subjects');
          if (await trx('account_registration_details').where({ username }).first('user_id')) {
            throw fail('DUPLICATE_USERNAME', 'Username already registered');
          }
          const [id] = await trx('users').insert({ name, email, role: 'student', approval_status: 'pending' });
          await trx('username_reservations').insert({username,user_id:id});
          await trx('student_enrolments').insert({
            user_id: id, actor_id: actorId, username, date_of_birth: dob,
            address, subject_ids: JSON.stringify(input.subjects)
          });
          return { message: 'Pending student record created; activation required.' };
        });
      } catch (error) {
        if (['ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY'].includes(error?.code) || error?.errno === 1062) {
          throw /username/i.test(error.message || '')
            ? fail('DUPLICATE_USERNAME', 'Username already registered')
            : fail('DUPLICATE_EMAIL', 'Email already registered');
        }
        throw error;
      }
    },
    async listUsers(context) {
      return db.transaction(async trx => {
        await authorize(trx, context, false);
        const rows = await trx('users')
          .leftJoin('account_registration_details', 'users.id', 'account_registration_details.user_id')
          .leftJoin('student_enrolments', 'users.id', 'student_enrolments.user_id')
          .select('student_enrolments.user_id as enrolment_id', 'users.id', 'users.name', 'users.email', 'users.role',
            'users.approval_status', 'users.email_verified_at',
            'account_registration_details.qualifications')
          .orderBy('users.id');
        return rows.map(row => ({
          id: row.id, name: row.name, email: row.email, role: row.role,
          status: publicStatus(row.approval_status), verified: row.email_verified_at != null,
          qualifications: row.role === 'tutor' ? row.qualifications : null,
          ...(row.enrolment_id != null ? {enrolled:true} : {})
        }));
      });
    },
    async changeStatus(context, userId, input) {
      if (!positiveId(userId) || !input || typeof input !== 'object' || Array.isArray(input) ||
          !['active', 'rejected', 'suspended'].includes(input.status)) {
        throw fail('VALIDATION_ERROR', 'Invalid account or status');
      }
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if ((input.reason != null && typeof input.reason !== 'string') || reason.length > 1000 ||
          (['rejected', 'suspended'].includes(input.status) && !reason)) {
        throw fail('VALIDATION_ERROR', 'A valid reason is required');
      }
      const next = input.status === 'active' ? 'approved' : input.status;
      return db.transaction(async trx => {
        const actorId = await authorize(trx, context, true);
        const target = await trx('users').where({ id: userId }).forUpdate().first();
        if (!target) throw fail('NOT_FOUND', 'Account not found');
        if (!['student', 'tutor'].includes(target.role) || actorId === userId) {
          throw fail('FORBIDDEN', 'Account cannot be managed through this operation');
        }
        const previous = target.approval_status;
        let registeredStudentApproval = false;
        if (previous === 'pending' && target.role === 'student' && next === 'approved') {
          // Enrolled students must accept their own activation invitation. Only
          // completed self-registration may be approved directly by an admin.
          const enrolment = await trx('student_enrolments').where({ user_id: userId }).first();
          const registration = await trx('account_registration_details').where({ user_id: userId }).first();
          const secret = await trx('account_secrets').where({ user_id: userId }).first();
          registeredStudentApproval = !enrolment && Boolean(registration?.terms_accepted_at &&
            registration.terms_version && secret?.password_hash);
        }
        const permitted =
          (previous === 'pending' && target.role === 'tutor' && ['approved', 'rejected'].includes(next)) ||
          registeredStudentApproval ||
          (previous === 'approved' && next === 'suspended') ||
          (previous === 'suspended' && next === 'approved');
        if (!permitted) throw fail('INVALID_TRANSITION', 'Account status transition is not permitted');
        if (next === 'approved' && target.email_verified_at == null) {
          throw fail('INVALID_TRANSITION', 'Email verification required');
        }
        const changed = await trx('users').where({ id: userId, approval_status: previous })
          .update({ approval_status: next });
        if (changed !== 1) throw fail('INVALID_TRANSITION', 'Account status changed');
        if (next === 'suspended' || next === 'rejected') {
          await trx('sessions').where({ user_id: userId }).whereNull('revoked_at')
            .update({ revoked_at: new Date() });
          // ST-74 uses login:<handle digest>; preserve historical challenges.
          await trx('otp_challenges').where({ user_id: userId }).whereRaw('SUBSTR(purpose, 1, 6) = ?', ['login:'])
            .whereNull('consumed_at').update({ consumed_at: new Date() });
        }
        await trx('account_status_events').insert({
          user_id: userId, actor_id: actorId, previous_status: previous,
          new_status: next, reason: reason || null
        });
        return { message: 'Account change accepted.' };
      });
    }
  };
}
