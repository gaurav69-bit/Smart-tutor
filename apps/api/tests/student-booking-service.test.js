import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { createDatabaseConnection } from '../src/database-connection.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createSchedulingService } from '../src/scheduling-service.js';
import { createAdminAuthAdapter } from '../src/admin-auth-adapter.js';
import { hashPassword } from '../src/auth/password.js';
import { authenticateProfileUser } from '../src/profile-session-adapter.js';
import { createStudentBookingService } from '../src/student-booking-service.js';

async function exercise(db) {
  try {
    await migrateMySQL(db);
    async function account(role, name) {
      const [id] = await db('users').insert({
        name, email: name+'@booking-week6.example.test', role, approval_status: 'approved', email_verified_at: new Date()
      });
      const sessionHash = 'beef' + String(id).padStart(60, '0');
      await db('sessions').insert({ id: sessionHash, user_id: id, expires_at: new Date('2026-12-31T00:00:00Z') });
      return { id, sessionHash };
    }
    const owner = await account('student', 'owner');
    const other = await account('student', 'other');
    const tutor = await account('tutor', 'tutor');
    const [subject] = await db('subjects').insert({ name: 'Booking Week 6 Mathematics' });
    await db('profile_subjects').insert({ user_id: tutor.id, subject_id: subject });
    let now = Date.parse('2026-01-01T00:00:00Z');
    const clock = () => now;
    const service = createStudentBookingService(db, { clock });
    const input = {
      preferred_tutor_id: tutor.id, subject_id: subject,
      starts_at: '2026-04-05T02:30:00+11:00', duration_minutes: 30, goals: '  Review algebra  '
    };
    await assert.rejects(service.request(tutor, input), { code: 'FORBIDDEN' });
    await assert.rejects(service.request(owner, { ...input, starts_at: '2026-04-05T02:30:00' }), { code: 'VALIDATION_ERROR' });
    await assert.rejects(service.request(owner, { ...input, subject_id: subject + 1 }), { code: 'VALIDATION_ERROR' });
    const outcome = await Promise.allSettled([service.request(owner, input), service.request(owner, input)]);
    const booking = outcome.find(result => result.status === 'fulfilled').value;
    assert.equal(outcome.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
    assert.equal(booking.status, 'pending');
    const stored = await db('booking_requests').where({ id: booking.id }).first();
    assert.equal(stored.starts_ms, Date.parse('2026-04-04T15:30:00Z'));
    assert.equal(stored.goals, 'Review algebra');
    assert.equal(await db('tutoring_sessions').first(), undefined);
    await assert.rejects(service.withdraw(other, booking.id), { code: 'NOT_FOUND' });
    assert.deepEqual(await service.withdraw(owner, booking.id), { id: booking.id, status: 'withdrawn' });
    await assert.rejects(service.withdraw(owner, booking.id), { code: 'CONFLICT' });
    assert.deepEqual(await db('booking_requests').where({ id: booking.id }).first(), { ...stored, status: 'withdrawn' });

    const admin = await account('admin', 'admin');
    const password = 'SyntheticAdminPassword123!';
    await db('account_secrets').insert({ user_id: admin.id, password_hash: await hashPassword(password) });
    const { authenticateAdmin, confirmAdminPassword } = createAdminAuthAdapter(db, { clock });
    const scheduling = createSchedulingService(db, { clock, authenticateUser: authenticateProfileUser, authenticateAdmin });
    assert.equal(await confirmAdminPassword(admin, password), true);
    await db('tutor_availability').insert({
      user_id: tutor.id, starts_ms: stored.starts_ms, ends_ms: stored.ends_ms + 3600000
    });
    await assert.rejects(scheduling.assign(admin, booking.id, { tutor_id: tutor.id }), { code: 'CONFLICT' });
    const pending = await service.request(owner, input);
    const assigned = await scheduling.assign(admin, pending.id, { tutor_id: tutor.id });
    await assert.rejects(service.withdraw(owner, pending.id), { code: 'CONFLICT' });
    const competing = await service.request(other, input);
    await assert.rejects(scheduling.assign(admin, competing.id, { tutor_id: tutor.id }), { code: 'CONFLICT' });
    await assert.rejects(scheduling.requestChange(other, assigned.id, { kind: 'cancel', reason: 'Synthetic' }), { code: 'NOT_FOUND' });
    await assert.rejects(scheduling.complete(admin, assigned.id, { attendance: 'attended', reason: 'Synthetic' }), { code: 'CONFLICT' });
    const change = await scheduling.requestChange(owner, assigned.id, {
      kind: 'reschedule', reason: 'Synthetic DST boundary',
      starts_at: '2026-04-05T02:30:00+10:00', ends_at: '2026-04-05T03:00:00+10:00'
    });
    await assert.rejects(scheduling.reviewChange(owner, assigned.id, change.id, { decision: 'approve', reason: 'Synthetic' }), { code: 'FORBIDDEN' });
    const changed = await scheduling.reviewChange(admin, assigned.id, change.id, { decision: 'approve', reason: 'Synthetic' });
    assert.equal(changed.starts_at, '2026-04-04T16:30:00.000Z');
    const race = await Promise.allSettled([
      service.withdraw(other, competing.id),
      scheduling.assign(admin, competing.id, { tutor_id: tutor.id })
    ]);
    assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(race.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
    const racedRequest = await db('booking_requests').where({ id: competing.id }).first();
    const racedSession = await db('tutoring_sessions').where({ request_id: competing.id }).first();
    assert.equal(Boolean(racedSession), racedRequest.status === 'assigned');
    assert.ok(['withdrawn', 'assigned'].includes(racedRequest.status));
    const cancellable = racedSession ?? await scheduling.assign(admin, (
      await service.request(other, input)
    ).id, { tutor_id: tutor.id });
    const cancellation = await scheduling.requestChange(other, cancellable.id, {
      kind: 'cancel', reason: 'Synthetic'
    });
    assert.equal((await scheduling.reviewChange(admin, cancellable.id, cancellation.id, {
      decision: 'approve', reason: 'Synthetic'
    })).status, 'cancelled');
    now = Date.parse(changed.ends_at);
    assert.equal(await confirmAdminPassword(admin, password), true);
    assert.equal((await scheduling.complete(admin, assigned.id, { attendance: 'attended', reason: 'Synthetic' })).status, 'completed');

  } finally {
    await db.destroy();
  }
}
test('ST-79/80 pending booking and withdrawal preserve ownership and history on SQLite', async () => {
  await exercise(knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('ST-79–82 student booking lifecycle on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async () => {
  if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_CLIENT !== 'mysql2') throw new Error('Disposable MySQL required');
  await exercise(createDatabaseConnection());
});
