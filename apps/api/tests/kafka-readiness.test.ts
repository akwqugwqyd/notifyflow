import express from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import { checkKafkaReady, readyHandler } from '../src/services/readiness.js';
import { readMessagingConfig } from '../src/messaging/config.js';
import {
  KafkaDiagnosticError,
  kafkaDiagnostics,
} from '../src/messaging/diagnostics.js';

const mocks = vi.hoisted(() => ({
  admin: { connect: vi.fn(), fetchTopicMetadata: vi.fn(), disconnect: vi.fn() },
  createKafka: vi.fn(),
}));
vi.mock('../src/messaging/kafka.js', () => ({
  createKafka: mocks.createKafka,
}));
const config = readMessagingConfig({});
const metadata = {
  topics: [config.topic, config.deadLetterTopic].map((name) => ({
    name,
    partitions: [{ leader: 1, partitionErrorCode: 0 }],
  })),
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  mocks.createKafka.mockReturnValue({ admin: () => mocks.admin });
  mocks.admin.connect.mockResolvedValue(undefined);
  mocks.admin.disconnect.mockResolvedValue(undefined);
  mocks.admin.fetchTopicMetadata.mockResolvedValue(metadata);
});

it('requires both exact topic names and retains the bounded read-only probe', async () => {
  await expect(checkKafkaReady(config)).resolves.toBeUndefined();
  expect(mocks.createKafka).toHaveBeenCalledWith(config, {
    retries: 0,
    requestTimeout: 3_000,
  });
  mocks.admin.fetchTopicMetadata.mockResolvedValue({
    topics: metadata.topics.map((entry) => ({
      ...entry,
      name: 'unrelated-topic',
    })),
  });
  await expect(checkKafkaReady(config)).rejects.toSatisfy(
    (error: unknown) =>
      kafkaDiagnostics(error).category === 'topic-missing-or-unknown',
  );
  expect(mocks.admin.disconnect).toHaveBeenCalledTimes(2);
});

it('preserves the underlying connect failure when disconnect also fails', async () => {
  const error = Object.assign(new Error('secret password'), {
    code: 'ECONNREFUSED',
  });
  mocks.admin.connect.mockRejectedValue(error);
  mocks.admin.disconnect.mockRejectedValue(new Error('cleanup password'));
  await expect(checkKafkaReady(config)).rejects.toMatchObject({
    cause: error,
    stage: 'readiness-connect',
  });
  expect(mocks.admin.fetchTopicMetadata).not.toHaveBeenCalled();
});

it('keeps HTTP errors generic while logging changed failure categories and recovery', async () => {
  const check = vi
    .fn()
    .mockRejectedValue(
      new KafkaDiagnosticError('consumer-group-join', 'consumer-not-joined'),
    );
  const app = express().get('/ready', readyHandler('notifyflow-worker', check));
  for (let i = 0; i < 2; i++)
    await request(app)
      .get('/ready')
      .expect(503, { status: 'unavailable', service: 'notifyflow-worker' });
  expect(console.error).toHaveBeenCalledTimes(1);
  check.mockRejectedValue(
    new KafkaDiagnosticError(
      'readiness-topic-metadata',
      'unknown',
      Object.assign(new Error('private password'), {
        type: 'LEADER_NOT_AVAILABLE',
      }),
    ),
  );
  await request(app).get('/ready').expect(503);
  expect(console.error).toHaveBeenCalledTimes(2);
  expect(console.error).toHaveBeenLastCalledWith(
    'Readiness check failed',
    expect.objectContaining({ category: 'leader-unavailable' }),
  );
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
    'private password',
  );
  check.mockResolvedValue(undefined);
  await request(app).get('/ready').expect(200);
  expect(console.info).toHaveBeenCalledWith('Readiness restored', {
    service: 'notifyflow-worker',
  });
});
