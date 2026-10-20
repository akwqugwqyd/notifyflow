import { describe, expect, it } from 'vitest';
import {
  deliveryOutcome,
  readRetryPolicy,
  retryDelayMs,
} from '../src/services/retry-policy.js';
import { readMessagingConfig } from '../src/messaging/config.js';

describe('delivery retry policy', () => {
  it('defaults to three total attempts and approximately 5s/10s backoff', () => {
    const policy = readRetryPolicy({});
    expect(policy.maxAttempts).toBe(3);
    expect(retryDelayMs(1, policy, () => 0.5)).toBe(5_000);
    expect(retryDelayMs(2, policy, () => 0.5)).toBe(10_000);
  });
  it('adds bounded jitter and caps subsequent backoff', () => {
    const policy = readRetryPolicy({});
    expect(retryDelayMs(1, policy, () => 0)).toBe(4_000);
    expect(retryDelayMs(1, policy, () => 1)).toBe(6_000);
    expect(retryDelayMs(10, policy, () => 1)).toBe(60_000);
    expect(retryDelayMs(2, { ...policy, jitterRatio: 0 }, () => 0)).toBe(
      10_000,
    );
  });
  it.each([
    { DELIVERY_MAX_ATTEMPTS: '0' },
    { DELIVERY_MAX_ATTEMPTS: '11' },
    { DELIVERY_RETRY_BASE_MS: '0' },
    { DELIVERY_RETRY_BASE_MS: '200', DELIVERY_RETRY_MAX_MS: '100' },
    { DELIVERY_RETRY_JITTER_RATIO: '1' },
    { DELIVERY_RETRY_JITTER_RATIO: '' },
    { DELIVERY_RETRY_JITTER_RATIO: 'NaN' },
  ])('rejects invalid retry configuration %j', (env) =>
    expect(() => readRetryPolicy(env)).toThrow(),
  );
  it.each(['PROVIDER_HTTP_429', 'PROVIDER_HTTP_503', 'WORKER_BEFORE_PROVIDER'])(
    'retries confirmed non-delivery: %s',
    (errorCode) => {
      expect(
        deliveryOutcome({ ok: false, errorCode, errorMessage: 'Synthetic' }),
      ).toBe('retryable');
    },
  );
  it.each([
    'PROVIDER_HTTP_400',
    'PROVIDER_HTTP_401',
    'PROVIDER_HTTP_403',
    'PROVIDER_HTTP_422',
    'PROVIDER_NOT_CONFIGURED',
  ])('does not retry permanent failures: %s', (errorCode) => {
    expect(
      deliveryOutcome({ ok: false, errorCode, errorMessage: 'Synthetic' }),
    ).toBe('permanent');
  });
  it.each([
    'PROVIDER_OUTCOME_UNKNOWN',
    'PROVIDER_INVALID_RESPONSE',
    'STALE_PROCESSING_UNKNOWN',
    'PROVIDER_HTTP_409',
    'PROVIDER_HTTP_500',
    'PROVIDER_HTTP_502',
    'PROVIDER_HTTP_504',
  ])('keeps ambiguous outcomes unknown: %s', (errorCode) => {
    expect(
      deliveryOutcome({ ok: false, errorCode, errorMessage: 'Synthetic' }),
    ).toBe('unknown');
  });
  it('keeps delivery and dead-letter channels separate', () => {
    expect(readMessagingConfig({}).deadLetterTopic).toBe(
      'notifyflow.notification-delivery.v1.dead-letter',
    );
    expect(() =>
      readMessagingConfig({
        KAFKA_TOPIC: 'same.topic',
        KAFKA_DEAD_LETTER_TOPIC: 'same.topic',
      }),
    ).toThrow();
  });
});
