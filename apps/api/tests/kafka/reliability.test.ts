import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import {
  createKafka,
  createKafkaPublisher,
  ensureMessagingTopics,
} from '../../src/messaging/kafka.js';
import {
  runOutboxPublisher,
  startDeliveryWorker,
} from '../../src/messaging/runtime.js';
import { createNotificationRepository } from '../../src/repositories/notification-repository.js';
import {
  deadLetterEventSchema,
  deadLetterEventType,
  deliveryEventSchema,
} from '../../src/messaging/event.js';
import type { EmailProvider } from '../../src/services/email-provider.js';

if (process.env.TEST_KAFKA_BROKERS !== '127.0.0.1:19092')
  throw new Error('Reliability tests require isolated Kafka');

it('retries through real Kafka, publishes exhausted jobs to the DLQ, and tolerates duplicate delivery/dead-letter events', async () => {
  const database = createDatabase(readTestDatabaseUrl());
  const id = randomUUID();
  const config = readMessagingConfig({
    KAFKA_BROKERS: process.env.TEST_KAFKA_BROKERS,
    KAFKA_TOPIC: 'notifyflow.test.' + id,
    KAFKA_GROUP_ID: 'notifyflow.test.' + id,
    DELIVERY_RETRY_BASE_MS: '100',
    DELIVERY_RETRY_MAX_MS: '200',
    DELIVERY_RETRY_JITTER_RATIO: '0',
    OUTBOX_POLL_MS: '100',
  });
  const stop = new AbortController();
  const admin = createKafka(config).admin();
  const observer = createKafka(config).consumer({
    groupId: config.groupId + '.observer',
  });
  const publisher = createKafkaPublisher(config);
  const deadLetters: Array<ReturnType<typeof deadLetterEventSchema.parse>> = [];
  const calls = new Map<string, number>();
  const provider: EmailProvider = {
    send: async (input) => {
      const count = (calls.get(input.id) ?? 0) + 1;
      calls.set(input.id, count);
      if (
        input.subject === 'exhausted' ||
        (input.subject === 'transient' && count === 1)
      )
        return {
          ok: false,
          errorCode:
            input.subject === 'transient'
              ? 'PROVIDER_HTTP_429'
              : 'PROVIDER_HTTP_503',
          errorMessage: 'Synthetic confirmed rejection',
          httpStatus: input.subject === 'transient' ? 429 : 503,
        };
      if (input.subject === 'permanent')
        return {
          ok: false,
          errorCode: 'PROVIDER_HTTP_422',
          errorMessage: 'Synthetic invalid request',
          httpStatus: 422,
        };
      if (input.subject === 'unknown')
        return {
          ok: false,
          errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
          errorMessage: 'Synthetic uncertain outcome',
        };
      return {
        ok: true,
        providerMessageId: 'mock-' + input.id,
        httpStatus: 200,
      };
    },
  };
  let organizationId: string | undefined;
  let workers: Array<Awaited<ReturnType<typeof startDeliveryWorker>>> = [];
  let publishing: Promise<void> = Promise.resolve();
  try {
    await ensureMessagingTopics(config);
    await admin.connect();
    await observer.connect();
    await observer.subscribe({
      topic: config.deadLetterTopic,
      fromBeginning: true,
    });
    await observer.run({
      eachMessage: async ({ message }) => {
        deadLetters.push(
          deadLetterEventSchema.parse(JSON.parse(message.value!.toString())),
        );
      },
    });
    organizationId = (
      await database.organization.create({
        data: { name: 'Kafka reliability ' + id },
      })
    ).id;
    const repository = createNotificationRepository(() => database);
    const jobs = await Promise.all(
      ['normal', 'transient', 'exhausted', 'permanent', 'unknown'].map(
        (subject) =>
          repository.create({
            organizationId: organizationId!,
            recipient: 'mock@example.com',
            subject,
            message: 'No external email',
            channel: 'EMAIL',
            maxAttempts: 3,
          }),
      ),
    );
    workers = await Promise.all([
      startDeliveryWorker(database, config, provider, stop.signal),
      startDeliveryWorker(database, config, provider, stop.signal),
    ]);
    publishing = runOutboxPublisher(
      database,
      config,
      stop.signal,
      undefined,
      organizationId,
    );
    await vi.waitFor(
      async () =>
        expect(
          await database.notification.count({
            where: {
              organizationId: organizationId!,
              status: { in: ['PENDING', 'PROCESSING'] },
            },
          }),
        ).toBe(0),
      { timeout: 25_000, interval: 100 },
    );
    const expected = ['SENT', 'SENT', 'FAILED', 'FAILED', 'UNKNOWN'];
    const counts = [1, 2, 3, 1, 1];
    for (const [index, job] of jobs.entries()) {
      expect(
        await database.notification.findUniqueOrThrow({
          where: { id: job.notification.id },
        }),
      ).toMatchObject({
        status: expected[index],
        attemptCount: counts[index],
        nextRetryAt: null,
      });
      expect(calls.get(job.notification.id)).toBe(counts[index]);
    }
    await vi.waitFor(() => expect(deadLetters).toHaveLength(1), {
      timeout: 10_000,
      interval: 100,
    });
    const dead = deadLetters[0]!;
    expect(dead).toMatchObject({
      notificationId: jobs[2]!.notification.id,
      attemptNumber: 3,
      lastErrorCode: 'PROVIDER_HTTP_503',
    });
    await publisher.publish(dead);
    await publisher.publish(dead);
    for (const job of [jobs[1]!, jobs[2]!]) {
      const initial = await database.outboxEvent.findFirstOrThrow({
        where: { notificationId: job.notification.id, attemptNumber: 1 },
      });
      await publisher.publish(deliveryEventSchema.parse(initial.payload));
    }
    await vi.waitFor(() => expect(deadLetters).toHaveLength(3), {
      timeout: 10_000,
      interval: 100,
    });
    await vi.waitFor(
      async () => {
        const offsets = await admin.fetchOffsets({
          groupId: config.groupId,
          topics: [config.topic],
        });
        expect(
          offsets
            .flatMap((topic) => topic.partitions)
            .reduce(
              (sum, partition) => sum + Math.max(0, Number(partition.offset)),
              0,
            ),
        ).toBeGreaterThanOrEqual(10);
      },
      { timeout: 10_000, interval: 100 },
    );
    expect([...calls.values()].reduce((a, b) => a + b, 0)).toBe(8);
    expect(new Set(deadLetters.map((event) => event.eventId)).size).toBe(1);
    expect(
      await database.outboxEvent.count({
        where: { organizationId, eventType: deadLetterEventType },
      }),
    ).toBe(1);
    expect(
      (
        await database.outboxEvent.findUniqueOrThrow({
          where: { id: dead.eventId },
        })
      ).status,
    ).toBe('PUBLISHED');
  } finally {
    stop.abort();
    await publishing;
    await Promise.all(workers.map((close) => close()));
    await observer.disconnect();
    await publisher.close();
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
    }
  }
}, 90_000);
