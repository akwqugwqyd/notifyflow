// Frozen synchronous baseline for equivalent-condition comparisons only.
import { HttpError } from '../src/errors.js';
import type { NotificationRepository } from './synchronous-repository.js';
import { hashToken } from '../src/security.js';
import type {
  CreateNotificationInput,
  ListNotificationsQuery,
} from '../src/validation/notification.js';
import type {
  EmailProvider,
  DeliveryResult,
} from '../src/services/email-provider.js';

export function createSynchronousService(
  repository: NotificationRepository,
  provider: EmailProvider,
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
        organizationId,
        recipient: input.recipient,
        channel: input.channel,
        subject: input.subject ?? template!.subject,
        message: input.message ?? template!.message,
        ...(input.templateId ? { templateId: input.templateId } : {}),
        ...(idempotencyKey ? { idempotencyKey, requestHash } : {}),
      });
      if (!created) checkReplay(notification.requestHash);
      // Only the insert winner sends. Replays never resume or repeat a delivery.
      if (created) {
        const attempt = await repository.startAttempt(
          notification.id,
          organizationId,
        );
        if (attempt) {
          let result: DeliveryResult;
          try {
            result = await provider.send(notification);
          } catch {
            result = {
              ok: false,
              errorCode: 'PROVIDER_OUTCOME_UNKNOWN',
              errorMessage:
                'Provider outcome is unknown. No automatic retry was made.',
            };
          }
          await repository.finishAttempt(
            notification.id,
            organizationId,
            attempt.id,
            result,
          );
        }
      }
      return {
        notification: await getById(notification.id, organizationId),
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
export type NotificationService = ReturnType<typeof createSynchronousService>;
