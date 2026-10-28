import { readMessagingConfig } from './messaging/config.js';
import { ensureMessagingTopics } from './messaging/kafka.js';
import { kafkaDiagnostics } from './messaging/diagnostics.js';
try {
  await ensureMessagingTopics(readMessagingConfig());
  console.info(
    'Notification delivery and dead-letter topics ready (6 partitions each, replication factor 1)',
  );
} catch (error) {
  console.error(
    'Kafka topic setup failed; check the diagnostic category and stage',
    kafkaDiagnostics(error),
  );
  process.exitCode = 1;
}
