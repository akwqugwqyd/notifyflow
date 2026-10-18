import { z } from 'zod';
import {
  NotificationChannel,
  NotificationStatus,
} from '../generated/prisma/enums.js';

export const subjectSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !value.includes('\0'), 'Must not contain null characters');
export const messageSchema = z
  .string()
  .min(1)
  .max(10_000)
  .refine((value) => !value.includes('\0'), 'Must not contain null characters')
  .refine((value) => value.trim().length > 0, 'Message must not be blank');

export const createNotificationSchema = z
  .strictObject({
    recipient: z.string().trim().max(320).pipe(z.email()),
    subject: subjectSchema.optional(),
    message: messageSchema.optional(),
    templateId: z.uuid().optional(),
    channel: z.literal(NotificationChannel.EMAIL),
  })
  .superRefine((value, context) => {
    if (!value.templateId) {
      if (!value.subject)
        context.addIssue({
          code: 'custom',
          path: ['subject'],
          message: 'Subject is required without a template',
        });
      if (!value.message)
        context.addIssue({
          code: 'custom',
          path: ['message'],
          message: 'Message is required without a template',
        });
    }
  });

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7E]+$/, 'Use printable ASCII without spaces')
  .optional();

export const notificationIdSchema = z.uuid();

function positiveInteger(max: number) {
  return z
    .string()
    .regex(/^[1-9]\d*$/, 'Must be a positive integer')
    .transform(Number)
    .pipe(z.number().int().min(1).max(max));
}

export const listNotificationsSchema = z.strictObject({
  page: positiveInteger(1_000_000).default(1),
  limit: positiveInteger(100).default(20),
  status: z.enum(NotificationStatus).optional(),
  channel: z.enum(NotificationChannel).optional(),
});

export type CreateNotificationInput = z.infer<typeof createNotificationSchema>;
export type ListNotificationsQuery = z.infer<typeof listNotificationsSchema>;
