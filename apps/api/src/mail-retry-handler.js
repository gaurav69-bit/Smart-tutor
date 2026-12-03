import { createHash, timingSafeEqual } from 'node:crypto';

// Vercel Cron supplies the bearer secret; no public dispatch capability.
export function createMailRetryHandler({ env = process.env, dispatch } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const secret = env.CRON_SECRET;
    if (!secret || secret.length < 32 || env.ACCOUNTS_ENABLED !== 'true' || env.WEEK5_ENABLED !== 'true') {
      return res.status(503).json({ error: 'Unavailable' });
    }
    const supplied = req.headers.authorization;
    if (typeof supplied !== 'string' || supplied.length > 512 || !timingSafeEqual(
      createHash('sha256').update(supplied).digest(),
      createHash('sha256').update('Bearer ' + secret).digest()
    )) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const result = await dispatch();
      return res.status(result.failed || result.sending ? 503 : 200).json(result);
    } catch {
      console.error('Scheduled mail retry unavailable');
      return res.status(503).json({ error: 'Unavailable' });
    }
  };
}
