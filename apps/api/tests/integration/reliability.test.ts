import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { createNotificationRepository } from '../../src/repositories/notification-repository.js';
import { createDeliveryRepository } from '../../src/repositories/delivery-repository.js';
import { createOutboxRepository } from '../../src/repositories/outbox-repository.js';
import { createDeliveryService } from '../../src/services/delivery-service.js';
import { createNotificationService } from '../../src/services/notification-service.js';
import { createManagementRepository } from '../../src/repositories/management-repository.js';
import { createApp } from '../../src/app.js';
import { createOutboxService } from '../../src/services/outbox-service.js';
import {
  deliveryEventSchema,
  deliveryEventType,
  legacyDeliveryEventType,
  deadLetterEventType,
  deadLetterEventSchema,
  type DeliveryEvent,
} from '../../src/messaging/event.js';
import { readRetryPolicy } from '../../src/services/retry-policy.js';
import type { DeliveryResult } from '../../src/services/email-provider.js';

const database = createDatabase(readTestDatabaseUrl());
const policy = readRetryPolicy({
  DELIVERY_RETRY_BASE_MS: '5000',
  DELIVERY_RETRY_MAX_MS: '10000',
  DELIVERY_RETRY_JITTER_RATIO: '0',
});
const repository = createDeliveryRepository(database, policy);
const notifications = createNotificationRepository(() => database);
const success: DeliveryResult = {
  ok: true,
  providerMessageId: 'mock-accepted',
  httpStatus: 200,
};
const temporary: DeliveryResult = {
  ok: false,
  errorCode: 'PROVIDER_HTTP_503',
  errorMessage: 'Synthetic rejection',
  httpStatus: 503,
};
const send = vi.fn<() => Promise<DeliveryResult>>();
const service = createDeliveryService(repository, { send });
let organizationId = '';

async function accept(maxAttempts = 3) {
  const { notification } = await notifications.create({
    organizationId,
    recipient: 'reliability@example.com',
    subject: 'Synthetic',
    message: 'Mock only',
    channel: 'EMAIL',
    maxAttempts,
  });
  const event = await database.outboxEvent.findFirstOrThrow({
    where: { notificationId: notification.id, attemptNumber: 1 },
  });
  // Model the original event already handed to Kafka; only scheduled events
  // remain available to the scoped fake publisher in these database tests.
  await database.outboxEvent.update({
    where: { id: event.id },
    data: { status: 'PUBLISHED', publishedAt: new Date(1) },
  });
  return {
    id: notification.id,
    event: deliveryEventSchema.parse(event.payload),
  };
}
async function nextEvent(id: string, attemptNumber: number) {
  return deliveryEventSchema.parse(
    (
      await database.outboxEvent.findFirstOrThrow({
        where: {
          notificationId: id,
          eventType: deliveryEventType,
          attemptNumber,
        },
      })
    ).payload,
  );
}
async function makeDue(id: string) {
  await database.$executeRaw`UPDATE "Notification" SET "nextRetryAt"=clock_timestamp()-INTERVAL '1 second' WHERE "id"=${id}::uuid AND "status"='PENDING'`;
  await database.$executeRaw`UPDATE "OutboxEvent" SET "availableAt"=clock_timestamp()-INTERVAL '1 second' WHERE "notificationId"=${id}::uuid AND "status"='PENDING'`;
}
async function expire(id: string) {
  await database.$executeRaw`UPDATE "Notification" SET "processingStartedAt"=clock_timestamp()-INTERVAL '61 seconds' WHERE "id"=${id}::uuid`;
}
const stored = (id: string) =>
  database.notification.findUniqueOrThrow({
    where: { id },
    include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
  });
beforeEach(async () => {
  organizationId = '';
  organizationId = (
    await database.organization.create({
      data: { name: 'Reliability ' + randomUUID() },
    })
  ).id;
  send.mockReset().mockResolvedValue(success);
});
afterEach(async () => {
  if (!organizationId) return;
  await database.notification.deleteMany({ where: { organizationId } });
  await database.organization.delete({ where: { id: organizationId } });
});
afterAll(async () => {
  await database.$disconnect();
});

describe('durable retries and safe failure recovery', () => {
  it('returns the same notification and retry schedule on an API idempotency replay', async () => {
    const key = await createManagementRepository(() => database).createKey(
      organizationId,
      'Synthetic retry API test',
    );
    const app = createApp({
      getClient: () => database,
      notificationService: createNotificationService(notifications, 3),
    });
    const payload = {
      recipient: 'retry-api@example.com',
      subject: 'Retry API',
      message: 'Mock only',
      channel: 'EMAIL',
    };
    const post = (body = payload) =>
      request(app)
        .post('/api/v1/notifications')
        .set('Authorization', 'Bearer ' + key.rawKey)
        .set('Idempotency-Key', 'retry-api-key')
        .send(body);
    const accepted = await post().expect(202);
    expect(accepted.body.data).toMatchObject({
      status: 'PENDING',
      attemptCount: 0,
      maxAttempts: 3,
      nextRetryAt: null,
    });
    send.mockResolvedValueOnce(temporary);
    await service.process(await nextEvent(accepted.body.data.id, 1));
    const replay = await post().expect(200);
    expect(replay.body.data).toMatchObject({
      id: accepted.body.data.id,
      status: 'PENDING',
      attemptCount: 1,
    });
    expect(replay.body.data.nextRetryAt).not.toBeNull();
    await post({ ...payload, message: 'Conflicting payload' }).expect(409);
    expect(
      await database.notification.count({ where: { organizationId } }),
    ).toBe(1);
    expect(
      await database.outboxEvent.count({ where: { organizationId } }),
    ).toBe(2);
    expect(send).toHaveBeenCalledOnce();
  });
  it('finishes a successful notification once without creating retry or DLQ events', async () => {
    const job = await accept();
    await service.process(job.event);
    await service.process(job.event);
    expect(send).toHaveBeenCalledOnce();
    expect(await stored(job.id)).toMatchObject({
      status: 'SENT',
      attemptCount: 1,
      nextRetryAt: null,
      exhaustedAt: null,
    });
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
  });
  it('schedules a confirmed transient failure, then succeeds on the same notification after restart', async () => {
    const job = await accept();
    send.mockResolvedValueOnce({
      ...temporary,
      errorCode: 'PROVIDER_HTTP_429',
      httpStatus: 429,
    });
    await service.process(job.event);
    const row = await stored(job.id);
    expect(row).toMatchObject({
      status: 'PENDING',
      attemptCount: 1,
      maxAttempts: 3,
    });
    expect(row.attempts[0]?.status).toBe('FAILED');
    expect(
      row.nextRetryAt!.getTime() - row.attempts[0]!.finishedAt!.getTime(),
    ).toBe(5000);
    const outbox = createOutboxRepository(database, organizationId);
    expect(await outbox.claim(60_000)).toBeNull();
    // Even after the deadline an old-generation event must not start attempt 2.
    await makeDue(job.id);
    await service.process(job.event);
    expect(send).toHaveBeenCalledOnce();
    const restarted = createDeliveryService(
      createDeliveryRepository(database, policy),
      { send },
    );
    await restarted.process(await nextEvent(job.id, 2));
    expect(await stored(job.id)).toMatchObject({
      status: 'SENT',
      attemptCount: 2,
      nextRetryAt: null,
    });
    expect(
      await database.notification.count({ where: { organizationId } }),
    ).toBe(1);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('exponentially backs off and records exactly one dead-letter intent after three failed attempts', async () => {
    const job = await accept();
    send.mockResolvedValue(temporary);
    await service.process(job.event);
    for (const number of [2, 3]) {
      await makeDue(job.id);
      await service.process(await nextEvent(job.id, number));
      if (number === 2) {
        const row = await stored(job.id);
        expect(
          row.nextRetryAt!.getTime() - row.attempts[1]!.finishedAt!.getTime(),
        ).toBe(10000);
      }
    }
    const row = await stored(job.id);
    expect(row).toMatchObject({
      status: 'FAILED',
      attemptCount: 3,
      nextRetryAt: null,
    });
    expect(row.exhaustedAt).not.toBeNull();
    expect(row.attempts.map((a) => a.attemptNumber)).toEqual([1, 2, 3]);
    expect(row.attempts.every((a) => a.status === 'FAILED')).toBe(true);
    const dead = await database.outboxEvent.findMany({
      where: { notificationId: job.id, eventType: deadLetterEventType },
    });
    expect(dead).toHaveLength(1);
    expect(deadLetterEventSchema.parse(dead[0]!.payload)).toMatchObject({
      attemptNumber: 3,
      reason: 'ATTEMPTS_EXHAUSTED',
      lastErrorCode: 'PROVIDER_HTTP_503',
    });
    await service.process(job.event);
    await service.process(await nextEvent(job.id, 3));
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('does not retry a permanent validation failure', async () => {
    const job = await accept();
    send.mockResolvedValue({
      ok: false,
      errorCode: 'PROVIDER_HTTP_422',
      errorMessage: 'Synthetic invalid request',
      httpStatus: 422,
    });
    await service.process(job.event);
    await service.process(job.event);
    expect(await stored(job.id)).toMatchObject({
      status: 'FAILED',
      attemptCount: 1,
      nextRetryAt: null,
      exhaustedAt: null,
    });
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  });
  it.each([
    'PROVIDER_OUTCOME_UNKNOWN',
    'PROVIDER_INVALID_RESPONSE',
    'PROVIDER_HTTP_502',
  ])('never retries an uncertain result: %s', async (errorCode) => {
    const job = await accept();
    send.mockResolvedValue({
      ok: false,
      errorCode,
      errorMessage: 'Uncertain acceptance',
    });
    await service.process(job.event);
    await service.process(job.event);
    expect(await stored(job.id)).toMatchObject({
      status: 'UNKNOWN',
      attemptCount: 1,
      nextRetryAt: null,
      exhaustedAt: null,
    });
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  });
  it('permits only one delivery and one retry schedule across concurrent consumers', async () => {
    const job = await accept();
    send.mockResolvedValueOnce(temporary);
    await Promise.all(
      Array.from({ length: 20 }, () => service.process(job.event)),
    );
    expect(send).toHaveBeenCalledOnce();
    expect((await stored(job.id)).attempts).toHaveLength(1);
    expect(
      await database.outboxEvent.count({
        where: { notificationId: job.id, attemptNumber: 2 },
      }),
    ).toBe(1);
    await makeDue(job.id);
    const event = await nextEvent(job.id, 2);
    await Promise.all(Array.from({ length: 20 }, () => service.process(event)));
    expect(send).toHaveBeenCalledTimes(2);
    expect((await stored(job.id)).attempts).toHaveLength(2);
  });
  it('rearms an early retry durably instead of blocking its Kafka partition or sending early', async () => {
    const job = await accept();
    send.mockResolvedValueOnce(temporary);
    await service.process(job.event);
    const event = await nextEvent(job.id, 2);
    await database.outboxEvent.update({
      where: { id: event.eventId },
      data: { status: 'PUBLISHED', publishedAt: new Date(1) },
    });
    expect(await service.process(event)).toBe('deferred');
    expect(send).toHaveBeenCalledOnce();
    expect(
      await database.outboxEvent.findUniqueOrThrow({
        where: { id: event.eventId },
      }),
    ).toMatchObject({ status: 'PENDING', publishedAt: null });
    expect((await stored(job.id)).attemptCount).toBe(1);
    await makeDue(job.id);
    await service.process(event);
    expect((await stored(job.id)).status).toBe('SENT');
  });
  it('safely recovers a crashed pre-invocation claim and fences its former owner', async () => {
    const job = await accept();
    const claim = await repository.claim(job.event);
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') throw new Error('Expected claim');
    await expire(job.id);
    expect(
      await repository.beginInvocation(
        job.id,
        claim.attempt.id,
        claim.token,
        60_000,
      ),
    ).toBe(false);
    expect(await repository.detectStale(60_000)).toBe(1);
    const row = await stored(job.id);
    expect(row.status).toBe('PENDING');
    expect(row.attempts[0]).toMatchObject({
      status: 'FAILED',
      errorCode: 'WORKER_BEFORE_PROVIDER',
      providerStartedAt: null,
    });
    expect(
      await repository.beginInvocation(
        job.id,
        claim.attempt.id,
        claim.token,
        60_000,
      ),
    ).toBe(false);
    expect(
      await repository.finish(
        job.id,
        organizationId,
        claim.attempt.id,
        claim.token,
        success,
      ),
    ).toBe(false);
    await makeDue(job.id);
    await createDeliveryService(createDeliveryRepository(database, policy), {
      send,
    }).process(await nextEvent(job.id, 2));
    expect(send).toHaveBeenCalledOnce();
    expect(await stored(job.id)).toMatchObject({
      status: 'SENT',
      attemptCount: 2,
    });
  });
  it('records UNKNOWN after a crash beyond the invocation marker without any new send', async () => {
    const job = await accept();
    const claim = await repository.claim(job.event);
    if (claim.kind !== 'claimed') throw new Error('Expected claim');
    expect(
      await repository.beginInvocation(
        job.id,
        claim.attempt.id,
        claim.token,
        60_000,
      ),
    ).toBe(true);
    await expire(job.id);
    await repository.detectStale(60_000);
    expect(await stored(job.id)).toMatchObject({
      status: 'UNKNOWN',
      attemptCount: 1,
      nextRetryAt: null,
    });
    expect(
      await repository.finish(
        job.id,
        organizationId,
        claim.attempt.id,
        claim.token,
        success,
      ),
    ).toBe(false);
    await service.process(job.event);
    expect(send).not.toHaveBeenCalled();
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
  });
  it('does not invoke the provider when the invocation marker cannot be persisted', async () => {
    const job = await accept();
    const worker = createDeliveryService(
      {
        ...repository,
        beginInvocation: async () => {
          throw new Error('Database unavailable');
        },
      },
      { send },
    );
    await expect(worker.process(job.event)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expire(job.id);
    await repository.detectStale(60_000);
    expect((await stored(job.id)).status).toBe('PENDING');
  });
  it('retains terminal failure and safely republishes a failed dead-letter publication', async () => {
    const job = await accept(1);
    send.mockResolvedValue(temporary);
    await service.process(job.event);
    const outbox = createOutboxRepository(database, organizationId);
    const publish = vi.fn(async () => {
      throw new Error('Kafka down');
    });
    await expect(
      createOutboxService(outbox, { publish }, 60_000).publishOne(),
    ).rejects.toThrow();
    const dead = await database.outboxEvent.findFirstOrThrow({
      where: { notificationId: job.id, eventType: deadLetterEventType },
    });
    expect(dead).toMatchObject({
      status: 'PENDING',
      lastError: 'KAFKA_PUBLISH_FAILED',
    });
    const restarted = createOutboxService(
      createOutboxRepository(database, organizationId),
      { publish: async () => {} },
      60_000,
    );
    await makeDue(job.id);
    await restarted.publishOne();
    await service.process(job.event);
    expect(
      (await database.outboxEvent.findUniqueOrThrow({ where: { id: dead.id } }))
        .status,
    ).toBe('PUBLISHED');
    expect(await stored(job.id)).toMatchObject({
      status: 'FAILED',
      attemptCount: 1,
    });
    expect(send).toHaveBeenCalledOnce();
  });
  it('does not let a failed dead-letter publication starve another ready delivery event', async () => {
    const job = await accept(1);
    send.mockResolvedValue(temporary);
    await service.process(job.event);
    const next = await notifications.create({
      organizationId,
      recipient: 'next@example.com',
      subject: 'Ready',
      message: 'Mock only',
      channel: 'EMAIL',
    });
    const outbox = createOutboxRepository(database, organizationId);
    await expect(
      createOutboxService(
        outbox,
        {
          publish: async () => {
            throw new Error('Dead-letter topic unavailable');
          },
        },
        60_000,
      ).publishOne(),
    ).rejects.toThrow();
    const publish = vi.fn(async () => {});
    expect(
      await createOutboxService(outbox, { publish }, 60_000).publishOne(),
    ).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        notificationId: next.notification.id,
        eventType: deliveryEventType,
      }),
    );
    expect((await stored(job.id)).status).toBe('FAILED');
  });
  it('atomically rolls back retry scheduling on a database failure and never sends again blindly', async () => {
    const job = await accept();
    send.mockResolvedValue(temporary);
    const name = 'reject_retry_' + randomUUID().replaceAll('-', '');
    await database.$executeRawUnsafe(
      `ALTER TABLE "OutboxEvent" ADD CONSTRAINT "${name}" CHECK ("notificationId" <> '${job.id}'::uuid OR "attemptNumber" <> 2) NOT VALID`,
    );
    try {
      await expect(service.process(job.event)).rejects.toThrow();
    } finally {
      await database.$executeRawUnsafe(
        `ALTER TABLE "OutboxEvent" DROP CONSTRAINT "${name}"`,
      );
    }
    const row = await stored(job.id);
    expect(row).toMatchObject({ status: 'PROCESSING', nextRetryAt: null });
    expect(row.attempts[0]?.status).toBe('PROCESSING');
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
    expect(await service.process(job.event)).toBe('busy');
    expect(send).toHaveBeenCalledOnce();
    await expire(job.id);
    await repository.detectStale(60_000);
    expect((await stored(job.id)).status).toBe('UNKNOWN');
  });
  it('allows only one concurrent completion to schedule the next generation', async () => {
    const job = await accept();
    const claim = await repository.claim(job.event);
    if (claim.kind !== 'claimed') throw new Error('Expected claim');
    await repository.beginInvocation(
      job.id,
      claim.attempt.id,
      claim.token,
      60_000,
    );
    const outcomes = await Promise.all([
      repository.finish(
        job.id,
        organizationId,
        claim.attempt.id,
        claim.token,
        temporary,
      ),
      repository.finish(
        job.id,
        organizationId,
        claim.attempt.id,
        claim.token,
        temporary,
      ),
    ]);
    expect(outcomes.sort()).toEqual([false, true]);
    expect(
      await database.outboxEvent.count({
        where: { notificationId: job.id, attemptNumber: 2 },
      }),
    ).toBe(1);
  });
  it('keeps a pre-invocation recovery atomic when scheduling fails and resumes after restart', async () => {
    const job = await accept();
    await repository.claim(job.event);
    await expire(job.id);
    const name = 'reject_recovery_' + randomUUID().replaceAll('-', '');
    await database.$executeRawUnsafe(
      `ALTER TABLE "OutboxEvent" ADD CONSTRAINT "${name}" CHECK ("notificationId" <> '${job.id}'::uuid OR "attemptNumber" <> 2) NOT VALID`,
    );
    try {
      await expect(repository.detectStale(60_000)).rejects.toThrow();
    } finally {
      await database.$executeRawUnsafe(
        `ALTER TABLE "OutboxEvent" DROP CONSTRAINT "${name}"`,
      );
    }
    expect((await stored(job.id)).attempts[0]?.status).toBe('PROCESSING');
    expect((await stored(job.id)).status).toBe('PROCESSING');
    expect(
      await createDeliveryRepository(database, policy).detectStale(60_000),
    ).toBe(1);
    expect((await stored(job.id)).status).toBe('PENDING');
    expect(
      await database.outboxEvent.count({
        where: { notificationId: job.id, attemptNumber: 2 },
      }),
    ).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('marks inconsistent stale attempt metadata UNKNOWN rather than inventing retry permission', async () => {
    const job = await accept();
    await database.notification.update({
      where: { id: job.id },
      data: {
        status: 'PROCESSING',
        processingStartedAt: new Date(0),
        processingToken: randomUUID(),
      },
    });
    await database.deliveryAttempt.create({
      data: { notificationId: job.id, attemptNumber: 1 },
    });
    await repository.detectStale(60_000);
    const row = await stored(job.id);
    expect(row.status).toBe('UNKNOWN');
    expect(row.attempts[0]?.status).toBe('UNKNOWN');
    expect(
      await database.outboxEvent.count({ where: { notificationId: job.id } }),
    ).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it('continues processing a queued legacy version-one event after upgrade', async () => {
    const job = await accept();
    const event: DeliveryEvent = {
      version: 1,
      eventId: job.event.eventId,
      notificationId: job.id,
      organizationId,
    };
    await database.outboxEvent.update({
      where: { id: event.eventId },
      data: { eventType: legacyDeliveryEventType, payload: event },
    });
    await service.process(event);
    expect((await stored(job.id)).status).toBe('SENT');
    expect(send).toHaveBeenCalledOnce();
  });

  it('retries transient finish() DB failures after provider success without resending', async () => {
    const job = await accept();
    send.mockResolvedValue(success);
    let attempts = 0;
    const wrappedRepo: typeof repository = {
      ...repository,
      async finish(...args) {
        attempts++;
        if (attempts <= 2) {
          throw Object.assign(new Error('Synthetic ECONNRESET'), {
            code: 'ECONNRESET',
          });
        }
        return repository.finish(...args);
      },
    };
    const retryingService = createDeliveryService(
      wrappedRepo,
      { send },
      60_000,
      { finishMaxAttempts: 3, finishRetryBaseMs: 10 },
    );

    expect(await retryingService.process(job.event)).toBe('done');
    expect(attempts).toBe(3);
    expect(send).toHaveBeenCalledOnce();
    const row = await stored(job.id);
    expect(row.status).toBe('SENT');
    expect(row.attempts).toHaveLength(1);
    expect(row.attempts[0]).toMatchObject({
      status: 'SENT',
      providerMessageId: 'mock-accepted',
    });
  });

  it('retries transient finish() DB failures after permanent provider failure without resending', async () => {
    const job = await accept();
    send.mockResolvedValue({
      ok: false,
      errorCode: 'PROVIDER_HTTP_422',
      errorMessage: 'Synthetic invalid recipient',
      httpStatus: 422,
    });
    let attempts = 0;
    const wrappedRepo: typeof repository = {
      ...repository,
      async finish(...args) {
        attempts++;
        if (attempts === 1) {
          throw Object.assign(new Error('Synthetic ETIMEDOUT'), {
            code: 'ETIMEDOUT',
          });
        }
        return repository.finish(...args);
      },
    };
    const retryingService = createDeliveryService(
      wrappedRepo,
      { send },
      60_000,
      { finishMaxAttempts: 3, finishRetryBaseMs: 10 },
    );

    expect(await retryingService.process(job.event)).toBe('done');
    expect(attempts).toBe(2);
    expect(send).toHaveBeenCalledOnce();
    const row = await stored(job.id);
    expect(row.status).toBe('FAILED');
    expect(row.attempts[0]?.status).toBe('FAILED');
  });

  it('stops retrying finish() if the claim token was invalidated by stale recovery', async () => {
    const job = await accept();
    send.mockResolvedValue(success);
    let attempts = 0;
    const wrappedRepo: typeof repository = {
      ...repository,
      async finish(notificationId, orgId, attemptId, token, result) {
        attempts++;
        if (attempts === 1) {
          await expire(job.id);
          await repository.detectStale(60_000);
          throw Object.assign(new Error('Synthetic ECONNREFUSED'), {
            code: 'ECONNREFUSED',
          });
        }
        return repository.finish(
          notificationId,
          orgId,
          attemptId,
          token,
          result,
        );
      },
    };
    const retryingService = createDeliveryService(
      wrappedRepo,
      { send },
      60_000,
      { finishMaxAttempts: 3, finishRetryBaseMs: 10 },
    );

    expect(await retryingService.process(job.event)).toBe('done');
    expect(attempts).toBe(2);
    expect(send).toHaveBeenCalledOnce();
    expect((await stored(job.id)).status).toBe('UNKNOWN');
  });

  it('preserves conservative UNKNOWN recovery when transient finish() retries are exhausted', async () => {
    const job = await accept();
    send.mockResolvedValue(success);
    let attempts = 0;
    const wrappedRepo: typeof repository = {
      ...repository,
      async finish() {
        attempts++;
        throw Object.assign(new Error('Synthetic ECONNRESET'), {
          code: 'ECONNRESET',
        });
      },
    };
    const retryingService = createDeliveryService(
      wrappedRepo,
      { send },
      60_000,
      { finishMaxAttempts: 3, finishRetryBaseMs: 10 },
    );

    await expect(retryingService.process(job.event)).rejects.toThrow(
      'Synthetic ECONNRESET',
    );
    expect(attempts).toBe(3);
    expect(send).toHaveBeenCalledOnce();
    expect((await stored(job.id)).status).toBe('PROCESSING');

    await expire(job.id);
    await repository.detectStale(60_000);
    expect((await stored(job.id)).status).toBe('UNKNOWN');
  });
});
