import { Kafka, logLevel } from 'kafkajs';
import type { MessagingConfig } from './config.js';
import { isDeadLetterEvent, type PublishedEvent } from './event.js';
import {
  assertTopicLeaders,
  KafkaDiagnosticError,
  kafkaContext,
  kafkaDiagnostics,
} from './diagnostics.js';

export function createKafka(
  config: MessagingConfig,
  probe?: { retries: number; requestTimeout: number },
) {
  // Do not let the library dump broker errors containing serialized payloads.
  return new Kafka({
    clientId: 'notifyflow',
    brokers: config.brokers,
    logLevel: logLevel.NOTHING,
    connectionTimeout: 3_000,
    requestTimeout: probe?.requestTimeout ?? 10_000,
    retry: {
      retries: probe?.retries ?? 5,
      initialRetryTime: 300,
      maxRetryTime: 3_000,
    },
  });
}
export function createKafkaPublisher(config: MessagingConfig) {
  const producer = createKafka(config).producer({
    idempotent: true,
    maxInFlightRequests: 1,
    allowAutoTopicCreation: false,
    retry: { retries: 5, initialRetryTime: 300, maxRetryTime: 3_000 },
  });
  return {
    async publish(event: PublishedEvent) {
      await producer.connect();
      const key =
        event.notificationId ??
        `${'topic' in event ? event.topic : 'unknown'}:${'partition' in event ? event.partition : 0}:${'offset' in event ? event.offset : event.eventId}`;
      await producer.send({
        topic: isDeadLetterEvent(event) ? config.deadLetterTopic : config.topic,
        acks: -1,
        timeout: 10_000,
        messages: [{ key, value: JSON.stringify(event) }],
      });
    },
    close: () => producer.disconnect(),
  };
}
export async function ensureMessagingTopics(config: MessagingConfig) {
  const admin = createKafka(config).admin();
  let stage = 'topic-setup-connect';
  let failed = false;
  try {
    await admin.connect();
    stage = 'topic-setup-create';
    await admin.createTopics({
      // KafkaJS 2.2.4's built-in leader wait only retries LEADER_NOT_AVAILABLE.
      // KRaft can also return UNKNOWN_TOPIC_OR_PARTITION just after creation.
      waitForLeaders: false,
      topics: [
        {
          topic: config.topic,
          numPartitions: 6,
          replicationFactor: 1,
          configEntries: [{ name: 'retention.ms', value: '604800000' }],
        },
        {
          topic: config.deadLetterTopic,
          numPartitions: 6,
          replicationFactor: 1,
          configEntries: [{ name: 'retention.ms', value: '604800000' }],
        },
      ],
    });
    const topics = [config.topic, config.deadLetterTopic];
    stage = 'topic-setup-metadata';
    const deadline = performance.now() + 30_000;
    let lastError: unknown;
    for (;;) {
      try {
        const metadata = await admin.fetchTopicMetadata({ topics });
        assertTopicLeaders(metadata, topics);
        console.info('Kafka topic metadata ready', kafkaContext(config));
        return;
      } catch (error) {
        const propagating =
          error instanceof KafkaDiagnosticError
            ? [
                'topic-missing-or-unknown',
                'leader-unavailable',
                'unknown',
              ].includes(error.category)
            : error instanceof Error &&
              'type' in error &&
              typeof error.type === 'string' &&
              [
                'UNKNOWN_TOPIC_OR_PARTITION',
                'LEADER_NOT_AVAILABLE',
                'NOT_LEADER_FOR_PARTITION',
              ].includes(error.type);
        if (!propagating) throw error;
        lastError = error;
      }
      if (performance.now() >= deadline)
        throw new Error(
          'Kafka topic leaders did not become ready within 30 seconds',
          { cause: lastError },
        );
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    failed = true;
    console.error('Kafka topic setup operation failed', {
      ...kafkaContext(config),
      stage,
      ...kafkaDiagnostics(error),
    });
    throw error;
  } finally {
    await admin.disconnect().catch((error: unknown) => {
      console.error(
        'Kafka topic setup disconnect failed',
        kafkaDiagnostics(error),
      );
      if (!failed) throw error;
    });
  }
}
