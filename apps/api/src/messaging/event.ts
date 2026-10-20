import { z } from 'zod';

export const deliveryEventType = 'notification.delivery.requested.v1';
export const deliveryEventSchema = z.strictObject({
  version: z.literal(1),
  eventId: z.uuid(),
  notificationId: z.uuid(),
  organizationId: z.uuid(),
});
export type DeliveryEvent = z.infer<typeof deliveryEventSchema>;
