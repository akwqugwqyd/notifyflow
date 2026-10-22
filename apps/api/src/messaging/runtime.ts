import { setTimeout as delay } from 'node:timers/promises';
import { deliveryEventSchema } from './event.js';
import { createKafka, createKafkaPublisher } from './kafka.js';
import type { MessagingConfig } from './config.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { EmailProvider } from '../services/email-provider.js';
import { createDeliveryRepository } from '../repositories/delivery-repository.js';
import { createOutboxRepository } from '../repositories/outbox-repository.js';
import { createDeliveryService } from '../services/delivery-service.js';
import {
  createOutboxService,
  type EventPublisher,
} from '../services/outbox-service.js';

async function wait(ms: number, signal: AbortSignal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
export async function runOutboxPublisher(
  database: PrismaClient,
  config: MessagingConfig,
  signal: AbortSignal,
  transport?: EventPublisher,
  organizationId?: string,
) {
  const kafka = transport ? undefined : createKafkaPublisher(config);
  const service = createOutboxService(
    createOutboxRepository(database, organizationId),
    transport ?? kafka!,
    config.outboxLeaseMs,
  );
  try {
    while (!signal.aborted) {
      try {
        if (!(await service.publishOne())) await wait(config.pollMs, signal);
      } catch {
        console.error('Outbox publication unavailable; durable event retained');
        await wait(1_000, signal);
      }
    }
  } finally {
    await kafka?.close();
  }
}
export async function startDeliveryWorker(
  database: PrismaClient,
  config: MessagingConfig,
  provider: EmailProvider,
  signal: AbortSignal,
) {
  const repository = createDeliveryRepository(database, config.retry);
  const service = createDeliveryService(
    repository,
    provider,
    config.claimLeaseMs,
  );
  const consumer = createKafka(config).consumer({
    groupId: config.groupId,
    sessionTimeout: 30_000,
    rebalanceTimeout: 30_000,
    heartbeatInterval: 3_000,
    allowAutoTopicCreation: false,
  });
  let joined = false;
  let lastHeartbeat = 0;
  consumer.on(consumer.events.GROUP_JOIN, () => {
    joined = true;
    lastHeartbeat = Date.now();
  });
  consumer.on(consumer.events.HEARTBEAT, () => {
    lastHeartbeat = Date.now();
  });
  consumer.on(consumer.events.REBALANCING, () => {
    joined = false;
  });
  consumer.on(consumer.events.DISCONNECT, () => {
    joined = false;
  });
  consumer.on(consumer.events.STOP, () => {
    joined = false;
  });
  let fail!: (error: Error) => void;
  const failure = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // Surface fatal consumer stops to the process owner. Retriable broker failures
  // are reconnected by KafkaJS; do not leave a dead consumer silently running.
  void failure.catch(() => undefined);
  consumer.on(consumer.events.CRASH, ({ payload }) => {
    joined = false;
    console.error('Kafka consumer stopped', { restarting: payload.restart });
    if (!payload.restart && !signal.aborted)
      fail(new Error('Kafka consumer requires restart'));
  });
  let recovery: Promise<unknown> = Promise.resolve();
  let recovering = false;
  const recover = () => {
    if (recovering) return recovery;
    recovering = true;
    recovery = repository
      .detectStale(config.claimLeaseMs)
      .catch(() => console.error('Stale-claim scan unavailable; will retry'))
      .finally(() => {
        recovering = false;
      });
    return recovery;
  };
  await recover();
  const timer = setInterval(() => {
    void recover();
  }, 5_000);
  timer.unref();
  try {
    while (!signal.aborted) {
      try {
        await consumer.connect();
        await consumer.subscribe({ topic: config.topic, fromBeginning: true });
        break;
      } catch {
        console.error('Kafka consumer unavailable; retrying');
        await wait(1_000, signal);
      }
    }
    if (!signal.aborted)
      await consumer.run({
        autoCommit: false,
        partitionsConsumedConcurrently: config.concurrency,
        eachMessage: async ({ topic, partition, message, heartbeat }) => {
          while (!signal.aborted) {
            try {
              const event = deliveryEventSchema.parse(
                JSON.parse(message.value?.toString() ?? 'null'),
              );
              const result = await service.process(event);
              await heartbeat();
              if (result === 'busy') {
                await wait(250, signal);
                continue;
              }
              await consumer.commitOffsets([
                {
                  topic,
                  partition,
                  offset: (BigInt(message.offset) + 1n).toString(),
                },
              ]);
              return;
            } catch {
              // Never acknowledge DB errors, malformed events, or uncertain writes.
              console.error(
                'Delivery event not acknowledged; retrying without an automatic resend',
              );
              await wait(1_000, signal);
              await heartbeat();
            }
          }
        },
      });
  } catch (error) {
    clearInterval(timer);
    await consumer.disconnect();
    throw error;
  }
  return Object.assign(
    async () => {
      clearInterval(timer);
      await consumer.stop();
      await recovery;
      await consumer.disconnect();
    },
    {
      failure,
      isReady: () =>
        joined && !signal.aborted && Date.now() - lastHeartbeat < 30_000,
    },
  );
}
