// Persist only the role-specific profile selected by the server validator.
export async function saveRegistrationDetails(trx, userId, role, profile) {
  if (profile.terms !== true || !profile.username || !profile.subject) {
    throw new TypeError('Validated profile and terms acceptance required');
  }
  await trx('username_reservations').insert({username:profile.username.toLowerCase(),user_id:userId});
  await trx('account_registration_details').insert({
    user_id: userId,
    username: profile.username.toLowerCase(),
    subject: profile.subject,
    date_of_birth: role === 'student' ? profile.dob : null,
    address: role === 'student' ? profile.address : null,
    qualifications: role === 'tutor' ? profile.qualifications : null,
    terms_version: 'smarttutor-terms-v1',
    terms_accepted_at: new Date()
  });
  // Admin invitation registration must not create a teaching subject.
  // Keep the legacy free-text registration contract until catalogue policy is agreed.
  if (['student','tutor'].includes(role)) {
    const name = profile.subject.trim();
    await trx('subjects').insert({ name }).onConflict('name').ignore();
    const subject = await trx('subjects').where({ name }).forUpdate().first('id');
    await trx('profile_subjects').insert({ user_id: userId, subject_id: subject.id });
  }
}
