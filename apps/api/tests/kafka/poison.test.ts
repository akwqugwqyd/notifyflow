import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { createDatabase } from '../../src/database.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import {
  deliveryEventType,
  poisonMessageEventSchema,
  type PoisonMessageEvent,
} from '../../src/messaging/event.js';
import {
  createKafka,
  createKafkaPublisher,
  ensureMessagingTopics,
} from '../../src/messaging/kafka.js';
import {
  runOutboxPublisher,
  startDeliveryWorker,
  type DeadLetterPublisher,
} from '../../src/messaging/runtime.js';
import { createNotificationRepository } from '../../src/repositories/notification-repository.js';

if (process.env.TEST_KAFKA_BROKERS !== '127.0.0.1:19092')
  throw new Error(
    'Kafka poison-message tests require the isolated test broker',
  );

async function withPoisonFixture(
  signal: AbortSignal,
  run: (ctx: {
    database: ReturnType<typeof createDatabase>;
    config: ReturnType<typeof readMessagingConfig>;
    organizationId: string;
    sendRaw: (key: string, value: string, partition?: number) => Promise<void>;
    acceptNotification: () => ReturnType<
      ReturnType<typeof createNotificationRepository>['create']
    >;
    startWorker: (dlq?: DeadLetterPublisher) => Promise<void>;
    startPublisher: () => void;
    deadLetters: PoisonMessageEvent[];
    sentCount: () => number;
  }) => Promise<void>,
) {
  const database = createDatabase(readTestDatabaseUrl());
  const id = randomUUID();
  const config = readMessagingConfig({
    KAFKA_BROKERS: process.env.TEST_KAFKA_BROKERS,
    KAFKA_TOPIC: 'notifyflow.poison.test.' + id,
    KAFKA_GROUP_ID: 'notifyflow.poison.test.' + id,
    OUTBOX_POLL_MS: '100',
  });
  const kafka = createKafka(config);
  const admin = kafka.admin();
  const rawProducer = kafka.producer({ allowAutoTopicCreation: false });
  const observer = kafka.consumer({ groupId: config.groupId + '.observer' });
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal.addEventListener('abort', abort, { once: true });

  const deadLetters: PoisonMessageEvent[] = [];
  let delivered = 0;
  const workers: Array<Awaited<ReturnType<typeof startDeliveryWorker>>> = [];
  const publishing: Promise<void>[] = [];
  let organizationId: string | undefined;

  try {
    await ensureMessagingTopics(config);
    await admin.connect();
    await rawProducer.connect();
    await observer.connect();
    await observer.subscribe({
      topic: config.deadLetterTopic,
      fromBeginning: true,
    });
    await observer.run({
      eachMessage: async ({ message }) => {
        deadLetters.push(
          poisonMessageEventSchema.parse(JSON.parse(message.value!.toString())),
        );
      },
    });
    organizationId = (
      await database.organization.create({
        data: { name: 'Kafka poison test ' + id },
      })
    ).id;
    const scope = organizationId;
    await run({
      database,
      config,
      organizationId: scope,
      deadLetters,
      sentCount: () => delivered,
      sendRaw: async (key, value, partition = 0) => {
        await rawProducer.send({
          topic: config.topic,
          acks: -1,
          messages: [{ key, value, partition }],
        });
      },
      acceptNotification: () =>
        createNotificationRepository(() => database).create({
          organizationId: scope,
          recipient: 'healthy@example.com',
          subject: 'Healthy notification',
          message: 'Must be delivered after poison',
          channel: 'EMAIL',
        }),
      startWorker: async (dlq) => {
        workers.push(
          await startDeliveryWorker(
            database,
            config,
            {
              send: async () => {
                delivered++;
                return {
                  ok: true as const,
                  providerMessageId: 'mock-poison-recovery',
                  httpStatus: 200,
                };
              },
            },
            stop.signal,
            dlq,
          ),
        );
      },
      startPublisher: () => {
        publishing.push(
          runOutboxPublisher(database, config, stop.signal, undefined, scope),
        );
      },
    });
  } finally {
    stop.abort();
    await Promise.all(publishing);
    await Promise.all(workers.map((close) => close()));
    await observer.disconnect();
    await rawProducer.disconnect();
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

describe('real Kafka poison-message handling', () => {
  it('quarantines malformed JSON, invalid schema, unknown event type, and identity mismatch without blocking valid messages or leaking PII', async ({
    signal,
  }) =>
    withPoisonFixture(signal, async (f) => {
      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const { notification } = await f.acceptNotification();
        const outbox = await f.database.outboxEvent.findFirstOrThrow({
          where: { notificationId: notification.id },
        });
        const piiEmail = 'leak-check@example.com';

        // Publish all 4 permanent poison variants to partition 0.
        await f.sendRaw(
          notification.id,
          `{"recipient":"${piiEmail}","broken":`,
          0,
        );
        await f.sendRaw(
          notification.id,
          JSON.stringify({
            version: 2,
            eventType: deliveryEventType,
            eventId: randomUUID(),
            recipient: piiEmail,
          }),
          0,
        );
        await f.sendRaw(
          notification.id,
          JSON.stringify({
            version: 99,
            eventType: 'notification.unknown.v99',
            eventId: randomUUID(),
            notificationId: notification.id,
            organizationId: f.organizationId,
            recipient: piiEmail,
          }),
          0,
        );
        await f.sendRaw(
          notification.id,
          JSON.stringify({
            version: 2,
            eventType: deliveryEventType,
            eventId: outbox.id,
            notificationId: randomUUID(),
            organizationId: f.organizationId,
            attemptNumber: 1,
          }),
          0,
        );

        await f.startWorker();
        f.startPublisher();

        await vi.waitFor(
          async () => {
            const current = await f.database.notification.findUnique({
              where: { id: notification.id },
            });
            expect(current?.status).toBe('SENT');
            expect(f.deadLetters.length).toBe(4);
          },
          { timeout: 25_000, interval: 150 },
        );

        expect(f.deadLetters.map((item) => item.errorCategory)).toEqual([
          'malformed-json',
          'invalid-schema',
          'unknown-event-type',
          'unrecognized-event',
        ]);
        for (const dlq of f.deadLetters) {
          expect(dlq.topic).toBe(f.config.topic);
          expect(dlq.partition).toBe(0);
          expect(JSON.stringify(dlq)).not.toContain(piiEmail);
        }
        for (const call of errorSpy.mock.calls) {
          expect(JSON.stringify(call)).not.toContain(piiEmail);
        }
        expect(f.sentCount()).toBe(1);
      } finally {
        errorSpy.mockRestore();
      }
    }));

  it('does not commit offset when DLQ publication fails and retries transient DB errors before delivering', async ({
    signal,
  }) =>
    withPoisonFixture(signal, async (f) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const realDlq = createKafkaPublisher(f.config);
        let dlqFailures = 0;
        const flakyDlq: DeadLetterPublisher = {
          publish: async (event) => {
            if (dlqFailures === 0) {
              dlqFailures++;
              throw new Error('Synthetic DLQ broker unavailable');
            }
            await realDlq.publish(event);
          },
          close: () => realDlq.close(),
        };

        await f.sendRaw('poison-key', '{not-json', 0);
        const { notification } = await f.acceptNotification();

        // Simulate one transient DB failure during worker claim before healthy delivery.
        const originalTx = f.database.$transaction.bind(f.database);
        let dbFailures = 0;
        vi.spyOn(f.database, '$transaction').mockImplementation(((
          ...args: Parameters<typeof originalTx>
        ) => {
          if (dbFailures === 0) {
            dbFailures++;
            return Promise.reject(new Error('ECONNREFUSED synthetic DB'));
          }
          return originalTx(...args);
        }) as typeof f.database.$transaction);

        await f.startWorker(flakyDlq);
        f.startPublisher();

        await vi.waitFor(
          async () => {
            const current = await f.database.notification.findUnique({
              where: { id: notification.id },
            });
            expect(current?.status).toBe('SENT');
            expect(f.deadLetters.length).toBe(1);
          },
          { timeout: 25_000, interval: 150 },
        );

        expect(dlqFailures).toBe(1);
        expect(dbFailures).toBe(1);
        expect(f.deadLetters[0]!.errorCategory).toBe('malformed-json');
        await delay(50);
        await realDlq.close();
      } finally {
        vi.restoreAllMocks();
      }
    }));
});
