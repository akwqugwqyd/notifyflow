import http from 'k6/http';
import { check } from 'k6';
import execution from 'k6/execution';
import { Counter, Rate, Trend } from 'k6/metrics';

// The runner provides these values; no dotenv, remote modules or real API keys.
const config = JSON.parse(__ENV.BENCH_CONFIG);
const base = 'http://127.0.0.1:3200';
const requests = new Counter('notification_requests');
const latency = new Trend('notification_http_latency', true);
const httpErrors = new Rate('notification_http_error_rate');
const created = new Counter('notifications_created');
const replays = new Counter('idempotent_replays');
const sent = new Counter('created_responses_sent');
const failed = new Counter('created_responses_failed');
const scenario =
  config.executor === 'rate'
    ? {
        executor: 'constant-arrival-rate',
        rate: config.rate,
        timeUnit: '1s',
        preAllocatedVUs: config.vus,
        maxVUs: config.maxVus,
      }
    : { executor: 'constant-vus', vus: config.vus };

export const options = {
  scenarios: {
    notifications: {
      ...scenario,
      duration: config.duration,
      gracefulStop: '30s',
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  // Keep URL/name/status cardinality bounded. Never tag keys or notification IDs.
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response'],
  thresholds: {
    notification_http_error_rate: ['rate<0.01'],
    notification_http_latency: [`p(95)<${config.p95Ms}`],
    checks: ['rate==1'],
    ...(config.executor === 'rate' ? { dropped_iterations: ['count==0'] } : {}),
  },
};

export function setup() {
  const guard = http.get(`${base}/__benchmark`, {
    tags: { name: 'benchmark_guard' },
    timeout: '5s',
  });
  let body;
  try {
    body = guard.json();
  } catch {
    /* Fail closed before any writes. */
  }
  if (
    guard.status !== 200 ||
    body?.marker !== 'notifyflow-isolated-benchmark-v1' ||
    body.runId !== config.runId ||
    body.scenario !== config.scenario
  )
    throw new Error(
      'Refusing to load-test a server without the matching benchmark marker',
    );
}

export default function () {
  const iteration = execution.scenario.iterationInTest;
  const key =
    config.scenario === 'duplicates'
      ? `${config.runId}-duplicate-${iteration % config.duplicateKeys}`
      : `${config.runId}-unique-${iteration}`;
  const response = http.post(
    `${base}/api/v1/notifications`,
    JSON.stringify({
      recipient: 'benchmark@example.com',
      channel: 'EMAIL',
      subject: 'Synthetic benchmark notification',
      message: 'Synthetic content; never sent externally.',
    }),
    {
      headers: {
        Authorization: `Bearer ${__ENV.BENCH_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      timeout: '25s',
      redirects: 0,
      tags: { name: 'create_notification' },
    },
  );
  requests.add(1);
  latency.add(response.timings.duration);
  const creationStatus = config.architecture === 'async' ? 202 : 201;
  httpErrors.add(response.status !== 200 && response.status !== creationStatus);
  let notification;
  try {
    notification = response.json('data');
  } catch {
    /* Count invalid bodies via checks. */
  }
  const replay = config.scenario === 'duplicates' && response.status === 200;
  check(response, {
    'creation or allowed duplicate replay': (r) =>
      r.status === creationStatus || replay,
    'notification response is valid': () =>
      typeof notification?.id === 'string' &&
      Array.isArray(notification.attempts),
    'delivery outcome matches scenario': () => {
      if (replay)
        return ['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN'].includes(
          notification?.status,
        );
      if (config.architecture === 'async')
        return notification?.status === 'PENDING';
      if (config.scenario === 'failure' || config.scenario === 'timeout')
        return notification?.status === 'FAILED';
      if (config.scenario === 'mixed')
        return ['SENT', 'FAILED'].includes(notification?.status);
      return notification?.status === 'SENT';
    },
  });
  created.add(response.status === creationStatus ? 1 : 0);
  replays.add(replay ? 1 : 0);
  sent.add(response.status === 201 && notification?.status === 'SENT' ? 1 : 0);
  failed.add(
    response.status === 201 && notification?.status === 'FAILED' ? 1 : 0,
  );
}

export function handleSummary(data) {
  const count = data.metrics.notification_requests?.values.count ?? 0;
  return {
    [__ENV.BENCH_SUMMARY_PATH]: JSON.stringify(data, null, 2),
    stdout: `Benchmark complete: ${count} notification requests. Full metrics saved by the runner.\n`,
  };
}
