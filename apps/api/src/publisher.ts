import { getDatabase, disconnectDatabase } from './database.js';
import { readMessagingConfig } from './messaging/config.js';
import { runOutboxPublisher } from './messaging/runtime.js';

const stop = new AbortController();
const shutdown = () => {
  stop.abort();
  setTimeout(() => process.exit(1), 30_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
try {
  await getDatabase().$queryRaw`SELECT 1`;
  console.info('Outbox publisher started');
  await runOutboxPublisher(getDatabase(), readMessagingConfig(), stop.signal);
} catch {
  console.error('Outbox publisher failed');
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
