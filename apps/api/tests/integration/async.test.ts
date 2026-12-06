import { randomUUID } from 'node:crypto';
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
import { createOutboxService } from '../../src/services/outbox-service.js';
import { deliveryEventSchema } from '../../src/messaging/event.js';

const database = createDatabase(readTestDatabaseUrl());
const notifications = createNotificationRepository(() => database);
const repository = createDeliveryRepository(database);
let outbox: ReturnType<typeof createOutboxRepository>;
let organizationId = '';
const send = vi.fn(async () => ({
  ok: true as const,
  providerMessageId: 'mock-accepted',
  httpStatus: 200,
}));
const delivery = createDeliveryService(repository, { send });
async function accept() {
  const { notification } = await notifications.create({
    organizationId,
    recipient: 'async@example.com',
    subject: 'Synthetic',
    message: 'Never sent',
    channel: 'EMAIL',
  });
  const event = await database.outboxEvent.findFirstOrThrow({
    where: { notificationId: notification.id, attemptNumber: 1 },
  });
  return {
    notification,
    event,
    payload: deliveryEventSchema.parse(event.payload),
  };
}
beforeEach(async () => {
  organizationId = '';
  organizationId = (
    await database.organization.create({
      data: { name: 'Async test ' + randomUUID() },
    })
  ).id;
  outbox = createOutboxRepository(database, organizationId);
  send.mockClear();
});
afterEach(async () => {
  if (!organizationId) return;
  await database.notification.deleteMany({ where: { organizationId } });
  await database.organization.delete({ where: { id: organizationId } });
});
afterAll(async () => {
  await database.$disconnect();
});

describe('durable asynchronous delivery against isolated PostgreSQL', () => {
  it('rolls notification insertion back if the outbox insertion fails', async () => {
    const name = 'test_reject_outbox_' + randomUUID().replaceAll('-', '');
    await database.$executeRawUnsafe(
      `ALTER TABLE "OutboxEvent" ADD CONSTRAINT "${name}" CHECK ("organizationId" <> '${organizationId}'::uuid) NOT VALID`,
    );
    try {
      await expect(accept()).rejects.toThrow();
    } finally {
      await database.$executeRawUnsafe(
        `ALTER TABLE "OutboxEvent" DROP CONSTRAINT "${name}"`,
      );
    }
    expect(
      await database.notification.count({ where: { organizationId } }),
    ).toBe(0);
    expect(
      await database.outboxEvent.count({ where: { organizationId } }),
    ).toBe(0);
  });
  it('allows only one atomic claim across concurrent worker instances', async () => {
    const { notification, payload } = await accept();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => delivery.process(payload)),
    );
    expect(results).toContain('done');
    expect(send).toHaveBeenCalledOnce();
    const stored = await database.notification.findUniqueOrThrow({
      where: { id: notification.id },
      include: { attempts: true },
    });
    expect(stored.status).toBe('SENT');
    expect(stored.attempts).toHaveLength(1);
    expect(stored.processingStartedAt!.getTime()).toBeGreaterThanOrEqual(
      stored.createdAt.getTime(),
    );
    await delivery.process(payload);
    expect(send).toHaveBeenCalledOnce();
  });
  it('rejects a validly shaped event with a forged organization without sending', async () => {
    const { payload } = await accept();
    await expect(
      delivery.process({ ...payload, organizationId: randomUUID() }),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    'PROVIDER_HTTP_503',
    'PROVIDER_OUTCOME_UNKNOWN',
    'PROVIDER_INVALID_RESPONSE',
  ])('persists %s and never automatically resends', async (errorCode) => {
    const { notification, payload } = await accept();
    const provider = {
      send: vi.fn(async () => ({
        ok: false as const,
        errorCode,
        errorMessage: 'Synthetic provider failure',
      })),
    };
    const worker = createDeliveryService(repository, provider);
    await worker.process(payload);
    await worker.process(payload);
    const row = await database.notification.findUniqueOrThrow({
      where: { id: notification.id },
      include: { attempts: true },
    });
    expect(row.status).toBe(
      errorCode === 'PROVIDER_HTTP_503' ? 'PENDING' : 'UNKNOWN',
    );
    expect(row.attempts[0]?.status).toBe(
      errorCode === 'PROVIDER_HTTP_503' ? 'FAILED' : 'UNKNOWN',
    );
    if (errorCode === 'PROVIDER_HTTP_503')
      expect(row.nextRetryAt).not.toBeNull();
    expect(provider.send).toHaveBeenCalledOnce();
  });
  it('detects a crashed or disconnected worker and fences late provider results', async () => {
    const { notification, payload } = await accept();
    const failing = createDeliveryService(
      {
        ...repository,
        finish: async () => {
          throw new Error('database write unavailable');
        },
      },
      { send },
    );
    await expect(failing.process(payload)).rejects.toThrow();
    expect(await delivery.process(payload)).toBe('busy');
    expect(send).toHaveBeenCalledOnce();
    const claimed = await database.notification.findUniqueOrThrow({
      where: { id: notification.id },
      include: { attempts: true },
    });
    await database.$executeRaw`UPDATE "Notification"
      SET "processingStartedAt" = clock_timestamp() - INTERVAL '61 seconds'
      WHERE "id" = ${notification.id}::uuid`;
    expect(await repository.detectStale(60_000)).toBe(1);
    expect(await delivery.process(payload)).toBe('done');
    expect(send).toHaveBeenCalledOnce();
    expect(
      await repository.finish(
        notification.id,
        organizationId,
        claimed.attempts[0]!.id,
        claimed.processingToken!,
        { ok: true, providerMessageId: 'late', httpStatus: 200 },
      ),
    ).toBe(false);
    const row = await database.notification.findUniqueOrThrow({
      where: { id: notification.id },
      include: { attempts: true },
    });
    expect(row.status).toBe('UNKNOWN');
    expect(row.attempts[0]?.errorCode).toBe('STALE_PROCESSING_UNKNOWN');
  });
  it('leaves active claims alone and processes stale scans in bounded batches', async () => {
    const first = await accept(),
      second = await accept();
    await repository.claim(first.payload);
    await repository.claim(second.payload);
    expect(await repository.detectStale(60_000)).toBe(0);
    await database.notification.updateMany({
      where: { organizationId },
      data: { processingStartedAt: new Date(0) },
    });
    expect(await repository.detectStale(60_000, 1)).toBe(1);
    expect(await repository.detectStale(60_000, 1)).toBe(1);
  });
  it('retains an unpublished event during Kafka failure, then publishes after acknowledgement', async () => {
    const { event } = await accept();
    const publish = vi.fn(async () => {
      throw new Error('broker unavailable');
    });
    await expect(
      createOutboxService(outbox, { publish }, 30_000).publishOne(),
    ).rejects.toThrow();
    const retained = await database.outboxEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(retained.status).toBe('PENDING');
    expect(retained.publicationAttempts).toBe(1);
    expect(retained.lastError).toBe('KAFKA_PUBLISH_FAILED');
    await database.outboxEvent.update({
      where: { id: event.id },
      data: { availableAt: new Date(0) },
    });
    let acknowledge!: () => void;
    const ack = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const work = createOutboxService(
      outbox,
      { publish: () => ack },
      30_000,
    ).publishOne();
    await vi.waitFor(async () =>
      expect(
        (
          await database.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
          })
        ).publicationAttempts,
      ).toBe(2),
    );
    expect(
      (
        await database.outboxEvent.findUniqueOrThrow({
          where: { id: event.id },
        })
      ).status,
    ).toBe('PENDING');
    acknowledge();
    await work;
    expect(
      (
        await database.outboxEvent.findUniqueOrThrow({
          where: { id: event.id },
        })
      ).status,
    ).toBe('PUBLISHED');
  });
  it('reclaims an expired publisher lease after restart and rejects the previous owner', async () => {
    const { event } = await accept();
    const old = await outbox.claim(30_000);
    expect(old?.id).toBe(event.id);
    expect(await outbox.claim(30_000)).toBeNull();
    await database.outboxEvent.update({
      where: { id: event.id },
      data: { lockedUntil: new Date(0) },
    });
    const publish = vi.fn(async () => undefined);
    await createOutboxService(outbox, { publish }, 30_000).publishOne();
    expect(publish).toHaveBeenCalledOnce();
    expect(await outbox.published(event.id, old!.lockToken!)).toBe(false);
    expect(
      (
        await database.outboxEvent.findUniqueOrThrow({
          where: { id: event.id },
        })
      ).publicationAttempts,
    ).toBe(2);
  });
  it('does not enqueue or send legacy pending rows without an outbox event', async () => {
    await database.notification.create({
      data: {
        organizationId,
        recipient: 'legacy@example.com',
        subject: 'Legacy',
        message: 'Untouched',
        channel: 'EMAIL',
      },
    });
    expect(await outbox.claim(30_000)).toBeNull();
    expect(await repository.detectStale(60_000)).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('prunes only expired PUBLISHED outbox events for terminal notifications and preserves active work', async () => {
    const expiredSent = await createNotificationRepository(
      () => database,
    ).create({
      organizationId,
      recipient: 'expired-sent@example.com',
      subject: 'Expired sent',
      message: 'Body',
      channel: 'EMAIL',
    });
    const recentSent = await createNotificationRepository(
      () => database,
    ).create({
      organizationId,
      recipient: 'recent-sent@example.com',
      subject: 'Recent sent',
      message: 'Body',
      channel: 'EMAIL',
    });
    const expiredPendingNotif = await createNotificationRepository(
      () => database,
    ).create({
      organizationId,
      recipient: 'pending-notif@example.com',
      subject: 'Pending notification',
      message: 'Body',
      channel: 'EMAIL',
    });
    const pendingOutbox = await createNotificationRepository(
      () => database,
    ).create({
      organizationId,
      recipient: 'pending-outbox@example.com',
      subject: 'Pending outbox',
      message: 'Body',
      channel: 'EMAIL',
    });

    await database.notification.update({
      where: { id: expiredSent.notification.id },
      data: { status: 'SENT' },
    });
    await database.outboxEvent.updateMany({
      where: { notificationId: expiredSent.notification.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      },
    });

    await database.notification.update({
      where: { id: recentSent.notification.id },
      data: { status: 'SENT' },
    });
    await database.outboxEvent.updateMany({
      where: { notificationId: recentSent.notification.id },
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    });

    // Notification still PENDING even though outbox row was marked PUBLISHED long ago.
    await database.outboxEvent.updateMany({
      where: { notificationId: expiredPendingNotif.notification.id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      },
    });

    // Concurrent claim of pendingOutbox alongside prunePublished.
    const [pruned, claimed] = await Promise.all([
      outbox.prunePublished(60 * 60 * 1000, 100),
      outbox.claim(30_000),
    ]);

    expect(pruned).toBe(1);
    expect(claimed?.notificationId).toBe(pendingOutbox.notification.id);

    expect(
      await database.outboxEvent.count({
        where: { notificationId: expiredSent.notification.id },
      }),
    ).toBe(0);
    expect(
      await database.outboxEvent.count({
        where: { notificationId: recentSent.notification.id },
      }),
    ).toBe(1);
    expect(
      await database.outboxEvent.count({
        where: { notificationId: expiredPendingNotif.notification.id },
      }),
    ).toBe(1);
    expect(
      await database.outboxEvent.count({
        where: { notificationId: pendingOutbox.notification.id },
      }),
    ).toBe(1);
  });
});
