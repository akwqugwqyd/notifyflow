import type { PrismaClient } from '../generated/prisma/client.js';

type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'other';

const httpRequests = new Map<string, number>();
const httpErrors = new Map<number, number>();

function statusClass(code: number): StatusClass {
  if (code >= 200 && code < 300) return '2xx';
  if (code >= 300 && code < 400) return '3xx';
  if (code >= 400 && code < 500) return '4xx';
  if (code >= 500 && code < 600) return '5xx';
  return 'other';
}

export function recordHttpRequest(method: string, statusCode: number) {
  const normalizedMethod = method.toUpperCase();
  const key = `${normalizedMethod}:${statusClass(statusCode)}`;
  httpRequests.set(key, (httpRequests.get(key) ?? 0) + 1);
  if (statusCode >= 400) {
    httpErrors.set(statusCode, (httpErrors.get(statusCode) ?? 0) + 1);
  }
}

export function resetHttpMetrics() {
  httpRequests.clear();
  httpErrors.clear();
}

function renderHttpMetricLines(): string[] {
  const lines: string[] = [
    '# HELP notifyflow_http_requests_total Total HTTP requests handled by the API.',
    '# TYPE notifyflow_http_requests_total counter',
  ];
  for (const [key, count] of httpRequests.entries()) {
    const [method, cls] = key.split(':');
    lines.push(
      `notifyflow_http_requests_total{method="${method}",status_class="${cls}"} ${count}`,
    );
  }

  lines.push(
    '# HELP notifyflow_http_request_errors_total Total HTTP 4xx/5xx responses.',
    '# TYPE notifyflow_http_request_errors_total counter',
  );
  for (const [code, count] of httpErrors.entries()) {
    lines.push(
      `notifyflow_http_request_errors_total{status_code="${code}"} ${count}`,
    );
  }
  return lines;
}

const dbUnavailableLines = [
  '# HELP notifyflow_metrics_db_available Whether database metrics queries succeeded (1=yes, 0=no).',
  '# TYPE notifyflow_metrics_db_available gauge',
  'notifyflow_metrics_db_available 0',
];

async function queryDatabaseMetricLines(
  database: PrismaClient,
): Promise<string[]> {
  const [notifications, attempts, outboxRows, dlqRows, retryRows] =
    await Promise.all([
      database.$queryRaw<Array<{ status: string; count: number }>>`
        SELECT "status"::text AS status, COUNT(*)::int AS count FROM "Notification" GROUP BY "status"`,
      database.$queryRaw<Array<{ status: string; count: number }>>`
        SELECT "status"::text AS status, COUNT(*)::int AS count FROM "DeliveryAttempt" GROUP BY "status"`,
      database.$queryRaw<Array<{ count: number; oldest_age: number }>>`
        SELECT COUNT(*)::int AS count,
          COALESCE(GREATEST(0, EXTRACT(EPOCH FROM (clock_timestamp() - MIN("availableAt")))), 0)::float AS oldest_age
        FROM "OutboxEvent" WHERE "status" = 'PENDING'`,
      database.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count FROM "OutboxEvent"
        WHERE "eventType" = 'notification.delivery.dead-letter.v1'`,
      database.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count FROM "OutboxEvent"
        WHERE "eventType" = 'notification.delivery.requested.v2' AND "attemptNumber" > 1`,
    ]);

  const lines: string[] = [
    '# HELP notifyflow_metrics_db_available Whether database metrics queries succeeded (1=yes, 0=no).',
    '# TYPE notifyflow_metrics_db_available gauge',
    'notifyflow_metrics_db_available 1',
    '# HELP notifyflow_notifications_total Notifications grouped by current status.',
    '# TYPE notifyflow_notifications_total gauge',
  ];
  const byStatus = new Map(notifications.map((r) => [r.status, r.count]));
  for (const status of ['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN']) {
    lines.push(
      `notifyflow_notifications_total{status="${status}"} ${byStatus.get(status) ?? 0}`,
    );
  }

  lines.push(
    '# HELP notifyflow_delivery_attempts_total Delivery attempts grouped by status.',
    '# TYPE notifyflow_delivery_attempts_total gauge',
  );
  const attemptByStatus = new Map(attempts.map((r) => [r.status, r.count]));
  for (const status of ['PROCESSING', 'SENT', 'FAILED', 'UNKNOWN']) {
    lines.push(
      `notifyflow_delivery_attempts_total{status="${status}"} ${attemptByStatus.get(status) ?? 0}`,
    );
  }

  const outbox = outboxRows[0] ?? { count: 0, oldest_age: 0 };
  lines.push(
    '# HELP notifyflow_outbox_pending_total Pending outbox events awaiting Kafka publication.',
    '# TYPE notifyflow_outbox_pending_total gauge',
    `notifyflow_outbox_pending_total ${outbox.count}`,
    '# HELP notifyflow_outbox_oldest_pending_age_seconds Age in seconds of the oldest pending outbox event.',
    '# TYPE notifyflow_outbox_oldest_pending_age_seconds gauge',
    `notifyflow_outbox_oldest_pending_age_seconds ${Number(outbox.oldest_age).toFixed(3)}`,
    '# HELP notifyflow_dead_letter_events_total Exhausted delivery events routed to the dead-letter outbox.',
    '# TYPE notifyflow_dead_letter_events_total gauge',
    `notifyflow_dead_letter_events_total ${dlqRows[0]?.count ?? 0}`,
    '# HELP notifyflow_retry_events_total Scheduled retry outbox events (attemptNumber > 1).',
    '# TYPE notifyflow_retry_events_total gauge',
    `notifyflow_retry_events_total ${retryRows[0]?.count ?? 0}`,
  );
  return lines;
}

export function createMetricsCollector(
  getClient: () => PrismaClient,
  options: {
    cacheTtlMs?: number;
    timeoutMs?: number;
    now?: () => number;
  } = {},
) {
  const cacheTtlMs = options.cacheTtlMs ?? 5_000;
  const timeoutMs = options.timeoutMs ?? 4_000;
  const now = options.now ?? (() => Date.now());

  let cached: { lines: string[]; expiresAt: number } | undefined;
  let pending: Promise<{ ok: boolean; lines: string[] }> | undefined;

  async function collectDatabaseLines(): Promise<string[]> {
    if (cached && now() < cached.expiresAt) {
      return cached.lines;
    }

    pending ??= (async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const queryPromise = queryDatabaseMetricLines(getClient());
        // Prevent unhandled rejection if timeout wins the race and the query rejects later.
        void queryPromise.catch(() => undefined);
        const lines = await Promise.race([
          queryPromise,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error('Metrics query timed out')),
              timeoutMs,
            );
          }),
        ]);
        return { ok: true, lines };
      } catch {
        return { ok: false, lines: dbUnavailableLines };
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      pending = undefined;
    });

    const result = await pending;
    if (result.ok) {
      cached = { lines: result.lines, expiresAt: now() + cacheTtlMs };
    }
    return result.lines;
  }

  return async function render(): Promise<string> {
    const httpLines = renderHttpMetricLines();
    const dbLines = await collectDatabaseLines();
    return `${[...httpLines, ...dbLines].join('\n')}\n`;
  };
}

export async function renderPrometheusMetrics(
  database: PrismaClient,
): Promise<string> {
  return createMetricsCollector(() => database, { cacheTtlMs: 0 })();
}
