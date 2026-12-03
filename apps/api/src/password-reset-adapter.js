import { enqueueEmail } from './account-store.js';
import { hashPassword } from './auth/password.js';
import { createVerificationToken, hashVerificationToken } from './auth/verification-token.js';

const purpose = 'password_reset';
const cooldownMs = 60_000;

export function createPasswordResetAdapter(db, appOrigin, { clock = Date.now } = {}) {
  return {
    async queuePasswordReset(email) {
      await db.transaction(async trx => {
        const user = await trx('users').where({ email }).forUpdate().first();
        if (!user || user.email_verified_at == null) return;
        const secret = await trx('account_secrets').where({ user_id: user.id }).first('user_id');
        if (!secret) return;

        const challenges = trx('auth_tokens').where({ user_id: user.id, purpose });
        const latest = await challenges.clone().orderBy('id', 'desc').first();
        const now = clock();
        if (latest && new Date(latest.created_at).getTime() > now - cooldownMs) return;

        const { token, tokenHash, expiresAt } = createVerificationToken({ now });
        await challenges.clone().whereNull('used_at').update({ used_at: new Date(now) });
        await trx('auth_tokens').insert({
          user_id: user.id, purpose, token_hash: tokenHash,
          expires_at: new Date(expiresAt), created_at: new Date(now)
        });
        const link = new URL('/#/reset-password?token=' + token, appOrigin);
        await enqueueEmail(trx, {
          userId: user.id, recipient: user.email, subject: 'Reset your Smart Tutor password',
          body: 'Use this link to reset your password:\n' + link.href
        });
      });
    },

    async consumePasswordReset(token, password) {
      const tokenHash = hashVerificationToken(token);
      const candidate = await db('auth_tokens').where({ token_hash: tokenHash, purpose }).first();
      if (!candidate || candidate.used_at != null ||
          new Date(candidate.expires_at).getTime() <= clock()) return false;
      const passwordHash = await hashPassword(password);

      return db.transaction(async trx => {
        // Serialize issuance and consumption for the same account.
        const user = await trx('users').where({ id: candidate.user_id }).forUpdate().first();
        if (!user) return false;
        const now = new Date(clock());
        const changed = await trx('auth_tokens')
          .where({ id: candidate.id, used_at: null }).where('expires_at', '>', now)
          .update({ used_at: now });
        if (changed !== 1) return false;

        const updated = await trx('account_secrets').where({ user_id: user.id })
          .update({ password_hash: passwordHash, updated_at: now });
        if (updated !== 1) throw new Error('Password recovery storage unavailable');
        await trx('sessions').where({ user_id: user.id, revoked_at: null }).update({ revoked_at: now });
        await trx('otp_challenges').where({ user_id: user.id, consumed_at: null })
          .where('purpose', 'like', 'login:%').update({ consumed_at: now });
        return true;
      });
    }
  };
}
