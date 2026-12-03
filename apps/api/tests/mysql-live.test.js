import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createAdminAccountService } from '../src/admin-account-service.js';
import { createDatabaseConnection } from '../src/database-connection.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createAuthPersistenceAdapters } from '../src/auth-persistence-adapters.js';
import { createHash } from 'node:crypto';
import { processPendingOutbox } from '../src/outbox-dispatcher.js';
import { createVerificationResendAdapter } from '../src/verification-outbox-adapter.js';
import { registerWithVerificationOutbox } from '../src/registration-outbox.js';
import {
  createAccount, findAccountByEmail, enqueueEmail, getPendingEmails
} from '../src/account-store.js';

// Run only in an isolated disposable MySQL database. Never point at hosted TiDB.
test('real MySQL: migrations, duplicate emails, transactional rollback and persistence', {
  skip: process.env.TEST_MYSQL !== '1'
}, async () => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test') {
    throw new Error('MySQL integration tests require DB_CLIENT=mysql2 and DB_NAME=smarttutor_test');
  }
  const db = createDatabaseConnection();
  try {
    const applied = await migrateMySQL(db);
