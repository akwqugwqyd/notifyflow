import { createWebApp, readWebConfig } from './app.js';

try {
  const config = readWebConfig();
  const server = createWebApp(config).listen(config.port, config.host, () => {
    console.info('notifyflow-web listening', {
      host: config.host,
      port: config.port,
    });
  });
  server.on('error', () => {
    console.error('Frontend HTTP server failed');
    process.exitCode = 1;
  });
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 20_000);
    deadline.unref();
    server.close(() => clearTimeout(deadline));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch {
  console.error(
    'Frontend startup failed. Check build output, PORT, API_UPSTREAM_URL and staging access configuration.',
  );
  process.exitCode = 1;
}
