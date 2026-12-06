import { readRetryPolicy } from '../services/retry-policy.js';
export function readMessagingConfig(env: NodeJS.ProcessEnv = process.env) {
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name] ?? String(fallback),
      value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`Invalid ${name}`);
    return value;
  };
  const brokers = (env.KAFKA_BROKERS ?? '127.0.0.1:9092').split(',');
  if (
    brokers.some(
      (broker) =>
        !/^[a-zA-Z0-9.-]+:[1-9]\d{0,4}$/.test(broker) ||
        Number(broker.split(':')[1]) > 65535,
    )
  )
    throw new Error('Invalid KAFKA_BROKERS');
  const topic = env.KAFKA_TOPIC ?? 'notifyflow.notification-delivery.v1';
  const groupId = env.KAFKA_GROUP_ID ?? 'notifyflow-delivery-v1';
  const deadLetterTopic = env.KAFKA_DEAD_LETTER_TOPIC ?? `${topic}.dead-letter`;
  if (
    ![topic, groupId, deadLetterTopic].every((value) =>
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,199}$/.test(value),
    )
  )
    throw new Error('Invalid Kafka topic or consumer group');
  if (topic === deadLetterTopic)
    throw new Error('Delivery and dead-letter topics must differ');
  return {
    brokers,
    topic,
    groupId,
    deadLetterTopic,
    retry: readRetryPolicy(env),
    concurrency: integer('WORKER_CONCURRENCY', 3, 1, 12),
    claimLeaseMs: integer('WORKER_CLAIM_LEASE_MS', 60_000, 30_000, 600_000),
    outboxLeaseMs: integer('OUTBOX_LEASE_MS', 60_000, 30_000, 600_000),
    pollMs: integer('OUTBOX_POLL_MS', 500, 100, 10_000),
    outboxRetentionHours: integer('OUTBOX_RETENTION_HOURS', 168, 0, 8_760),
  };
}
export type MessagingConfig = ReturnType<typeof readMessagingConfig>;
