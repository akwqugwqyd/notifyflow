import type { DeliveryEvent } from '../messaging/event.js';
import type { DeliveryRepository } from '../repositories/delivery-repository.js';
import type { EmailProvider, DeliveryResult } from './email-provider.js';

export function createDeliveryService(
  repository: DeliveryRepository,
  provider: EmailProvider,
) {
  return {
    async process(event: DeliveryEvent) {
      const claim = await repository.claim(event);
      if (claim.kind !== 'claimed') return claim.kind;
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
      // If persistence fails, the Kafka offset is NOT committed. A replay sees
      // PROCESSING, never calls the provider again, and waits for stale detection.
      await repository.finish(
        claim.notification.id,
        claim.notification.organizationId,
        claim.attempt.id,
        claim.token,
        result,
      );
      return 'done' as const;
    },
  };
}
export type DeliveryService = ReturnType<typeof createDeliveryService>;
