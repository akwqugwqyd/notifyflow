import type { Notification, PrismaClient } from '../generated/prisma/client.js';
import { hashToken, randomToken } from '../security.js';
import { HttpError } from '../errors.js';

const keyMetadata = {
  id: true,
  organizationId: true,
  name: true,
  prefix: true,
  createdAt: true,
  revokedAt: true,
} as const;
export function createManagementRepository(getClient: () => PrismaClient) {
  async function organization(id: string) {
    const result = await getClient().organization.findUnique({ where: { id } });
    if (!result) throw new HttpError(404, 'Organization not found');
    return result;
  }
  return {
    organization,
    organizations: () =>
      getClient().organization.findMany({ orderBy: { createdAt: 'asc' } }),
    createOrganization: (name: string) =>
      getClient().organization.create({ data: { name } }),
    async keys(organizationId: string) {
      await organization(organizationId);
      return getClient().apiKey.findMany({
        where: { organizationId },
        select: keyMetadata,
        orderBy: { createdAt: 'desc' },
      });
    },
    async createKey(organizationId: string, name: string) {
      await organization(organizationId);
      const rawKey = `nf_${randomToken()}`;
      const key = await getClient().apiKey.create({
        data: {
          organizationId,
          name,
          prefix: rawKey.slice(0, 11),
          keyHash: hashToken(rawKey),
        },
        select: keyMetadata,
      });
      return { ...key, rawKey };
    },
    async revokeKey(organizationId: string, id: string) {
      const changed = await getClient().apiKey.updateMany({
        where: { id, organizationId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (
        !changed.count &&
        !(await getClient().apiKey.findFirst({ where: { id, organizationId } }))
      )
        throw new HttpError(404, 'API key not found');
    },
    templates: (organizationId: string) =>
      getClient().emailTemplate.findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
      }),
    createTemplate: (
      organizationId: string,
      input: { name: string; subject: string; message: string },
    ) =>
      getClient().emailTemplate.create({ data: { ...input, organizationId } }),
    async stats(organizationId: string) {
      const groups = await getClient().notification.groupBy({
        by: ['status'],
        where: { organizationId },
        _count: { _all: true },
      });
      const stats = {
        total: 0,
        sent: 0,
        failed: 0,
        pending: 0,
        processing: 0,
        unknown: 0,
      };
      for (const group of groups) {
        stats.total += group._count._all;
        stats[
          group.status.toLowerCase() as Exclude<keyof typeof stats, 'total'>
        ] = group._count._all;
      }
      return stats;
    },
    async reconcileUnknown(
      organizationId: string,
      notificationId: string,
      input: {
        outcome: 'SENT' | 'FAILED';
        providerMessageId?: string | undefined;
        note?: string | undefined;
      },
    ) {
      return getClient().$transaction(async (tx) => {
        const [notification] = await tx.$queryRaw<
          Notification[]
        >`SELECT * FROM "Notification"
          WHERE "id"=${notificationId}::uuid AND "organizationId"=${organizationId}::uuid FOR UPDATE`;
        if (!notification) throw new HttpError(404, 'Notification not found');
        if (notification.status !== 'UNKNOWN')
          throw new HttpError(
            409,
            'Only UNKNOWN notifications can be reconciled',
          );
        const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
          SELECT clock_timestamp() AS now`;
        const at = clock!.now;
        const latestAttempt = await tx.deliveryAttempt.findFirst({
          where: { notificationId },
          orderBy: { attemptNumber: 'desc' },
          select: { attemptNumber: true },
        });
        await tx.deliveryAttempt.create({
          data: {
            notificationId,
            attemptNumber: (latestAttempt?.attemptNumber ?? 0) + 1,
            status: input.outcome,
            provider: 'manual_reconcile',
            ...(input.outcome === 'SENT' && input.providerMessageId
              ? { providerMessageId: input.providerMessageId }
              : {}),
            ...(input.outcome === 'FAILED'
              ? { errorCode: 'MANUALLY_RECONCILED_FAILED' }
              : {}),
            errorMessage:
              input.note ??
              (input.outcome === 'SENT'
                ? 'Manually reconciled as accepted by provider.'
                : 'Manually reconciled as failed by administrator.'),
            providerResponse: {
              reconciledBy: 'admin',
              reconciledAt: at.toISOString(),
              ...(input.note ? { note: input.note } : {}),
            },
            startedAt: at,
            finishedAt: at,
          },
        });
        return tx.notification.update({
          where: { id: notificationId },
          data: {
            status: input.outcome,
            processingToken: null,
            nextRetryAt: null,
            updatedAt: at,
          },
          omit: { processingToken: true },
          include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
        });
      });
    },
  };
}
