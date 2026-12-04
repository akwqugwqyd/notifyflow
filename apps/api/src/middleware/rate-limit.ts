import type { RequestHandler } from 'express';
import { HttpError } from '../errors.js';
import { organizationId } from './auth.js';

export type RateLimitConfig = {
  max: number;
  windowMs: number;
};

export function readNotificationRateLimitConfig(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitConfig {
  const rawMax = env.NOTIFICATION_RATE_LIMIT_MAX ?? '300';
  const max = Number(rawMax);
  if (!/^\d+$/.test(rawMax) || !Number.isSafeInteger(max) || max > 100_000) {
    throw new Error(
      'NOTIFICATION_RATE_LIMIT_MAX must be an integer between 0 and 100000',
    );
  }
  const rawWindow = env.NOTIFICATION_RATE_LIMIT_WINDOW_MS ?? '60000';
  const windowMs = Number(rawWindow);
  if (
    !/^\d+$/.test(rawWindow) ||
    !Number.isSafeInteger(windowMs) ||
    windowMs < 1_000 ||
    windowMs > 3_600_000
  ) {
    throw new Error(
      'NOTIFICATION_RATE_LIMIT_WINDOW_MS must be an integer between 1000 and 3600000',
    );
  }
  return { max, windowMs };
}

export function createOrganizationRateLimiter(
  config: RateLimitConfig,
  now: () => number = Date.now,
): RequestHandler {
  if (config.max === 0) {
    return (_req, _res, next) => next();
  }
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (_req, res, next) => {
    const key = organizationId(res);
    const currentNow = now();
    for (const [entryKey, entry] of buckets) {
      if (entry.resetAt <= currentNow) buckets.delete(entryKey);
    }
    const existing = buckets.get(key);
    if (!existing && buckets.size >= 10_000) {
      res.set('Retry-After', String(Math.ceil(config.windowMs / 1_000)));
      throw new HttpError(
        429,
        'Notification rate limit temporarily unavailable',
      );
    }
    const bucket =
      existing && existing.resetAt > currentNow
        ? existing
        : { count: 0, resetAt: currentNow + config.windowMs };
    bucket.count += 1;
    buckets.set(key, bucket);

    const remaining = Math.max(0, config.max - bucket.count);
    const resetSeconds = Math.max(
      1,
      Math.ceil((bucket.resetAt - currentNow) / 1_000),
    );
    res.set({
      'X-RateLimit-Limit': String(config.max),
      'X-RateLimit-Remaining': String(remaining),
      'X-RateLimit-Reset': String(Math.ceil(bucket.resetAt / 1_000)),
    });

    if (bucket.count > config.max) {
      res.set('Retry-After', String(resetSeconds));
      throw new HttpError(
        429,
        'Too many notification requests; try again later',
      );
    }
    next();
  };
}
