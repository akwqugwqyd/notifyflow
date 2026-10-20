// Frozen pre-Kafka path, available only to the benchmark harness.
import { getDatabase } from '../src/database.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import type { ListNotificationsQuery } from '../src/validation/notification.js';
import type { DeliveryResult } from '../src/services/email-provider.js';

export type StoredNotificationInput = {
  organizationId: string;
  recipient: string;
  subject: string;
  message: string;
  channel: 'EMAIL';
  templateId?: string;
  idempotencyKey?: string;
  requestHash?: string;
};
export function createSynchronousRepository(
  getClient: () => PrismaClient = getDatabase,
) {
  return {
    async create(input: StoredNotificationInput) {
      try {
        return {
          notification: await getClient().notification.create({ data: input }),
          created: true,
        };
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002' ||
          !input.idempotencyKey
        )
          throw error;
        const notification = await getClient().notification.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: input.organizationId,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (!notification) throw error;
        return { notification, created: false };
      }
    },
    findByKey(organizationId: string, idempotencyKey: string) {
      return getClient().notification.findUnique({
        where: {
          organizationId_idempotencyKey: { organizationId, idempotencyKey },
        },
      });
    },
    findTemplate(id: string, organizationId: string) {
      return getClient().emailTemplate.findFirst({
        where: { id, organizationId },
      });
    },
    findById(id: string, organizationId: string) {
      return getClient().notification.findFirst({
        where: { id, organizationId },
        include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
      });
    },
    async list(
      { page, limit, status, channel }: ListNotificationsQuery,
      organizationId: string,
    ) {
      const client = getClient();
      const where: Prisma.NotificationWhereInput = {
        organizationId,
        ...(status ? { status } : {}),
        ...(channel ? { channel } : {}),
      };
      const [items, total] = await client.$transaction(
        [
          client.notification.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
          client.notification.count({ where }),
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
      return { items, total };
    },
    async startAttempt(id: string, organizationId: string) {
      return getClient().$transaction(async (client) => {
        const changed = await client.notification.updateMany({
          where: { id, organizationId, status: 'PENDING' },
          data: { status: 'PROCESSING' },
        });
        if (!changed.count) return null;
        return client.deliveryAttempt.create({
          data: { notificationId: id, attemptNumber: 1 },
        });
      });
    },
    async finishAttempt(
      id: string,
      organizationId: string,
      attemptId: string,
      result: DeliveryResult,
    ) {
      const status = result.ok ? 'SENT' : 'FAILED';
      await getClient().$transaction([
        getClient().deliveryAttempt.update({
          where: { id: attemptId },
          data: {
            status,
            finishedAt: new Date(),
            ...(result.ok
              ? {
                  providerMessageId: result.providerMessageId,
                  providerResponse: {
                    id: result.providerMessageId,
                    httpStatus: result.httpStatus,
                  },
                }
              : {
                  errorCode: result.errorCode,
                  errorMessage: result.errorMessage,
                  providerResponse: { httpStatus: result.httpStatus ?? null },
                }),
          },
        }),
        getClient().notification.update({
          where: { id, organizationId },
          data: { status },
        }),
      ]);
    },
  };
}
export type NotificationRepository = ReturnType<
  typeof createSynchronousRepository
>;
