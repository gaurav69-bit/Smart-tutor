import { validateLogin } from '../../../../week3-jahid/src/validation.js';
import { OTP_TTL_MS } from '../login-otp-adapter.js';
import { SESSION_COOKIE_NAME, SESSION_TTL_MS, sessionCookieOptions } from './session-token.js';

const pendingCookie = 'st_pending_otp';
const pendingOptions = () => ({ ...sessionCookieOptions(), path: '/api/auth' });
const fail = (res, status, code, message) => res.status(status).json({ error: { code, message } });
const normalized = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validEmail = email => email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

function readHandle(header = '') {
  const cookie = header.split(';').map(item => item.trim()).find(item => item.startsWith(pendingCookie + '='));
  const handle = cookie?.slice(pendingCookie.length + 1);
  return /^[0-9a-f]{32}$/.test(handle ?? '') ? handle : null;
}

export function startLoginOtpHandler(startLoginOtp) {
  return async (req, res) => {
    const { valid, errors } = validateLogin(req.body);
    if (!valid || req.body.password.length > 128) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: errors } });
    }
    const result = await startLoginOtp(normalized(req.body.email), req.body.password);
    if (result?.throttled) {
      res.set('Retry-After', '60');
      return fail(res, 429, 'RATE_LIMITED', 'Please try again later');
    }
    if (!result) return fail(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials or account not available');

    res.cookie(pendingCookie, result.handle, { ...pendingOptions(), maxAge: OTP_TTL_MS });
    return res.json({ otpRequired: true, expiresIn: OTP_TTL_MS / 1000 });
  };
}

export function verifyLoginOtpHandler(verifyLoginOtp) {
  return async (req, res) => {
    const email = normalized(req.body?.email);
    const code = req.body?.code;
    if (!validEmail(email) || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Valid email and six-digit code required');
    }
    if (!verifyLoginOtp) return fail(res, 503, 'OTP_UNAVAILABLE', 'Sign-in verification unavailable');
    const handle = readHandle(req.headers.cookie);
    const result = handle && await verifyLoginOtp(email, handle, code);
    if (!result) return fail(res, 400, 'INVALID_OR_EXPIRED_OTP', 'Invalid or expired code');

    res.clearCookie(pendingCookie, pendingOptions());
    res.cookie(SESSION_COOKIE_NAME, result.session.token, {
      ...sessionCookieOptions(), maxAge: SESSION_TTL_MS
    });
    return res.json({ account: result.account });
  };
}

export function resendLoginOtpHandler(resendLoginOtp) {
  return async (req, res) => {
    const email = normalized(req.body?.email);
    if (!validEmail(email)) return fail(res, 400, 'VALIDATION_ERROR', 'Valid email required');
    if (!resendLoginOtp) return fail(res, 503, 'OTP_UNAVAILABLE', 'Sign-in verification unavailable');
    const handle = readHandle(req.headers.cookie);
    if (handle) await resendLoginOtp(email, handle);
    return res.json({ message: 'If the sign-in request is eligible, a code will be sent' });
  };
}
