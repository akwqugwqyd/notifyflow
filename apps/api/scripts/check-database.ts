import { disconnectDatabase, getDatabase } from '../src/database.js';

try {
  await getDatabase().$queryRaw`SELECT 1`;
  console.info('PostgreSQL connection successful');
} catch {
  console.error(
    'PostgreSQL connection failed. Check DATABASE_URL and database availability.',
  );
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
