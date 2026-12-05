import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  createMetricsCollector,
  resetHttpMetrics,
} from '../src/services/metrics.js';

function createMockDb(sentCount = 12) {
  let queryIndex = 0;
  const responses = [
    [
      { status: 'SENT', count: sentCount },
      { status: 'FAILED', count: 2 },
      { status: 'UNKNOWN', count: 1 },
    ],
    [
      { status: 'SENT', count: sentCount },
      { status: 'FAILED', count: 4 },
      { status: 'UNKNOWN', count: 1 },
    ],
    [{ count: 3, oldest_age: 4.5 }],
    [{ count: 1 }],
    [{ count: 2 }],
  ];
  return {
    $queryRaw: vi.fn(async () => {
      const idx = queryIndex % responses.length;
      queryIndex++;
      return responses[idx] ?? [];
    }),
  } as unknown as PrismaClient & { $queryRaw: ReturnType<typeof vi.fn> };
}

describe('GET /metrics', () => {
  beforeEach(() => {
    resetHttpMetrics();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  it('exposes Prometheus HTTP, outbox, retry, DLQ, and notification status metrics with expected HTTP headers', async () => {
    const database = createMockDb(12);
    const app = createApp({ getClient: () => database });

    await request(app).get('/health').expect(200);
    await request(app).get('/missing').expect(404);

    const metrics = await request(app)
      .get('/metrics')
      .expect('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .expect('Cache-Control', 'no-store')
      .expect(200);

    expect(metrics.text).toContain(
      'notifyflow_http_requests_total{method="GET",status_class="2xx"} 1',
    );
    expect(metrics.text).toContain(
      'notifyflow_http_requests_total{method="GET",status_class="4xx"} 1',
    );
    expect(metrics.text).toContain(
      'notifyflow_http_request_errors_total{status_code="404"} 1',
    );
    expect(metrics.text).toContain('notifyflow_metrics_db_available 1');
    expect(metrics.text).toContain(
      'notifyflow_notifications_total{status="SENT"} 12',
    );
    expect(metrics.text).toContain(
      'notifyflow_notifications_total{status="UNKNOWN"} 1',
    );
    expect(metrics.text).toContain('notifyflow_outbox_pending_total 3');
    expect(metrics.text).toContain(
      'notifyflow_outbox_oldest_pending_age_seconds 4.500',
    );
    expect(metrics.text).toContain('notifyflow_dead_letter_events_total 1');
    expect(metrics.text).toContain('notifyflow_retry_events_total 2');
  });

  it('caches database metrics within the 5-second TTL and refreshes after expiration', async () => {
    let clock = 1_000;
    let sentCount = 5;
    let calls = 0;
    const database = {
      $queryRaw: vi.fn(async () => {
        const step = calls % 5;
        calls++;
        if (step === 0 || step === 1)
          return [{ status: 'SENT', count: sentCount }];
        if (step === 2) return [{ count: 1, oldest_age: 1 }];
        return [{ count: 0 }];
      }),
    } as unknown as PrismaClient;

    const render = createMetricsCollector(() => database, {
      cacheTtlMs: 5_000,
      now: () => clock,
    });

    const first = await render();
    expect(first).toContain('notifyflow_notifications_total{status="SENT"} 5');
    expect(calls).toBe(5);

    // Within 5s TTL: cache hit, no new DB queries.
    clock += 4_999;
    sentCount = 99;
    const second = await render();
    expect(second).toContain('notifyflow_notifications_total{status="SENT"} 5');
    expect(calls).toBe(5);

    // After 5s TTL expiration: refreshes from DB.
    clock += 1;
    const third = await render();
    expect(third).toContain('notifyflow_notifications_total{status="SENT"} 99');
    expect(calls).toBe(10);
  });

  it('coalesces concurrent GET /metrics requests so only one DB collection runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let queryCalls = 0;
    const database = {
      $queryRaw: vi.fn(async () => {
        const idx = queryCalls++;
        await gate;
        if (idx === 0 || idx === 1) return [{ status: 'SENT', count: 7 }];
        if (idx === 2) return [{ count: 2, oldest_age: 0.5 }];
        return [{ count: 0 }];
      }),
    } as unknown as PrismaClient;

    const app = createApp({ getClient: () => database });
    const requests = Promise.all(
      Array.from({ length: 8 }, () => request(app).get('/metrics').expect(200)),
    );
    await vi.waitFor(() => expect(queryCalls).toBe(5));
    release();

    const responses = await requests;
    expect(queryCalls).toBe(5);
    for (const res of responses) {
      expect(res.text).toContain(
        'notifyflow_notifications_total{status="SENT"} 7',
      );
    }
  });

  it('bounds stalled database queries with a timeout without leaving a stale in-flight promise', async () => {
    let stalled = true;
    const database = {
      $queryRaw: vi.fn(async () => {
        if (stalled) {
          return await new Promise(() => undefined);
        }
        return [{ status: 'SENT', count: 4 }];
      }),
    } as unknown as PrismaClient;

    const render = createMetricsCollector(() => database, {
      cacheTtlMs: 5_000,
      timeoutMs: 40,
    });

    const timedOut = await render();
    expect(timedOut).toContain('notifyflow_metrics_db_available 0');

    // Next call after DB recovers must not be blocked by a stale in-flight promise or cached failure.
    stalled = false;
    const recovered = await render();
    expect(recovered).toContain('notifyflow_metrics_db_available 1');
  });

  it('degrades gracefully on database errors without poisoning the cache and recovers on next request', async () => {
    let shouldFail = true;
    let calls = 0;
    const database = {
      $queryRaw: vi.fn(async () => {
        const step = calls % 5;
        calls++;
        if (shouldFail) throw new Error('DB unavailable');
        if (step === 0 || step === 1) return [{ status: 'SENT', count: 3 }];
        if (step === 2) return [{ count: 0, oldest_age: 0 }];
        return [{ count: 0 }];
      }),
    } as unknown as PrismaClient;

    const app = createApp({ getClient: () => database });

    const failed = await request(app).get('/metrics').expect(200);
    expect(failed.text).toContain('notifyflow_metrics_db_available 0');

    shouldFail = false;
    const recovered = await request(app).get('/metrics').expect(200);
    expect(recovered.text).toContain('notifyflow_metrics_db_available 1');
    expect(recovered.text).toContain(
      'notifyflow_notifications_total{status="SENT"} 3',
    );
  });
});
