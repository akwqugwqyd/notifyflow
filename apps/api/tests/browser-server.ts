import { readTestDatabaseUrl } from '../scripts/test-database-url.js';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import { hashPassword } from '../src/security.js';
import { runOutboxPublisher } from '../src/messaging/runtime.js';
import { readMessagingConfig } from '../src/messaging/config.js';
import { createDeliveryService } from '../src/services/delivery-service.js';
import { createDeliveryRepository } from '../src/repositories/delivery-repository.js';
import { isDeadLetterEvent } from '../src/messaging/event.js';

// Test-only server: mandatory isolated database; provider never sends real email.
const database = createDatabase(readTestDatabaseUrl());
const config = {
  origin: 'http://127.0.0.1:5174',
  passwordHash: await hashPassword('browser-test-password-only'),
  secure: false,
};
const app = createApp({
  getClient: () => database,
  getAdminConfig: () => config,
});
const stop = new AbortController();
const delivery = createDeliveryService(createDeliveryRepository(database), {
  send: async (input) => ({
    ok: true,
    providerMessageId: input.id,
    httpStatus: 200,
  }),
});
// The browser tests isolate UI + PostgreSQL; the transport is tested separately
// against real Kafka. This test-only pump preserves asynchronous acceptance.
const pump = runOutboxPublisher(database, readMessagingConfig(), stop.signal, {
  publish: async (event) => {
    if (!isDeadLetterEvent(event)) await delivery.process(event);
  },
});
await database.$queryRaw`SELECT 1`;
const server = app.listen(3100, '127.0.0.1');
function close() {
  stop.abort();
  server.close(() => {
    void pump.then(() => database.$disconnect());
  });
}
process.on('SIGINT', close);
process.on('SIGTERM', close);
