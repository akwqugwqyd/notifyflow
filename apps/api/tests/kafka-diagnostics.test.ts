import { expect, it } from 'vitest';
import {
  assertTopicLeaders,
  kafkaDiagnostics,
} from '../src/messaging/diagnostics.js';

it.each([
  ['UNKNOWN_TOPIC_OR_PARTITION', 'topic-missing-or-unknown'],
  ['LEADER_NOT_AVAILABLE', 'leader-unavailable'],
  ['NOT_LEADER_FOR_PARTITION', 'leader-unavailable'],
  ['GROUP_COORDINATOR_NOT_AVAILABLE', 'consumer-group'],
  ['NOT_COORDINATOR_FOR_GROUP', 'consumer-group'],
  ['REBALANCE_IN_PROGRESS', 'consumer-group'],
  ['UNKNOWN_MEMBER_ID', 'consumer-group'],
  ['GROUP_AUTHORIZATION_FAILED', 'authorization'],
  ['TOPIC_AUTHORIZATION_FAILED', 'authorization'],
  ['SASL_AUTHENTICATION_FAILED', 'authentication'],
])(
  'identifies protocol failures through retry wrappers: %s',
  (type, category) => {
    const cause = Object.assign(new Error('private payload'), {
      name: 'KafkaJSProtocolError',
      type,
      code: 3,
      retriable: true,
    });
    const error = Object.assign(new Error('private wrapper', { cause }), {
      name: 'KafkaJSNumberOfRetriesExceeded',
      retryCount: 5,
      retriable: false,
    });
    expect(kafkaDiagnostics(error)).toMatchObject({
      category,
      causes: [
        { name: 'KafkaJSNumberOfRetriesExceeded', retryCount: 5 },
        { type, code: 3, retriable: true },
      ],
    });
  },
);

it.each([
  ['ENOTFOUND', 'dns'],
  ['EAI_AGAIN', 'dns'],
  ['ECONNREFUSED', 'connectivity'],
  ['ECONNRESET', 'connectivity'],
  ['EHOSTUNREACH', 'connectivity'],
  ['ETIMEDOUT', 'timeout'],
])('distinguishes DNS, connection and timeout errors: %s', (code, category) => {
  const cause = Object.assign(new Error('connection failed'), {
    name: 'KafkaJSConnectionError',
    code,
    broker: 'kafka.railway.internal:9092',
  });
  expect(
    kafkaDiagnostics(new Error('retry exhausted', { cause })),
  ).toMatchObject({
    category,
    causes: [{}, { code, broker: 'kafka.railway.internal:9092' }],
  });
});

it('never emits raw exception text, stacks, payloads, credential URLs or unknown machine fields', () => {
  const secret = 'sensitive-provider-key';
  const error = Object.assign(new Error(secret), {
    name: secret,
    type: secret,
    code: secret,
    broker: `user:${secret}@kafka:9092`,
    password: secret,
    records: [{ value: secret }],
    sasl: { password: secret },
  });
  const serialized = JSON.stringify(kafkaDiagnostics(error));
  expect(serialized).not.toContain(secret);
  expect(kafkaDiagnostics(secret)).toEqual({ category: 'unknown', causes: [] });
  expect(kafkaDiagnostics(error).category).toBe('unknown');
});

it('bounds and terminates cyclic cause chains', () => {
  const error = new Error('private');
  error.cause = error;
  expect(kafkaDiagnostics(error).causes).toHaveLength(1);
  let nested = error;
  for (let i = 0; i < 20; i++) nested = new Error('private', { cause: nested });
  expect(kafkaDiagnostics(nested).causes).toHaveLength(8);
});

it('checks exact topic names rather than accepting two unrelated topics', () => {
  expect(() =>
    assertTopicLeaders(
      {
        topics: [
          {
            name: 'wrong-topic',
            partitions: [{ leader: 1, partitionErrorCode: 0 }],
          },
        ],
      },
      ['expected-topic'],
    ),
  ).toThrow();
  try {
    assertTopicLeaders({ topics: [] }, ['expected-topic']);
  } catch (error) {
    expect(kafkaDiagnostics(error).category).toBe('topic-missing-or-unknown');
  }
});

it.each([
  [-1, 0, 'leader-unavailable'],
  [1, 3, 'topic-missing-or-unknown'],
  [1, 5, 'leader-unavailable'],
  [1, 29, 'authorization'],
  [1, 42, 'unknown'],
])(
  'identifies invalid partition metadata (%i, %i)',
  (leader, partitionErrorCode, category) => {
    let captured: unknown;
    try {
      assertTopicLeaders(
        {
          topics: [
            { name: 'delivery', partitions: [{ leader, partitionErrorCode }] },
          ],
        },
        ['delivery'],
      );
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(Error);
    expect(kafkaDiagnostics(captured).category).toBe(category);
  },
);
