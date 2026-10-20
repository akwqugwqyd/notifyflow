import { readMessagingConfig } from '../src/messaging/config.js';
import { ensureMessagingTopics } from '../src/messaging/kafka.js';
try {
  await ensureMessagingTopics(readMessagingConfig());
  console.info(
    'Notification delivery and dead-letter topics ready (6 partitions each, replication factor 1)',
  );
} catch {
  console.error(
    'Kafka topic setup failed; check KAFKA_BROKERS and broker availability',
  );
  process.exitCode = 1;
}
