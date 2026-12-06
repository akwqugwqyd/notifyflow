import { setTimeout as delay } from 'node:timers/promises';
import { newPoisonMessageEvent, type PoisonMessageEvent } from './event.js';
import { createKafka, createKafkaPublisher } from './kafka.js';
import type { MessagingConfig } from './config.js';
import {
  KafkaDiagnosticError,
  kafkaContext,
  kafkaDiagnostics,
} from './diagnostics.js';
import { classifyDeliveryError, parseDeliveryEvent } from './poison.js';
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
  const outboxRepository = createOutboxRepository(database, organizationId);
  const service = createOutboxService(
    outboxRepository,
    transport ?? kafka!,
    config.outboxLeaseMs,
  );
  const retentionMs = config.outboxRetentionHours * 60 * 60 * 1000;
  let lastPruneAt = 0;
  try {
    while (!signal.aborted) {
      if (retentionMs > 0 && Date.now() - lastPruneAt >= 300_000) {
        lastPruneAt = Date.now();
        await outboxRepository
          .prunePublished(retentionMs)
          .catch(() =>
            console.error('Outbox retention cleanup unavailable; will retry'),
          );
      }
      try {
        if (!(await service.publishOne())) await wait(config.pollMs, signal);
      } catch (error) {
        console.error(
          'Outbox publication unavailable; durable event retained',
          {
            stage: 'outbox-publication',
            ...kafkaDiagnostics(error),
          },
        );
        await wait(1_000, signal);
      }
    }
  } finally {
    await kafka?.close();
  }
}
export type DeadLetterPublisher = {
  publish(event: PoisonMessageEvent): Promise<void>;
  close?: () => Promise<void>;
};

export async function startDeliveryWorker(
  database: PrismaClient,
  config: MessagingConfig,
  provider: EmailProvider,
  signal: AbortSignal,
  deadLetterTransport?: DeadLetterPublisher,
) {
  const repository = createDeliveryRepository(database, config.retry);
  const service = createDeliveryService(
    repository,
    provider,
    config.claimLeaseMs,
  );
  const ownedDlqPublisher = deadLetterTransport
    ? undefined
    : createKafkaPublisher(config);
  const dlqPublisher = deadLetterTransport ?? ownedDlqPublisher!;
  const consumer = createKafka(config).consumer({
    groupId: config.groupId,
    sessionTimeout: 30_000,
    rebalanceTimeout: 30_000,
    heartbeatInterval: 3_000,
    allowAutoTopicCreation: false,
  });
  const context = kafkaContext(config);
  let stage = 'consumer-connect';
  console.info('Kafka consumer starting', context);
  let joined = false;
  let lastHeartbeat = 0;
  consumer.on(consumer.events.GROUP_JOIN, () => {
    stage = 'consumer-running';
    joined = true;
    lastHeartbeat = Date.now();
    console.info('Kafka consumer group joined', context);
  });
  consumer.on(consumer.events.HEARTBEAT, () => {
    lastHeartbeat = Date.now();
  });
  consumer.on(consumer.events.REBALANCING, () => {
    stage = 'consumer-rebalancing';
    joined = false;
    console.info('Kafka consumer rebalancing', context);
  });
  consumer.on(consumer.events.DISCONNECT, () => {
    stage = 'consumer-disconnected';
    joined = false;
  });
  consumer.on(consumer.events.STOP, () => {
    stage = 'consumer-stopped';
    joined = false;
  });
  consumer.on(consumer.events.REQUEST_TIMEOUT, ({ payload }) => {
    console.error('Kafka consumer request timed out', {
      ...context,
      stage,
      ...kafkaDiagnostics(
        Object.assign(new Error('Kafka request timeout'), {
          name: 'KafkaJSRequestTimeoutError',
          broker: payload.broker,
        }),
      ),
    });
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
    console.error('Kafka consumer stopped', {
      ...context,
      stage,
      restarting: payload.restart,
      ...kafkaDiagnostics(payload.error),
    });
    stage = 'consumer-crashed';
    if (!payload.restart && !signal.aborted)
      fail(
        new KafkaDiagnosticError('consumer-crash', 'unknown', payload.error),
      );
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
    let attempt = 0;
    while (!signal.aborted) {
      try {
        stage = 'consumer-connect';
        await consumer.connect();
        stage = 'consumer-subscribe';
        await consumer.subscribe({ topic: config.topic, fromBeginning: true });
        break;
      } catch (error) {
        console.error('Kafka consumer unavailable; retrying', {
          ...context,
          stage,
          attempt: ++attempt,
          retryInMs: 1_000,
          ...kafkaDiagnostics(error),
        });
        await wait(1_000, signal);
      }
    }
    if (!signal.aborted) {
      stage = 'consumer-group-join';
      console.info('Kafka consumer subscription ready; joining group', context);
      await consumer.run({
        autoCommit: false,
        partitionsConsumedConcurrently: config.concurrency,
        eachMessage: async ({ topic, partition, message, heartbeat }) => {
          let busyDelayMs = 250;
          while (!signal.aborted) {
            try {
              const event = parseDeliveryEvent(message.value);
              const result = await service.process(event);
              await heartbeat();
              if (result === 'busy') {
                await wait(busyDelayMs, signal);
                await heartbeat();
                busyDelayMs = Math.min(2_000, busyDelayMs * 2);
                continue;
              }
              console.info(
                JSON.stringify({
                  event: 'delivery_event_handled',
                  notificationId: event.notificationId,
                  organizationId: event.organizationId,
                  eventId: event.eventId,
                  outcome: result,
                }),
              );
              await consumer.commitOffsets([
                {
                  topic,
                  partition,
                  offset: (BigInt(message.offset) + 1n).toString(),
                },
              ]);
              return;
            } catch (error) {
              const classified = classifyDeliveryError(error);
              if (classified.kind === 'poison') {
                const parsedTs = Number(message.timestamp);
                const timestamp =
                  Number.isFinite(parsedTs) && parsedTs > 0
                    ? new Date(parsedTs).toISOString()
                    : new Date().toISOString();
                const quarantine = newPoisonMessageEvent({
                  topic,
                  partition,
                  offset: message.offset,
                  timestamp,
                  errorCategory: classified.poison.category,
                  ...classified.poison.identifiers,
                });
                console.error('Quarantining non-retriable delivery event', {
                  topic,
                  partition,
                  offset: message.offset,
                  errorCategory: classified.poison.category,
                  ...classified.poison.identifiers,
                });
                try {
                  await dlqPublisher.publish(quarantine);
                  await heartbeat();
                  await consumer.commitOffsets([
                    {
                      topic,
                      partition,
                      offset: (BigInt(message.offset) + 1n).toString(),
                    },
                  ]);
                  return;
                } catch (dlqError) {
                  console.error(
                    'Quarantine DLQ publication unavailable; retrying without committing offset',
                    {
                      topic,
                      partition,
                      offset: message.offset,
                      ...kafkaDiagnostics(dlqError),
                    },
                  );
                  await wait(1_000, signal);
                  await heartbeat();
                  continue;
                }
              }
              // Never acknowledge transient DB errors, network timeouts, or unknown errors.
              console.error(
                'Delivery event not acknowledged; retrying without an automatic resend',
              );
              await wait(1_000, signal);
              await heartbeat();
            }
          }
        },
      });
    }
  } catch (error) {
    console.error('Kafka consumer startup failed', {
      ...context,
      stage,
      ...kafkaDiagnostics(error),
    });
    clearInterval(timer);
    await ownedDlqPublisher?.close();
    await consumer.disconnect();
    throw error;
  }
  return Object.assign(
    async () => {
      clearInterval(timer);
      await consumer.stop();
      await recovery;
      await ownedDlqPublisher?.close();
      await consumer.disconnect();
    },
    {
      failure,
      isReady: () =>
        joined && !signal.aborted && Date.now() - lastHeartbeat < 30_000,
      checkReady: () => {
        if (!joined || signal.aborted)
          throw new KafkaDiagnosticError(stage, 'consumer-not-joined');
        if (Date.now() - lastHeartbeat >= 30_000)
          throw new KafkaDiagnosticError(stage, 'heartbeat-stale');
      },
    },
  );
}
