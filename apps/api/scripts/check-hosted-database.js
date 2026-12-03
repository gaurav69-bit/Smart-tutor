// Operational acceptance on uniquely scoped disposable records. No email is sent.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { registerWithVerificationOutbox } from '../src/registration-outbox.js';

const expectedMigrations = [
  '001_initial_schema', '002_account_identity_and_outbox',
