import { adminSessionContext } from '../admin-auth-adapter.js';
import { invitationEmailAddress } from '../admin-invitation-service.js';

const fail = (res, status, code, message) => res.status(status).json({ error: { code, message } });

export function issueAdminInvitationHandler(inviteAdmin) {
  return async (req, res) => {
    const email = invitationEmailAddress(req.body?.email);
    if (!email) return fail(res, 400, 'VALIDATION_ERROR', 'Valid email required');
    if (!inviteAdmin) return fail(res, 503, 'INVITATION_UNAVAILABLE', 'Invitations unavailable');

    const result = await inviteAdmin(adminSessionContext(req.headers.cookie), email);
    if (result === 'reauth') return fail(res, 428, 'RECENT_AUTH_REQUIRED', 'Confirm your password to continue');
    if (result === 'forbidden') return fail(res, 403, 'FORBIDDEN', 'Request not allowed');
    if (result !== 'issued') return fail(res, 409, 'INVITATION_CONFLICT', 'Invitation unavailable for that address');
    return res.status(201).json({ message: 'Invitation queued' });
  };
}

export function acceptAdminInvitationHandler(acceptAdminInvitation) {
  return async (req, res) => {
    const { name, username, password, invite, terms } = req.body ?? {};
    const email = invitationEmailAddress(req.body?.email);
    if (!email || typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        typeof username !== 'string' || !/^[a-zA-Z0-9_]{3,40}$/.test(username) ||
        typeof password !== 'string' || password.length < 10 || password.length > 128 ||
        typeof invite !== 'string' || !/^[a-f0-9]{64}$/.test(invite) || terms !== true) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Valid invitation and account details required');
    }
    if (!acceptAdminInvitation) return fail(res, 503, 'INVITATION_UNAVAILABLE', 'Invitations unavailable');

    const account = await acceptAdminInvitation({ name: name.trim(), username, email, password, token: invite });
    if (!account) return fail(res, 400, 'INVALID_INVITATION', 'Invitation unavailable');
    return res.status(201).json({ account });
  };
}
