import { adminSessionContext } from '../admin-auth-adapter.js';

export function adminReauthHandler(confirmAdminPassword) {
  return async (req, res) => {
    const { password } = req.body ?? {};
    if (typeof password !== 'string' || !password.length || password.length > 128) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Password required' } });
    }
    if (!confirmAdminPassword) {
      return res.status(503).json({ error: { code: 'REAUTH_UNAVAILABLE', message: 'Password confirmation unavailable' } });
    }
    const context = adminSessionContext(req.headers.cookie);
    if (!context || !await confirmAdminPassword(context, password)) {
      return res.status(401).json({ error: { code: 'REAUTH_FAILED', message: 'Password confirmation failed' } });
    }
    return res.json({ message: 'Password confirmed' });
  };
}
