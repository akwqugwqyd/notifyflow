import { app } from './app.js';
import { readConfig, readAdminConfig } from './config.js';
import { disconnectDatabase, getDatabase } from './database.js';

async function start() {
  const { port, host } = readConfig();
  readAdminConfig();
  await getDatabase().$queryRaw`SELECT 1`;

  // IPv6 wildcard also accepts IPv4 on Linux; required by private networking.
  const server = app.listen(port, host, () => {
    console.info('notifyflow-api listening', { host, port });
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
