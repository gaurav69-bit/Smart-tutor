import { isSelectableSubject } from './subject-catalogue.js';
import { effectiveAvailability } from './tutor-availability-service.js';
// ST-110: persistence service; protected operations require trusted session adapter.
const fail = (code, message) => Object.assign(new Error(message), { code });
const idOk = n => Number.isSafeInteger(n) && n > 0;
const allowedRoles = ['student', 'tutor'];
export async function validateSubjectIds(trx, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 50 ||
      !ids.every(idOk) || new Set(ids).size !== ids.length) return false;
  const rows = await trx('subjects').whereIn('id', ids).select('id', 'name');
  return rows.length === ids.length && rows.every(row => isSelectableSubject(row.name));
}
const base = trx => trx('users as u')
  .leftJoin('account_profiles as p', 'u.id', 'p.user_id')
  .leftJoin('account_registration_details as r', 'u.id', 'r.user_id')
  .leftJoin('profile_settings as s', 'u.id', 's.user_id')
  .leftJoin('profile_photos as ph', 'u.id', 'ph.user_id')
  .select('ph.user_id as photo_id', 'u.id', 'u.name', 'u.role', 'u.approval_status', 'u.email_verified_at',
    'p.bio', 'r.qualifications as legacy_qualifications', 'r.address as legacy_address',
    's.qualifications', 's.address', 's.timezone', 's.user_id as settings_id');
const status = row => row.approval_status === 'approved' ? 'active' : row.approval_status;
const qualifications = row => row.settings_id == null ? row.legacy_qualifications : row.qualifications;
async function subjectsFor(trx, ids) {
  const map = new Map(ids.map(id => [id, []]));
  if (!ids.length) return map;
  const rows = await trx('profile_subjects as ps').join('subjects as s', 'ps.subject_id', 's.id')
    .whereIn('ps.user_id', ids).select('ps.user_id', 's.id', 's.name').orderBy('s.id');
  for (const row of rows) map.get(row.user_id)?.push({ id: row.id, name: row.name });
  return map;
}
const publicTutor = (row, subjects, availability) => ({
  id: row.id, name: row.name, bio: row.bio ?? '', qualifications: qualifications(row) ?? '',
  subjects, status: 'active', rating: null, reviews: [], photo: row.photo_id != null, availability
});
export function createTutorProfileService(db, { authenticateUser } = {}) {
  // Proposed public directory horizon: next 30 days, at most 50 effective segments per tutor.
  const upcoming = async (trx, id, now) => (await effectiveAvailability(trx, id, { starts_ms: now, ends_ms: now + 30 * 86400000 })).slice(0, 50);
  async function own(trx, context) {
    if (typeof authenticateUser !== 'function') throw fail('SERVICE_UNAVAILABLE', 'Authentication unavailable');
    const identity = await authenticateUser(trx, context);
    if (!idOk(identity?.id)) throw fail('FORBIDDEN', 'Authentication required');
    const user = await trx('users').where({ id: identity.id }).forUpdate().first();
    if (!user || !allowedRoles.includes(user.role) || !user.email_verified_at ||
        user.approval_status !== 'approved') throw fail('FORBIDDEN', 'Profile access denied');
    return user;
  }
  async function getOwn(trx, id) {
    const row = await base(trx).where('u.id', id).first();
    const subjects = (await subjectsFor(trx, [id])).get(id).map(s => s.id);
    return { id: row.id, name: row.name, role: row.role, bio: row.bio ?? '',
      subjects, timezone: row.timezone ?? null, verified: Boolean(row.email_verified_at),
      status: status(row), photo: row.photo_id != null,
      ...(row.role === 'tutor' ? { qualifications: qualifications(row) ?? '' } :
        { address: (row.settings_id == null ? row.legacy_address : row.address) ?? '' }) };
  }
  return {
    async listSubjects() { return (await db('subjects').select('id', 'name').orderBy('id')).filter(row => isSelectableSubject(row.name)); },
    async listTutors(query = {}) {
      if (!query || typeof query !== 'object' || Array.isArray(query) ||
          Object.keys(query).some(k => !['q','subject','page','limit'].includes(k))) throw fail('VALIDATION_ERROR', 'Invalid query');
      const { q = '', subject, page, limit } = query;
      if (typeof q !== 'string' || q.length > 100 ||
          (subject !== undefined && !idOk(subject)) ||
          (page !== undefined && (!idOk(page) || page > 10000)) ||
          (limit !== undefined && (!idOk(limit) || limit > 100))) throw fail('VALIDATION_ERROR', 'Invalid query');
      // No pagination parameters: retain PR #31's array contract. Explicit
      // page/limit: deterministic bounded server pagination.
      const paged = page !== undefined || limit !== undefined;
      return db.transaction(async trx => {
        const qb = base(trx).where('u.role', 'tutor').where('u.approval_status', 'approved')
          .whereNotNull('u.email_verified_at');
        if (subject !== undefined) qb.whereExists(trx('profile_subjects as ps').select(trx.raw('1'))
          .whereRaw('ps.user_id = u.id').where('ps.subject_id', subject));
        const search = q.trim().toLowerCase();
        if (search) {
          // Escape wildcard characters; bind values, not SQL fragments.
          const pattern = '%' + search.replace(/[!%_]/g, c => '!' + c) + '%';
          qb.where(function () {
            this.whereRaw("LOWER(u.name) LIKE ? ESCAPE '!'", [pattern])
              .orWhereRaw("LOWER(COALESCE(p.bio, '')) LIKE ? ESCAPE '!'", [pattern])
              .orWhereExists(trx('profile_subjects as ps').join('subjects as sub', 'ps.subject_id', 'sub.id')
                .select(trx.raw('1')).whereRaw('ps.user_id = u.id')
                .whereRaw("LOWER(sub.name) LIKE ? ESCAPE '!'", [pattern]));
          });
        }
        qb.orderBy('u.id');
        if (paged) qb.limit(limit ?? 6).offset(((page ?? 1) - 1) * (limit ?? 6));
        const rows = await qb;
        const map = await subjectsFor(trx, rows.map(r => r.id));
        const now = Date.now();
        const result = [];
        for (const row of rows) result.push(publicTutor(row, map.get(row.id), await upcoming(trx, row.id, now)));
        return result;
      });
    },
    async getTutor(id) {
      if (!idOk(id)) throw fail('VALIDATION_ERROR', 'Invalid tutor');
      return db.transaction(async trx => {
        const row = await base(trx).where('u.id', id).where('u.role', 'tutor')
          .where('u.approval_status', 'approved').whereNotNull('u.email_verified_at').first();
        if (!row) throw fail('NOT_FOUND', 'Tutor not found');
        return publicTutor(row, (await subjectsFor(trx, [id])).get(id), await upcoming(trx, id, Date.now()));
      });
    },
    async getProfile(context) {
      return db.transaction(async trx => getOwn(trx, (await own(trx, context)).id));
    },
    async updateProfile(context, input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('VALIDATION_ERROR', 'Invalid profile');
      return db.transaction(async trx => {
        const user = await own(trx, context);
        const roleField = user.role === 'tutor' ? 'qualifications' : 'address';
        if (Object.keys(input).some(k => !['name','bio','timezone','subjects',roleField].includes(k)))
          throw fail('VALIDATION_ERROR', 'Invalid profile fields');
        const { name, bio, timezone, subjects } = input;
        const validText = (v, max) => typeof v === 'string' && v.length <= max;
        if (!validText(name, 100) || !name.trim() || !validText(bio, 5000) ||
            !validText(timezone, 100) || !timezone.trim() ||
            !validText(input[roleField], roleField === 'address' ? 300 : 5000) ||
            !await validateSubjectIds(trx, subjects)) throw fail('VALIDATION_ERROR', 'Invalid profile');
        try { new Intl.DateTimeFormat('en', { timeZone: timezone }); }
        catch { throw fail('VALIDATION_ERROR', 'Invalid timezone'); }
        await trx('users').where({ id: user.id }).update({ name: name.trim() });
        await trx('account_profiles').insert({ user_id: user.id, bio, updated_at: new Date() })
          .onConflict('user_id').merge(['bio','updated_at']);
        await trx('profile_settings').insert({ user_id: user.id, timezone,
          qualifications: user.role === 'tutor' ? input.qualifications : null,
          address: user.role === 'student' ? input.address : null })
          .onConflict('user_id').merge(['timezone','qualifications','address']);
        await trx('profile_subjects').where({ user_id: user.id }).del();
        await trx('profile_subjects').insert(subjects.map(subject_id => ({ user_id: user.id, subject_id })));
        return { message: 'Profile updated.' };
      });
    }
  };
}
