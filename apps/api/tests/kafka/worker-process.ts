// Test-only process entrypoint. Never accepts a real provider implementation.
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import { startDeliveryWorker } from '../../src/messaging/runtime.js';
import { createDeliveryRepository } from '../../src/repositories/delivery-repository.js';
import { deliveryEventSchema } from '../../src/messaging/event.js';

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
if (process.env.WORKER_TEST_CLAIM_AND_EXIT) {
  // Deterministic process-crash boundary, without a hook in production runtime:
  // commit the production claim, then exit before beginning provider invocation.
  const row = await database.outboxEvent.findFirstOrThrow({
    where: {
      notificationId: process.env.WORKER_TEST_CLAIM_AND_EXIT,
      attemptNumber: 1,
    },
  });
  const claim = await createDeliveryRepository(database).claim(
    deliveryEventSchema.parse(row.payload),
  );
  if (claim.kind !== 'claimed')
    throw new Error('Expected an unclaimed synthetic job');
  process.exit(87);
}
process.on('message', (message) => {
  if (message === 'stop') stop.abort();
});
process.on('disconnect', () => stop.abort());
const calls = new Map<string, number>();
const close = await startDeliveryWorker(
  database,
  readMessagingConfig(),
  {
    send: async (input) => {
      const count = (calls.get(input.id) ?? 0) + 1;
      calls.set(input.id, count);
      if (process.env.WORKER_TEST_FAIL_FIRST === '1' && count === 1) {
        process.send?.({ type: 'mock-rejected', notificationId: input.id });
        return {
          ok: false,
          errorCode: 'PROVIDER_HTTP_503',
          errorMessage: 'Synthetic temporary rejection',
          httpStatus: 503,
        };
      }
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
