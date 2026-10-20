import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/database.js';
import { readTestDatabaseUrl } from '../../scripts/test-database-url.js';
import { readMessagingConfig } from '../../src/messaging/config.js';
import { createKafka, ensureDeliveryTopic } from '../../src/messaging/kafka.js';
import { createManagementRepository } from '../../src/repositories/management-repository.js';
import { hashPassword } from '../../src/security.js';

const root = resolve('../..');
const url = readTestDatabaseUrl();
if (process.env.TEST_KAFKA_BROKERS !== '127.0.0.1:19092')
  throw new Error('Process tests require isolated Kafka');
const database = createDatabase(url);
let organizationId: string, key: string;
let env: NodeJS.ProcessEnv;
let config: ReturnType<typeof readMessagingConfig>;
let children: ChildProcess[] = [];
function child(entry: string, extra: NodeJS.ProcessEnv = {}) {
  const process = spawn(
    globalThis.process.execPath,
    ['--import', 'tsx', entry],
    {
      cwd: root,
      env: { ...env, ...extra },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  children.push(process);
  return process;
}
function exit(process: ChildProcess) {
  if (process.exitCode !== null || process.signalCode !== null)
    return Promise.resolve(process.exitCode);
  return new Promise<number | null>((resolveExit, reject) => {
    process.once('exit', resolveExit);
    process.once('error', reject);
  });
}
async function worker(crash = false) {
  const process = child('apps/api/tests/kafka/worker-process.ts', {
    WORKER_TEST_CRASH: crash ? '1' : '0',
  });
  await new Promise<void>((ready, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Test worker readiness timed out')),
      60_000,
    );
    process.on('message', (message) => {
      if (
        typeof message === 'object' &&
        message &&
        'type' in message &&
        message.type === 'ready'
      ) {
        clearTimeout(timer);
        ready();
      }
    });
    process.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    process.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('Test worker exited before readiness'));
    });
  });
  return process;
}
const payload = {
  recipient: 'process@example.com',
  channel: 'EMAIL',
  subject: 'Synthetic process workflow',
  message: 'Mock only',
};
const post = async () =>
  fetch('http://127.0.0.1:3101/api/v1/notifications', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'process-request',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
beforeEach(async () => {
  const id = randomUUID();
  config = readMessagingConfig({
    KAFKA_BROKERS: '127.0.0.1:19092',
    KAFKA_TOPIC: 'notifyflow.test.' + id,
    KAFKA_GROUP_ID: 'notifyflow.test.' + id,
  });
  await ensureDeliveryTopic(config);
  const repository = createManagementRepository(() => database);
  organizationId = (await repository.createOrganization('Process test ' + id))
    .id;
  key = (await repository.createKey(organizationId, 'Synthetic process test'))
    .rawKey;
  env = {};
  for (const [k, v] of Object.entries(process.env))
    if (
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMDRIVE)$/i.test(
        k,
      )
    )
      env[k] = v;
  Object.assign(env, {
    DATABASE_URL: url,
    TEST_DATABASE_URL: url,
    KAFKA_BROKERS: config.brokers.join(','),
    KAFKA_TOPIC: config.topic,
    KAFKA_GROUP_ID: config.groupId,
    PORT: '3101',
    APP_ORIGIN: 'http://127.0.0.1:5174',
    ADMIN_PASSWORD_HASH: await hashPassword('process-test-password-only'),
  });
  child('apps/api/src/server.ts');
  await vi.waitFor(
    async () =>
      expect(
        (
          await fetch('http://127.0.0.1:3101/health', {
            signal: AbortSignal.timeout(1_000),
          })
        ).status,
      ).toBe(200),
    { timeout: 20_000, interval: 100 },
  );
  child('apps/api/src/publisher.ts');
});
afterEach(async () => {
  await Promise.all(
    children.map(async (process) => {
      if (process.exitCode !== null || process.signalCode !== null) return;
      const done = exit(process);
      if (
        process.connected &&
        process.spawnargs.some((arg) => arg.includes('worker-process'))
      )
        process.send('stop');
      else process.kill();
      const timer = setTimeout(() => process.kill('SIGKILL'), 10_000);
      await done;
      clearTimeout(timer);
    }),
  );
  children = [];
  await database.notification.deleteMany({ where: { organizationId } });
  await database.organization.delete({ where: { id: organizationId } });
  const admin = createKafka(config).admin();
  try {
    await admin.connect();
    await admin.deleteTopics({ topics: [config.topic] });
  } finally {
    await admin.disconnect();
  }
  await database.$disconnect();
});
it('runs the real API and publisher as separate processes with a mock-only worker', async () => {
  await worker();
  const response = await post();
  expect(response.status).toBe(202);
  const body = await response.json();
  expect(body.data.status).toBe('PENDING');
  await vi.waitFor(
    async () =>
      expect(
        (
          await database.notification.findUniqueOrThrow({
            where: { id: body.data.id },
          })
        ).status,
      ).toBe('SENT'),
    { timeout: 20_000, interval: 100 },
  );
  expect(
    (
      await database.outboxEvent.findUniqueOrThrow({
        where: { notificationId: body.data.id },
      })
    ).status,
  ).toBe('PUBLISHED');
  expect(
    await database.deliveryAttempt.count({
      where: { notificationId: body.data.id },
    }),
  ).toBe(1);
}, 90_000);
it('detects an actual worker-process crash and never resends after restart', async () => {
  const crashed = await worker(true);
  const died = exit(crashed);
  const response = await post();
  expect(response.status).toBe(202);
  const body = await response.json();
  expect(await died).toBe(86);
  expect(
    (
      await database.notification.findUniqueOrThrow({
        where: { id: body.data.id },
      })
    ).status,
  ).toBe('PROCESSING');
  // Deterministically expire only this fixture's claim instead of waiting a minute.
  await database.$executeRaw`UPDATE "Notification"
    SET "processingStartedAt" = clock_timestamp() - INTERVAL '61 seconds'
    WHERE "id" = ${body.data.id}::uuid`;
  const restarted = await worker();
  let repeated = 0;
  restarted.on('message', (message) => {
    if (
      typeof message === 'object' &&
      message &&
      'type' in message &&
      message.type === 'mock-accepted'
    )
      repeated++;
  });
  const replay = await post();
  expect(replay.status).toBe(200);
  expect((await replay.json()).data.status).toBe('UNKNOWN');
  await delay(300);
  expect(repeated).toBe(0);
  expect(
    await database.deliveryAttempt.count({
      where: { notificationId: body.data.id },
    }),
  ).toBe(1);
}, 120_000);
