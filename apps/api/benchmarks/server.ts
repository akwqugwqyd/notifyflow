import express from 'express';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import {
  benchmarkDatabaseUrl,
  benchmarkMarker,
  readBenchmarkConfig,
} from './config.js';
import { createMockProvider } from './mock-provider.js';
import type { EmailProvider } from '../src/services/email-provider.js';
import { createSynchronousService } from './synchronous-service.js';
import { createSynchronousRepository } from './synchronous-repository.js';
import { readMessagingConfig } from '../src/messaging/config.js';
import {
  startDeliveryWorker,
  runOutboxPublisher,
} from '../src/messaging/runtime.js';

if (!process.send || !process.env.BENCH_RUN_ID || !process.env.BENCH_OUTPUT_DIR)
  throw new Error('Start this isolated server through npm run bench');
const config = readBenchmarkConfig();
const database = createDatabase(benchmarkDatabaseUrl);
const mock = createMockProvider(config);
const output = process.env.BENCH_OUTPUT_DIR;
const lag = monitorEventLoopDelay({ resolution: 20 });
lag.enable();
let previousCpu = process.cpuUsage();
let previousLoop = performance.eventLoopUtilization();
function sample() {
  const cpu = process.cpuUsage(previousCpu);
  previousCpu = process.cpuUsage();
  const loop = performance.eventLoopUtilization(previousLoop);
  previousLoop = performance.eventLoopUtilization();
  const snapshot = {
    at: new Date().toISOString(),
    memory: process.memoryUsage(),
    cpuMicroseconds: cpu,
    eventLoopUtilization: loop.utilization,
    eventLoopDelayP99Ms: Number.isFinite(lag.percentile(99))
      ? lag.percentile(99) / 1e6
      : null,
    provider: { ...mock.stats },
  };
  appendFileSync(
    join(output, 'resources.jsonl'),
    JSON.stringify(snapshot) + '\n',
  );
  lag.reset();
  return snapshot;
}
const timer = setInterval(sample, 1_000);
timer.unref();
const app = express();
app.get('/__benchmark', (_req, res) => {
  res.json({
    marker: benchmarkMarker,
    runId: process.env.BENCH_RUN_ID,
    scenario: config.scenario,
    provider: mock.stats,
  });
});
const provider: EmailProvider = {
  async send(input) {
    const result = await mock.provider.send(input);
    if (config.scenario === 'crash' && result.ok) {
      // Deliberately skip graceful cleanup AFTER fake provider acceptance and
      // BEFORE outcome persistence. Never executed by the production server.
      writeFileSync(
        join(output, 'injected-crash.json'),
        JSON.stringify(
          {
            event: 'mock_accepted_before_database_finish',
            notificationId: input.id,
            at: new Date().toISOString(),
            exitCode: 86,
            resources: sample(),
          },
          null,
          2,
        ),
      );
      process.exit(86);
    }
    return result;
  },
};
const stop = new AbortController();
const pipelineClients = [
  createDatabase(benchmarkDatabaseUrl),
  createDatabase(benchmarkDatabaseUrl),
];
const closers: Array<() => Promise<void>> = [];
let publisher: Promise<void> = Promise.resolve();
if (config.architecture === 'async') {
  const messaging = readMessagingConfig({
    KAFKA_BROKERS: '127.0.0.1:19592',
    KAFKA_TOPIC: 'notifyflow.benchmark.' + process.env.BENCH_RUN_ID,
    KAFKA_GROUP_ID: 'notifyflow.benchmark.' + process.env.BENCH_RUN_ID,
    WORKER_CONCURRENCY: '3',
  });
  closers.push(
    ...(await Promise.all(
      pipelineClients.map((client) =>
        startDeliveryWorker(client, messaging, provider, stop.signal),
      ),
    )),
  );
  publisher = runOutboxPublisher(
    database,
    messaging,
    stop.signal,
    undefined,
    process.env.BENCH_ORGANIZATION_ID,
  );
}
app.use(
  createApp({
    getClient: () => database,
    getAdminConfig: () => {
      throw new Error('Administrator login is disabled in benchmarks');
    },
    notificationRateLimit: { max: 0, windowMs: 60_000 },
    ...(config.architecture === 'sync'
      ? {
          notificationService: createSynchronousService(
            createSynchronousRepository(() => database),
            provider,
          ),
          creationStatus: 201 as const,
        }
      : {}),
  }),
);
await database.$queryRaw`SELECT 1`;
const server = app.listen(3200, '127.0.0.1', () =>
  process.send!({ type: 'ready' }),
);
server.on('error', (error) => {
  console.error(error.name);
  process.exit(1);
});
let closing = false;
function close() {
  if (closing) return;
  closing = true;
  stop.abort();
  server.close(() => {
    void Promise.all([...closers.map((fn) => fn()), publisher]).then(
      async () => {
        await Promise.all(
          [database, ...pipelineClients].map((client) => client.$disconnect()),
        );
        process.exit(0);
      },
    );
  });
  setTimeout(() => process.exit(1), 20_000).unref();
}
process.on('message', (message) => {
  if (message === 'stop') close();
});
process.on('disconnect', close);
process.on('exit', () => {
  clearInterval(timer);
  lag.disable();
});
