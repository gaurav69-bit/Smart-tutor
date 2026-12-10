import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Invalid password length');
  }

  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);

  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

const storedHashPattern = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/;

export function isSupportedPasswordHash(storedHash) {
  return typeof storedHash === 'string' && storedHashPattern.test(storedHash);
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || !isSupportedPasswordHash(storedHash)) return false;
  const [, saltHex, hashHex] = storedHashPattern.exec(storedHash);

  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);

  return timingSafeEqual(expected, actual);
}
