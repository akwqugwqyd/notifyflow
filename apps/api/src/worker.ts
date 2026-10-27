import { getDatabase, disconnectDatabase } from './database.js';
import { readMessagingConfig } from './messaging/config.js';
import { startDeliveryWorker } from './messaging/runtime.js';
import { createResendProvider } from './services/email-provider.js';
import {
  startProcessHealth,
  checkDatabaseReady,
  checkKafkaReady,
} from './services/readiness.js';

const stop = new AbortController();
const config = readMessagingConfig();
let health: Awaited<ReturnType<typeof startProcessHealth>>;
const shutdown = () => {
  if (stop.signal.aborted) return;
  stop.abort();
  health?.close();
  setTimeout(() => process.exit(1), 30_000).unref();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.once('disconnect', shutdown);
process.channel?.unref();
if (process.send && !process.connected) shutdown();
let close: Awaited<ReturnType<typeof startDeliveryWorker>> | undefined;
try {
  health = await startProcessHealth('notifyflow-worker', async () => {
    if (!close?.isReady()) throw new Error('Worker not joined');
    await checkDatabaseReady(getDatabase());
    await checkKafkaReady(config);
  });
  await getDatabase().$queryRaw`SELECT 1`;
  close = await startDeliveryWorker(
    getDatabase(),
    config,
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
  health?.close();
  await close?.();
  await disconnectDatabase();
}
