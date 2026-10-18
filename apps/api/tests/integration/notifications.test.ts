import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/database.js';
import { hashPassword, hashToken } from '../../src/security.js';
import type { AdminConfig } from '../../src/config.js';
import type { DeliveryResult } from '../../src/services/email-provider.js';

const url = readTestDatabaseUrl();
const database = createDatabase(url);
const origin = 'http://127.0.0.1:5173';
const password = 'integration-only-strong-password';
let config: AdminConfig;
const send = vi.fn<() => Promise<DeliveryResult>>();
const app = createApp({
  getClient: () => database,
  getAdminConfig: () => config,
  provider: { send },
});
let cookie: string;
let csrfToken: string;
let org: string;
let otherOrg: string;
const orgIds: string[] = [];
const sessionHashes: string[] = [];
const payload = {
  recipient: 'integration@example.com',
  subject: 'Integration test',
  message: 'Persist me',
  channel: 'EMAIL',
};
const endpoint = '/api/v1/notifications';
function admin(
  method: 'get' | 'post' | 'delete',
  path: string,
  organizationId = org,
) {
  return request(app)
    [method](path)
    .set('Cookie', cookie)
    .set('Origin', origin)
    .set('X-CSRF-Token', csrfToken)
    .set('X-Organization-Id', organizationId);
}
async function newKey(organizationId = org) {
  const response = await admin(
    'post',
    '/api/admin/organizations/' + organizationId + '/api-keys',
  )
    .send({ name: 'Integration' })
    .expect(201);
  return response.body.data as { id: string; rawKey: string };
}
beforeAll(async () => {
  config = {
    origin,
    passwordHash: await hashPassword(password),
    secure: false,
  };
  await database.$queryRaw`SELECT 1`;
});
beforeEach(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  send.mockReset().mockResolvedValue({
    ok: true,
    providerMessageId: randomUUID(),
    httpStatus: 200,
  });
  const login = await request(app)
    .post('/api/admin/login')
    .set('Origin', origin)
    .send({ password })
    .expect(200);
  cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(
    ';',
  )[0]!;
  sessionHashes.push(hashToken(cookie.split('=')[1]!));
  csrfToken = login.body.data.csrfToken;
  for (let i = 0; i < 2; i++) {
    const result = await admin('post', '/api/admin/organizations', randomUUID())
      .send({ name: 'Test ' + randomUUID() })
      .expect(201);
    orgIds.push(result.body.data.id);
  }
  org = orgIds.at(-2)!;
  otherOrg = orgIds.at(-1)!;
});
afterEach(async () => {
  // Only rows owned by this suite; never reset or truncate a database.
  await database.notification.deleteMany({
    where: { organizationId: { in: orgIds } },
  });
  await database.emailTemplate.deleteMany({
    where: { organizationId: { in: orgIds } },
  });
  await database.organization.deleteMany({ where: { id: { in: orgIds } } });
  await database.adminSession.deleteMany({
    where: { tokenHash: { in: sessionHashes } },
  });
  orgIds.length = 0;
  sessionHashes.length = 0;
});
afterAll(async () => {
  await database.$disconnect();
});

describe('authenticated MVP against isolated PostgreSQL', () => {
  it('sends through an external organization API key and never logs the credential', async () => {
    const key = await newKey();
    const result = await request(app)
      .post(endpoint)
      .set('Authorization', 'Bearer ' + key.rawKey)
      .set('Idempotency-Key', 'external-send')
      .send(payload)
      .expect(201);
    expect(result.body.data).toMatchObject({
      organizationId: org,
      status: 'SENT',
    });
    expect(result.body.data.attempts).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(
      key.rawKey,
    );
  });

  it('invalidates sessions after changing the configured admin credential', async () => {
    const original = config;
    config = {
      ...config,
      passwordHash: await hashPassword('another-test-password'),
    };
    try {
      await admin('get', '/api/admin/session').expect(401);
    } finally {
      config = original;
    }
  });
  it('creates, lists and retrieves organizations through the admin API', async () => {
    const list = await admin('get', '/api/admin/organizations').expect(200);
    expect(list.body.data.some((item: { id: string }) => item.id === org)).toBe(
      true,
    );
    const details = await admin(
      'get',
      '/api/admin/organizations/' + org,
    ).expect(200);
    expect(details.body.data.id).toBe(org);
    await admin('post', '/api/admin/organizations')
      .send({ name: ' ' })
      .expect(400);
  });
  it('requires authentication and protects administrator functionality from API keys', async () => {
    await request(app).get(endpoint).expect(401);
    const key = await newKey();
    await request(app)
      .get('/api/admin/organizations')
      .set('Authorization', 'Bearer ' + key.rawKey)
      .expect(403);
    await request(app)
      .post('/api/v1/templates')
      .set('Authorization', 'Bearer ' + key.rawKey)
      .send({})
      .expect(403);
  });
  it('hashes keys, exposes raw keys once, authenticates and revokes them', async () => {
    const key = await newKey();
    const stored = await database.apiKey.findUniqueOrThrow({
      where: { id: key.id },
    });
    expect(stored.keyHash).toBe(hashToken(key.rawKey));
    expect(JSON.stringify(stored)).not.toContain(key.rawKey);
    const list = await admin(
      'get',
      '/api/admin/organizations/' + org + '/api-keys',
    ).expect(200);
    expect(list.body.data[0].rawKey).toBeUndefined();
    expect(list.body.data[0].keyHash).toBeUndefined();
    await request(app)
      .get(endpoint)
      .set('Authorization', 'Bearer ' + key.rawKey)
      .expect(200);
    await admin(
      'delete',
      '/api/admin/organizations/' + org + '/api-keys/' + key.id,
    ).expect(204);
    await request(app)
      .get(endpoint)
      .set('Authorization', 'Bearer ' + key.rawKey)
      .expect(401);
  });
  it('enforces HTTP-only cookies, CSRF, origin, expiry and logout', async () => {
    const login = await request(app)
      .post('/api/admin/login')
      .set('Origin', origin)
      .send({ password })
      .expect(200);
    const setCookie = (login.headers['set-cookie'] as unknown as string[])[0]!;
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    sessionHashes.push(hashToken(setCookie.split(';')[0]!.split('=')[1]!));
    await request(app)
      .post('/api/admin/login')
      .set('Origin', 'http://evil.example')
      .send({ password })
      .expect(403);
    await request(app)
      .post('/api/admin/organizations')
      .set('Cookie', cookie)
      .set('Origin', origin)
      .send({ name: 'Blocked' })
      .expect(403);
    await admin('post', '/api/admin/organizations')
      .set('Origin', 'http://evil.example')
      .send({ name: 'Blocked' })
      .expect(403);
    await admin('get', '/api/admin/session').expect(200);
    await admin('post', '/api/admin/logout').expect(204);
    await admin('get', '/api/admin/session').expect(401);
    await database.adminSession.updateMany({
      where: { tokenHash: { in: sessionHashes } },
      data: { expiresAt: new Date(0) },
    });
    await request(app)
      .get('/api/admin/session')
      .set('Cookie', setCookie.split(';')[0]!)
      .expect(401);
  });
  it('rate limits failed admin sign-ins', async () => {
    // A fresh app gets its own local limiter; do not lock out other tests.
    const limited = createApp({
      getClient: () => database,
      getAdminConfig: () => config,
    });
    for (let i = 0; i < 5; i++)
      await request(limited)
        .post('/api/admin/login')
        .set('Origin', origin)
        .send({ password: 'wrong' })
        .expect(401);
    await request(limited)
      .post('/api/admin/login')
      .set('Origin', origin)
      .send({ password })
      .expect(429);
  });
  it('commits notification and successful attempt before responding; independent client can read it', async () => {
    const result = await admin('post', endpoint).send(payload).expect(201);
    expect(result.body.data.status).toBe('SENT');
    expect(result.body.data.attempts).toHaveLength(1);
    expect(result.body.data.attempts[0]).toMatchObject({
      attemptNumber: 1,
      status: 'SENT',
      provider: 'resend',
    });
    expect(send).toHaveBeenCalledOnce();
    const independent = createDatabase(url);
    try {
      expect(
        (
          await independent.notification.findUniqueOrThrow({
            where: { id: result.body.data.id },
          })
        ).organizationId,
      ).toBe(org);
    } finally {
      await independent.$disconnect();
    }
    const retrieved = await admin(
      'get',
      endpoint + '/' + result.body.data.id,
    ).expect(200);
    expect(retrieved.body).toEqual(result.body);
  });
  it('isolates data even when an API key supplies a forged organization header', async () => {
    const result = await admin('post', endpoint).send(payload).expect(201);
    const otherKey = await newKey(otherOrg);
    await request(app)
      .get(endpoint + '/' + result.body.data.id)
      .set('Authorization', 'Bearer ' + otherKey.rawKey)
      .set('X-Organization-Id', org)
      .expect(404);
    const list = await request(app)
      .get(endpoint)
      .set('Authorization', 'Bearer ' + otherKey.rawKey)
      .set('X-Organization-Id', org)
      .expect(200);
    expect(list.body.pagination.total).toBe(0);
    const stats = await admin('get', '/api/v1/stats', otherOrg).expect(200);
    expect(stats.body.data.total).toBe(0);
  });
  it('paginates deterministically and combines filters with real dashboard counts', async () => {
    for (let i = 0; i < 3; i++)
      await admin('post', endpoint)
        .send({ ...payload, subject: 'Item ' + i })
        .expect(201);
    const first = await admin(
      'get',
      endpoint + '?page=1&limit=2&status=SENT&channel=EMAIL',
    ).expect(200);
    const second = await admin(
      'get',
      endpoint + '?page=2&limit=2&status=SENT&channel=EMAIL',
    ).expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(second.body.data).toHaveLength(1);
    expect(first.body.pagination).toMatchObject({ total: 3, totalPages: 2 });
    expect(
      new Set(
        [...first.body.data, ...second.body.data].map(
          (item: { id: string }) => item.id,
        ),
      ).size,
    ).toBe(3);
    const stats = await admin('get', '/api/v1/stats').expect(200);
    expect(stats.body.data).toEqual({
      total: 3,
      sent: 3,
      failed: 0,
      pending: 0,
      processing: 0,
    });
    const empty = await admin('get', endpoint + '?page=1000000').expect(200);
    expect(empty.body.data).toEqual([]);
  });
  it('prevents duplicate notifications AND emails under concurrent identical requests', async () => {
    send.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, providerMessageId: randomUUID(), httpStatus: 200 };
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        admin('post', endpoint)
          .set('Idempotency-Key', 'concurrent')
          .send(payload),
      ),
    );
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(results.filter((result) => result.status === 200)).toHaveLength(9);
    expect(new Set(results.map((result) => result.body.data.id)).size).toBe(1);
    expect(
      await database.notification.count({ where: { organizationId: org } }),
    ).toBe(1);
    expect(send).toHaveBeenCalledOnce();
    const final = await admin('post', endpoint)
      .set('Idempotency-Key', 'concurrent')
      .send(payload)
      .expect(200);
    expect(final.body.data.status).toBe('SENT');
  });
  it('rejects concurrent conflicting payloads and scopes keys to each organization', async () => {
    const results = await Promise.all([
      admin('post', endpoint).set('Idempotency-Key', 'conflict').send(payload),
      admin('post', endpoint)
        .set('Idempotency-Key', 'conflict')
        .send({ ...payload, message: 'different' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    await admin('post', endpoint, otherOrg)
      .set('Idempotency-Key', 'conflict')
      .send(payload)
      .expect(201);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('records provider rejection and never retries failed or ambiguous requests', async () => {
    send.mockResolvedValue({
      ok: false,
      errorCode: 'PROVIDER_HTTP_422',
      errorMessage: 'Sender rejected',
      httpStatus: 422,
    });
    const result = await admin('post', endpoint)
      .set('Idempotency-Key', 'failure')
      .send(payload)
      .expect(201);
    expect(result.body.data.status).toBe('FAILED');
    expect(result.body.data.attempts[0]).toMatchObject({
      status: 'FAILED',
      errorCode: 'PROVIDER_HTTP_422',
    });
    expect(result.body.data.attempts[0].finishedAt).toBeTruthy();
    await admin('post', endpoint)
      .set('Idempotency-Key', 'failure')
      .send(payload)
      .expect(200);
    expect(send).toHaveBeenCalledOnce();
    send.mockRejectedValue(new Error('private provider details'));
    const ambiguous = await admin('post', endpoint).send(payload).expect(201);
    expect(ambiguous.body.data.status).toBe('FAILED');
    expect(ambiguous.body.data.attempts[0].errorCode).toBe(
      'PROVIDER_OUTCOME_UNKNOWN',
    );
    expect(JSON.stringify(ambiguous.body)).not.toContain('private provider');
  });
  it('creates reusable templates, snapshots content, and rejects cross-tenant references', async () => {
    const created = await admin('post', '/api/v1/templates')
      .send({
        name: 'Welcome',
        subject: 'Template subject',
        message: 'Reusable content',
      })
      .expect(201);
    const templateId = created.body.data.id;
    const list = await admin('get', '/api/v1/templates').expect(200);
    expect(list.body.data[0].id).toBe(templateId);
    const input = {
      recipient: payload.recipient,
      channel: 'EMAIL',
      templateId,
    };
    const result = await admin('post', endpoint).send(input).expect(201);
    expect(result.body.data).toMatchObject({
      subject: 'Template subject',
      message: 'Reusable content',
      templateId,
    });
    await admin('post', endpoint, otherOrg).send(input).expect(404);
    await expect(
      database.notification.create({
        data: {
          ...payload,
          channel: 'EMAIL',
          organizationId: otherOrg,
          templateId,
        },
      }),
    ).rejects.toThrow();
  });
  it('validates IDs, channels, database constraints and missing records', async () => {
    await admin('get', endpoint + '/invalid').expect(400);
    await admin('get', endpoint + '/' + randomUUID()).expect(404);
    for (const channel of ['SMS', 'WEBHOOK', 'IN_APP'])
      await admin('post', endpoint)
        .send({ ...payload, channel })
        .expect(400);
    await expect(
      database.notification.create({
        data: {
          ...payload,
          channel: 'EMAIL',
          organizationId: org,
          subject: ' ',
        },
      }),
    ).rejects.toThrow();
    await expect(
      database.notification.create({
        data: {
          ...payload,
          channel: 'EMAIL',
          organizationId: org,
          message: 'x'.repeat(10001),
        },
      }),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('returns safe errors for a genuinely refused database connection', async () => {
    const unavailableUrl = new URL(url);
    unavailableUrl.port = '1';
    unavailableUrl.hostname = '127.0.0.1';
    const unavailable = createDatabase(unavailableUrl.toString());
    try {
      const failingApp = createApp({ getClient: () => unavailable });
      const result = await request(failingApp)
        .get(endpoint)
        .set('Authorization', 'Bearer nf_' + 'a'.repeat(64));
      expect([500, 503]).toContain(result.status);
      expect(JSON.stringify(result.body)).not.toContain(
        unavailableUrl.password,
      );
    } finally {
      await unavailable.$disconnect();
    }
  });
});
