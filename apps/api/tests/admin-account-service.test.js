import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { hashPassword } from '../src/auth/password.js';
import { reconcileVerifiedStudent } from '../src/self-registered-student.js';
import { createAdminAccountService } from '../src/admin-account-service.js';

test('ST-109 admin service enforces role, recent authentication and audited transitions', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  try {
    await migrateMySQL(db);
    const verified = new Date();
    const [admin] = await db('users').insert({ name: 'Admin', email: 'admin@example.test', role: 'admin', approval_status: 'approved', email_verified_at: verified });
    const [tutor] = await db('users').insert({ name: 'Tutor', email: 'tutor@example.test', role: 'tutor', approval_status: 'pending', email_verified_at: verified });
    const [student] = await db('users').insert({ name: 'Student', email: 'student@example.test', role: 'student', approval_status: 'approved', email_verified_at: verified });
    const [unverified] = await db('users').insert({ name: 'Unverified', email: 'unverified@example.test', role: 'tutor', approval_status: 'pending' });
    const [rejected] = await db('users').insert({ name: 'Rejected', email: 'rejected@example.test', role: 'tutor', approval_status: 'pending', email_verified_at: verified });
    // Synthetic trusted-auth adapter only. No HTTP or live authentication claim.
    const identities = new Map([['admin-recent', { id: admin, recent: true }], ['admin-stale', { id: admin, recent: false }], ['student', { id: student, recent: true }]]);
    const service = createAdminAccountService(db, { authenticateAdmin: async (_trx, context) => identities.get(context) });
    const change = (id, status, reason) => service.changeStatus('admin-recent', id, { status, reason });
    await assert.rejects(service.listUsers('student'), { code: 'FORBIDDEN' });
    await assert.rejects(service.listUsers('unknown'), { code: 'FORBIDDEN' });
    await assert.rejects(service.changeStatus('admin-stale', tutor, { status: 'active' }), { code: 'REAUTH_REQUIRED' });
    await assert.rejects(change(admin, 'suspended', 'test'), { code: 'FORBIDDEN' });
    await assert.rejects(change(unverified, 'active'), { code: 'INVALID_TRANSITION' });
    await assert.rejects(change(rejected, 'rejected', ' '), { code: 'VALIDATION_ERROR' });
    await db('otp_challenges').insert([
      { user_id: rejected, purpose: 'login:reject', challenge_hash: 'b'.repeat(64), expires_at: new Date(Date.now()+60000) },
      { user_id: tutor, purpose: 'login:suspend', challenge_hash: 'c'.repeat(64), expires_at: new Date(Date.now()+60000) },
      { user_id: tutor, purpose: 'other', challenge_hash: 'd'.repeat(64), expires_at: new Date(Date.now()+60000) }
    ]);
    await change(rejected, 'rejected', 'Incomplete qualifications');
    assert.ok((await db('otp_challenges').where({ user_id: rejected }).first()).consumed_at);
    await change(tutor, 'active');
    assert.equal((await service.listUsers('admin-stale')).find(u => u.id === tutor).status, 'active');
    await db('sessions').insert({ id: 'a'.repeat(64), user_id: tutor, expires_at: new Date(Date.now() + 60000) });
    await change(tutor, 'suspended', 'Policy review');
    assert.ok((await db('sessions').where({ user_id: tutor }).first()).revoked_at);
    await change(tutor, 'active');
    assert.ok((await db('sessions').where({ user_id: tutor }).first()).revoked_at);
    assert.ok((await db('otp_challenges').where({ user_id: tutor, purpose: 'login:suspend' }).first()).consumed_at);
    assert.equal((await db('otp_challenges').where({ user_id: tutor, purpose: 'other' }).first()).consumed_at, null);
    const events = await db('account_status_events').where({ user_id: tutor }).orderBy('id');
    assert.deepEqual(events.map(e => e.new_status), ['approved', 'suspended', 'approved']);
    assert.equal(events[1].reason, 'Policy review');
    assert.equal(events[1].actor_id, admin);
    assert.equal((await db('users').where({ id: tutor }).first()).approval_status, 'approved');
    assert.equal((await db('account_status_events').where({ user_id: rejected }).first()).reason, 'Incomplete qualifications');
    assert.equal((await service.listUsers('admin-recent')).some(u => Object.hasOwn(u, 'password_hash')), false);
    assert.deepEqual(await migrateMySQL(db), []);
  } finally { await db.destroy(); }
});

test('ST-109 enrolment requires recent administrator and creates no consent or credentials', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  try {
    await migrateMySQL(db);
    const [admin] = await db('users').insert({ name: 'Admin', email: 'admin@example.test', role: 'admin', approval_status: 'approved', email_verified_at: new Date() });
    const [student] = await db('users').insert({ name: 'Other Student', email: 'other@example.test', role: 'student', approval_status: 'approved', email_verified_at: new Date() });
    const authenticateAdmin = async (_trx, context) => context === 'admin' ? { id: admin, recent: true } : context === 'stale' ? { id: admin, recent: false } : { id: student, recent: true };
    const service = createAdminAccountService(db, { authenticateAdmin, validateSubjects: async (_trx, ids) => ids.every(id => id === 1) });
    const input = { name: 'Synthetic Student', email: ' New@Example.test ', username: 'New_Student', dob: '2000-02-29', address: 'Synthetic address', subjects: [1] };
    await assert.rejects(service.enrolStudent('student', input), { code: 'FORBIDDEN' });
    await assert.rejects(service.enrolStudent('stale', input), { code: 'REAUTH_REQUIRED' });
    await assert.rejects(createAdminAccountService(db, { authenticateAdmin }).enrolStudent('admin', input), { code: 'SERVICE_UNAVAILABLE' });
    for (const fields of [{ password: 'not allowed' }, { terms: true }, { role: 'admin' }, { dob: '2001-02-29' }, { subjects: [1, 1] }, { subjects: [2] }]) {
      await assert.rejects(service.enrolStudent('admin', { ...input, ...fields }), { code: 'VALIDATION_ERROR' });
    }
    assert.equal((await db('student_enrolments').select()).length, 0);
    await service.enrolStudent('admin', input);
    const user = await db('users').where({ email: 'new@example.test' }).first();
    assert.equal(user.role, 'student');
    assert.equal(user.approval_status, 'pending');
    assert.equal(user.email_verified_at, null);
    const enrolment = await db('student_enrolments').where({ user_id: user.id }).first();
    assert.equal(enrolment.actor_id, admin);
    assert.equal(enrolment.username, 'new_student');
    assert.deepEqual(JSON.parse(enrolment.subject_ids), [1]);
    for (const table of ['account_secrets', 'account_registration_details', 'sessions', 'auth_tokens', 'email_verifications', 'email_outbox']) {
      assert.equal(await db(table).where({ user_id: user.id }).first(), undefined);
    }
    await assert.rejects(service.enrolStudent('admin', { ...input, username: 'another' }), { code: 'DUPLICATE_EMAIL' });
    await assert.rejects(service.enrolStudent('admin', { ...input, email: 'different@example.test' }), { code: 'DUPLICATE_USERNAME' });
    assert.equal(await db('users').where({ email: 'different@example.test' }).first(), undefined);
    await assert.rejects(service.changeStatus('admin', user.id, { status: 'active' }), { code: 'INVALID_TRANSITION' });
    // Verification alone must not let an admin skip recipient-owned activation.
    await db('users').where({ id: user.id }).update({ email_verified_at: new Date() });
    await assert.rejects(service.changeStatus('admin', user.id, { status: 'active' }), { code: 'INVALID_TRANSITION' });
    assert.deepEqual(await migrateMySQL(db), []);
  } finally { await db.destroy(); }
});

test('ST-177 reconciliation requires completed registration and preserves consent and credentials', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  try {
    await migrateMySQL(db);
    const [admin] = await db('users').insert({ name: 'Admin', email: 'approval-admin@example.test', role: 'admin', approval_status: 'approved', email_verified_at: new Date() });
    const [student] = await db('users').insert({ name: 'Applicant', email: 'applicant@example.test', role: 'student', approval_status: 'pending', email_verified_at: new Date() });
    const service = createAdminAccountService(db, { authenticateAdmin: async (_trx, context) => ({ id: admin, recent: context === 'recent' }) });
    const approve = () => service.changeStatus('recent', student, { status: 'active' });
    await assert.rejects(approve(), { code: 'INVALID_TRANSITION' });
    await db('account_secrets').insert({ user_id: student, password_hash: 'existing-recipient-owned-hash' });
    await assert.rejects(approve(), { code: 'INVALID_TRANSITION' });
    await db('account_registration_details').insert({ user_id: student, username: 'applicant', subject: 'Mathematics', terms_version: 'smarttutor-terms-v1', terms_accepted_at: new Date() });
    const registration = await db('account_registration_details').where({ user_id: student }).first();
    assert.equal(await reconcileVerifiedStudent(db, student), false);
    const passwordHash = await hashPassword('SyntheticStudentPassword123!');
    await db('account_secrets').where({ user_id: student }).update({ password_hash: passwordHash });
    const account = await db('users').where({ id: student }).first();
    for (const state of [
      { role: 'tutor' },
      { email_verified_at: null },
      { approval_status: 'suspended' },
      { approval_status: 'rejected' }
    ]) {
      await db('users').where({ id: student }).update(state);
      assert.equal(await reconcileVerifiedStudent(db, student), false);
      await db('users').where({ id: student }).update({
        role: account.role, email_verified_at: account.email_verified_at,
        approval_status: account.approval_status
      });
    }
    await db('student_enrolments').insert({
      user_id: student, actor_id: admin, username: 'applicant',
      date_of_birth: '2000-01-01', address: 'Synthetic address', subject_ids: '[1]'
    });
    assert.equal(await reconcileVerifiedStudent(db, student), false);
    await db('student_enrolments').where({ user_id: student }).del();
    await assert.rejects(service.changeStatus('stale', student, { status: 'active' }), { code: 'REAUTH_REQUIRED' });
    await assert.rejects(approve(), { code: 'INVALID_TRANSITION' });
    assert.equal(await reconcileVerifiedStudent(db, student), true);
    assert.equal(await reconcileVerifiedStudent(db, student), false);
    assert.equal((await db('users').where({ id: student }).first()).approval_status, 'approved');
    assert.deepEqual(await db('account_registration_details').where({ user_id: student }).first(), registration);
    assert.equal((await db('account_secrets').where({ user_id: student }).first()).password_hash, passwordHash);
    assert.equal((await db('sessions').where({ user_id: student })).length, 0);
    assert.equal((await db('email_outbox').where({ user_id: student })).length, 0);
    assert.equal((await db('account_status_events').where({ user_id: student })).length, 1);
  } finally { await db.destroy(); }
});
