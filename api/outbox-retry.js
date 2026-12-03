import { createDatabaseConnection } from '../apps/api/src/database-connection.js';
import { createWeek5Runtime } from '../apps/api/src/week5-runtime.js';
import { createMailRetryHandler } from '../apps/api/src/mail-retry-handler.js';

export default createMailRetryHandler({ dispatch: async () => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_SSL === 'false') throw new Error('Verified MySQL required');
  const db = createDatabaseConnection();
  try {
    // One message fits the bounded function duration even on provider timeout.
    const result = await createWeek5Runtime(db).dispatchPendingMail({ limit: 1 });
    const row = await db('email_outbox').where({ status: 'sending' }).count({ n: '*' }).first();
    return { ...result, sending: Number(row.n) };
  } finally { await db.destroy(); }
} });
