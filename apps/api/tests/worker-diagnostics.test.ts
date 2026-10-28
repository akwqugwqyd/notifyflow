import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { readMessagingConfig } from '../src/messaging/config.js';
import { kafkaDiagnostics } from '../src/messaging/diagnostics.js';
import { startDeliveryWorker } from '../src/messaging/runtime.js';

const mocks = vi.hoisted(() => ({
  consumer: {
    connect: vi.fn(),
    subscribe: vi.fn(),
    run: vi.fn(),
    stop: vi.fn(),
    disconnect: vi.fn(),
    commitOffsets: vi.fn(),
    on: vi.fn(),
    events: {
      GROUP_JOIN: 'join',
      HEARTBEAT: 'heartbeat',
      REBALANCING: 'rebalancing',
      DISCONNECT: 'disconnect',
      STOP: 'stop',
      CRASH: 'crash',
      REQUEST_TIMEOUT: 'timeout',
    },
  },
  detectStale: vi.fn(),
}));
vi.mock('../src/messaging/kafka.js', () => ({
  createKafka: () => ({ consumer: () => mocks.consumer }),
  createKafkaPublisher: vi.fn(),
}));
vi.mock('../src/repositories/delivery-repository.js', () => ({
  createDeliveryRepository: () => ({ detectStale: mocks.detectStale }),
}));

const config = readMessagingConfig({});
const database = {} as PrismaClient;
const send = vi.fn();
let stop: AbortController;
// Instrumentation fixtures use the same event payloads as KafkaJS 2.2.4.
const emit = (type: string, payload: Record<string, unknown> = {}) => {
  const listener = mocks.consumer.on.mock.calls.find(
    ([event]) => event === type,
  )?.[1];
  expect(listener).toBeTypeOf('function');
  listener({ payload });
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  stop = new AbortController();
  for (const method of [
    'connect',
    'subscribe',
    'run',
    'stop',
    'disconnect',
  ] as const)
    mocks.consumer[method].mockResolvedValue(undefined);
  mocks.detectStale.mockResolvedValue(undefined);
});
afterEach(() => {
  stop.abort();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  [
    'connect',
    { name: 'KafkaJSConnectionError', code: 'ENOTFOUND' },
    'dns',
    'consumer-connect',
  ],
  [
    'subscribe',
    { name: 'KafkaJSProtocolError', type: 'UNKNOWN_TOPIC_OR_PARTITION' },
    'topic-missing-or-unknown',
    'consumer-subscribe',
  ],
  [
    'subscribe',
    { name: 'KafkaJSProtocolError', type: 'LEADER_NOT_AVAILABLE' },
    'leader-unavailable',
    'consumer-subscribe',
  ],
] as const)(
  'reports %s failures without changing reconnect behavior',
  async (method, fields, category, stage) => {
    mocks.consumer[method].mockRejectedValueOnce(
      Object.assign(new Error('secret-provider-key'), fields),
    );
    const starting = startDeliveryWorker(
      database,
      config,
      { send },
      stop.signal,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const close = await starting;
    expect(console.error).toHaveBeenCalledWith(
      'Kafka consumer unavailable; retrying',
      expect.objectContaining({
        category,
        stage,
        attempt: 1,
        retryInMs: 1_000,
        topic: config.topic,
      }),
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'secret-provider-key',
    );
    expect(send).not.toHaveBeenCalled();
    expect(mocks.consumer.commitOffsets).not.toHaveBeenCalled();
    await close();
  },
);

it('requires group join and recent heartbeats, and stays unavailable during rebalance/disconnect', async () => {
  const close = await startDeliveryWorker(
    database,
    config,
    { send },
    stop.signal,
  );
  expect(close.isReady()).toBe(false);
  expect(close.checkReady).toThrow();
  emit('join');
  expect(close.isReady()).toBe(true);
  expect(close.checkReady).not.toThrow();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(close.isReady()).toBe(false);
  try {
    close.checkReady();
  } catch (error) {
    expect(kafkaDiagnostics(error).category).toBe('heartbeat-stale');
  }
  emit('heartbeat');
  expect(close.isReady()).toBe(true);
  emit('rebalancing');
  expect(close.isReady()).toBe(false);
  emit('heartbeat');
  expect(close.isReady()).toBe(false);
  emit('join');
  expect(close.isReady()).toBe(true);
  emit('disconnect');
  expect(close.isReady()).toBe(false);
  stop.abort();
  emit('join');
  expect(close.isReady()).toBe(false);
  await close();
});

it('reports group crashes, permits KafkaJS retry, and surfaces non-restarting failures', async () => {
  const close = await startDeliveryWorker(
    database,
    config,
    { send },
    stop.signal,
  );
  emit('join');
  const error = Object.assign(new Error('private broker detail'), {
    name: 'KafkaJSProtocolError',
    type: 'GROUP_COORDINATOR_NOT_AVAILABLE',
  });
  emit('crash', { error, restart: true });
  expect(close.isReady()).toBe(false);
  expect(console.error).toHaveBeenCalledWith(
    'Kafka consumer stopped',
    expect.objectContaining({ category: 'consumer-group', restarting: true }),
  );
  emit('join');
  expect(close.isReady()).toBe(true);
  const failed = expect(close.failure).rejects.toMatchObject({ cause: error });
  emit('crash', { error, restart: false });
  await failed;
  expect(close.isReady()).toBe(false);
  await close();
});

it('labels consumer run failures as group-join failures and disconnects', async () => {
  const error = Object.assign(new Error('private group error'), {
    type: 'INCONSISTENT_GROUP_PROTOCOL',
  });
  mocks.consumer.run.mockRejectedValue(error);
  await expect(
    startDeliveryWorker(database, config, { send }, stop.signal),
  ).rejects.toBe(error);
  expect(console.error).toHaveBeenCalledWith(
    'Kafka consumer startup failed',
    expect.objectContaining({
      stage: 'consumer-group-join',
      category: 'consumer-group',
    }),
  );
  expect(mocks.consumer.disconnect).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('reports request timeouts without emitting the event payload', async () => {
  const close = await startDeliveryWorker(
    database,
    config,
    { send },
    stop.signal,
  );
  emit('timeout', {
    broker: 'kafka.railway.internal:9092',
    password: 'do-not-log',
    apiName: 'do-not-log',
  });
  expect(console.error).toHaveBeenCalledWith(
    'Kafka consumer request timed out',
    expect.objectContaining({ category: 'timeout' }),
  );
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
    'do-not-log',
  );
  await close();
});
