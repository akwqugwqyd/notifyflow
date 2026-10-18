import { readTestDatabaseUrl } from '../scripts/test-database-url.js';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import { hashPassword } from '../src/security.js';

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
  provider: {
    send: async (input) => ({
      ok: true,
      providerMessageId: input.id,
      httpStatus: 200,
    }),
  },
});
await database.$queryRaw`SELECT 1`;
const server = app.listen(3100, '127.0.0.1');
function close() {
  server.close(() => {
    void database.$disconnect();
  });
}
process.on('SIGINT', close);
process.on('SIGTERM', close);
