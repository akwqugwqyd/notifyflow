import type { DeliveryResult } from './email-provider.js';

export function readRetryPolicy(env: NodeJS.ProcessEnv = process.env) {
  const integer = (
    name: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`Invalid ${name}`);
    return value;
  };
  const maxAttempts = integer('DELIVERY_MAX_ATTEMPTS', 3, 1, 10);
  const baseDelayMs = integer('DELIVERY_RETRY_BASE_MS', 5_000, 100, 86_400_000);
  const maxDelayMs = integer('DELIVERY_RETRY_MAX_MS', 60_000, 100, 86_400_000);
  const rawJitter = env.DELIVERY_RETRY_JITTER_RATIO ?? '0.2';
  const jitterRatio = Number(rawJitter);
  if (
    baseDelayMs > maxDelayMs ||
    !/^(?:0|0?\.\d+)$/.test(rawJitter) ||
    !Number.isFinite(jitterRatio) ||
    jitterRatio < 0 ||
    jitterRatio > 0.5
  )
    throw new Error('Invalid delivery retry delay/jitter configuration');
  return { maxAttempts, baseDelayMs, maxDelayMs, jitterRatio };
}
export type RetryPolicy = ReturnType<typeof readRetryPolicy>;

export function retryDelayMs(
  attemptNumber: number,
  policy: RetryPolicy,
  random: () => number = Math.random,
) {
  const nominal = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** (attemptNumber - 1),
  );
  const jitter = 1 - policy.jitterRatio + 2 * policy.jitterRatio * random();
  return Math.min(policy.maxDelayMs, Math.max(1, Math.round(nominal * jitter)));
}

export function deliveryOutcome(result: DeliveryResult) {
  if (result.ok) return 'sent';
  if (
    [
      'PROVIDER_OUTCOME_UNKNOWN',
      'PROVIDER_INVALID_RESPONSE',
      'STALE_PROCESSING_UNKNOWN',
    ].includes(result.errorCode)
  )
    return 'unknown';
  // Only explicit, allowlisted rejections are safe to retry. A generic network
  // exception, gateway error or in-progress idempotent request is ambiguous.
  if (
    [
      'PROVIDER_HTTP_409',
      'PROVIDER_HTTP_500',
      'PROVIDER_HTTP_502',
      'PROVIDER_HTTP_504',
    ].includes(result.errorCode)
  )
    return 'unknown';
  if (
    [
      'PROVIDER_HTTP_429',
      'PROVIDER_HTTP_503',
      'WORKER_BEFORE_PROVIDER',
    ].includes(result.errorCode)
  )
    return 'retryable';
  return 'permanent';
}
