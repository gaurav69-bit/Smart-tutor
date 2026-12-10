import express from 'express';
import {mountWeek6Routes} from './week6-http-routes.js';
import {mountStudentActivationRoutes} from './student-activation-routes.js';
import { mountProfileRoutes } from './profile-http-routes.js';
import { mountAvailabilityRoutes } from './availability-http-routes.js';
import { mountAdminRoutes } from './admin-http-routes.js';
import { startLoginOtpHandler, verifyLoginOtpHandler, resendLoginOtpHandler } from './auth/login-otp-handler.js';
import { forgotPasswordHandler, resetPasswordHandler } from './auth/password-reset-handler.js';
import { issueAdminInvitationHandler, acceptAdminInvitationHandler } from './auth/admin-invitation-handler.js';
import { adminReauthHandler } from './auth/admin-reauth-handler.js';
import { accountAbuseMiddleware } from './auth/account-abuse.js';
import { registrationHandler } from './auth/registration-handler.js';
import { verificationHandler } from './auth/verification-handler.js';
import { resendVerificationHandler } from './auth/verification-resend-handler.js';
import { loginHandler, logoutHandler } from './auth/session-handler.js';
import { currentSessionHandler } from './auth/session-current-handler.js';
// Reuse Jahid Hasan's validation-only functions; do not start his standalone HTTP server.
import { validateRegistration, validateLogin } from '../../../week3-jahid/src/validation.js';

export function createApp(db, {
  registerAccount,
  validateProfileAndConsent,
  consumeVerificationToken,
  queueVerificationResend,
  authenticatePassword,
  queuePasswordReset,
  consumePasswordReset,
  startLoginOtp,
  verifyLoginOtp,
  resendLoginOtp,
  confirmAdminPassword,
  inviteAdmin,
  acceptAdminInvitation,
  persistSession,
  revokeSession,
  lookupSession,
  checkRateLimit,
  verifyCaptcha,
  allowedOrigin,
  adminIntegration,
  profileIntegration = false,
  studentActivationIntegration,
  availabilityIntegration = false,
  week6Integration
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Parse valid JSON arrays/null too so validators can return their field-safe 400 response.
  app.use(express.json({ limit: '16kb', strict: false }));

  app.get('/api/health', async (_req, res) => {
    try {
      if (typeof db.prepare === 'function') {
        db.prepare('SELECT 1 AS ok').get();
      } else {
        await db.raw('SELECT 1 AS ok');
      }
      res.json({ status: 'ok', database: 'connected' });
    } catch {
      res.status(503).json({ status: 'degraded', database: 'unavailable' });
    }
  });

  app.use(['/api/auth', '/api/admin'], (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  if (verifyCaptcha && typeof checkRateLimit !== 'function') {
    throw new TypeError('CAPTCHA requires an account rate limiter');
  }
  if (typeof checkRateLimit === 'function') {
    if (process.env.VERCEL) app.set('trust proxy', 1);
    app.use(['/api/auth', '/api/admin'], accountAbuseMiddleware({ checkRateLimit, allowedOrigin, verifyCaptcha }));
  }

  const register = registrationHandler(registerAccount, validateProfileAndConsent);
  const acceptInvitation = acceptAdminInvitationHandler(acceptAdminInvitation);
  app.post('/api/auth/register', (req, res, next) => req.body?.role === 'admin' && acceptAdminInvitation
    ? acceptInvitation(req, res, next) : register(req, res, next));
  app.post('/api/admin/invites', issueAdminInvitationHandler(inviteAdmin));
  app.post('/api/auth/verify-email', verificationHandler(consumeVerificationToken));
  app.post('/api/auth/resend-verification', resendVerificationHandler(queueVerificationResend));
  app.post('/api/auth/forgot', forgotPasswordHandler(queuePasswordReset));
  app.post('/api/auth/reset', resetPasswordHandler(consumePasswordReset));
  app.post('/api/auth/login', startLoginOtp
    ? startLoginOtpHandler(startLoginOtp) : loginHandler({ authenticatePassword, persistSession }));
  app.post('/api/auth/otp', verifyLoginOtpHandler(verifyLoginOtp));
  app.post('/api/auth/resend-otp', resendLoginOtpHandler(resendLoginOtp));
  if (!adminIntegration) app.post('/api/auth/reauth', adminReauthHandler(confirmAdminPassword));
  app.post('/api/auth/logout', logoutHandler({ revokeSession }));
  app.get('/api/auth/me', currentSessionHandler(lookupSession, { allowAdmin: Boolean(startLoginOtp && verifyLoginOtp) }));
  if (adminIntegration) mountAdminRoutes(app, { ...adminIntegration, allowedOrigin, checkRateLimit });

  if (studentActivationIntegration) mountStudentActivationRoutes(app,{service:studentActivationIntegration,allowedOrigin,checkRateLimit});
  if (profileIntegration) mountProfileRoutes(app, db, { allowedOrigin, checkRateLimit });
  if (availabilityIntegration) mountAvailabilityRoutes(app, db, { allowedOrigin, checkRateLimit });

  if (week6Integration) mountWeek6Routes(app,db,{...week6Integration,allowedOrigin,checkRateLimit});

  // Demo-only routes: validate submitted formats; never create accounts or sessions.
  const validationResponse = (validate) => (req, res) => {
    const result = validate(req.body);
    if (!result.valid) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: result.errors }
      });
    }
    return res.json({ valid: true, message: 'Input format accepted; no account created' });
  };
  app.post('/api/sample/register-validation', validationResponse(validateRegistration));
  app.post('/api/sample/login-validation', validationResponse(validateLogin));

  app.use((_req, res) => res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Route not found' }
  }));

  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Invalid JSON body' } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } });
    }
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: 'Invalid request' } });
    }
    // Never log raw adapter exceptions: they may contain credentials.
    console.error('Unhandled API error');
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
  });
  return app;
}
