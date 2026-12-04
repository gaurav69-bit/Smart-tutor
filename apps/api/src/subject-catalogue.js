// ST-110: deterministic catalogue keys for the existing free-text signup contract.
// Preserve established genuine names; never infer a subject from a placeholder.
const placeholderKeys = new Set(['all', 'all subjects', 'any', 'any subject', 'any subjects']);
const mathKeys = new Set(['math', 'maths', 'mathematics']);
export function subjectKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return mathKeys.has(key) ? 'mathematics' : key;
}
export function isSelectableSubject(value) {
  const key = subjectKey(value);
  return !!key && !placeholderKeys.has(key);
}
export function canonicalSubjectName(value) {
  const key = subjectKey(value);
  if (!isSelectableSubject(value) || key.length > 100) return null;
  // New names are deterministic across case variants; existing genuine names
  // are reused by key rather than overwritten. Keep the approved Math spelling.
  return key === 'mathematics' ? 'Mathematics' :
    key.replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase());
}
export async function resolveRegistrationSubject(trx, input) {
  const name = canonicalSubjectName(input);
  if (!name) throw Object.assign(new Error('Choose a genuine subject'), { code: 'INVALID_SUBJECT' });
  const key = subjectKey(name);
  const existing = (await trx('subjects').select('id', 'name').orderBy('id'))
    .filter(row => subjectKey(row.name) === key);
  // For mathematics prefer the exact canonical row; do not create new links to aliases.
  if (key === 'mathematics') {
    await trx('subjects').insert({ name }).onConflict('name').ignore();
    const row = await trx('subjects').where({ name }).forUpdate().first('id', 'name');
    if (!row || subjectKey(row.name) !== key) throw new Error('Subject catalogue conflict');
    return row;
  }
  if (existing.length > 1) throw Object.assign(new Error('Subject catalogue needs reconciliation'), { code: 'INVALID_SUBJECT' });
  if (existing.length === 1) {
    const row = await trx('subjects').where({ id: existing[0].id }).forUpdate().first('id', 'name');
    if (!row || subjectKey(row.name) !== key) throw Object.assign(new Error('Subject catalogue changed'), { code: 'INVALID_SUBJECT' });
    return row;
  }
  await trx('subjects').insert({ name }).onConflict('name').ignore();
  const row = await trx('subjects').where({ name }).forUpdate().first('id', 'name');
  if (!row || subjectKey(row.name) !== key) throw new Error('Subject catalogue conflict');
  return row;
}

// Explicit operator transaction, not a startup migration. Run only with writes
// paused on the approved instance. Owners must first correct placeholder links
// via the normal profile path (or an authorized enrolment correction).
// Keep historical registration descriptions; reconcile live relations and
// enrolment references without deleting user/account records.
export async function reconcileSubjectCatalogue(db) {
  return db.transaction(async trx => {
    const rows = await trx('subjects').select('id', 'name').orderBy('id').forUpdate();
    const maths = rows.filter(r => subjectKey(r.name) === 'mathematics');
    const placeholders = rows.filter(r => !isSelectableSubject(r.name));
    const enrolments = await trx('student_enrolments').select('user_id','subject_ids').forUpdate();
    const parsed = enrolments.map(row => {
      const ids = JSON.parse(row.subject_ids);
      if (!Array.isArray(ids) || !ids.every(id => Number.isSafeInteger(id) && id > 0))
        throw new Error('Invalid enrolment subject references; manual reconciliation required');
      return { user_id: row.user_id, ids };
    });
    const placeholderIds = new Set(placeholders.map(r => r.id));
    const links = placeholders.length ? await trx('profile_subjects').whereIn('subject_id', [...placeholderIds]).select('user_id','subject_id').forUpdate() : [];
    const pending = parsed.filter(row => row.ids.some(id => placeholderIds.has(id)));
    if (links.length || pending.length) {
      // Report only scoped IDs to the authorized operator. No mutation at all.
      return { applied: false, unresolvedProfileLinks: links, unresolvedEnrolmentIds: pending.map(r => r.user_id) };
    }
    let canonical = maths.find(r => r.name === 'Mathematics');
    if (!canonical && maths.length) {
      canonical = maths[0];
      await trx('subjects').where({ id: canonical.id }).update({ name: 'Mathematics' });
    }
    const aliases = maths.filter(r => r.id !== canonical?.id);
    const aliasIds = new Set(aliases.map(r => r.id));
    for (const alias of aliases) {
      const affected = await trx('profile_subjects').where({ subject_id: alias.id }).select('user_id').forUpdate();
      for (const row of affected) {
        const existing = await trx('profile_subjects').where({ user_id: row.user_id, subject_id: canonical.id }).first();
        if (!existing) await trx('profile_subjects').insert({ user_id: row.user_id, subject_id: canonical.id });
      }
      await trx('profile_subjects').where({ subject_id: alias.id }).del();
    }
    for (const row of parsed) {
      if (row.ids.some(id => aliasIds.has(id))) {
        const ids = [...new Set(row.ids.map(id => aliasIds.has(id) ? canonical.id : id))];
        await trx('student_enrolments').where({ user_id: row.user_id }).update({ subject_ids: JSON.stringify(ids) });
      }
    }
    for (const row of [...aliases, ...placeholders]) await trx('subjects').where({ id: row.id }).del();
    return { applied: true, canonicalMathematicsId: canonical?.id ?? null,
      removedIds: [...aliases, ...placeholders].map(r => r.id),
      subjects: await trx('subjects').select('id','name').orderBy('id') };
  });
}
