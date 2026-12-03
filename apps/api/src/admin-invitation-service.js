import { enqueueEmail } from './account-store.js';
import { verificationEmail } from './auth/account-mail.js';
import { hashPassword } from './auth/password.js';
import { createVerificationToken, hashVerificationToken } from './auth/verification-token.js';
import { saveRegistrationDetails } from './registration-details.js';

const inviteTtlMs = 24 * 60 * 60_000;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isDuplicate = error => ['ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE'].includes(error?.code);
const second = now => Math.floor(now / 1000) * 1000;
const isDeadlock = error => error?.code === 'ER_LOCK_DEADLOCK' || error?.errno === 1213;

async function transactionWithRetry(db, operation) {
  try {
    return await db.transaction(operation);
  } catch (error) {
    // InnoDB can pick a deadlock victim when concurrent issuance inserts
    // into the same empty unique-index range. Only retry a rolled-back transaction.
    if (!isDeadlock(error)) throw error;
    return db.transaction(operation);
  }
}

export function invitationEmailAddress(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 200 && emailPattern.test(email) ? email : null;
}

export function createAdminInvitationService(db, {
  authenticateAdmin, appOrigin, bootstrapEmail, clock = Date.now
}) {
  const origin = new URL(appOrigin);
  const localHttp = origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
  if (origin.username || origin.password || (origin.protocol !== 'https:' && !localHttp)) {
    throw new Error('Invalid invitation app origin');
  }
  const bootstrapRecipient = invitationEmailAddress(bootstrapEmail);

  async function queue(trx, email, bootstrapSlot = null) {
    if (await trx('users').where({ email }).first('id')) return false;
    const invites = trx('admin_invitations').where({ email });
    const current = await invites.clone().forUpdate().first();
    const now = second(clock());
    if (current && (current.used_at != null || new Date(current.expires_at).getTime() > now ||
      current.bootstrap_slot !== bootstrapSlot)) return false;

    const { token, tokenHash, expiresAt } = createVerificationToken({ now, ttlMs: inviteTtlMs });
    const values = { token_hash: tokenHash, expires_at: new Date(expiresAt) };
    if (current) await invites.update(values);
    else await trx('admin_invitations').insert({ email, bootstrap_slot: bootstrapSlot, ...values });
    const url = new URL('/#/accept-invitation', origin);
    url.hash += '?invite=' + token;
    await enqueueEmail(trx, {
      recipient: email, subject: 'Smart Tutor administrator invitation',
      body: 'Use this link to accept your administrator invitation:\n' + url.href
    });
    return true;
  }

  return {
    async inviteAdmin(context, email) {
      if (!invitationEmailAddress(email)) return 'invalid';
      try {
        return await transactionWithRetry(db, async trx => {
          const actor = await authenticateAdmin(trx, context, { recent: true });
          if (!actor) return 'forbidden';
          if (!actor.recent) return 'reauth';
          return await queue(trx, email) ? 'issued' : 'unavailable';
        });
      } catch (error) {
        if (isDuplicate(error)) return 'unavailable';
        throw error;
      }
    },

    // Only call from a release-owner operation with server-configured identity.
    // This capability has no HTTP entry point.
    async bootstrapFirstAdmin() {
      if (!bootstrapRecipient) return false;
      try {
        return await transactionWithRetry(db, async trx => {
          if (await trx('users').where({ role: 'admin' }).first('id')) return false;
          return queue(trx, bootstrapRecipient, 'first-admin');
        });
      } catch (error) {
        if (isDuplicate(error)) return false;
        throw error;
      }
    },

    async acceptAdminInvitation({ name, email, username, password, token }) {
      const tokenHash = hashVerificationToken(token);
      const passwordHash = await hashPassword(password);
      try {
        return await transactionWithRetry(db, async trx => {
          const invite = await trx('admin_invitations')
            .where({ email, token_hash: tokenHash }).forUpdate().first();
          const now = second(clock());
          if (!invite || invite.used_at != null || !(new Date(invite.expires_at).getTime() > now)) return null;
          if (invite.bootstrap_slot && await trx('users').where({ role: 'admin' }).first('id')) return null;
          if (await trx('users').where({ email }).first('id')) return null;

          const [id] = await trx('users').insert({ name, email, role: 'admin', approval_status: 'approved' });
          await trx('account_secrets').insert({ user_id: id, password_hash: passwordHash });
          await trx('account_profiles').insert({ user_id: id });
          await saveRegistrationDetails(trx, id, 'admin', { username, subject: 'Administration', terms: true });
          const verification = createVerificationToken({ now });
          await trx('email_verifications').insert({
            user_id: id, token_hash: verification.tokenHash,
            expires_at: new Date(verification.expiresAt), created_at: new Date(now)
          });
          const message = verificationEmail(email, new URL('/#/verify?token=' + verification.token, origin));
          await enqueueEmail(trx, {
            userId: id, recipient: email, subject: message.subject, body: message.textContent
          });
          await trx('admin_invitations').where({ id: invite.id }).update({ used_at: new Date(now) });
          return { id, name, email, role: 'admin', verified: false };
        });
      } catch (error) {
        if (isDuplicate(error) || error?.code === 'DUPLICATE_USERNAME') return null;
        throw error;
      }
    }
  };
}
