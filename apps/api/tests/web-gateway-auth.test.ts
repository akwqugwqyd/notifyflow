import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createWebApp, readWebConfig } from '../../web/server/app.js';
import { createApp } from '../src/app.js';
import { readAdminConfig } from '../src/config.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword, hashToken } from '../src/security.js';

const origin = 'https://staging.example.invalid';
const password = 'synthetic-administrator-password';
const apiKey = 'nf_' + 'a'.repeat(64);
type Session = {
  tokenHash: string;
  csrfToken: string;
  expiresAt: Date;
  credentialVersion: string;
};
let passwordHash: string;
let directory: string;
let api: Server;
let gateway: ReturnType<typeof createWebApp>;
let sessions: Map<string, Session>;

beforeAll(async () => {
  passwordHash = await hashPassword(password);
});
beforeEach(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  sessions = new Map();
  // Only persistence is replaced. Requests exercise the production web proxy,
  // real API routes, salted scrypt validation, sessions, origin/CSRF and limiter.
  const database = {
    adminSession: {
      create: async ({ data }: { data: Session }) => {
        sessions.set(data.tokenHash, data);
        return data;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        sessions.get(where.tokenHash) ?? null,
      deleteMany: async ({
        where,
      }: {
        where: { tokenHash?: string; expiresAt?: { lte: Date } };
      }) => {
        for (const [hash, session] of sessions)
          if (
            where.tokenHash === hash ||
            (where.expiresAt && session.expiresAt <= where.expiresAt.lte)
          )
            sessions.delete(hash);
      },
    },
    apiKey: {
      findUnique: async ({ where }: { where: { keyHash: string } }) =>
        where.keyHash === hashToken(apiKey)
          ? { organizationId: 'synthetic-org', revokedAt: null }
          : null,
    },
    organization: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const app = createApp({
    getClient: () => database,
    getAdminConfig: () =>
      readAdminConfig({
        NODE_ENV: 'production',
        APP_ORIGIN: origin,
        ADMIN_PASSWORD_HASH: passwordHash,
      }),
  });
  api = await new Promise<Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  const address = api.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing API address');
  directory = mkdtempSync(join(tmpdir(), 'notifyflow-login-'));
  writeFileSync(
    join(directory, 'index.html'),
    '<html>NotifyFlow login shell</html>',
  );
  gateway = createWebApp(
    readWebConfig({
      NODE_ENV: 'production',
      API_UPSTREAM_URL: `http://127.0.0.1:${address.port}`,
    }),
    directory,
  );
});
afterEach(async () => {
  api.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    api.close((error) => (error ? reject(error) : resolve())),
  );
  // This absolute directory was created exclusively for this test by mkdtemp.
  rmSync(directory, { recursive: true, force: true });
});

it('serves the SPA while retaining unauthenticated API errors without any browser challenge', async () => {
  const page = await request(gateway).get('/').expect(200);
  expect(page.headers['www-authenticate']).toBeUndefined();
  for (const path of [
    '/api/admin/session',
    '/api/admin/organizations',
    '/api/v1/notifications',
  ]) {
    const response = await request(gateway).get(path).expect(401);
    expect(response.body).toEqual({ error: { message: 'Sign in required' } });
    expect(response.headers['www-authenticate']).toBeUndefined();
  }
  const invalid = await request(gateway)
    .post('/api/admin/login')
    .set('Origin', origin)
    .send({ password: 'wrong-password' })
    .expect(401);
  expect(invalid.body).toEqual({ error: { message: 'Invalid password' } });
  expect(invalid.headers['www-authenticate']).toBeUndefined();
  expect(invalid.headers['set-cookie']).toBeUndefined();
  expect(sessions.size).toBe(0);
});

it('accepts the administrator password once, preserves secure cookies/CSRF, and invalidates logout', async () => {
  const login = await request(gateway)
    .post('/api/admin/login')
    .set('Origin', origin)
    .send({ password })
    .expect(200);
  expect(login.headers['www-authenticate']).toBeUndefined();
  const setCookie = (login.headers['set-cookie'] as unknown as string[])[0]!;
  for (const attribute of [
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    'Path=/api',
  ])
    expect(setCookie).toContain(attribute);
  const cookie = setCookie.split(';')[0]!;
  const csrf = login.body.data.csrfToken as string;
  const session = await request(gateway)
    .get('/api/admin/session')
    .set('Cookie', cookie)
    .expect(200);
  expect(session.body).toEqual({
    data: { authenticated: true, csrfToken: csrf },
  });
  await request(gateway)
    .get('/api/admin/organizations')
    .set('Cookie', cookie)
    .expect(200, { data: [] });
  await request(gateway)
    .post('/api/admin/logout')
    .set('Cookie', cookie)
    .set('Origin', origin)
    .expect(403);
  await request(gateway)
    .post('/api/admin/logout')
    .set('Cookie', cookie)
    .set('Origin', 'https://untrusted.example.invalid')
    .set('X-CSRF-Token', csrf)
    .expect(403);
  await request(gateway)
    .post('/api/admin/logout')
    .set('Cookie', cookie)
    .set('Origin', origin)
    .set('X-CSRF-Token', csrf)
    .expect(204);
  await request(gateway)
    .get('/api/admin/session')
    .set('Cookie', cookie)
    .expect(401);
});

it('retains login origin checks and rate limiting without an authentication popup', async () => {
  await request(gateway)
    .post('/api/admin/login')
    .set('Origin', 'https://untrusted.example.invalid')
    .send({ password })
    .expect(403);
  for (let i = 0; i < 5; i++) {
    const response = await request(gateway)
      .post('/api/admin/login')
      .set('Origin', origin)
      .send({ password: 'wrong-password' })
      .expect(401);
    expect(response.headers['www-authenticate']).toBeUndefined();
  }
  const limited = await request(gateway)
    .post('/api/admin/login')
    .set('Origin', origin)
    .send({ password })
    .expect(429);
  expect(limited.headers['www-authenticate']).toBeUndefined();
  expect(sessions.size).toBe(0);
});

it('rejects forged session cookies and prevents organization API keys from becoming administrators', async () => {
  await request(gateway)
    .get('/api/admin/session')
    .set('Cookie', 'notifyflow_session=' + 'b'.repeat(64))
    .expect(401);
  const response = await request(gateway)
    .get('/api/admin/session')
    .set('Authorization', 'Bearer ' + apiKey)
    .expect(403);
  expect(response.body).toEqual({
    error: { message: 'Administrator access required' },
  });
  expect(response.headers['www-authenticate']).toBeUndefined();
});

it('isolates login rate limiting per client IP behind a trusted edge proxy', async () => {
  const address = api.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing API address');
  const edgeGateway = createWebApp(
    readWebConfig({
      NODE_ENV: 'production',
      API_UPSTREAM_URL: `http://127.0.0.1:${address.port}`,
      TRUST_PROXY: '1',
    }),
    directory,
  );
  for (let i = 0; i < 5; i++) {
    await request(edgeGateway)
      .post('/api/admin/login')
      .set('Origin', origin)
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ password: 'wrong-password' })
      .expect(401);
  }
  await request(edgeGateway)
    .post('/api/admin/login')
    .set('Origin', origin)
    .set('X-Forwarded-For', '203.0.113.10')
    .send({ password })
    .expect(429);
  await request(edgeGateway)
    .post('/api/admin/login')
    .set('Origin', origin)
    .set('X-Forwarded-For', '203.0.113.11')
    .send({ password })
    .expect(200);
});
