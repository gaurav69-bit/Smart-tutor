import { isSupportedPasswordHash } from './auth/password.js';

// Caller holds the user lock so eligibility and the status event stay atomic.
export async function activateVerifiedStudent(trx, user) {
  if (user?.role !== 'student' || user.approval_status !== 'pending' ||
      !user.email_verified_at) return false;
  if (await trx('student_enrolments').where({ user_id: user.id }).first('user_id')) return false;
  const registration = await trx('account_registration_details').where({ user_id: user.id }).first();
  const secret = await trx('account_secrets').where({ user_id: user.id }).first('password_hash');
  if (!registration?.terms_version || !registration.terms_accepted_at || !isSupportedPasswordHash(secret?.password_hash)) return false;

  const updated = await trx('users').where({ id: user.id, approval_status: 'pending' })
    .update({ approval_status: 'approved' });
  if (updated !== 1) return false;
  await trx('account_status_events').insert({
    user_id: user.id, actor_id: user.id, previous_status: 'pending',
    new_status: 'approved', reason: 'Verified self-registration with recorded consent'
  });
  return true;
}

// Explicit reconciliation of a reviewed account. No startup data changes.
export function reconcileVerifiedStudent(db, userId) {
  if (!Number.isSafeInteger(userId) || userId < 1) throw new TypeError('Invalid user ID');
  return db.transaction(async trx => {
    const user = await trx('users').where({ id: userId }).forUpdate().first();
    return activateVerifiedStudent(trx, user);
  });
}
