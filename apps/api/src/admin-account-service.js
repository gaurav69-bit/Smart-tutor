// ST-109: isolated persistence service. Never mount until the authentication
// owner supplies a trusted, server-validated recent-authentication context.
const fail = (code, message) => Object.assign(new Error(message), { code });
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const publicStatus = value => value === 'approved' ? 'active' : value;

export function createAdminAccountService(db, { authenticateAdmin } = {}) {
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
    async listUsers(context) {
      return db.transaction(async trx => {
        await authorize(trx, context, false);
        const rows = await trx('users')
          .leftJoin('account_registration_details', 'users.id', 'account_registration_details.user_id')
          .select('users.id', 'users.name', 'users.email', 'users.role',
            'users.approval_status', 'users.email_verified_at',
            'account_registration_details.qualifications')
          .orderBy('users.id');
        return rows.map(row => ({
          id: row.id, name: row.name, email: row.email, role: row.role,
          status: publicStatus(row.approval_status), verified: row.email_verified_at != null,
          qualifications: row.role === 'tutor' ? row.qualifications : null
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
        const permitted =
          (previous === 'pending' && target.role === 'tutor' && ['approved', 'rejected'].includes(next)) ||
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
