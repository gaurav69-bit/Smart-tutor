import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { migrateMySQL } from '../src/mysql-migrations.js';

function createTestDatabase() {
  return knex({
    client: 'better-sqlite3',
    connection: {
      filename: ':memory:'
    },
    useNullAsDefault: true
  });
}

test('Migration creates required tables', async () => {
  const db = createTestDatabase();

  try {
    const result = await migrateMySQL(db);

    assert.equal(await db.schema.hasTable('users'), true);
    assert.equal(
      await db.schema.hasTable('schema_migrations'),
      true
    );
});