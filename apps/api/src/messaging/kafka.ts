import { Kafka, logLevel } from 'kafkajs';
import type { MessagingConfig } from './config.js';
import { isDeadLetterEvent, type OutboxPayload } from './event.js';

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
    async publish(event: OutboxPayload) {
      await producer.connect();
      await producer.send({
        topic: isDeadLetterEvent(event) ? config.deadLetterTopic : config.topic,
        acks: -1,
        timeout: 10_000,
        messages: [{ key: event.notificationId, value: JSON.stringify(event) }],
      });
    },
    close: () => producer.disconnect(),
  };
}
export async function ensureMessagingTopics(config: MessagingConfig) {
  const admin = createKafka(config).admin();
  try {
    await admin.connect();
    await admin.createTopics({
      waitForLeaders: true,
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
  } finally {
    await admin.disconnect();
  }
}
