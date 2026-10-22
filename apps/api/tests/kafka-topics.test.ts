import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readMessagingConfig } from '../src/messaging/config.js';
import { ensureMessagingTopics } from '../src/messaging/kafka.js';

const admin = vi.hoisted(() => ({
  connect: vi.fn(),
  createTopics: vi.fn(),
  fetchTopicMetadata: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock('kafkajs', () => ({
  Kafka: class {
    admin() {
      return admin;
    }
  },
  logLevel: { NOTHING: 0 },
}));

const config = readMessagingConfig({});
const metadata = {
  topics: [config.topic, config.deadLetterTopic].map((name) => ({
    name,
    partitions: [{ partitionId: 0, leader: 0, partitionErrorCode: 0 }],
  })),
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  admin.connect.mockResolvedValue(undefined);
  admin.createTopics.mockResolvedValue(true);
  admin.fetchTopicMetadata.mockResolvedValue(metadata);
  admin.disconnect.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

it.each([
  'UNKNOWN_TOPIC_OR_PARTITION',
  'LEADER_NOT_AVAILABLE',
  'NOT_LEADER_FOR_PARTITION',
])('waits for topic metadata to propagate after creation: %s', async (type) => {
  admin.fetchTopicMetadata.mockRejectedValueOnce(
    Object.assign(new Error('Synthetic metadata propagation'), { type }),
  );
  const result = expect(ensureMessagingTopics(config)).resolves.toBeUndefined();
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(admin.fetchTopicMetadata).toHaveBeenCalledTimes(2);
  expect(admin.fetchTopicMetadata).toHaveBeenCalledWith({
    topics: [config.topic, config.deadLetterTopic],
  });
  expect(admin.disconnect).toHaveBeenCalledOnce();
});

it('waits for both existing topics to have usable partition leaders', async () => {
  admin.createTopics.mockResolvedValue(false);
  admin.fetchTopicMetadata
    .mockResolvedValueOnce({ topics: [] })
    .mockResolvedValueOnce({ topics: [metadata.topics[0]] })
    .mockResolvedValueOnce({
      topics: metadata.topics.map((topic) => ({ ...topic, partitions: [] })),
    })
    .mockResolvedValueOnce({
      topics: metadata.topics.map((topic) => ({
        ...topic,
        partitions: [{ partitionId: 0, leader: -1, partitionErrorCode: 0 }],
      })),
    });
  const result = expect(ensureMessagingTopics(config)).resolves.toBeUndefined();
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(admin.fetchTopicMetadata).toHaveBeenCalledTimes(5);
  expect(admin.createTopics).toHaveBeenCalledOnce();
  expect(admin.disconnect).toHaveBeenCalledOnce();
});

it('fails and disconnects when topic leaders never become available', async () => {
  admin.fetchTopicMetadata.mockRejectedValue(
    Object.assign(new Error('Synthetic missing topic'), {
      type: 'UNKNOWN_TOPIC_OR_PARTITION',
    }),
  );
  const result = expect(ensureMessagingTopics(config)).rejects.toThrow(
    'Kafka topic leaders did not become ready within 30 seconds',
  );
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(performance.now()).toBe(30_000);
  expect(admin.disconnect).toHaveBeenCalledOnce();
});

it('reports authorization errors immediately without retrying them', async () => {
  const error = Object.assign(new Error('Synthetic authorization failure'), {
    type: 'TOPIC_AUTHORIZATION_FAILED',
  });
  admin.fetchTopicMetadata.mockRejectedValue(error);
  await expect(ensureMessagingTopics(config)).rejects.toBe(error);
  expect(admin.fetchTopicMetadata).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(admin.disconnect).toHaveBeenCalledOnce();
});

it('reports topic-creation failures and disconnects without polling metadata', async () => {
  const error = new Error('Synthetic topic creation failure');
  admin.createTopics.mockRejectedValue(error);
  await expect(ensureMessagingTopics(config)).rejects.toBe(error);
  expect(admin.fetchTopicMetadata).not.toHaveBeenCalled();
  expect(admin.disconnect).toHaveBeenCalledOnce();
});
