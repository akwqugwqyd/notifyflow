import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/security.js';
import { readAdminConfig } from '../src/config.js';

describe('administrative credentials and configuration', () => {
  it('uses salted scrypt hashes and rejects invalid passwords', async () => {
    const password = 'test-password-123456';
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    expect(await verifyPassword(password, first)).toBe(true);
    expect(await verifyPassword('incorrect', first)).toBe(false);
    expect(await verifyPassword(password, 'invalid')).toBe(false);
  });
  it('requires a hash and restricts plain HTTP to loopback development', async () => {
    const hash = await hashPassword('test-password-123456');
    expect(() => readAdminConfig({})).toThrow('admin:setup');
    expect(readAdminConfig({ ADMIN_PASSWORD_HASH: hash }).secure).toBe(false);
    expect(() =>
      readAdminConfig({
        ADMIN_PASSWORD_HASH: hash,
        APP_ORIGIN: 'http://example.com',
      }),
    ).toThrow();
    expect(() =>
      readAdminConfig({ ADMIN_PASSWORD_HASH: hash, NODE_ENV: 'production' }),
    ).toThrow('HTTPS');
    expect(
      readAdminConfig({
        ADMIN_PASSWORD_HASH: hash,
        APP_ORIGIN: 'https://example.com',
        NODE_ENV: 'production',
      }).secure,
    ).toBe(true);
  });
});
