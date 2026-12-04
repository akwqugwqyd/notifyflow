import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { resetHttpMetrics } from '../src/services/metrics.js';

describe('GET /metrics', () => {
  beforeEach(() => {
    resetHttpMetrics();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  it('exposes Prometheus HTTP, outbox, retry, DLQ, and notification status metrics', async () => {
    let queryIndex = 0;
    const responses = [
      [
        { status: 'SENT', count: 12 },
        { status: 'FAILED', count: 2 },
        { status: 'UNKNOWN', count: 1 },
      ],
      [
        { status: 'SENT', count: 12 },
        { status: 'FAILED', count: 4 },
        { status: 'UNKNOWN', count: 1 },
      ],
      [{ count: 3, oldest_age: 4.5 }],
      [{ count: 1 }],
      [{ count: 2 }],
    ];
    const database = {
      $queryRaw: vi.fn(async () => responses[queryIndex++] ?? []),
    } as unknown as PrismaClient;

    const app = createApp({ getClient: () => database });
    await request(app).get('/health').expect(200);
    await request(app).get('/missing').expect(404);

    const metrics = await request(app)
      .get('/metrics')
      .expect('Content-Type', /text\/plain/)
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

  it('degrades gracefully when database metrics queries fail', async () => {
    const database = {
      $queryRaw: vi.fn(async () => {
        throw new Error('DB unavailable');
      }),
    } as unknown as PrismaClient;

    const app = createApp({ getClient: () => database });
    const metrics = await request(app).get('/metrics').expect(200);
    expect(metrics.text).toContain('notifyflow_metrics_db_available 0');
  });
});
