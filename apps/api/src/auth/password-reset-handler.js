const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tokenPattern = /^[0-9a-f]{64}$/;

function fail(res, status, code, message, details) {
  return res.status(status).json({ error: { code, message, ...(details && { details }) } });
}

export function forgotPasswordHandler(queuePasswordReset) {
  return async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (email.length > 200 || !emailPattern.test(email)) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Valid email required');
    }
    if (!queuePasswordReset) {
      return fail(res, 503, 'RECOVERY_UNAVAILABLE', 'Password recovery unavailable');
    }

    await queuePasswordReset(email);
    return res.json({ message: 'If the account is eligible, a reset email will be sent' });
  };
}

export function resetPasswordHandler(consumePasswordReset) {
  return async (req, res) => {
    const { token, password } = req.body ?? {};
    if (typeof token !== 'string' || !tokenPattern.test(token)) {
      return fail(res, 400, 'INVALID_OR_EXPIRED_TOKEN', 'Invalid or expired reset token');
    }
    if (typeof password !== 'string' || password.length < 10 || password.length > 128) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Invalid password', {
        password: 'Password must contain 10 to 128 characters'
      });
    }
    if (!consumePasswordReset) {
      return fail(res, 503, 'RECOVERY_UNAVAILABLE', 'Password recovery unavailable');
    }

    if (!await consumePasswordReset(token, password)) {
      return fail(res, 400, 'INVALID_OR_EXPIRED_TOKEN', 'Invalid or expired reset token');
    }

    return res.json({ message: 'Password reset successful' });
  };
}
