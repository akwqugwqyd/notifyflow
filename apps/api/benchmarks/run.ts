import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createDatabase } from '../src/database.js';
import { createManagementRepository } from '../src/repositories/management-repository.js';
import {
  benchmarkDatabaseUrl,
  benchmarkOrigin,
  readBenchmarkConfig,
} from './config.js';
import { readMessagingConfig } from '../src/messaging/config.js';
import { ensureMessagingTopics } from '../src/messaging/kafka.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const config = readBenchmarkConfig(
  process.argv.includes('--crash')
    ? { ...process.env, BENCH_SCENARIO: 'crash' }
    : process.env,
);
const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${config.scenario}-${randomUUID().slice(0, 8)}`;
const scratch = join(root, '.cache', 'benchmarks', runId);
const results = join(root, 'docs', 'benchmarks', 'results');
const lock = join(root, '.cache', 'benchmark.lock');
mkdirSync(scratch, { recursive: true });
mkdirSync(results, { recursive: true });
let lockFd: number;
try {
  lockFd = openSync(lock, 'wx');
  writeFileSync(
    lockFd,
    JSON.stringify({ runnerPid: process.pid, runId }) + '\n',
  );
} catch {
  throw new Error(
    'A benchmark lock exists. Check for a running benchmark before manually removing .cache/benchmark.lock.',
  );
}
// Allowlist OS/runtime essentials only. No application .env, real provider key,
// inherited NODE_OPTIONS or database URL reaches the target, Prisma or k6.
const cleanEnv: NodeJS.ProcessEnv = {};
for (const [key, value] of Object.entries(process.env))
  if (
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMDRIVE|NUMBER_OF_PROCESSORS|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES)$/i.test(
      key,
    )
  )
    cleanEnv[key] = value;
const database = createDatabase(benchmarkDatabaseUrl);
let server: ChildProcess | undefined;
let load: ChildProcess | undefined;
let cancelled = false;
const abort = () => {
  cancelled = true;
  load?.kill();
  server?.kill();
};
process.on('SIGINT', abort);
process.on('SIGTERM', abort);
const startedAt = new Date().toISOString();
let organizationId: string | undefined;
let apiKeyId: string | undefined;
let k6Version: string | null = null;
let k6Summary: Record<string, unknown> | null = null;
let crash: Record<string, unknown> | null = null;
let outcome: Record<string, unknown> = {};
let problem: string | null = null;
let databaseImageId: string | null = null;
let postgresVersion: string | null = null;

function run(command: string, args: string[], cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    env: cleanEnv,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `${command} failed. ${result.error?.message ?? result.stderr}`,
    );
  return result.stdout.trim();
}
function exited(
  child: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
}
async function startServer(scenario = config.scenario) {
  if (cancelled) throw new Error('Benchmark cancelled');
  const log = openSync(join(scratch, `backend-${scenario}.log`), 'a');
  const child = spawn(
    process.execPath,
    [
      '--enable-source-maps',
      '--report-on-fatalerror',
      '--report-uncaught-exception',
      '--report-exclude-env',
      '--report-exclude-network',
      `--report-directory=${scratch}`,
      join(root, '.cache/benchmark-build/benchmarks/server.js'),
    ],
    {
      cwd: root,
      env: {
        ...cleanEnv,
        BENCH_DELAY_MS: String(config.delayMs),
        BENCH_FAIL_EVERY: String(config.failEvery),
        BENCH_ARCHITECTURE: config.architecture,
        // Preserve the original one-attempt benchmark comparison. Reliability
        // scenarios are exercised separately by the isolated reliability suite.
        DELIVERY_MAX_ATTEMPTS: '1',
        BENCH_SCENARIO: scenario,
        BENCH_RUN_ID: runId,
        BENCH_ORGANIZATION_ID: organizationId!,
        BENCH_OUTPUT_DIR: scratch,
      },
      stdio: ['ignore', log, log, 'ipc'],
      windowsHide: true,
    },
  );
  closeSync(log);
  server = child;
  await new Promise<void>((ready, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Benchmark server did not start in 120 seconds')),
      120_000,
    );
    const cleanup = () => {
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('error', onError);
      child.off('message', onMessage);
    };
    const onExit = () => {
      cleanup();
      reject(
        new Error(`Benchmark backend exited before readiness. See ${scratch}`),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onMessage = (message: unknown) => {
      if (
        typeof message === 'object' &&
        message &&
        'type' in message &&
        message.type === 'ready'
      ) {
        cleanup();
        ready();
      }
    };
    child.once('exit', onExit);
    child.once('error', onError);
    child.on('message', onMessage);
  });
  return child;
}
async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const child = server;
  const done = exited(child);
  child.send('stop');
  const timer = setTimeout(() => child.kill(), 5_000);
  await done;
  clearTimeout(timer);
}
async function snapshot() {
  if (!organizationId) return null;
  const where = { organizationId };
  const [statuses, attempts, duplicateAttempts, errors, attemptStatuses] =
    await Promise.all([
      database.notification.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
      database.deliveryAttempt.count({ where: { notification: where } }),
      database.notification.count({
        where: { ...where, attempts: { some: { attemptNumber: { gt: 1 } } } },
      }),
      database.deliveryAttempt.groupBy({
        by: ['errorCode'],
        where: { notification: where },
        _count: { _all: true },
      }),
      database.deliveryAttempt.groupBy({
        by: ['status'],
        where: { notification: where },
        _count: { _all: true },
      }),
    ]);
  const counts = { SENT: 0, FAILED: 0, UNKNOWN: 0, PENDING: 0, PROCESSING: 0 };
  for (const row of statuses) counts[row.status] = row._count._all;
  return {
    counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    attempts,
    duplicateAttempts,
    errors,
    attemptStatuses,
  };
}
async function providerStats() {
  const response = await fetch(`${benchmarkOrigin}/__benchmark`, {
    signal: AbortSignal.timeout(3_000),
  });
  return (await response.json()).provider as {
    calls: number;
    accepted: number;
    active: number;
    maxActive: number;
  };
}
try {
  const k6 = process.env.BENCH_K6_BINARY ?? 'k6';
  if (config.scenario !== 'crash') {
    try {
      k6Version = run(k6, ['version']);
    } catch {
      throw new Error(
        'k6 is unavailable. Install k6 or set BENCH_K6_BINARY to its executable; see docs/benchmarks/README.md. No migrations or load were run.',
      );
    }
    if (!/^k6(?:\.exe)? v1\./i.test(k6Version))
      throw new Error(
        'This runner requires the k6 1.x summary format. Use the documented k6 1.3.0 baseline.',
      );
  }
  // Prove this is the separate Compose project before applying any migration.
  const serviceId = run('docker', [
    'compose',
    '-f',
    'infra/compose.benchmark.yml',
    'ps',
    '-q',
    'postgres',
  ]);
  if (!serviceId)
    throw new Error(
      'Benchmark PostgreSQL is not running. Run npm run bench:db:up.',
    );
  const container = JSON.parse(run('docker', ['inspect', serviceId]))[0];
  databaseImageId = container.Image;
  const ports = container.NetworkSettings.Ports['5432/tcp'];
  if (
    container.Config.Labels['com.docker.compose.project'] !==
      'notifyflow-benchmark' ||
    !ports?.some(
      (p: { HostIp: string; HostPort: string }) =>
        p.HostIp === '127.0.0.1' && p.HostPort === '5544',
    )
  )
    throw new Error(
      'Benchmark container identity/loopback port mismatch. Refusing database access.',
    );
  const identity = await database.$queryRaw<
    Array<{ database: string; username: string; version: string }>
  >`SELECT current_database() AS database, current_user AS username, version() AS version`;
  postgresVersion = identity[0]?.version ?? null;
  if (
    identity[0]?.database !== 'notifyflow_benchmark_test' ||
    identity[0]?.username !== 'notifyflow_benchmark'
  )
    throw new Error(
      'Benchmark database identity mismatch. Refusing migrations.',
    );
  run(
    process.execPath,
    [
      require.resolve('prisma/build/index.js'),
      'migrate',
      'deploy',
      '--config',
      'benchmarks/prisma.config.ts',
    ],
    join(root, 'apps/api'),
  );
  if (config.architecture === 'async') {
    const kafkaId = run('docker', [
      'compose',
      '-f',
      'infra/compose.benchmark.yml',
      '--profile',
      'async',
      'ps',
      '-q',
      'kafka',
    ]);
    if (!kafkaId)
      throw new Error(
        'Isolated benchmark Kafka is not running; use npm run bench:async:up',
      );
    const broker = JSON.parse(run('docker', ['inspect', kafkaId]))[0];
    if (
      broker.Config.Labels['com.docker.compose.project'] !==
        'notifyflow-benchmark' ||
      !broker.NetworkSettings.Ports['9092/tcp']?.some(
        (p: { HostIp: string; HostPort: string }) =>
          p.HostIp === '127.0.0.1' && p.HostPort === '19592',
      )
    )
      throw new Error('Benchmark Kafka identity mismatch');
    await ensureMessagingTopics(
      readMessagingConfig({
        KAFKA_BROKERS: '127.0.0.1:19592',
        KAFKA_TOPIC: 'notifyflow.benchmark.' + runId,
      }),
    );
  }
  const management = createManagementRepository(() => database);
  const organization = await management.createOrganization(
    `Benchmark ${runId}`,
  );
  organizationId = organization.id;
  const key = await management.createKey(organization.id, `Benchmark ${runId}`);
  apiKeyId = key.id;
  const child = await startServer();
  if (config.scenario === 'crash') {
    const payload = {
      recipient: 'benchmark@example.com',
      channel: 'EMAIL',
      subject: 'Controlled crash',
      message: 'Synthetic crash probe',
    };
    const headers = {
      Authorization: `Bearer ${key.rawKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `${runId}-crash`,
    };
    const death = exited(child);
    let requestOutcome: string;
    try {
      const response = await fetch(`${benchmarkOrigin}/api/v1/notifications`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25_000),
      });
      requestOutcome = `HTTP ${response.status}`;
    } catch {
      requestOutcome = 'Connection closed without a complete HTTP response';
    }
    const timer = setTimeout(() => child.kill(), 30_000);
    const exit = await death;
    clearTimeout(timer);
    const beforeRestart = await snapshot();
    if (config.architecture === 'async')
      await database.$executeRaw`UPDATE "Notification"
        SET "processingStartedAt" = clock_timestamp() - INTERVAL '61 seconds'
        WHERE "organizationId" = ${organizationId}::uuid AND "status" = 'PROCESSING'`;
    await startServer('normal');
    const replay = await fetch(`${benchmarkOrigin}/api/v1/notifications`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const replayBody = await replay.json();
    const stats = await providerStats();
    crash = {
      staleClaimAgedForTest: config.architecture === 'async',
      exit,
      requestOutcome,
      beforeRestart,
      replayHttpStatus: replay.status,
      replayNotificationStatus: replayBody.data?.status,
      providerCallsAfterRestart: stats.calls,
    };
    if (
      exit.code !== 86 ||
      beforeRestart?.counts.PROCESSING !== 1 ||
      replay.status !== 200 ||
      replayBody.data?.status !==
        (config.architecture === 'async' ? 'UNKNOWN' : 'PROCESSING') ||
      stats.calls !== 0
    )
      throw new Error('Controlled crash/replay invariants failed');
    outcome = { invariantsPassed: true, provider: stats };
  } else {
    const summaryPath = join(scratch, 'k6-summary.json');
    const log = openSync(join(scratch, 'k6.log'), 'a');
    const start = performance.now();
    load = spawn(
      k6,
      [
        'run',
        '--address',
        '127.0.0.1:6567',
        '--no-usage-report',
        join(root, 'benchmarks/notifications.k6.js'),
      ],
      {
        cwd: root,
        env: {
          ...cleanEnv,
          BENCH_CONFIG: JSON.stringify({ ...config, runId }),
          BENCH_API_KEY: key.rawKey,
          BENCH_SUMMARY_PATH: summaryPath,
        },
        stdio: ['ignore', log, log],
        windowsHide: true,
      },
    );
    closeSync(log);
    const timer = setTimeout(
      () => load?.kill(),
      (config.durationSeconds + 75) * 1_000,
    );
    const exit = await exited(load);
    clearTimeout(timer);
    const wallSeconds = (performance.now() - start) / 1_000;
    if (existsSync(summaryPath))
      k6Summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    outcome = { k6Exit: exit, loadWallSeconds: wallSeconds };
    // Wait for timed-out client requests to finish persistence before counting.
    const drainUntil =
      Date.now() + (config.architecture === 'async' ? 120_000 : 30_000);
    // Poll one scoped count, rather than five aggregate queries and an HTTP
    // telemetry request every 100 ms. A brief telemetry timeout must not abort
    // an otherwise successful delivery drain.
    while (!cancelled) {
      const pending = await database.notification.count({
        where: { organizationId, status: { in: ['PENDING', 'PROCESSING'] } },
      });
      if (pending === 0 || Date.now() >= drainUntil) break;
      await delay(500);
    }
    let telemetryFailures = 0;
    const finalStats = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await providerStats();
        } catch (error) {
          telemetryFailures++;
          if (attempt === 2) throw error;
          await delay(500);
        }
      }
      throw new Error('Final provider telemetry unavailable');
    };
    const stats = await finalStats();
    const data = await snapshot();
    const state = k6Summary?.state as
      { testRunDurationMs?: number } | undefined;
    const metrics = k6Summary?.metrics as
      Record<string, { values: { count?: number } }> | undefined;
    const seconds = state?.testRunDurationMs
      ? state.testRunDurationMs / 1_000
      : null;
    const processingSeconds =
      config.architecture === 'async'
        ? (performance.now() - start) / 1000
        : seconds;
    const [queueDelay] = await database.$queryRaw<
      Array<{ p50: number | null; p95: number | null; p99: number | null }>
    >`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("processingStartedAt"-"createdAt"))*1000) AS p50,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("processingStartedAt"-"createdAt"))*1000) AS p95,
      percentile_cont(0.99) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("processingStartedAt"-"createdAt"))*1000) AS p99
      FROM "Notification" WHERE "organizationId"=${organizationId}::uuid AND "processingStartedAt" IS NOT NULL`;
    const invariantsPassed =
      !!data &&
      data.total > 0 &&
      metrics?.notifications_created?.values.count === data.total &&
      stats.active === 0 &&
      data.duplicateAttempts === 0 &&
      data.attempts === data.total &&
      stats.calls === data.total &&
      data.counts.PENDING === 0 &&
      data.counts.PROCESSING === 0 &&
      data.counts.SENT === stats.accepted &&
      (config.scenario !== 'duplicates' || data.total <= config.duplicateKeys);
    outcome = {
      k6Exit: exit,
      loadWallSeconds: wallSeconds,
      measurementSeconds: seconds,
      processingMeasurementSeconds: processingSeconds,
      telemetryFailures,
      queueDelayMs: queueDelay,
      database: data,
      provider: stats,
      invariantsPassed,
      terminalNotificationsPerSecond:
        processingSeconds && data
          ? (data.counts.SENT + data.counts.FAILED + data.counts.UNKNOWN) /
            processingSeconds
          : null,
      sentNotificationsPerSecond:
        processingSeconds && data ? data.counts.SENT / processingSeconds : null,
    };
    if (exit.code !== 0 || !k6Summary || !invariantsPassed)
      throw new Error(
        'Load thresholds or persistence invariants failed; inspect the saved report and local logs.',
      );
  }
} catch (error) {
  problem = error instanceof Error ? error.message : 'Benchmark failed';
  console.error(problem);
  process.exitCode = 1;
} finally {
  try {
    load?.kill();
    await stopServer().catch(() => {
      server?.kill();
    });
    const finalDatabase = await snapshot().catch(() => null);
    if (apiKeyId)
      await database.apiKey
        .update({ where: { id: apiKeyId }, data: { revokedAt: new Date() } })
        .catch(() => undefined);
    await database.$disconnect();
    const resourcePath = join(scratch, 'resources.jsonl');
    const resources = existsSync(resourcePath)
      ? readFileSync(resourcePath, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .flatMap((line) => {
            try {
              return [JSON.parse(line)];
            } catch {
              return [];
            }
          })
      : [];
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).stdout?.trim();
    const dirty = !!spawnSync('git', ['status', '--porcelain'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).stdout?.trim();
    const report = {
      kind:
        !organizationId || (config.scenario !== 'crash' && !k6Summary)
          ? 'benchmark-preflight-failure'
          : config.scenario === 'crash'
            ? 'controlled-failure-experiment'
            : 'measured-local-benchmark',
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      config,
      environment: {
        node: process.version,
        k6: k6Version,
        platform: platform(),
        osRelease: release(),
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        hostMemoryBytes: totalmem(),
        databasePoolMax: 10,
        workerInstances: config.architecture === 'async' ? 2 : 0,
        workerConcurrencyPerInstance: config.architecture === 'async' ? 3 : 0,
        kafkaPartitions: config.architecture === 'async' ? 6 : 0,
        databaseImageId,
        postgresVersion,
        databaseCpuLimit: 2,
        databaseMemoryLimitBytes: 1073741824,
        revision,
        dirtyWorkingTree: dirty,
      },
      organizationId: organizationId ?? null,
      outcome,
      backendExit: {
        code: server?.exitCode ?? null,
        signal: server?.signalCode ?? null,
      },
      finalDatabase,
      crash,
      k6Summary,
      resources,
      diagnosticFiles: readdirSync(scratch),
      problem,
      limitations: [
        'Synthetic provider and synthetic data; no real email delivery.',
        'Shared local host, not a production capacity measurement.',
        'HTTP success does not imply successful delivery.',
        'Throughput denominator includes k6 graceful completion; setup/migrations are excluded.',
        'Process CPU/lag samples are observations, not a database/query profiler.',
      ],
    };
    const reportPath = join(results, `${runId}.json`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.info(
      JSON.stringify({
        scenario: config.scenario,
        counts: finalDatabase?.counts ?? null,
        terminalNotificationsPerSecond:
          outcome.terminalNotificationsPerSecond ?? null,
        problem,
      }),
    );
    console.info(`Report: docs/benchmarks/results/${runId}.json`);
    console.info(`Local diagnostics: .cache/benchmarks/${runId}`);
  } finally {
    closeSync(lockFd);
    rmSync(lock, { force: true });
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
