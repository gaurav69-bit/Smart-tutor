import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { enqueueEmail, fingerprintOtp } from './account-store.js';
import { createAuthPersistenceAdapters } from './auth-persistence-adapters.js';
import { verifyPassword } from './auth/password.js';
import { createSessionToken } from './auth/session-token.js';

export const OTP_TTL_MS = 300_000;
const cooldownMs = 60_000;
const maxAttempts = 5;
const prefix = 'login:';

const purposeFor = handle => prefix + createHash('sha256').update(handle).digest('hex').slice(0, 32);
const eligible = user => user?.email_verified_at != null && user.approval_status === 'approved';

export function createLoginOtpAdapter(db, { hashSecret, clock = Date.now } = {}) {
  // Validate configuration before accepting a password or issuing a challenge.
  fingerprintOtp('000000', hashSecret);
  const fingerprint = (purpose, code) => fingerprintOtp(purpose + ':' + code, hashSecret);

  async function sendCode(trx, user, purpose) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await enqueueEmail(trx, {
      userId: user.id, recipient: user.email, subject: 'Your Smart Tutor sign-in code',
      body: 'Your sign-in code is ' + code
    });
    return fingerprint(purpose, code);
  }

  async function withChallenge(email, handle, use) {
    return db.transaction(async trx => {
      const user = await trx('users').where({ email }).forUpdate().first();
      if (!eligible(user)) return null;
      const purpose = purposeFor(handle);
      const records = trx('otp_challenges').where({ user_id: user.id, purpose });
      const row = await records.clone().first();
      const now = clock();
      if (!row || row.consumed_at != null || row.attempt_count >= maxAttempts ||
          new Date(row.expires_at).getTime() <= now) return null;
      return use({ trx, user, purpose, records, row, now });
    });
  }

  return {
    async startLoginOtp(email, password) {
      return db.transaction(async trx => {
        const user = await trx('users').where({ email }).forUpdate().first();
        if (!eligible(user)) return null;
        const auth = createAuthPersistenceAdapters(trx, { verifyPassword });
        if (!await auth.authenticatePassword(email, password)) return null;

        const challenges = trx('otp_challenges').where({ user_id: user.id }).where('purpose', 'like', prefix + '%');
        const latest = await challenges.clone().orderBy('id', 'desc').first();
        const now = clock();
        if (latest && new Date(latest.created_at).getTime() > now - cooldownMs) {
          return { throttled: true };
        }
        await challenges.clone().whereNull('consumed_at').update({ consumed_at: new Date(now) });
        const handle = randomBytes(16).toString('hex');
        const purpose = purposeFor(handle);
        const challengeHash = await sendCode(trx, user, purpose);
        await trx('otp_challenges').insert({
          user_id: user.id, purpose, challenge_hash: challengeHash,
          created_at: new Date(now),
          // MySQL TIMESTAMP stores whole seconds. Round down so expiry never extends.
          expires_at: new Date(Math.floor(now / 1000) * 1000 + OTP_TTL_MS)
        });
        return { handle };
      });
    },

    verifyLoginOtp(email, handle, code) {
      return withChallenge(email, handle, async ({ trx, user, purpose, records, row, now }) => {
        const actual = Buffer.from(fingerprint(purpose, code), 'hex');
        const expected = Buffer.from(row.challenge_hash, 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
          await records.increment('attempt_count', 1);
          return null;
        }

        await records.update({ consumed_at: new Date(now) });
        const session = createSessionToken({ now });
        await trx('sessions').insert({
          id: session.tokenHash, user_id: user.id, expires_at: new Date(session.expiresAt)
        });
        const { id, name, email: address, role } = user;
        return { session, account: { id, name, email: address, role } };
      });
    },

    resendLoginOtp(email, handle) {
      return withChallenge(email, handle, async ({ trx, user, purpose, records, row, now }) => {
        if (new Date(row.created_at).getTime() > now - cooldownMs) return;
        const challengeHash = await sendCode(trx, user, purpose);
        await records.update({ challenge_hash: challengeHash, created_at: new Date(now) });
      });
    }
  };
}
