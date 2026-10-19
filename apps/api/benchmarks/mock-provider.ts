import { setTimeout as delay } from 'node:timers/promises';
import { createResendProvider } from '../src/services/email-provider.js';
import type { BenchmarkConfig } from './config.js';

// Exercise the REAL transport's parsing, error mapping and 10-second timeout.
// This fetch replacement has no network implementation and cannot send email.
export function createMockProvider(config: BenchmarkConfig) {
  const stats = {
    calls: 0,
    accepted: 0,
    rejected: 0,
    aborted: 0,
    active: 0,
    maxActive: 0,
  };
  const fetcher: typeof fetch = async (url, options) => {
    if (url !== 'https://api.resend.com/emails')
      throw new Error('Unexpected mock provider URL');
    const call = ++stats.calls;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    try {
      await delay(
        config.scenario === 'timeout' ? 15_000 : config.delayMs,
        undefined,
        {
          ...(options?.signal ? { signal: options.signal } : {}),
        },
      );
      if (
        config.scenario === 'failure' ||
        (config.scenario === 'mixed' && call % config.failEvery === 0)
      ) {
        stats.rejected++;
        return new Response(null, { status: 503 });
      }
      stats.accepted++;
      return Response.json({ id: `mock-${call}` });
    } catch (error) {
      stats.aborted++;
      throw error;
    } finally {
      stats.active--;
    }
  };
  return {
    provider: createResendProvider(
      {
        RESEND_API_KEY: 'benchmark-mock-only',
        EMAIL_FROM: 'benchmark@example.com',
      },
      fetcher,
    ),
    stats,
  };
}
