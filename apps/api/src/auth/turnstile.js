import { randomUUID } from 'node:crypto';

const siteverify = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const serviceErrors = new Set(['internal-error', 'missing-input-secret', 'invalid-input-secret']);

export function createTurnstileVerifier({ secret, hostname, fetchImpl = fetch } = {}) {
  if (typeof secret !== 'string' || !secret.trim() ||
      typeof hostname !== 'string' || !/^[a-z0-9.-]+$/i.test(hostname)) {
    throw new TypeError('Turnstile secret and expected hostname are required');
  }

  return async ({ token, action }) => {
    if (typeof token !== 'string' || !token.trim() || token.length > 2048) return 'invalid';
    const idempotencyKey = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetchImpl(siteverify, {
          method: 'POST',
          body: new URLSearchParams({ secret, response: token, idempotency_key: idempotencyKey }),
          signal: AbortSignal.timeout(3500),
          redirect: 'error'
        });
        if (response.status >= 500) continue;
        if (!response.ok) return 'unavailable';
        const result = await response.json();
        if (result?.success === true) {
          return result.hostname === hostname && result.action === action ? 'valid' : 'invalid';
        }
        const errors = result?.['error-codes'];
        if (result?.success !== false || !Array.isArray(errors)) return 'unavailable';
        if (errors.includes('internal-error')) continue;
        return errors.some(code => serviceErrors.has(code)) ? 'unavailable' : 'invalid';
      } catch {
        // Retry once with the same idempotency key. Provider data stays private.
      }
    }
    return 'unavailable';
  };
}
