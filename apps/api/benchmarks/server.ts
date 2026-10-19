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
app.use(
  createApp({
    getClient: () => database,
    getAdminConfig: () => {
      throw new Error('Administrator login is disabled in benchmarks');
    },
    provider: {
      async send(input) {
        const result = await mock.provider.send(input);
        if (config.scenario === 'crash' && result.ok) {
          // Deliberately skip graceful cleanup AFTER fake provider acceptance and
          // BEFORE service.finishAttempt. Never executed by the production server.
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
    },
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
process.on('message', (message) => {
  if (message === 'stop') {
    server.close(() => {
      void database.$disconnect().then(() => process.exit(0));
    });
  }
});
// A killed runner must not leave an orphan benchmark listener behind.
process.on('disconnect', () => {
  server.close(() => {
    void database.$disconnect().then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 5_000).unref();
});
process.on('exit', () => {
  clearInterval(timer);
  lag.disable();
});
