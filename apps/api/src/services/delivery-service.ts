import { setTimeout as delay } from 'node:timers/promises';
import { Prisma } from '../generated/prisma/client.js';
import type { DeliveryEvent } from '../messaging/event.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type { EmailProvider, DeliveryResult } from './email-provider.js';

const transientPrismaCodes = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2034',
  'P2037',
]);

const transientSocketCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
]);

export function isTransientDatabaseError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientInitializationError) return true;
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    transientPrismaCodes.has(error.code)
  ) {
    return true;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    transientSocketCodes.has(error.code)
  ) {
    return true;
  }
  return false;
}

export type DeliveryServiceOptions = {
  finishMaxAttempts?: number;
  finishRetryBaseMs?: number;
};

export function createDeliveryService(
  repository: DeliveryRepository,
  provider: EmailProvider,
  claimLeaseMs = 60_000,
  options: DeliveryServiceOptions = {},
) {
  const finishMaxAttempts = options.finishMaxAttempts ?? 3;
  const finishRetryBaseMs = options.finishRetryBaseMs ?? 250;

  return {
    async process(event: DeliveryEvent) {
      const claim = await repository.claim(event);
      if (claim.kind !== 'claimed') return claim.kind;
      // A failed marker commit or an expired owner must never invoke the provider.
      if (
        !(await repository.beginInvocation(
          claim.notification.id,
          claim.attempt.id,
          claim.token,
          claimLeaseMs,
        ))
      )
        return 'busy' as const;
      let result: DeliveryResult;
      try {
        result = await provider.send(claim.notification);
      } catch {
        result = {
          ok: false,
          errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
          errorMessage:
            'Provider outcome is unknown. Manual reconciliation required; no automatic resend.',
        };
      }
      // Retry transient finish() DB failures while claim.token is still valid so
      // a confirmed provider outcome is not lost to UNKNOWN. Never re-invoke provider.
      for (let attempt = 1; ; attempt++) {
        try {
          await repository.finish(
            claim.notification.id,
            claim.notification.organizationId,
            claim.attempt.id,
            claim.token,
            result,
          );
          return 'done' as const;
        } catch (error) {
          if (
            attempt >= finishMaxAttempts ||
            !isTransientDatabaseError(error)
          ) {
            throw error;
          }
          await delay(finishRetryBaseMs * 2 ** (attempt - 1));
        }
      }
    },
  };
}
export type DeliveryService = ReturnType<typeof createDeliveryService>;
