import { getDatabase } from '../database.js';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import type { ListNotificationsQuery } from '../validation/notification.js';
import { randomUUID } from 'node:crypto';
import { deliveryEventType } from '../messaging/event.js';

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
export function createNotificationRepository(
  getClient: () => PrismaClient = getDatabase,
) {
  return {
    async create(input: StoredNotificationInput) {
      try {
        const notification = await getClient().$transaction(async (client) => {
          // Use the database clock for creation and worker claim timestamps.
          // Prisma's client clock can differ from a Docker VM's clock after sleep.
          const [clock] = await client.$queryRaw<Array<{ now: Date }>>`
            SELECT clock_timestamp() AS now`;
          const row = await client.notification.create({
            data: { ...input, createdAt: clock!.now, updatedAt: clock!.now },
            omit: { processingToken: true },
          });
          const eventId = randomUUID();
          await client.outboxEvent.create({
            data: {
              id: eventId,
              eventType: deliveryEventType,
              notificationId: row.id,
              organizationId: row.organizationId,
              createdAt: clock!.now,
              payload: {
                version: 1,
                eventId,
                notificationId: row.id,
                organizationId: row.organizationId,
              },
            },
          });
          return row;
        });
        return { notification, created: true };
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
        omit: { processingToken: true },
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
        omit: { processingToken: true },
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
            omit: { processingToken: true },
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
  };
}
export type NotificationRepository = ReturnType<
  typeof createNotificationRepository
>;
