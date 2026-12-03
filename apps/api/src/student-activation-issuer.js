import { enqueueEmail } from './account-store.js';
import { createVerificationToken } from './auth/verification-token.js';
import { STUDENT_ACTIVATION_PURPOSE } from './student-activation-service.js';

const linkTtlMs = 24 * 60 * 60_000;
const reissueCooldownMs = 60_000;

export function createStudentActivationIssuer(db, { authenticateAdmin, appOrigin, clock = Date.now } = {}) {
  if (typeof authenticateAdmin !== 'function') throw new TypeError('Trusted administrator authentication required');
  const origin = new URL(appOrigin);
  const localHttp = origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
  if (origin.username || origin.password || (origin.protocol !== 'https:' && !localHttp)) {
    throw new TypeError('Activation requires an approved app origin');
  }

  async function withPendingStudent(context, studentId, change) {
    if (!Number.isSafeInteger(studentId) || studentId <= 0) return 'unavailable';
    return db.transaction(async trx => {
      const actor = await authenticateAdmin(trx, context, { recent: true });
      if (!actor) return 'forbidden';
      if (!actor.recent) return 'reauth';

      // Match ST-109's actor-before-target locking order.
      const student = await trx('users').where({ id: studentId, role: 'student' }).forUpdate().first();
      if (!student || student.approval_status !== 'pending' || student.email_verified_at != null) return 'unavailable';
      const enrollment = await trx('student_enrolments').where({ user_id: studentId }).forUpdate().first('user_id');
      if (!enrollment) return 'unavailable';

      const now = Math.floor(clock() / 1000) * 1000;
      const links = trx('auth_tokens').where({ user_id: studentId, purpose: STUDENT_ACTIVATION_PURPOSE });
      return change({ trx, links, student, now });
    });
  }

  return {
    issue(context, studentId) {
      return withPendingStudent(context, studentId, async ({ trx, links, student, now }) => {
        // Use a current read after the user lock. MySQL's earlier session lookup
        // may already have established an older repeatable-read snapshot.
        const latest = await links.clone().orderBy('id', 'desc').forUpdate().first();
        if (latest && new Date(latest.created_at).getTime() > now - reissueCooldownMs) return 'throttled';
        await links.clone().whereNull('used_at').update({ used_at: new Date(now) });
        const challenge = createVerificationToken({ now, ttlMs: linkTtlMs });
        await trx('auth_tokens').insert({
          user_id: student.id, purpose: STUDENT_ACTIVATION_PURPOSE, token_hash: challenge.tokenHash,
          created_at: new Date(now), expires_at: new Date(challenge.expiresAt)
        });
        const url = new URL('/#/activate-student?token=' + challenge.token, origin);
        await enqueueEmail(trx, {
          userId: student.id, recipient: student.email, subject: 'Activate your Smart Tutor account',
          body: 'Use this link to set your password and review the terms:\n' + url.href
        });
        return 'queued';
      });
    },

    cancel(context, studentId) {
      return withPendingStudent(context, studentId, async ({ links, now }) => {
        await links.whereNull('used_at').update({ used_at: new Date(now) });
        return 'cancelled';
      });
    }
  };
}
