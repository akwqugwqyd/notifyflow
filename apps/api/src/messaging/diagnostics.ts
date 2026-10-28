import type { MessagingConfig } from './config.js';

export type KafkaFailureCategory =
  | 'topic-missing-or-unknown'
  | 'leader-unavailable'
  | 'dns'
  | 'connectivity'
  | 'timeout'
  | 'consumer-group'
  | 'authorization'
  | 'authentication'
  | 'consumer-not-joined'
  | 'heartbeat-stale'
  | 'unknown';

// Allowlisted machine fields only. Error messages/stacks, arbitrary properties,
// Kafka records and environment objects can contain credentials or email data.
const protocolCategories: Record<string, KafkaFailureCategory> = {
  UNKNOWN_TOPIC_OR_PARTITION: 'topic-missing-or-unknown',
  LEADER_NOT_AVAILABLE: 'leader-unavailable',
  NOT_LEADER_FOR_PARTITION: 'leader-unavailable',
  BROKER_NOT_AVAILABLE: 'connectivity',
  NETWORK_EXCEPTION: 'connectivity',
  REQUEST_TIMED_OUT: 'timeout',
  GROUP_LOAD_IN_PROGRESS: 'consumer-group',
  GROUP_COORDINATOR_NOT_AVAILABLE: 'consumer-group',
  NOT_COORDINATOR_FOR_GROUP: 'consumer-group',
  ILLEGAL_GENERATION: 'consumer-group',
  INCONSISTENT_GROUP_PROTOCOL: 'consumer-group',
  INVALID_GROUP_ID: 'consumer-group',
  UNKNOWN_MEMBER_ID: 'consumer-group',
  INVALID_SESSION_TIMEOUT: 'consumer-group',
  REBALANCE_IN_PROGRESS: 'consumer-group',
  MEMBER_ID_REQUIRED: 'consumer-group',
  FENCED_INSTANCE_ID: 'consumer-group',
  TOPIC_AUTHORIZATION_FAILED: 'authorization',
  GROUP_AUTHORIZATION_FAILED: 'authorization',
  CLUSTER_AUTHORIZATION_FAILED: 'authorization',
  SASL_AUTHENTICATION_FAILED: 'authentication',
  UNSUPPORTED_SASL_MECHANISM: 'authentication',
  ILLEGAL_SASL_STATE: 'authentication',
};
const socketCategories: Record<string, KafkaFailureCategory> = {
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  EAI_FAIL: 'dns',
  ECONNREFUSED: 'connectivity',
  ECONNRESET: 'connectivity',
  EHOSTUNREACH: 'connectivity',
  ENETUNREACH: 'connectivity',
  EPIPE: 'connectivity',
  ETIMEDOUT: 'timeout',
};
const names = new Set([
  'Error',
  'AggregateError',
  'TypeError',
  'KafkaJSError',
  'KafkaJSProtocolError',
  'KafkaJSNonRetriableError',
  'KafkaJSNumberOfRetriesExceeded',
  'KafkaJSConnectionError',
  'KafkaJSConnectionClosedError',
  'KafkaJSRequestTimeoutError',
  'KafkaJSTimeout',
  'KafkaJSBrokerNotFound',
  'KafkaJSGroupCoordinatorNotFound',
  'KafkaJSSASLAuthenticationError',
]);

export class KafkaDiagnosticError extends Error {
  constructor(
    readonly stage: string,
    readonly category: KafkaFailureCategory,
    cause?: unknown,
  ) {
    super('Kafka operation unavailable', { cause });
  }
}

export function kafkaDiagnostics(error: unknown) {
  const chain: Array<{
    name: string;
    category: KafkaFailureCategory;
    type?: string;
    code?: string | number;
    retriable?: boolean;
    retryCount?: number;
    broker?: string;
  }> = [];
  const seen = new Set<object>();
  let current = error;
  let stage: string | undefined;
  while (current && typeof current === 'object' && chain.length < 8) {
    if (seen.has(current)) break;
    seen.add(current);
    const item = current as Record<string, unknown>;
    if (current instanceof KafkaDiagnosticError) stage ??= current.stage;
    const type =
      typeof item.type === 'string' &&
      Object.hasOwn(protocolCategories, item.type)
        ? item.type
        : undefined;
    const code =
      typeof item.code === 'number' && Number.isSafeInteger(item.code)
        ? item.code
        : typeof item.code === 'string' &&
            Object.hasOwn(socketCategories, item.code)
          ? item.code
          : undefined;
    const name =
      typeof item.name === 'string' && names.has(item.name)
        ? item.name
        : 'Error';
    const category: KafkaFailureCategory =
      current instanceof KafkaDiagnosticError
        ? current.category
        : (type && protocolCategories[type]) ||
          (typeof code === 'string' && socketCategories[code]) ||
          ([
            'KafkaJSConnectionError',
            'KafkaJSConnectionClosedError',
            'KafkaJSBrokerNotFound',
          ].includes(name)
            ? 'connectivity'
            : ['KafkaJSRequestTimeoutError', 'KafkaJSTimeout'].includes(name)
              ? 'timeout'
              : name === 'KafkaJSGroupCoordinatorNotFound'
                ? 'consumer-group'
                : name === 'KafkaJSSASLAuthenticationError'
                  ? 'authentication'
                  : 'unknown');
    chain.push({
      name,
      category,
      ...(type ? { type } : {}),
      ...(code !== undefined ? { code } : {}),
      ...(typeof item.retriable === 'boolean'
        ? { retriable: item.retriable }
        : {}),
      ...(typeof item.retryCount === 'number' &&
      Number.isSafeInteger(item.retryCount)
        ? { retryCount: item.retryCount }
        : {}),
      ...(typeof item.broker === 'string' &&
      /^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\]):[1-9]\d{0,4}$/.test(item.broker)
        ? { broker: item.broker }
        : {}),
    });
    current = item.cause;
  }
  // The deepest specific cause is more useful than an outer retry-exhausted or
  // connection wrapper. Unknown values are intentionally not stringified.
  return {
    category:
      [...chain].reverse().find((item) => item.category !== 'unknown')
        ?.category ?? 'unknown',
    ...(stage ? { stage } : {}),
    causes: chain,
  };
}

export function kafkaContext(config: MessagingConfig) {
  // readMessagingConfig validates these identifiers/endpoints and rejects URLs,
  // userinfo, queries and whitespace. Never include the full config or env.
  return {
    brokers: config.brokers,
    topic: config.topic,
    deadLetterTopic: config.deadLetterTopic,
    groupId: config.groupId,
  };
}

export function assertTopicLeaders(
  metadata: {
    topics: Array<{
      name: string;
      partitions: Array<{ leader: number; partitionErrorCode: number }>;
    }>;
  },
  topics: string[],
) {
  for (const name of topics) {
    const topic = metadata.topics.find((entry) => entry.name === name);
    if (!topic || !topic.partitions.length)
      throw new KafkaDiagnosticError(
        'topic-metadata',
        'topic-missing-or-unknown',
      );
    for (const partition of topic.partitions) {
      if (partition.partitionErrorCode === 3)
        throw new KafkaDiagnosticError(
          'topic-metadata',
          'topic-missing-or-unknown',
        );
      if (partition.partitionErrorCode === 29)
        throw new KafkaDiagnosticError('topic-metadata', 'authorization');
      if (partition.leader < 0 || [5, 6].includes(partition.partitionErrorCode))
        throw new KafkaDiagnosticError('topic-metadata', 'leader-unavailable');
      if (partition.partitionErrorCode !== 0)
        throw new KafkaDiagnosticError(
          'topic-metadata',
          'unknown',
          Object.assign(new Error('Kafka partition error'), {
            code: partition.partitionErrorCode,
          }),
        );
    }
  }
}
