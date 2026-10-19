import { describe, expect, it } from 'vitest';
import {
  benchmarkDatabaseUrl,
  readBenchmarkConfig,
} from '../benchmarks/config.js';
import { createMockProvider } from '../benchmarks/mock-provider.js';

const input = {
  id: 'synthetic-id',
  recipient: 'benchmark@example.com',
  subject: 'Synthetic',
  message: 'Synthetic',
};
describe('benchmark isolation and provider failure injection', () => {
  it('never selects the development or inherited test database', () => {
    expect(new URL(benchmarkDatabaseUrl).pathname).toBe(
      '/notifyflow_benchmark_test',
    );
    expect(new URL(benchmarkDatabaseUrl).port).toBe('5544');
    expect(
      readBenchmarkConfig({
        DATABASE_URL:
          'postgresql://user:EXAMPLE_PASSWORD@localhost/development',
        RESEND_API_KEY: 'ignored',
      }).scenario,
    ).toBe('normal');
  });
  it.each([
    { BENCH_SCENARIO: 'real' },
    { BENCH_RATE: '-1' },
    { BENCH_VUS: '201' },
    { BENCH_MAX_VUS: '1', BENCH_VUS: '2' },
    { BENCH_DURATION: '0s' },
    { BENCH_DURATION: '11m' },
    { BENCH_DELAY_MS: 'NaN' },
    { BENCH_EXECUTOR: 'invalid' },
  ])('rejects invalid or excessive load configuration %j', (env) => {
    expect(() => readBenchmarkConfig(env)).toThrow();
  });
  it('accepts fake provider results through the production response parser', async () => {
    const mock = createMockProvider(
      readBenchmarkConfig({ BENCH_DELAY_MS: '0' }),
    );
    expect(await mock.provider.send(input)).toEqual({
      ok: true,
      providerMessageId: 'mock-1',
      httpStatus: 200,
    });
    expect(mock.stats).toMatchObject({ calls: 1, accepted: 1, active: 0 });
  });
  it('maps deterministic failures through production error handling', async () => {
    const mock = createMockProvider(
      readBenchmarkConfig({
        BENCH_SCENARIO: 'mixed',
        BENCH_FAIL_EVERY: '2',
        BENCH_DELAY_MS: '0',
      }),
    );
    expect((await mock.provider.send(input)).ok).toBe(true);
    expect(await mock.provider.send(input)).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_HTTP_503',
      httpStatus: 503,
    });
    expect(mock.stats).toMatchObject({ accepted: 1, rejected: 1 });
  });
  it('keeps slow requests in flight instead of blocking the event loop', async () => {
    const mock = createMockProvider(
      readBenchmarkConfig({ BENCH_SCENARIO: 'slow', BENCH_DELAY_MS: '30' }),
    );
    const deliveries = [mock.provider.send(input), mock.provider.send(input)];
    expect(mock.stats.active).toBe(2);
    await Promise.all(deliveries);
    expect(mock.stats).toMatchObject({ calls: 2, maxActive: 2, active: 0 });
  });
  it('exercises the real transport timeout without making an external request', async () => {
    const mock = createMockProvider(
      readBenchmarkConfig({ BENCH_SCENARIO: 'timeout' }),
    );
    expect(await mock.provider.send(input)).toMatchObject({
      ok: false,
      errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
    });
    expect(mock.stats).toMatchObject({ aborted: 1, active: 0 });
  }, 15_000);
});
