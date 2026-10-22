// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createWebApp, readWebConfig } from '../server/app.js';

const access = {
  username: 'staging-reviewer',
  password: 'mock-staging-password-not-a-real-secret',
};
let directory: string;
let upstream: Server | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'notifyflow-web-'));
  writeFileSync(
    join(directory, 'index.html'),
    '<html>NotifyFlow test shell</html>',
  );
  mkdirSync(join(directory, 'assets'));
  writeFileSync(
    join(directory, 'assets', 'app.js'),
    'console.log("synthetic");',
  );
});
afterEach(async () => {
  if (upstream) {
    upstream.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      upstream!.close((error) => (error ? reject(error) : resolve())),
    );
    upstream = undefined;
  }
  // Only the absolute mkdtemp directory owned by this test is removed.
  rmSync(directory, { recursive: true, force: true });
});
const app = (url = 'http://127.0.0.1:1') =>
  createWebApp(
    { ...readWebConfig({ API_UPSTREAM_URL: url }), ...access },
    directory,
  );

it('requires staging credentials for the shell, assets, and admin API but exposes only a small health response', async () => {
  const gateway = app();
  for (const path of [
    '/',
    '/notifications/id',
    '/assets/app.js',
    '/api/admin/session',
  ])
    await request(gateway)
      .get(path)
      .expect('WWW-Authenticate', /NotifyFlow staging/)
      .expect(401);
  await request(gateway)
    .get('/health')
    .expect(200, { status: 'ok', service: 'notifyflow-web' });
  await request(gateway)
    .get('/')
    .auth(access.username, 'incorrect')
    .expect(401);
  await request(gateway)
    .get('/notifications/id')
    .auth(access.username, access.password)
    .expect(200)
    .expect(/NotifyFlow test shell/);
  await request(gateway)
    .get('/assets/missing.js')
    .auth(access.username, access.password)
    .expect(404);
  await request(gateway)
    .get('/.env')
    .auth(access.username, access.password)
    .expect(404);
});

it('proxies exact API paths, methods, body, origin, CSRF, cookies and idempotency without leaking staging credentials', async () => {
  upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Set-Cookie', [
      'notifyflow_session=synthetic; HttpOnly; Secure; SameSite=Strict; Path=/api',
      'other=synthetic; Path=/api',
    ]);
    res.statusCode = 202;
    res.end(
      JSON.stringify({
        path: req.url,
        method: req.method,
        headers: req.headers,
        body,
      }),
    );
  });
  await new Promise<void>((resolve) =>
    upstream!.listen(0, '127.0.0.1', resolve),
  );
  const address = upstream.address();
  if (!address || typeof address === 'string')
    throw new Error('Test server address missing');
  const response = await request(app(`http://127.0.0.1:${address.port}`))
    .post('/api/admin/login?synthetic=1')
    .auth(access.username, access.password)
    .set('Origin', 'https://staging.example.invalid')
    .set('X-CSRF-Token', 'synthetic-csrf')
    .set('Idempotency-Key', 'synthetic-key')
    .set('Cookie', 'notifyflow_session=synthetic')
    .set('X-Forwarded-For', 'untrusted-client-input')
    .send({ password: 'mock-only' })
    .expect(202);
  expect(response.body).toMatchObject({
    path: '/api/admin/login?synthetic=1',
    method: 'POST',
    body: '{"password":"mock-only"}',
    headers: {
      origin: 'https://staging.example.invalid',
      'x-csrf-token': 'synthetic-csrf',
      'idempotency-key': 'synthetic-key',
      cookie: 'notifyflow_session=synthetic',
    },
  });
  expect(response.body.headers.authorization).toBeUndefined();
  expect(response.body.headers['x-forwarded-for']).toBeUndefined();
  expect(response.headers['set-cookie']).toHaveLength(2);
  expect(response.headers['set-cookie']?.[0]).toContain(
    'Secure; SameSite=Strict; Path=/api',
  );
});

it('forwards Bearer authentication on versioned API endpoints and never downgrades it to cookie authentication', async () => {
  upstream = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ authorization: req.headers.authorization }));
  });
  await new Promise<void>((resolve) =>
    upstream!.listen(0, '127.0.0.1', resolve),
  );
  const address = upstream.address();
  if (!address || typeof address === 'string')
    throw new Error('Test address missing');
  const gateway = app(`http://127.0.0.1:${address.port}`);
  const key = 'Bearer nf_' + 'a'.repeat(64);
  await request(gateway)
    .get('/api/v1/notifications')
    .set('Authorization', key)
    .set('Connection', 'authorization')
    .expect(200, { authorization: key });
  await request(gateway)
    .get('/api/v1/stats')
    .set('Authorization', key)
    .expect(200, { authorization: key });
  await request(gateway)
    .get('/api/admin/session')
    .set('Authorization', key)
    .expect(401);
  await request(gateway).get('/').set('Authorization', key).expect(401);
});

it('returns a safe gateway error when the private API is unavailable', async () => {
  const response = await request(app())
    .get('/api/admin/session')
    .auth(access.username, access.password)
    .expect(502);
  expect(response.body).toEqual({
    error: { message: 'API temporarily unavailable' },
  });
});

it('fails closed for production without staging access and rejects credential-bearing upstream URLs', () => {
  expect(() =>
    readWebConfig({
      NODE_ENV: 'production',
      API_UPSTREAM_URL: 'http://api.railway.internal:8080',
    }),
  ).toThrow('STAGING_ACCESS');
  expect(() =>
    readWebConfig({
      NODE_ENV: 'production',
      STAGING_ACCESS_USERNAME: access.username,
      STAGING_ACCESS_PASSWORD: access.password,
    }),
  ).toThrow('API_UPSTREAM_URL');
  expect(() =>
    readWebConfig({ API_UPSTREAM_URL: 'http://user:password@api.invalid' }),
  ).toThrow('API_UPSTREAM_URL');
  expect(() =>
    readWebConfig({ API_UPSTREAM_URL: 'http://api.invalid/path' }),
  ).toThrow('API_UPSTREAM_URL');
  expect(
    readWebConfig({
      NODE_ENV: 'production',
      STAGING_ACCESS_USERNAME: access.username,
      STAGING_ACCESS_PASSWORD: access.password,
      API_UPSTREAM_URL: 'http://api.railway.internal:8080',
      PORT: '8080',
    }),
  ).toMatchObject({ host: '::', port: 8080 });
  expect(() => readWebConfig({ PORT: '0' })).toThrow('PORT');
});
