import { randomUUID } from 'node:crypto';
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
import { setTimeout as delay } from 'node:timers/promises';
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { createNotificationRepository } from '../../src/repositories/notification-repository.js';
import { createOutboxRepository } from '../../src/repositories/outbox-repository.js';
import { createOutboxService } from '../../src/services/outbox-service.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import {
  createKafka,
  createKafkaPublisher,
  ensureDeliveryTopic,
} from '../../src/messaging/kafka.js';
import {
  startDeliveryWorker,
  runOutboxPublisher,
} from '../../src/messaging/runtime.js';
import { deliveryEventSchema } from '../../src/messaging/event.js';

if (process.env.TEST_KAFKA_BROKERS !== '127.0.0.1:19092')
  throw new Error(
    'Kafka tests require the isolated test broker, never development Kafka',
  );
const database = createDatabase(readTestDatabaseUrl());
const config = readMessagingConfig({
  KAFKA_BROKERS: process.env.TEST_KAFKA_BROKERS,
  KAFKA_TOPIC: 'notifyflow.test.' + randomUUID(),
  KAFKA_GROUP_ID: 'notifyflow.test.' + randomUUID(),
});
const admin = createKafka(config).admin();
let organizationId: string;
const controller = new AbortController();
const send = vi.fn(async () => {
  await delay(30);
  return {
    ok: true as const,
    providerMessageId: 'mock-kafka-acceptance',
    httpStatus: 200,
  };
});
const transports: Array<ReturnType<typeof createKafkaPublisher>> = [];
const accept = () =>
  createNotificationRepository(() => database).create({
    organizationId,
    recipient: 'kafka@example.com',
    subject: 'Synthetic',
    message: 'Never sent externally',
    channel: 'EMAIL',
  });
let closeWorkers: Array<() => Promise<void>> = [];
beforeAll(async () => {
  await ensureDeliveryTopic(config);
  await admin.connect();
});
beforeEach(async () => {
  organizationId = (
    await database.organization.create({
      data: { name: 'Kafka test ' + randomUUID() },
    })
  ).id;
  send.mockClear();
});
afterEach(async () => {
  await Promise.all(transports.splice(0).map((p) => p.close()));
  await database.notification.deleteMany({ where: { organizationId } });
  await database.organization.delete({ where: { id: organizationId } });
});
afterAll(async () => {
  controller.abort();
  await Promise.all(closeWorkers.map((close) => close()));
  await admin.deleteTopics({ topics: [config.topic] });
  await admin.disconnect();
  await database.$disconnect();
});
describe('real isolated Kafka transport with mock email delivery', () => {
  it('publishes and deduplicates with two consumer instances, then commits durable outcomes', async () => {
    closeWorkers = await Promise.all([
      startDeliveryWorker(database, config, { send }, controller.signal),
      startDeliveryWorker(database, config, { send }, controller.signal),
    ]);
    await Promise.all(Array.from({ length: 12 }, accept));
    const publisher = createKafkaPublisher(config);
    transports.push(publisher);
    const outbox = createOutboxService(
      createOutboxRepository(database),
      publisher,
      60_000,
    );
    while (await outbox.publishOne()) {
      /* drain this isolated test database */
    }
    const event = await database.outboxEvent.findFirstOrThrow({
      where: { organizationId },
    });
    await publisher.publish(deliveryEventSchema.parse(event.payload));
    await publisher.publish(deliveryEventSchema.parse(event.payload));
    await vi.waitFor(
      async () =>
        expect(
          await database.notification.count({
            where: { organizationId, status: 'SENT' },
          }),
        ).toBe(12),
      { timeout: 30_000, interval: 100 },
    );
    expect(send).toHaveBeenCalledTimes(12);
    expect(
      await database.deliveryAttempt.count({
        where: { notification: { organizationId } },
      }),
    ).toBe(12);
    await vi.waitFor(
      async () => {
        const offsets = await admin.fetchOffsets({
          groupId: config.groupId,
          topics: [config.topic],
        });
        expect(
          offsets
            .flatMap((t) => t.partitions)
            // Kafka reports -1 for partitions with no committed offset.
            .reduce((sum, p) => sum + Math.max(0, Number(p.offset)), 0),
        ).toBeGreaterThanOrEqual(14);
      },
      { timeout: 10_000, interval: 100 },
    );
  });
  it('recovers from unavailable Kafka and a publisher restart without losing the outbox row', async () => {
    const { notification } = await accept();
    const bad = createKafkaPublisher({ ...config, brokers: ['127.0.0.1:1'] });
    try {
      await expect(
        createOutboxService(
          createOutboxRepository(database),
          bad,
          60_000,
        ).publishOne(),
      ).rejects.toThrow();
    } finally {
      await bad.close();
    }
    expect(
      (
        await database.outboxEvent.findUniqueOrThrow({
          where: { notificationId: notification.id },
        })
      ).status,
    ).toBe('PENDING');
    const good = createKafkaPublisher(config);
    transports.push(good);
    await createOutboxService(
      createOutboxRepository(database),
      good,
      60_000,
    ).publishOne();
    await vi.waitFor(
      async () =>
        expect(
          (
            await database.notification.findUniqueOrThrow({
              where: { id: notification.id },
            })
          ).status,
        ).toBe('SENT'),
      { timeout: 20_000, interval: 100 },
    );
    expect(send).toHaveBeenCalledOnce();
  });
  it('stops publisher and workers gracefully without inventing successful delivery', async () => {
    let release!: () => void;
    const accepted = new Promise<void>((resolve) => {
      release = resolve;
    });
    send.mockImplementationOnce(async () => {
      await accepted;
      return { ok: true, providerMessageId: 'mock-graceful', httpStatus: 200 };
    });
    const { notification } = await accept();
    const stop = new AbortController();
    const publisher = runOutboxPublisher(database, config, stop.signal);
    await vi.waitFor(
      async () =>
        expect(
          (
            await database.notification.findUniqueOrThrow({
              where: { id: notification.id },
            })
          ).status,
        ).toBe('PROCESSING'),
      { timeout: 20_000, interval: 100 },
    );
    stop.abort();
    await publisher;
    controller.abort();
    let closed = false;
    const draining = Promise.all(closeWorkers.map((close) => close())).then(
      () => {
        closed = true;
      },
    );
    await delay(50);
    expect(closed).toBe(false);
    release();
    await draining;
    closeWorkers = [];
    expect(
      (
        await database.notification.findUniqueOrThrow({
          where: { id: notification.id },
        })
      ).status,
    ).toBe('SENT');
    expect(
      await database.notification.count({
        where: { organizationId, status: 'PROCESSING' },
      }),
    ).toBe(0);
  });
});
