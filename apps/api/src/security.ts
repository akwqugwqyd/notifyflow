import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const randomToken = () => randomBytes(32).toString('hex');
export const hashToken = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export async function hashPassword(password: string) {
  const salt = randomToken();
  const hash = (await derive(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string) {
  if (!/^scrypt:[a-f0-9]{64}:[a-f0-9]{128}$/.test(encoded)) return false;
  const [, salt, expected] = encoded.split(':');
  const actual = (await derive(password, salt!, 64)) as Buffer;
  return timingSafeEqual(actual, Buffer.from(expected!, 'hex'));
}
