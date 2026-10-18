import { describe, expect, it } from 'vitest';
import { readTestDatabaseUrl } from '../scripts/test-database-url.js';
import { readDatabaseUrl } from '../src/config.js';

describe('database configuration and test safeguards', () => {
  it.each(['?database=notifyflow', '#override'])(
    'rejects ambiguous test URL suffix %s',
    (suffix) => {
      expect(() =>
        readTestDatabaseUrl({
          TEST_DATABASE_URL: `postgresql://localhost/notifyflow_test${suffix}`,
        }),
      ).toThrow('must not contain query parameters or fragments');
    },
  );
  it('accepts an explicit PostgreSQL test URL', () => {
    const url = 'postgresql://user:password@localhost:5433/notifyflow_test';
    expect(readTestDatabaseUrl({ TEST_DATABASE_URL: url })).toBe(url);
  });
  it.each([
    undefined,
    '',
    'http://localhost/database',
    'postgresql://localhost/',
  ])('rejects invalid DATABASE_URL %s', (url) => {
    expect(() =>
      readDatabaseUrl(url === undefined ? {} : { DATABASE_URL: url }),
    ).toThrow('DATABASE_URL must be a PostgreSQL connection URL');
  });
  it('never falls back to the development URL', () => {
    expect(() =>
      readTestDatabaseUrl({
        DATABASE_URL: 'postgresql://localhost/notifyflow',
      }),
    ).toThrow('TEST_DATABASE_URL is required');
  });
  it('rejects a test URL naming the development database', () => {
    expect(() =>
      readTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgresql://localhost/notifyflow',
      }),
    ).toThrow('must end in _test');
  });
  it('rejects the same database name even if connection credentials/host differ', () => {
    expect(() =>
      readTestDatabaseUrl({
        TEST_DATABASE_URL:
          'postgresql://test:EXAMPLE_TEST_PASSWORD@127.0.0.1/app_test',
        DATABASE_URL:
          'postgresql://dev:EXAMPLE_DEV_PASSWORD@localhost/app_test',
      }),
    ).toThrow('must differ');
  });
});
