import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { NotificationService } from '../src/services/notification-service.js';
import { hashToken } from '../src/security.js';
import { readNotificationRateLimitConfig } from '../src/middleware/rate-limit.js';

describe('notification creation rate limiting', () => {
  it('enforces per-organization limits with standard headers and isolates organizations', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const orgA = randomUUID();
    const orgB = randomUUID();
    const keyA = `nf_${'a'.repeat(64)}`;
    const keyB = `nf_${'b'.repeat(64)}`;
    const keyMap = new Map([
      [hashToken(keyA), { organizationId: orgA, revokedAt: null }],
      [hashToken(keyB), { organizationId: orgB, revokedAt: null }],
    ]);
    const database = {
      apiKey: {
        findUnique: async ({ where }: { where: { keyHash: string } }) =>
          keyMap.get(where.keyHash) ?? null,
      },
      organization: {
        findUnique: async ({ where }: { where: { id: string } }) => ({
          id: where.id,
        }),
      },
    } as unknown as PrismaClient;

    const notificationService = {
      create: async (_input: unknown, organizationId: string) => ({
        created: true,
        notification: {
          id: randomUUID(),
          organizationId,
          recipient: 'user@example.com',
          subject: 'Hello',
          message: 'World',
          channel: 'EMAIL',
          status: 'PENDING',
          createdAt: new Date(),
          updatedAt: new Date(),
          idempotencyKey: null,
          requestHash: null,
          templateId: null,
          processingStartedAt: null,
          attemptCount: 0,
          maxAttempts: 3,
          nextRetryAt: null,
          exhaustedAt: null,
          attempts: [],
        },
      }),
    } as unknown as NotificationService;

    const app = createApp({
      getClient: () => database,
      notificationService,
      notificationRateLimit: { max: 2, windowMs: 60_000 },
    });

    const payload = {
      recipient: 'user@example.com',
      subject: 'Hello',
      message: 'World',
      channel: 'EMAIL',
    };

    const first = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${keyA}`)
      .send(payload)
      .expect(202);
    expect(first.headers['x-ratelimit-limit']).toBe('2');
    expect(first.headers['x-ratelimit-remaining']).toBe('1');

    const second = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${keyA}`)
      .send(payload)
      .expect(202);
    expect(second.headers['x-ratelimit-remaining']).toBe('0');

    const limited = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${keyA}`)
      .send(payload)
      .expect(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.body).toEqual({
      error: { message: 'Too many notification requests; try again later' },
    });

    await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${keyB}`)
      .send(payload)
      .expect(202);
  });

  it('validates rate limit environment configuration', () => {
    expect(readNotificationRateLimitConfig({})).toEqual({
      max: 300,
      windowMs: 60_000,
    });
    expect(() =>
      readNotificationRateLimitConfig({ NOTIFICATION_RATE_LIMIT_MAX: '-1' }),
    ).toThrow();
    expect(() =>
      readNotificationRateLimitConfig({
        NOTIFICATION_RATE_LIMIT_WINDOW_MS: '500',
      }),
    ).toThrow();
  });
});
