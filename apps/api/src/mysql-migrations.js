// Versioned Knex migrations shared by MySQL and test-only SQLite connections.
// Existing tables are never removed or overwritten during an upgrade.
const migrations = [
  {
    name: '001_initial_schema',
    tables: ['users'],
    async up(db) {
      await db.schema.createTable('users', (table) => {
        table.increments('id').primary();
        table.string('name', 100).notNullable();
        table.string('email', 255).notNullable().unique();
        table.string('role', 20).notNullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index('role');
      });
    }
  },
  {
    name: '002_account_identity_and_outbox',
    tables: ['account_profiles', 'account_secrets', 'email_verifications', 'sessions', 'auth_tokens', 'email_outbox'],
    async up(db) {
      await db.schema.createTable('account_profiles', (table) => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users').onDelete('CASCADE');
        table.text('bio').nullable();
        table.timestamp('updated_at').notNullable().defaultTo(db.fn.now());
      });
      await db.schema.createTable('account_secrets', (table) => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users').onDelete('CASCADE');
        table.string('password_hash', 255).notNullable();
        table.timestamp('updated_at').notNullable().defaultTo(db.fn.now());
      });
      await db.schema.createTable('email_verifications', (table) => {
        table.increments('id').primary();
        table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        table.string('token_hash', 64).notNullable().unique();
        table.timestamp('expires_at').notNullable();
        table.timestamp('used_at').nullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index('user_id');
      });
      await db.schema.createTable('sessions', (table) => {
        table.string('id', 64).primary();
        table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        table.timestamp('expires_at').notNullable();
        table.timestamp('revoked_at').nullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index('user_id');
      });
      await db.schema.createTable('auth_tokens', (table) => {
        table.increments('id').primary();
        table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
        table.string('purpose', 40).notNullable();
        table.string('token_hash', 64).notNullable().unique();
        table.timestamp('expires_at').notNullable();
        table.timestamp('used_at').nullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index(['user_id', 'purpose']);
      });
      await db.schema.createTable('email_outbox', (table) => {
        table.increments('id').primary();
        table.integer('user_id').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL');
        table.string('recipient', 255).notNullable();
        table.string('subject', 255).notNullable();
        table.text('body').notNullable();
        table.string('status', 20).notNullable().defaultTo('pending');
        table.integer('attempts').unsigned().notNullable().defaultTo(0);
        table.timestamp('sent_at').nullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index(['status', 'created_at']);
      });
    }
  },
  {
    name: '003_account_states_and_delivery_audit',
    tables: ['otp_challenges', 'email_delivery_attempts'],
    async up(db) {
      // Keep role, approval, and verification as independent dimensions.
      await db.schema.alterTable('users', (table) => {
        table.string('approval_status', 20).notNullable().defaultTo('pending');
        table.timestamp('email_verified_at').nullable();
      });
      await db.schema.createTable('otp_challenges', (table) => {
        table.increments('id').primary();
        table.integer('user_id').unsigned().notNullable()
          .references('id').inTable('users').onDelete('CASCADE');
        table.string('purpose', 40).notNullable();
        table.string('challenge_hash', 64).notNullable().unique();
        table.timestamp('expires_at').notNullable();
        table.timestamp('consumed_at').nullable();
        table.integer('attempt_count').unsigned().notNullable().defaultTo(0);
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index(['user_id', 'purpose']);
      });
      await db.schema.createTable('email_delivery_attempts', (table) => {
        table.increments('id').primary();
        table.integer('email_outbox_id').unsigned().notNullable()
          .references('id').inTable('email_outbox').onDelete('CASCADE');
        table.string('outcome', 20).notNullable();
        table.string('provider_message_id', 255).nullable();
        table.text('error_summary').nullable();
        table.timestamp('attempted_at').notNullable().defaultTo(db.fn.now());
        table.index('email_outbox_id');
      });
    }
  },
  {
    name: '004_registration_profiles_and_limits',
    tables: ['account_registration_details', 'auth_request_limits'],
    async up(db) {
      await db.schema.createTable('account_registration_details', table => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users').onDelete('CASCADE');
        table.string('username', 40).notNullable().unique();
        table.string('subject', 100).notNullable();
        table.date('date_of_birth').nullable();
        table.string('address', 300).nullable();
        table.text('qualifications').nullable();
        table.string('terms_version', 40).notNullable();
        table.timestamp('terms_accepted_at').notNullable();
      });
      await db.schema.createTable('auth_request_limits', table => {
        table.string('key_hash', 64).primary();
        table.integer('attempts').notNullable().defaultTo(0);
        table.bigInteger('expires_at').notNullable();
      });
    }
  },
  {
    name: '005_admin_account_audit',
    tables: ['account_status_events'],
    async up(db) {
      await db.schema.createTable('account_status_events', table => {
        table.increments('id').primary();
        table.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        table.integer('actor_id').unsigned().notNullable().references('id').inTable('users');
        table.string('previous_status', 20).notNullable();
        table.string('new_status', 20).notNullable();
        table.string('reason', 1000).nullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
        table.index(['user_id', 'id']);
      });
    }
  },
  {
    name: '006_student_enrolment',
    tables: ['student_enrolments'],
    async up(db) {
      await db.schema.createTable('student_enrolments', table => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users');
        table.integer('actor_id').unsigned().notNullable().references('id').inTable('users');
        table.string('username', 40).notNullable().unique();
        table.date('date_of_birth').notNullable();
        table.string('address', 300).notNullable();
        table.text('subject_ids').notNullable();
        table.timestamp('created_at').notNullable().defaultTo(db.fn.now());
      });
    }
  },
  {
    name: '007_tutor_profiles_and_subjects',
    tables: ['subjects', 'profile_subjects', 'profile_settings'],
    async up(db) {
      await db.schema.createTable('subjects', table => {
        table.increments('id').primary();
        table.string('name', 100).notNullable().unique();
      });
      await db.schema.createTable('profile_subjects', table => {
        table.integer('user_id').unsigned().notNullable().references('id').inTable('users');
        table.integer('subject_id').unsigned().notNullable().references('id').inTable('subjects');
        table.primary(['user_id', 'subject_id']);
        table.index(['subject_id', 'user_id']);
      });
      await db.schema.createTable('profile_settings', table => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users');
        table.string('timezone', 100).notNullable();
        table.text('qualifications').nullable();
        table.string('address', 300).nullable();
      });
      // Preserve legacy registration subjects rather than inventing a catalogue.
      const rows = await db('account_registration_details').select('user_id', 'subject').orderBy('user_id');
      for (const row of rows) {
        const name = row.subject.trim();
        if (!name) continue;
        let subject = await db('subjects').where({ name }).first('id');
        if (!subject) {
          const [id] = await db('subjects').insert({ name });
          subject = { id };
        }
        await db('profile_subjects').insert({ user_id: row.user_id, subject_id: subject.id });
      }
    }
  },
  {
    name: '008_profile_photos',
    tables: ['profile_photos'],
    async up(db) {
      await db.schema.createTable('profile_photos', table => {
        table.integer('user_id').unsigned().primary().references('id').inTable('users');
        table.specificType('image_data', 'MEDIUMBLOB').notNullable();
        table.string('mime_type', 40).notNullable();
        table.integer('byte_length').unsigned().notNullable();
        table.timestamp('updated_at').notNullable().defaultTo(db.fn.now());
      });
    }
  },
  {
    name: '009_admin_invitations',
    tables: ['admin_invitations'],
    async up(db) {
      await db.schema.createTable('admin_invitations', table => {
        table.increments('id').primary();
        table.string('email', 200).notNullable().unique();
        table.string('token_hash', 64).notNullable().unique();
        table.string('bootstrap_slot', 20).nullable().unique();
        table.timestamp('expires_at').notNullable();
        table.timestamp('used_at').nullable();
      });
    }
  },
  {
    name: '010_tutor_availability',
    tables: ['tutor_availability', 'tutor_availability_exceptions'],
    async up(db) {
      for (const name of ['tutor_availability','tutor_availability_exceptions']) {
        await db.schema.createTable(name, table => {
          table.increments('id').primary();
          table.integer('user_id').unsigned().notNullable().references('id').inTable('users');
          // UTC epoch milliseconds avoid driver/server timezone conversion.
          table.bigInteger('starts_ms').notNullable();
          table.bigInteger('ends_ms').notNullable();
          table.check('starts_ms < ends_ms');
          table.unique(['user_id','starts_ms','ends_ms']);
          table.index(['user_id','starts_ms']);
          table.index(['user_id','ends_ms']);
        });
      }
    }
  },
  {
    name: '011_username_reservations',
    tables: ['username_reservations'],
    async up(db) {
      const owners = new Map();
      for (const table of ['account_registration_details','student_enrolments']) {
        for (const row of await db(table).select('username','user_id')) {
          const username = row.username.toLowerCase();
          if (owners.has(username) && owners.get(username) !== row.user_id) throw Error('Conflicting existing usernames; manual reconciliation required');
          owners.set(username,row.user_id);
        }
      }
      await db.schema.createTable('username_reservations', table => {
        table.string('username',40).primary();
        table.integer('user_id').unsigned().notNullable().unique().references('id').inTable('users').onDelete('CASCADE');
      });
      for (const [username,user_id] of owners) await db('username_reservations').insert({username,user_id});
    }
  }  ,{
    name: '012_booking_sessions',
    tables: ['booking_requests','tutoring_sessions','session_events','session_change_requests','session_reminder_intents'],
    async up(db) {
      await db.schema.createTable('booking_requests', t=>{
        t.increments('id').primary();
        for(const k of ['student_id','preferred_tutor_id'])t.integer(k).unsigned().notNullable().references('id').inTable('users');
        t.integer('subject_id').unsigned().notNullable().references('id').inTable('subjects');
        t.bigInteger('starts_ms').notNullable();t.bigInteger('ends_ms').notNullable();
        t.string('goals',2000).notNullable();t.string('status',24).notNullable();
        t.bigInteger('created_ms').notNullable();t.check('starts_ms < ends_ms');
        t.index(['student_id','status']);
      });
      await db.schema.createTable('tutoring_sessions', t=>{
        t.increments('id').primary();t.integer('request_id').unsigned().notNullable().unique().references('id').inTable('booking_requests');
        for(const k of ['student_id','tutor_id'])t.integer(k).unsigned().notNullable().references('id').inTable('users');
        t.integer('subject_id').unsigned().notNullable().references('id').inTable('subjects');
        t.bigInteger('starts_ms').notNullable();t.bigInteger('ends_ms').notNullable();
        t.string('status',24).notNullable();t.integer('version').unsigned().notNullable().defaultTo(1);
        t.string('attendance',24).nullable();t.check('starts_ms < ends_ms');
        t.index(['tutor_id','status','starts_ms']);t.index(['student_id','status','starts_ms']);
      });
      await db.schema.createTable('session_events',t=>{
        t.increments('id').primary();t.integer('session_id').unsigned().notNullable().references('id').inTable('tutoring_sessions');
        t.integer('actor_id').unsigned().notNullable().references('id').inTable('users');
        t.string('action',32).notNullable();t.string('reason',1000).nullable();t.text('details').notNullable();t.bigInteger('created_ms').notNullable();
        t.index(['session_id','id']);
      });
      await db.schema.createTable('session_change_requests',t=>{
        t.increments('id').primary();t.integer('session_id').unsigned().notNullable().references('id').inTable('tutoring_sessions');
        t.integer('actor_id').unsigned().notNullable().references('id').inTable('users');
        t.string('kind',24).notNullable();t.string('status',24).notNullable();t.string('reason',1000).notNullable();
        t.bigInteger('starts_ms').nullable();t.bigInteger('ends_ms').nullable();t.integer('session_version').unsigned().notNullable();
        t.bigInteger('created_ms').notNullable();t.index(['session_id','status']);
      });
      await db.schema.createTable('session_reminder_intents',t=>{
        t.integer('session_id').unsigned().notNullable().references('id').inTable('tutoring_sessions');
        t.integer('version').unsigned().notNullable();t.bigInteger('due_ms').notNullable();t.string('status',24).notNullable();
        t.primary(['session_id','version']);t.index(['status','due_ms']);
      });
    }
  }
  ,{
    name:'013_resource_catalogue',
    tables:['learning_resources','resource_views','resource_events'],
    async up(db){
      await db.schema.createTable('learning_resources',t=>{
        t.increments('id').primary();
        t.integer('tutor_id').unsigned().notNullable().references('id').inTable('users');
        t.integer('subject_id').unsigned().notNullable().references('id').inTable('subjects');
        t.string('title',200).notNullable();t.text('description').notNullable();
        t.string('difficulty',24).notNullable();t.string('type',24).notNullable();
        t.string('status',24).notNullable();t.integer('version').unsigned().notNullable().defaultTo(1);
        t.bigInteger('created_ms').notNullable();t.bigInteger('updated_ms').notNullable();
        t.bigInteger('published_ms').nullable();
        t.index(['status','subject_id','id']);t.index(['tutor_id','status','id']);
      });
      await db.schema.createTable('resource_views',t=>{
        t.increments('id').primary();t.integer('resource_id').unsigned().notNullable().references('id').inTable('learning_resources');
        t.integer('viewer_id').unsigned().notNullable().references('id').inTable('users');
        t.bigInteger('viewed_ms').notNullable();t.index(['resource_id','viewed_ms']);
      });
      await db.schema.createTable('resource_events',t=>{
        t.increments('id').primary();t.integer('resource_id').unsigned().notNullable().references('id').inTable('learning_resources');
        t.integer('actor_id').unsigned().notNullable().references('id').inTable('users');
        t.string('action',24).notNullable();t.bigInteger('created_ms').notNullable();
        t.text('details').notNullable();t.index(['resource_id','id']);
      });
    }
  }
  ,{
    name:'014_private_resource_files',
    tables:['resource_files','resource_upload_intents'],
    async up(db){
      await db.schema.createTable('resource_files',t=>{
        t.integer('resource_id').unsigned().primary().references('id').inTable('learning_resources');
        t.string('mime_type',40).notNullable();t.integer('byte_length').unsigned().notNullable();
        t.string('sha256',64).notNullable();t.string('storage_kind',16).notNullable();
        t.specificType('file_data','MEDIUMBLOB').nullable();t.string('object_key',255).nullable().unique();
        t.bigInteger('created_ms').notNullable();
      });
      await db.schema.createTable('resource_upload_intents',t=>{
        t.string('id',36).primary();t.integer('resource_id').unsigned().notNullable().references('id').inTable('learning_resources');
        t.integer('owner_id').unsigned().notNullable().references('id').inTable('users');
        t.integer('resource_version').unsigned().notNullable();t.integer('byte_length').unsigned().notNullable();
        t.string('sha256',64).notNullable();t.string('staging_key',255).notNullable().unique();
        t.string('status',24).notNullable();t.bigInteger('expires_ms').notNullable();
        t.index(['resource_id','status']);t.index(['status','expires_ms']);
      });
    }
  }

];

export async function migrateMySQL(db) {
  // A tracked migration is only considered finished after its schema is present.
  if (!(await db.schema.hasTable('schema_migrations'))) {
    await db.schema.createTable('schema_migrations', (table) => {
      table.string('name', 255).primary();
      table.timestamp('applied_at').notNullable().defaultTo(db.fn.now());
    });
  }

  const applied = [];
  for (const migration of migrations) {
    const record = await db('schema_migrations').where({ name: migration.name }).first();
    const existing = [];
    for (const table of migration.tables) {
      if (await db.schema.hasTable(table)) existing.push(table);
    }
    if (record) {
      if (existing.length !== migration.tables.length) {
        throw new Error('Migration recorded but expected tables are missing: ' + migration.name);
      }
      // Migration 003 adds columns as well as tables. A recorded migration
      // with missing state columns is drift and must not be silently accepted.
      if (migration.name === '003_account_states_and_delivery_audit') {
        const hasApproval = await db.schema.hasColumn('users', 'approval_status');
        const hasVerified = await db.schema.hasColumn('users', 'email_verified_at');
        if (!hasApproval || !hasVerified) {
          throw new Error('Migration recorded but account state columns are missing: ' + migration.name);
        }
      }
      continue;
    }
    // A partially applied migration must be reviewed manually; never overwrite it.
    if (migration.name === '003_account_states_and_delivery_audit' && !record) {
      const hasApproval = await db.schema.hasColumn('users', 'approval_status');
      const hasVerified = await db.schema.hasColumn('users', 'email_verified_at');
      if (hasApproval || hasVerified) {
        throw new Error('Migration 003 has existing untracked account state columns');
      }
    }
    // Do not adopt or overwrite tables that the migration did not create.
    if (existing.length) {
      throw new Error('Migration ' + migration.name + ' has existing untracked tables: ' + existing.join(', '));
    }
    await migration.up(db);
    await db('schema_migrations').insert({ name: migration.name });
    applied.push(migration.name);
  }
  return applied;
}
