import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { dirname, join } from 'node:path';
import { readTestDatabaseUrl } from './test-database-url.js';

const require = createRequire(import.meta.url);

try {
  if (existsSync('.env')) loadEnvFile('.env');
  const connectionString = readTestDatabaseUrl();
  // Validate before invoking any command that can touch a database. The explicit
  // process value takes precedence when prisma.config.ts loads development .env.
  const env = {
    ...process.env,
    DATABASE_URL: connectionString,
    TEST_DATABASE_URL: connectionString,
  };
  const prismaCli = require.resolve('prisma/build/index.js');
  const browser = process.argv.includes('--browser');
  const kafka = process.argv.includes('--kafka');
  if (kafka) {
    const brokers = process.env.TEST_KAFKA_BROKERS ?? '127.0.0.1:19092';
    if (brokers !== '127.0.0.1:19092')
      throw new Error(
        'Kafka tests require the isolated loopback broker on port 19092',
      );
    process.env.TEST_KAFKA_BROKERS = brokers;
  }
  for (const [entry, args] of [
    [prismaCli, ['migrate', 'deploy']],
    [
      browser
        ? require.resolve('@playwright/test/cli')
        : join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'),
      browser
        ? ['test', '--config', '../../playwright.config.ts']
        : [
            'run',
            '--config',
            kafka ? 'vitest.kafka.config.ts' : 'vitest.integration.config.ts',
          ],
    ],
  ] as const) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      env: entry === prismaCli ? env : process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Database test setup failed',
  );
  process.exitCode = 1;
}
