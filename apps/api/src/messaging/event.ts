import { z } from 'zod';
import { randomUUID } from 'node:crypto';

export const legacyDeliveryEventType = 'notification.delivery.requested.v1';
export const deliveryEventType = 'notification.delivery.requested.v2';
export const deadLetterEventType = 'notification.delivery.dead-letter.v1';
export const poisonMessageEventType = 'notification.delivery.poison.v1';
export const poisonErrorCategories = [
  'malformed-json',
  'invalid-schema',
  'unknown-event-type',
  'unrecognized-event',
  'identity-mismatch',
  'invalid-attempt-generation',
] as const;
export type PoisonErrorCategory = (typeof poisonErrorCategories)[number];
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
export const poisonMessageEventSchema = z.strictObject({
  version: z.literal(1),
  eventType: z.literal(poisonMessageEventType),
  eventId: z.uuid(),
  topic: z.string().min(1).max(200),
  partition: z.number().int().min(0),
  offset: z.string().regex(/^\d+$/),
  timestamp: z.string().min(1).max(64),
  errorCategory: z.enum(poisonErrorCategories),
  originalEventId: z.uuid().optional(),
  notificationId: z.uuid().optional(),
  organizationId: z.uuid().optional(),
});
export const outboxEventSchema = z.union([
  deliveryEventSchema,
  deadLetterEventSchema,
]);
export const publishedEventSchema = z.union([
  outboxEventSchema,
  poisonMessageEventSchema,
]);
export type DeliveryEvent = z.infer<typeof deliveryEventSchema>;
export type OutboxPayload = z.infer<typeof outboxEventSchema>;
export type PoisonMessageEvent = z.infer<typeof poisonMessageEventSchema>;
export type PublishedEvent = z.infer<typeof publishedEventSchema>;
export const deliveryAttemptNumber = (event: DeliveryEvent) =>
  event.version === 1 ? 1 : event.attemptNumber;
export const isDeadLetterEvent = (
  event: PublishedEvent,
): event is z.infer<typeof deadLetterEventSchema> | PoisonMessageEvent =>
  'eventType' in event &&
  (event.eventType === deadLetterEventType ||
    event.eventType === poisonMessageEventType);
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
export function newPoisonMessageEvent(input: {
  topic: string;
  partition: number;
  offset: string;
  timestamp: string;
  errorCategory: PoisonErrorCategory;
  originalEventId?: string;
  notificationId?: string;
  organizationId?: string;
}): PoisonMessageEvent {
  return poisonMessageEventSchema.parse({
    version: 1 as const,
    eventType: poisonMessageEventType,
    eventId: randomUUID(),
    topic: input.topic,
    partition: input.partition,
    offset: input.offset,
    timestamp: input.timestamp,
    errorCategory: input.errorCategory,
    ...(input.originalEventId
      ? { originalEventId: input.originalEventId }
      : {}),
    ...(input.notificationId ? { notificationId: input.notificationId } : {}),
    ...(input.organizationId ? { organizationId: input.organizationId } : {}),
  });
}
