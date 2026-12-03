import { createHash } from 'node:crypto';
import { verifyPassword } from './auth/password.js';
import { hashSessionToken, readSessionCookie } from './auth/session-token.js';

const purpose = 'admin_recent_auth';
const defaultTtlMs = 5 * 60_000;

export function adminSessionContext(cookie) {
  const token = readSessionCookie(cookie);
  return token ? { sessionHash: hashSessionToken(token) } : null;
}

export function createAdminAuthAdapter(db, { clock = Date.now, ttlMs = defaultTtlMs } = {}) {
  async function lockAdminSession(trx, context) {
    const sessionHash = context?.sessionHash;
    if (typeof sessionHash !== 'string' || !/^[0-9a-f]{64}$/.test(sessionHash)) return null;

    const candidate = await trx('sessions').where({ id: sessionHash }).first('user_id');
    if (!candidate) return null;
    // Account status writers lock the user before revoking sessions.
    const user = await trx('users').where({ id: candidate.user_id }).forUpdate().first();
    if (!user || user.role !== 'admin' || user.approval_status !== 'approved' ||
        user.email_verified_at == null) return null;

    const session = await trx('sessions').where({ id: sessionHash, user_id: user.id }).forUpdate().first();
    const expiresAt = new Date(session?.expires_at).getTime();
    if (!session || session.revoked_at != null || !(expiresAt > clock())) return null;

    const tokenHash = createHash('sha256').update(purpose + ':' + sessionHash).digest('hex');
    return { id: user.id, tokenHash, expiresAt };
  }

  return {
    async authenticateAdmin(trx, context, { recent = false } = {}) {
      const actor = await lockAdminSession(trx, context);
      if (!actor) return null;
      if (!recent) return { id: actor.id, recent: false };

      const proof = await trx('auth_tokens')
        .where({ user_id: actor.id, purpose, token_hash: actor.tokenHash, used_at: null })
        .forUpdate().first();
      if (!proof || !(new Date(proof.expires_at).getTime() > clock())) return null;
      return { id: actor.id, recent: true };
    },

    confirmAdminPassword(context, password) {
      return db.transaction(async trx => {
        const actor = await lockAdminSession(trx, context);
        if (!actor) return false;
        const secret = await trx('account_secrets').where({ user_id: actor.id }).forUpdate().first('password_hash');
        if (!await verifyPassword(password, secret?.password_hash)) return false;
        const now = clock();
        const expiresAt = Math.floor(Math.min(actor.expiresAt, now + ttlMs) / 1000) * 1000;
        if (expiresAt <= now) return false;

        const timestamps = { created_at: new Date(now), expires_at: new Date(expiresAt), used_at: null };
        await trx('auth_tokens').insert({
          user_id: actor.id, purpose, token_hash: actor.tokenHash, ...timestamps
        }).onConflict('token_hash').merge(timestamps);
        return true;
      });
    }
  };
}
