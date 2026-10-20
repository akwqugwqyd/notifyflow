import { deliveryEventSchema, type DeliveryEvent } from '../messaging/event.js';
import type { OutboxRepository } from '../repositories/outbox-repository.js';

export type EventPublisher = { publish(event: DeliveryEvent): Promise<void> };
export function createOutboxService(
  repository: OutboxRepository,
  publisher: EventPublisher,
  leaseMs: number,
) {
  return {
    async publishOne() {
      const row = await repository.claim(leaseMs);
      if (!row) return false;
      try {
        await publisher.publish(deliveryEventSchema.parse(row.payload));
        // A false return means another publisher acquired an expired lease.
        // Either copy may be delivered; DB worker claims deduplicate both.
        await repository.published(row.id, row.lockToken!);
        return true;
      } catch (error) {
        await repository.release(row.id, row.lockToken!);
        throw error;
      }
    },
  };
}
