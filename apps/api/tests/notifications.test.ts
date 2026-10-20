import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createNotificationRouter } from '../src/routes/notifications.js';
import { errorHandler } from '../src/middleware/error-handler.js';
import { HttpError } from '../src/errors.js';
import type { NotificationService } from '../src/services/notification-service.js';

const organizationId = randomUUID();
const payload = {
  recipient: 'person@example.com',
  subject: 'Welcome',
  message: 'Hello!',
  channel: 'EMAIL',
};
const notification = {
  ...payload,
  channel: 'EMAIL' as const,
  id: randomUUID(),
  organizationId,
  idempotencyKey: null,
  requestHash: null,
  templateId: null,
  status: 'PENDING' as const,
  processingStartedAt: null,
  attemptCount: 0,
  maxAttempts: 3,
  nextRetryAt: null,
  exhaustedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  attempts: [],
};
const service: NotificationService = {
  create: vi.fn(),
  getById: vi.fn(),
  list: vi.fn(),
};
// Controller-only harness; production routes always require real authentication.
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use((_req, res, next) => {
  res.locals.organizationId = organizationId;
  next();
});
app.use('/api/v1/notifications', createNotificationRouter(service));
app.use(errorHandler);
const endpoint = '/api/v1/notifications';

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.mocked(service.create).mockResolvedValue({ notification, created: true });
  vi.mocked(service.getById).mockResolvedValue(notification);
  vi.mocked(service.list).mockResolvedValue({
    data: [notification],
    pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
  });
});

describe('notification HTTP validation and serialization', () => {
  it('creates a notification with tenant scope, Location, and idempotency key', async () => {
    const result = await request(app)
      .post(endpoint)
      .set('Idempotency-Key', 'request-1')
      .send(payload)
      .expect(202);
    expect(result.headers.location).toBe(endpoint + '/' + notification.id);
    expect(result.body.data.status).toBe('PENDING');
    expect(service.create).toHaveBeenCalledWith(
      payload,
      organizationId,
      'request-1',
    );
  });
  it('returns HTTP 200 for an identical retry', async () => {
    vi.mocked(service.create).mockResolvedValue({
      notification,
      created: false,
    });
    await request(app).post(endpoint).send(payload).expect(200);
  });
  it('normalizes recipient and subject and preserves message formatting', async () => {
    await request(app)
      .post(endpoint)
      .send({
        ...payload,
        recipient: ' person@example.com ',
        subject: ' Welcome ',
        message: ' Hello!\n',
      })
      .expect(202);
    expect(service.create).toHaveBeenCalledWith(
      { ...payload, message: ' Hello!\n' },
      organizationId,
      undefined,
    );
  });
  it.each([
    {},
    { ...payload, recipient: 'not-email' },
    { ...payload, recipient: 'x'.repeat(321) },
    { ...payload, subject: ' ' },
    { ...payload, subject: 'has\0null' },
    { ...payload, message: 'has\0null' },
    { ...payload, subject: 'x'.repeat(256) },
    { ...payload, message: '\n\t' },
    { ...payload, message: 'x'.repeat(10001) },
    { ...payload, subject: 42 },
    { ...payload, channel: undefined },
    { ...payload, status: 'SENT' },
    { ...payload, maxAttempts: 10 },
    { ...payload, nextRetryAt: '2099-01-01T00:00:00Z' },
    { ...payload, id: randomUUID() },
    null,
    [],
  ])('rejects invalid create payload %#', async (body) => {
    await request(app)
      .post(endpoint)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(body))
      .expect(400);
    expect(service.create).not.toHaveBeenCalled();
  });
  it.each(['SMS', 'WEBHOOK', 'IN_APP', 'email', 'OTHER'])(
    'rejects unsupported channel %s',
    async (channel) => {
      await request(app)
        .post(endpoint)
        .send({ ...payload, channel })
        .expect(400);
      expect(service.create).not.toHaveBeenCalled();
    },
  );
  it('supports a tenant-scoped template-only request', async () => {
    const templateId = randomUUID();
    await request(app)
      .post(endpoint)
      .send({ recipient: payload.recipient, channel: 'EMAIL', templateId })
      .expect(202);
    expect(service.create).toHaveBeenCalledWith(
      { recipient: payload.recipient, channel: 'EMAIL', templateId },
      organizationId,
      undefined,
    );
  });
  it('requires JSON', async () => {
    await request(app).post(endpoint).type('text').send('hello').expect(415);
  });
  it('rejects empty JSON', async () => {
    await request(app)
      .post(endpoint)
      .set('Content-Type', 'application/json')
      .send('')
      .expect(400);
  });
  it('rejects oversized JSON', async () => {
    await request(app)
      .post(endpoint)
      .send({ ...payload, message: 'a'.repeat(110000) })
      .expect(413);
  });
  it.each(['key with spaces', 'x'.repeat(201)])(
    'rejects invalid idempotency key',
    async (key) => {
      await request(app)
        .post(endpoint)
        .set('Idempotency-Key', key)
        .send(payload)
        .expect(400);
    },
  );
  it('retrieves by UUID within the authenticated organization', async () => {
    await request(app)
      .get(endpoint + '/' + notification.id)
      .expect(200);
    expect(service.getById).toHaveBeenCalledWith(
      notification.id,
      organizationId,
    );
  });
  it('rejects invalid UUIDs before accessing the service', async () => {
    await request(app)
      .get(endpoint + '/invalid')
      .expect(400);
    expect(service.getById).not.toHaveBeenCalled();
  });
  it('returns not found for a missing notification', async () => {
    vi.mocked(service.getById).mockRejectedValue(
      new HttpError(404, 'Notification not found'),
    );
    await request(app)
      .get(endpoint + '/' + randomUUID())
      .expect(404);
  });
  it('uses bounded pagination defaults', async () => {
    await request(app).get(endpoint).expect(200);
    expect(service.list).toHaveBeenCalledWith(
      { page: 1, limit: 20 },
      organizationId,
    );
  });
  it('combines pagination and filters', async () => {
    await request(app)
      .get(endpoint + '?page=3&limit=10&status=PENDING&channel=EMAIL')
      .expect(200);
    expect(service.list).toHaveBeenCalledWith(
      { page: 3, limit: 10, status: 'PENDING', channel: 'EMAIL' },
      organizationId,
    );
  });
  it.each([
    'page=0',
    'page=-1',
    'page=1.5',
    'page=1000001',
    'page=',
    'limit=0',
    'limit=101',
    'limit=foo',
    'status=INVALID',
    'channel=OTHER',
    'page=1&page=2',
    'limit[]=1',
    'unexpected=true',
  ])('rejects invalid query %s', async (query) => {
    await request(app)
      .get(endpoint + '?' + query)
      .expect(400);
    expect(service.list).not.toHaveBeenCalled();
  });
  it('returns safe errors without sensitive exception content', async () => {
    vi.mocked(service.create).mockRejectedValue(
      new Error('password=private SQL'),
    );
    const response = await request(app)
      .post(endpoint)
      .send(payload)
      .expect(500);
    expect(response.body).toEqual({
      error: { message: 'Internal server error' },
    });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'private',
    );
  });
});
