// Explicit coordinator-only operation. Never invoked by ordinary builds.
import { createDatabaseConnection } from '../src/database-connection.js';
import { getDatabaseConfig } from '../src/database-config.js';
import { reconcileSubjectCatalogue } from '../src/subject-catalogue.js';

if (process.env.SUBJECT_CATALOGUE_APPROVED !== 'true' ||
    process.env.SUBJECT_WRITES_PAUSED !== 'true' ||
    process.env.DB_CLIENT !== 'mysql2' ||
    process.env.DB_NAME !== 'smarttutor' ||
    process.env.DB_HOST !== 'gateway01.ap-northeast-1.prod.aws.tidbcloud.com') {
  throw new Error('Approved instance and coordinated write pause required');
}
const tls = getDatabaseConfig().connection.ssl;
if (!tls?.rejectUnauthorized || !tls.verifyIdentity) throw new Error('Verified database TLS required');
const db = createDatabaseConnection();
try {
  const result = await reconcileSubjectCatalogue(db);
  console.log(JSON.stringify(result));
  if (!result.applied) process.exitCode = 2;
} catch {
  throw new Error('Catalogue reconciliation failed; inspect safely');
} finally {
  await db.destroy();
}
