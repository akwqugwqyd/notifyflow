import { fileURLToPath } from 'node:url';
import { runDeliveryRuntime } from './services/delivery-supervisor.js';

const stop = new AbortController();
process.on('SIGTERM', () => stop.abort('SIGTERM'));
process.on('SIGINT', () => stop.abort('SIGINT'));

let exitCode = 1;
try {
  exitCode = await runDeliveryRuntime({
    entries: {
      publisher: fileURLToPath(new URL('./publisher.js', import.meta.url)),
      worker: fileURLToPath(new URL('./worker.js', import.meta.url)),
    },
    signal: stop.signal,
  });
} catch {
  console.error('Delivery runtime startup failed; check runtime configuration');
}
// Explicit exit also bounds shutdown if a child could not be reaped by the
// deadline. Normal shutdown reaches here only after both children have exited.
process.exit(exitCode);
