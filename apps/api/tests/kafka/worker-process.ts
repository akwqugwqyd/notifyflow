// Test-only process entrypoint. Never accepts a real provider implementation.
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import { startDeliveryWorker } from '../../src/messaging/runtime.js';

if (
  !process.send ||
  process.env.KAFKA_BROKERS !== '127.0.0.1:19092' ||
  !process.env.KAFKA_TOPIC?.startsWith('notifyflow.test.')
)
  throw new Error(
    'Worker process fixture requires isolated test resources and IPC',
  );
const database = createDatabase(
  readTestDatabaseUrl({ TEST_DATABASE_URL: process.env.TEST_DATABASE_URL }),
);
const stop = new AbortController();
process.on('message', (message) => {
  if (message === 'stop') stop.abort();
});
process.on('disconnect', () => stop.abort());
const close = await startDeliveryWorker(
  database,
  readMessagingConfig(),
  {
    send: async (input) => {
      process.send?.({ type: 'mock-accepted', notificationId: input.id });
      if (process.env.WORKER_TEST_CRASH === '1') process.exit(86);
      return {
        ok: true,
        providerMessageId: 'mock-process-accepted',
        httpStatus: 200,
      };
    },
  },
  stop.signal,
);
process.send({ type: 'ready' });
try {
  if (!stop.signal.aborted)
    await Promise.race([
      close.failure,
      new Promise<void>((resolve) =>
        stop.signal.addEventListener('abort', () => resolve(), { once: true }),
      ),
    ]);
} finally {
  stop.abort();
  await close();
  await database.$disconnect();
}
