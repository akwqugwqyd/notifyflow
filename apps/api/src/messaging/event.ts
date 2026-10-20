import { z } from 'zod';
import { randomUUID } from 'node:crypto';

export const legacyDeliveryEventType = 'notification.delivery.requested.v1';
export const deliveryEventType = 'notification.delivery.requested.v2';
export const deadLetterEventType = 'notification.delivery.dead-letter.v1';
const identity = {
  eventId: z.uuid(),
  notificationId: z.uuid(),
  organizationId: z.uuid(),
};
const legacyDeliveryEventSchema = z.strictObject({
  version: z.literal(1),
  ...identity,
});
const currentDeliveryEventSchema = z.strictObject({
  version: z.literal(2),
  eventType: z.literal(deliveryEventType),
  ...identity,
  attemptNumber: z.number().int().min(1).max(10),
});
export const deliveryEventSchema = z.union([
  legacyDeliveryEventSchema,
  currentDeliveryEventSchema,
]);
export const deadLetterEventSchema = z.strictObject({
  version: z.literal(1),
  eventType: z.literal(deadLetterEventType),
  ...identity,
  attemptNumber: z.number().int().min(1).max(10),
  reason: z.literal('ATTEMPTS_EXHAUSTED'),
  lastErrorCode: z.string().min(1).max(80),
});
export const outboxEventSchema = z.union([
  deliveryEventSchema,
  deadLetterEventSchema,
]);
export type DeliveryEvent = z.infer<typeof deliveryEventSchema>;
export type OutboxPayload = z.infer<typeof outboxEventSchema>;
export const deliveryAttemptNumber = (event: DeliveryEvent) =>
  event.version === 1 ? 1 : event.attemptNumber;
export const isDeadLetterEvent = (
  event: OutboxPayload,
): event is z.infer<typeof deadLetterEventSchema> =>
  'eventType' in event && event.eventType === deadLetterEventType;
export const eventTypeOf = (event: OutboxPayload) =>
  'eventType' in event ? event.eventType : legacyDeliveryEventType;
export function newDeliveryEvent(
  notificationId: string,
  organizationId: string,
  attemptNumber: number,
) {
  return {
    version: 2 as const,
    eventType: deliveryEventType,
    eventId: randomUUID(),
    notificationId,
    organizationId,
    attemptNumber,
  };
}
export function newDeadLetterEvent(
  notificationId: string,
  organizationId: string,
  attemptNumber: number,
  lastErrorCode: string,
) {
  return {
    version: 1 as const,
    eventType: deadLetterEventType,
    eventId: randomUUID(),
    notificationId,
    organizationId,
    attemptNumber,
    reason: 'ATTEMPTS_EXHAUSTED' as const,
    lastErrorCode,
  };
}
