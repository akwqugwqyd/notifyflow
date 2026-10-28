import { getDatabase, disconnectDatabase } from './database.js';
import { readMessagingConfig } from './messaging/config.js';
import { kafkaDiagnostics } from './messaging/diagnostics.js';
import { runOutboxPublisher } from './messaging/runtime.js';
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
// With an IPC parent, stop if the supervisor disappears. The channel itself
// must not keep an otherwise finished publisher alive.
process.once('disconnect', shutdown);
process.channel?.unref();
if (process.send && !process.connected) shutdown();
try {
  health = await startProcessHealth('notifyflow-publisher', async () => {
    if (stop.signal.aborted) throw new Error('Publisher stopping');
    await checkDatabaseReady(getDatabase());
    await checkKafkaReady(config);
  });
  await getDatabase().$queryRaw`SELECT 1`;
  console.info('Outbox publisher started');
  await runOutboxPublisher(getDatabase(), config, stop.signal);
} catch (error) {
  console.error('Outbox publisher failed', kafkaDiagnostics(error));
  process.exitCode = 1;
} finally {
  health?.close();
  await disconnectDatabase();
}
