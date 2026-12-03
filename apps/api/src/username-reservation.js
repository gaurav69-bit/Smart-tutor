// Claim the normalized name inside the same transaction as account creation.
export async function reserveUsername(trx, userId, username) {
  try {
    await trx('username_reservations').insert({ username: username.toLowerCase(), user_id: userId });
  } catch (error) {
    if (!['ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY'].includes(error?.code) &&
        error?.errno !== 1062) throw error;
    throw Object.assign(new Error('Username already registered'), { code: 'DUPLICATE_USERNAME' });
  }
}

export async function migrateUsernameReservations(db) {
  const existingOwners = () => db('account_registration_details')
    .select(db.raw('LOWER(username) AS username'), 'user_id')
    .union(db('student_enrolments').select(db.raw('LOWER(username) AS username'), 'user_id'));
  const conflict = await db.from(existingOwners().as('existing_usernames')).select('username')
    .groupBy('username').havingRaw('COUNT(*) > ?', [1]).first();
  if (conflict) throw new Error('Resolve conflicting usernames before applying migration 011');

  await db.schema.createTable('username_reservations', table => {
    table.string('username', 40).primary();
    table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE');
  });
  await db('username_reservations').insert(existingOwners());
}
