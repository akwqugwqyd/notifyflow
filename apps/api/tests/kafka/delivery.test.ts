import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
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
  ensureMessagingTopics,
} from '../../src/messaging/kafka.js';
import {
  startDeliveryWorker,
  runOutboxPublisher,
} from '../../src/messaging/runtime.js';
import { deliveryEventSchema } from '../../src/messaging/event.js';

if (process.env.TEST_KAFKA_BROKERS !== '127.0.0.1:19092')
  throw new Error('Kafka tests require the isolated test broker');

// Each case owns its topic/group, organization, callbacks and worker lifetimes.
// A timed-out case must never resume work using another case's mutable fixture.
async function withFixture(
  signal: AbortSignal,
  test: (fixture: {
    database: ReturnType<typeof createDatabase>;
    config: ReturnType<typeof readMessagingConfig>;
    organizationId: string;
    send: ReturnType<
      typeof vi.fn<
        () => Promise<{
          ok: true;
          providerMessageId: string;
          httpStatus: number;
        }>
      >
    >;
    accept: () => ReturnType<
      ReturnType<typeof createNotificationRepository>['create']
    >;
    publisher: (brokers?: string[]) => ReturnType<typeof createKafkaPublisher>;
    startWorkers: (count: number) => Promise<void>;
    stop: AbortController;
    closeWorkers: () => Promise<void>;
    startPublisher: () => void;
    stopPublisher: () => Promise<void>;
    admin: ReturnType<ReturnType<typeof createKafka>['admin']>;
  }) => Promise<void>,
) {
  const database = createDatabase(readTestDatabaseUrl());
  const id = randomUUID();
  const config = readMessagingConfig({
    KAFKA_BROKERS: process.env.TEST_KAFKA_BROKERS,
    KAFKA_TOPIC: 'notifyflow.test.' + id,
    KAFKA_GROUP_ID: 'notifyflow.test.' + id,
  });
  const admin = createKafka(config).admin();
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal.addEventListener('abort', abort, { once: true });
  const send = vi.fn(async () => {
    await delay(30);
    return {
      ok: true as const,
      providerMessageId: 'mock-kafka-acceptance',
      httpStatus: 200,
    };
  });
  const workers: Array<Awaited<ReturnType<typeof startDeliveryWorker>>> = [];
  const transports: Array<ReturnType<typeof createKafkaPublisher>> = [];
  const publishing: Promise<void>[] = [];
  const closeWorkers = async () => {
    await Promise.all(workers.splice(0).map((close) => close()));
  };
  let organizationId: string | undefined;
  try {
    await ensureMessagingTopics(config);
    await admin.connect();
    organizationId = (
      await database.organization.create({ data: { name: 'Kafka test ' + id } })
    ).id;
    const scope = organizationId;
    await test({
      database,
      config,
      organizationId: scope,
      send,
      stop,
      admin,
      closeWorkers,
      accept: () => {
        signal.throwIfAborted();
        return createNotificationRepository(() => database).create({
          organizationId: scope,
          recipient: 'kafka@example.com',
          subject: 'Synthetic',
          message: 'Never sent externally',
          channel: 'EMAIL',
        });
      },
      publisher: (brokers) => {
        const transport = createKafkaPublisher(
          brokers ? { ...config, brokers } : config,
        );
        transports.push(transport);
        return transport;
      },
      startWorkers: async (count) => {
        await Promise.all(
          Array.from({ length: count }, async () => {
            workers.push(
              await startDeliveryWorker(
                database,
                config,
                { send },
                stop.signal,
              ),
            );
          }),
        );
        signal.throwIfAborted();
      },
      startPublisher: () => {
        publishing.push(
          runOutboxPublisher(database, config, stop.signal, undefined, scope),
        );
      },
      stopPublisher: async () => {
        await Promise.all(publishing);
      },
    });
  } finally {
    stop.abort();
    await Promise.all(publishing);
    await closeWorkers();
    await Promise.all(transports.map((transport) => transport.close()));
    if (organizationId) {
      await database.notification.deleteMany({ where: { organizationId } });
      await database.organization.delete({ where: { id: organizationId } });
    }
    try {
      await admin.deleteTopics({
        topics: [config.topic, config.deadLetterTopic],
      });
    } finally {
      await admin.disconnect();
      await database.$disconnect();
      signal.removeEventListener('abort', abort);
    }
  }
}

describe('real isolated Kafka transport with mock email delivery', () => {
  it('publishes and deduplicates with two consumer instances, then commits durable outcomes', async ({
    signal,
  }) =>
    withFixture(signal, async (f) => {
      await f.startWorkers(2);
      await Promise.all(Array.from({ length: 12 }, () => f.accept()));
      const publisher = f.publisher();
      const outbox = createOutboxService(
        createOutboxRepository(f.database, f.organizationId),
        publisher,
        60_000,
      );
      while (await outbox.publishOne()) {
        signal.throwIfAborted();
      }
      const event = await f.database.outboxEvent.findFirstOrThrow({
        where: { organizationId: f.organizationId },
      });
      await publisher.publish(deliveryEventSchema.parse(event.payload));
      await publisher.publish(deliveryEventSchema.parse(event.payload));
      await vi.waitFor(
        async () =>
          expect(
            await f.database.notification.count({
              where: { organizationId: f.organizationId, status: 'SENT' },
            }),
          ).toBe(12),
        { timeout: 30_000, interval: 100 },
      );
      expect(f.send).toHaveBeenCalledTimes(12);
      expect(
        await f.database.deliveryAttempt.count({
          where: { notification: { organizationId: f.organizationId } },
        }),
      ).toBe(12);
      await vi.waitFor(
        async () => {
          const offsets = await f.admin.fetchOffsets({
            groupId: f.config.groupId,
            topics: [f.config.topic],
          });
          expect(
            offsets
              .flatMap((topic) => topic.partitions)
              .reduce((sum, p) => sum + Math.max(0, Number(p.offset)), 0),
          ).toBeGreaterThanOrEqual(14);
        },
        { timeout: 10_000, interval: 100 },
      );
    }));
  it('recovers from unavailable Kafka and a publisher restart without losing the outbox row', async ({
    signal,
  }) =>
    withFixture(signal, async (f) => {
      await f.startWorkers(1);
      const { notification } = await f.accept();
      const bad = f.publisher(['127.0.0.1:1']);
      await expect(
        createOutboxService(
          createOutboxRepository(f.database, f.organizationId),
          bad,
          60_000,
        ).publishOne(),
      ).rejects.toThrow();
      expect(
        (
          await f.database.outboxEvent.findFirstOrThrow({
            where: { notificationId: notification.id, attemptNumber: 1 },
          })
        ).status,
      ).toBe('PENDING');
      const recovered = createOutboxService(
        createOutboxRepository(f.database, f.organizationId),
        f.publisher(),
        60_000,
      );
      await vi.waitFor(
        async () => expect(await recovered.publishOne()).toBe(true),
        { timeout: 5_000, interval: 100 },
      );
      await vi.waitFor(
        async () =>
          expect(
            (
              await f.database.notification.findUniqueOrThrow({
                where: { id: notification.id },
              })
            ).status,
          ).toBe('SENT'),
        { timeout: 20_000, interval: 100 },
      );
      expect(f.send).toHaveBeenCalledOnce();
    }));
  it('stops publisher and workers gracefully without inventing successful delivery', async ({
    signal,
  }) =>
    withFixture(signal, async (f) => {
      await f.startWorkers(1);
      let release!: () => void;
      const accepted = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.send.mockImplementationOnce(async () => {
        await accepted;
        return {
          ok: true,
          providerMessageId: 'mock-graceful',
          httpStatus: 200,
        };
      });
      try {
        const { notification } = await f.accept();
        f.startPublisher();
        await vi.waitFor(
          async () =>
            expect(
              (
                await f.database.notification.findUniqueOrThrow({
                  where: { id: notification.id },
                })
              ).status,
            ).toBe('PROCESSING'),
          { timeout: 20_000, interval: 100 },
        );
        f.stop.abort();
        await f.stopPublisher();
        let closed = false;
        const draining = f.closeWorkers().then(() => {
          closed = true;
        });
        await delay(50);
        expect(closed).toBe(false);
        release();
        await draining;
        expect(
          (
            await f.database.notification.findUniqueOrThrow({
              where: { id: notification.id },
            })
          ).status,
        ).toBe('SENT');
        expect(
          await f.database.notification.count({
            where: { organizationId: f.organizationId, status: 'PROCESSING' },
          }),
        ).toBe(0);
      } finally {
        release();
      }
    }));
});
