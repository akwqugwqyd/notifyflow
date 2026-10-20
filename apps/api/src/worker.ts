import { getDatabase, disconnectDatabase } from './database.js';
import { readMessagingConfig } from './messaging/config.js';
import { startDeliveryWorker } from './messaging/runtime.js';
import { createResendProvider } from './services/email-provider.js';

const stop = new AbortController();
const shutdown = () => {
  stop.abort();
  setTimeout(() => process.exit(1), 30_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
let close: Awaited<ReturnType<typeof startDeliveryWorker>> | undefined;
try {
  await getDatabase().$queryRaw`SELECT 1`;
  close = await startDeliveryWorker(
    getDatabase(),
    readMessagingConfig(),
    createResendProvider(),
    stop.signal,
  );
  console.info('Notification worker started');
  if (!stop.signal.aborted)
    await Promise.race([
      close.failure,
      new Promise<void>((resolve) =>
        stop.signal.addEventListener('abort', () => resolve(), { once: true }),
      ),
    ]);
} catch {
  console.error('Notification worker failed');
  process.exitCode = 1;
} finally {
  stop.abort();
  await close?.();
  await disconnectDatabase();
}
