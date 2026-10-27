import { fileURLToPath } from 'node:url';
import { runDeliveryRuntime } from '../../src/services/delivery-supervisor.js';

const stop = new AbortController();
process.on('SIGTERM', () => stop.abort('SIGTERM'));
process.on('SIGINT', () => stop.abort('SIGINT'));
const fixture = fileURLToPath(new URL('./delivery-child.mjs', import.meta.url));
try {
  process.exit(
    await runDeliveryRuntime({
      entries: {
        publisher: fixture,
        worker: process.env.TEST_MISSING_WORKER
          ? fixture + '.missing'
          : fixture,
      },
      signal: stop.signal,
      shutdownTimeoutMs: Number(process.env.TEST_SHUTDOWN_MS ?? '2000'),
    }),
  );
} catch {
  process.exit(1);
}
