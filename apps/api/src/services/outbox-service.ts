import {
  outboxEventSchema,
  eventTypeOf,
  type OutboxPayload,
} from '../messaging/event.js';
import type { OutboxRepository } from '../repositories/outbox-repository.js';

export type EventPublisher = { publish(event: OutboxPayload): Promise<void> };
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
        const event = outboxEventSchema.parse(row.payload);
        if (
          eventTypeOf(event) !== row.eventType ||
          event.eventId !== row.id ||
          event.notificationId !== row.notificationId ||
          event.organizationId !== row.organizationId ||
          ('attemptNumber' in event ? event.attemptNumber : 1) !==
            row.attemptNumber
        )
          throw new Error('Outbox event identity/type mismatch');
        await publisher.publish(event);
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
