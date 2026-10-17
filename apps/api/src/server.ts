import { app } from './app.js';
import { readConfig } from './config.js';

const { port } = readConfig();

const server = app.listen(port, () => {
  console.info(`notifyflow-api listening on port ${port}`);
});

server.on('error', (error) => {
  console.error('Failed to start notifyflow-api', error);
  process.exitCode = 1;
});

let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  console.info('Shutting down notifyflow-api');
  const timeout = setTimeout(() => {
    console.error('Shutdown timed out');
    process.exit(1);
  }, 10_000);
  timeout.unref();

  server.close((error) => {
    clearTimeout(timeout);
    if (error) {
      console.error('Failed to close HTTP server', error);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
