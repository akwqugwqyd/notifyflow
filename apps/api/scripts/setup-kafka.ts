import { readMessagingConfig } from '../src/messaging/config.js';
import { ensureDeliveryTopic } from '../src/messaging/kafka.js';
try {
  await ensureDeliveryTopic(readMessagingConfig());
  console.info(
    'Notification delivery topic ready (6 partitions, replication factor 1)',
  );
} catch {
  console.error(
    'Kafka topic setup failed; check KAFKA_BROKERS and broker availability',
  );
  process.exitCode = 1;
}
