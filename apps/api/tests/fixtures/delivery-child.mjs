// A real subprocess fixture with no database, Kafka or email access.
import { createServer } from 'node:http';

const role = process.env.PORT === '8081' ? 'publisher' : 'worker';
let ready = process.env.TEST_UNREADY_ROLE !== role;
let stopping = false;
const report = (kind, extra = {}) =>
  console.log(
    JSON.stringify({ fixture: true, role, pid: process.pid, kind, ...extra }),
  );
const server = createServer((req, res) => {
  if (req.url === '/ready') {
    res.writeHead(ready && !stopping ? 200 : 503).end();
  } else if (req.url === '/become-ready') {
    ready = true;
    res.end();
  } else if (req.url === '/exit-zero' || req.url === '/exit-error') {
    res.end();
    setTimeout(() => process.exit(req.url === '/exit-zero' ? 0 : 23), 10);
  } else if (req.url === '/disconnect') {
    res.end();
    process.disconnect();
  } else {
    res.writeHead(404).end();
  }
});
const shutdown = (signal) => {
  report('signal', { signal });
  if (process.env.TEST_IGNORE_SHUTDOWN_ROLE === role) return;
  if (stopping) return;
  stopping = true;
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.once('disconnect', () => shutdown('SIGTERM'));
process.channel?.unref();
server.listen(Number(process.env.PORT), process.env.HOST, () => {
  report('ready', {
    host: process.env.HOST,
    healthEnabled: process.env.PROCESS_HEALTH_ENABLED,
    hasProviderKey: Boolean(process.env.RESEND_API_KEY),
  });
});
