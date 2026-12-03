// ST-111: only decoded, rewritten still images are stored. No original bytes or filenames.
import sharp from 'sharp';
const fail = (code, message) => Object.assign(new Error(message), { code });
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const formats = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
const validId = id => Number.isSafeInteger(id) && id > 0;
function rejectAnimatedContainers(bytes, format) {
  // APNG and animated WebP must be rejected even when the decoder only reads frame one.
  if (format === 'png') {
    if (bytes.length < 8 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Invalid PNG');
    let offset = 8, ended = false;
    while (offset + 12 <= bytes.length) {
      const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
      if (size > bytes.length - offset - 12) throw new Error('Invalid PNG chunk');
      if (['acTL','fcTL','fdAT'].includes(type)) throw new Error('Animated PNG');
      offset += size + 12;
      if (type === 'IEND') { ended = true; break; }
    }
    if (!ended || offset !== bytes.length) throw new Error('Invalid PNG ending');
  } else if (format === 'webp') {
    if (bytes.length < 12 || bytes.toString('ascii',0,4) !== 'RIFF' ||
        bytes.toString('ascii',8,12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error('Invalid WebP');
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const type = bytes.toString('ascii', offset, offset+4), size = bytes.readUInt32LE(offset+4);
      if (size > bytes.length - offset - 8) throw new Error('Invalid WebP chunk');
      if (type === 'ANIM' || type === 'ANMF' || (type === 'VP8X' && size && (bytes[offset+8] & 2))) throw new Error('Animated WebP');
      offset += 8 + size + (size % 2);
    }
    if (offset !== bytes.length) throw new Error('Invalid WebP ending');
  } else if (format === 'jpeg') {
    if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 ||
        bytes[bytes.length-2] !== 255 || bytes[bytes.length-1] !== 217) throw new Error('Invalid JPEG');
  }
}
export async function sanitizeProfilePhoto(bytes, mime) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES)
    throw fail('INVALID_IMAGE', 'Photo must be between 1 byte and 3 MiB');
  if (!Object.hasOwn(formats, mime)) throw fail('INVALID_IMAGE', 'Unsupported image type');
  try {
    const format = formats[mime];
    rejectAnimatedContainers(bytes, format);
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PIXELS, animated: false });
    const meta = await image.metadata();
    if (meta.format !== format || !meta.width || !meta.height ||
        meta.width * meta.height > MAX_PIXELS || (meta.pages ?? 1) !== 1)
      throw new Error('Invalid image');
    // Sharp strips metadata by default; auto-orient before removing EXIF.
    // Always output a bounded still WebP, never copy original compressed data.
    const data = await image.autoOrient().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer();
    if (!data.length || data.length > MAX_BYTES) throw new Error('Output too large');
    return { data, mime: 'image/webp' };
  } catch {
    throw fail('INVALID_IMAGE', 'Invalid or unsupported still image');
  }
}
export function createProfilePhotoService(db, { authenticateUser } = {}) {
  async function own(trx, context) {
    if (typeof authenticateUser !== 'function') throw fail('SERVICE_UNAVAILABLE', 'Authentication unavailable');
    const identity = await authenticateUser(trx, context);
    if (!validId(identity?.id)) throw fail('FORBIDDEN', 'Authentication required');
    const account = await trx('users').where({ id: identity.id }).forUpdate().first();
    if (!account || !['student','tutor'].includes(account.role) ||
        account.approval_status !== 'approved' || !account.email_verified_at)
      throw fail('FORBIDDEN', 'Photo access denied');
    return account.id;
  }
  async function read(trx, id) {
    const row = await trx('profile_photos').where({ user_id: id }).first();
    if (!row) throw fail('NOT_FOUND', 'Photo not found');
    if (!Buffer.isBuffer(row.image_data) || row.mime_type !== 'image/webp' ||
        row.byte_length !== row.image_data.length || row.byte_length > MAX_BYTES)
      throw fail('SERVICE_UNAVAILABLE', 'Photo unavailable');
    return { data: row.image_data, mime: row.mime_type };
  }
  return {
    async upload(context, bytes, mime) {
      // Check permission before expensive decoding; recheck inside write transaction.
      await db.transaction(trx => own(trx, context));
      const image = await sanitizeProfilePhoto(bytes, mime);
      return db.transaction(async trx => {
        const id = await own(trx, context);
        await trx('profile_photos').insert({ user_id: id, image_data: image.data,
          mime_type: image.mime, byte_length: image.data.length, updated_at: new Date() })
          .onConflict('user_id').merge(['image_data','mime_type','byte_length','updated_at']);
        return { message: 'Photo updated.' };
      });
    },
    async getOwn(context) {
      return db.transaction(async trx => read(trx, await own(trx, context)));
    },
    async getPublic(id) {
      if (!validId(id)) throw fail('NOT_FOUND', 'Photo not found');
      return db.transaction(async trx => {
        const account = await trx('users').where({ id, role: 'tutor', approval_status: 'approved' })
          .whereNotNull('email_verified_at').forUpdate().first('id');
        if (!account) throw fail('NOT_FOUND', 'Photo not found');
        return read(trx, id);
      });
    }
  };
}
