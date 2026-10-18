import { readDatabaseUrl } from '../src/config.js';

export function readTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env) {
  const value = env.TEST_DATABASE_URL;
  if (!value)
    throw new Error(
      'TEST_DATABASE_URL is required; development DATABASE_URL is never used as a fallback',
    );
  readDatabaseUrl({ DATABASE_URL: value });
  const url = new URL(value);
  if (url.search || url.hash) {
    throw new Error(
      'Test database URL must not contain query parameters or fragments',
    );
  }
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!/^[a-zA-Z0-9_]+_test$/.test(databaseName)) {
    throw new Error('Test database name must end in _test');
  }
  if (
    env.DATABASE_URL &&
    decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1)) ===
      databaseName
  ) {
    throw new Error(
      'Test database name must differ from the development database',
    );
  }
  return value;
}
