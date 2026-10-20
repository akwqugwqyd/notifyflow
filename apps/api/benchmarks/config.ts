// Intentionally fixed: no DATABASE_URL fallback and no dotenv loading.
export const benchmarkDatabaseUrl =
  'postgresql://notifyflow_benchmark:benchmark_only_not_a_secret@127.0.0.1:5544/notifyflow_benchmark_test';
export const benchmarkOrigin = 'http://127.0.0.1:3200';
export const benchmarkMarker = 'notifyflow-isolated-benchmark-v1';
export const scenarios = [
  'normal',
  'slow',
  'failure',
  'mixed',
  'timeout',
  'duplicates',
  'crash',
] as const;
export type BenchmarkScenario = (typeof scenarios)[number];

export function readBenchmarkConfig(env: NodeJS.ProcessEnv = process.env) {
  const architecture = env.BENCH_ARCHITECTURE ?? 'async';
  if (architecture !== 'sync' && architecture !== 'async')
    throw new Error('BENCH_ARCHITECTURE must be sync or async');
  const scenario = env.BENCH_SCENARIO ?? 'normal';
  if (!scenarios.includes(scenario as BenchmarkScenario))
    throw new Error(`BENCH_SCENARIO must be one of ${scenarios.join(', ')}`);
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`${name} must be an integer from ${min} to ${max}`);
    return value;
  };
  const duration = env.BENCH_DURATION ?? '30s';
  if (!/^[1-9]\d*(s|m)$/.test(duration))
    throw new Error(
      'BENCH_DURATION must use whole seconds or minutes, e.g. 30s or 2m',
    );
  const seconds = Number.parseInt(duration) * (duration.endsWith('m') ? 60 : 1);
  if (seconds > 600)
    throw new Error('BENCH_DURATION cannot exceed 10 minutes per run');
  const executor = env.BENCH_EXECUTOR ?? 'rate';
  if (executor !== 'rate' && executor !== 'vus')
    throw new Error('BENCH_EXECUTOR must be rate or vus');
  const vus = integer('BENCH_VUS', 10, 1, 200);
  const maxVus = integer('BENCH_MAX_VUS', vus, 1, 200);
  if (maxVus < vus) throw new Error('BENCH_MAX_VUS must be >= BENCH_VUS');
  return {
    architecture,
    scenario: scenario as BenchmarkScenario,
    executor,
    vus,
    maxVus,
    rate: integer('BENCH_RATE', 10, 1, 500),
    duration,
    durationSeconds: seconds,
    delayMs: integer(
      'BENCH_DELAY_MS',
      scenario === 'slow' ? 2_000 : 25,
      0,
      60_000,
    ),
    failEvery: integer('BENCH_FAIL_EVERY', 5, 1, 1_000),
    duplicateKeys: integer('BENCH_DUPLICATE_KEYS', 1, 1, 10_000),
    p95Ms: integer(
      'BENCH_P95_MS',
      scenario === 'timeout' ? 15_000 : 5_000,
      1,
      120_000,
    ),
  };
}
export type BenchmarkConfig = ReturnType<typeof readBenchmarkConfig>;
