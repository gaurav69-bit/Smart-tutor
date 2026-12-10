import 'dotenv/config';
import { createDatabaseConnection } from '../src/database-connection.js';
import { reconcileVerifiedStudent } from '../src/self-registered-student.js';

const [flag, rawId] = process.argv.slice(2);
if (flag !== '--apply' || !/^[1-9]\d*$/.test(rawId ?? '') || !Number.isSafeInteger(Number(rawId))) {
  throw new Error('Pass --apply and the reviewed student account ID');
}
const db = createDatabaseConnection();
try {
  console.log(JSON.stringify({ activated: await reconcileVerifiedStudent(db, Number(rawId)) }));
} finally {
  await db.destroy();
}
