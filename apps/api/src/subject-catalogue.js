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
