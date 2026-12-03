const policies = new Map([
  ['/register', { action: 'register', max: 10 }],
  ['/login', { action: 'login', max: 20 }],
  ['/otp', { action: 'otp', max: 20 }],
  ['/resend-otp', { action: 'otp', max: 10 }],
  ['/forgot', { action: 'forgot', max: 10 }],
  ['/reset', { action: 'reset', max: 15 }]
]);

const windowMs = 15 * 60_000;

export function accountAbuseMiddleware({ checkRateLimit, allowedOrigin, verifyCaptcha }) {
  return async (req, res, next) => {
    if (req.method !== 'POST') return next();
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (!req.is('application/json') && path !== '/logout') {
      return res.status(415).json({ error: { code: 'JSON_REQUIRED', message: 'JSON required' } });
    }
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin) {
      return res.status(403).json({ error: { code: 'INVALID_ORIGIN', message: 'Request not allowed' } });
    }
    const policy = policies.get(path);
    const allowed = await checkRateLimit(path, req.ip || 'unknown', policy?.max ?? 30, windowMs);
    if (!allowed) {
      res.set('Retry-After', String(windowMs / 1000));
      return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Please try again later' } });
    }
    if (policy && verifyCaptcha) {
      const outcome = await verifyCaptcha({ token: req.body?.captcha, action: policy.action });
      if (outcome === 'invalid') {
        return res.status(400).json({ error: { code: 'CAPTCHA_INVALID', message: 'Complete the security check again' } });
      }
      if (outcome !== 'valid') {
        return res.status(503).json({ error: { code: 'CAPTCHA_UNAVAILABLE', message: 'Security check unavailable' } });
      }
    }
    return next();
  };
}
