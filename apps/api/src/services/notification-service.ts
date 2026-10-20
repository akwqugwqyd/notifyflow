import { HttpError } from '../errors.js';
import type { NotificationRepository } from '../repositories/notification-repository.js';
import { hashToken } from '../security.js';
import { readRetryPolicy } from './retry-policy.js';
import type {
  CreateNotificationInput,
  ListNotificationsQuery,
} from '../validation/notification.js';

export function createNotificationService(
  repository: NotificationRepository,
  maxAttempts = readRetryPolicy().maxAttempts,
) {
  async function getById(id: string, organizationId: string) {
    const notification = await repository.findById(id, organizationId);
    if (!notification) throw new HttpError(404, 'Notification not found');
    return notification;
  }
  return {
    async create(
      input: CreateNotificationInput,
      organizationId: string,
      idempotencyKey?: string,
    ) {
      // Fixed field order hashes the validated request independently of JSON key order.
      const requestHash = hashToken(
        JSON.stringify({
          recipient: input.recipient,
          channel: input.channel,
          subject: input.subject ?? null,
          message: input.message ?? null,
          templateId: input.templateId ?? null,
        }),
      );
      const checkReplay = (storedHash: string | null) => {
        if (storedHash !== requestHash)
          throw new HttpError(
            409,
            'Idempotency key was already used with a different payload',
          );
      };
      if (idempotencyKey) {
        const existing = await repository.findByKey(
          organizationId,
          idempotencyKey,
        );
        if (existing) {
          checkReplay(existing.requestHash);
          return {
            notification: await getById(existing.id, organizationId),
            created: false,
          };
        }
      }
      const template = input.templateId
        ? await repository.findTemplate(input.templateId, organizationId)
        : null;
      if (input.templateId && !template)
        throw new HttpError(404, 'Template not found');
      const { notification, created } = await repository.create({
        maxAttempts,
        organizationId,
        recipient: input.recipient,
        channel: input.channel,
        subject: input.subject ?? template!.subject,
        message: input.message ?? template!.message,
        ...(input.templateId ? { templateId: input.templateId } : {}),
        ...(idempotencyKey ? { idempotencyKey, requestHash } : {}),
      });
      if (!created) checkReplay(notification.requestHash);
      // The committed row and outbox event are the acceptance boundary.
      // Return the insertion snapshot: a fast worker must not change a new
      // request's response from PENDING to a later state before HTTP 202.
      return {
        notification: created
          ? { ...notification, attempts: [] }
          : await getById(notification.id, organizationId),
        created,
      };
    },
    getById,
    async list(query: ListNotificationsQuery, organizationId: string) {
      const { items, total } = await repository.list(query, organizationId);
      return {
        data: items,
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.ceil(total / query.limit),
        },
      };
    },
  };
}
export type NotificationService = ReturnType<typeof createNotificationService>;
