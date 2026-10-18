import { app } from './app.js';
import { readConfig, readAdminConfig } from './config.js';
import { disconnectDatabase, getDatabase } from './database.js';

async function start() {
  const { port } = readConfig();
  readAdminConfig();
  await getDatabase().$queryRaw`SELECT 1`;

  // This MVP remains a loopback-only development application.
  const server = app.listen(port, '127.0.0.1', () => {
    console.info(`notifyflow-api listening on http://127.0.0.1:${port}`);
  });

  server.on('error', () => {
    console.error('Failed to start notifyflow-api HTTP server');
    process.exitCode = 1;
    void disconnectDatabase().catch(() => {
      console.error('Failed to disconnect database');
    });
  });

  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;

    console.info('Shutting down notifyflow-api');
    const timeout = setTimeout(() => {
      console.error('Shutdown timed out');
      process.exit(1);
    }, 20_000);
    timeout.unref();

    server.close((error) => {
      if (error) {
        console.error('Failed to close HTTP server');
        process.exitCode = 1;
      }
      void disconnectDatabase()
        .catch(() => {
          console.error('Failed to disconnect database');
          process.exitCode = 1;
        })
        .finally(() => clearTimeout(timeout));
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch(async () => {
  console.error(
    'Failed to start notifyflow-api. Check PORT, DATABASE_URL, and database availability.',
  );
  process.exitCode = 1;
  await disconnectDatabase().catch(() => {
    console.error('Failed to disconnect database');
  });
});
