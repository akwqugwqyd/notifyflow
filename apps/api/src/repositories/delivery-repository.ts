import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  deliveryEventSchema,
  deliveryEventType,
  type DeliveryEvent,
} from '../messaging/event.js';
import type { DeliveryResult } from '../services/email-provider.js';

export function createDeliveryRepository(database: PrismaClient) {
  return {
    async claim(event: DeliveryEvent) {
      return database.$transaction(async (tx) => {
        const stored = await tx.outboxEvent.findUnique({
          where: { id: event.eventId },
        });
        if (
          !stored ||
          stored.eventType !== deliveryEventType ||
          stored.notificationId !== event.notificationId ||
          stored.organizationId !== event.organizationId
        )
          throw new Error(
            'Unrecognized delivery event; partition requires investigation',
          );
        const payload = deliveryEventSchema.parse(stored.payload);
        if (
          payload.eventId !== event.eventId ||
          payload.organizationId !== event.organizationId ||
          payload.notificationId !== event.notificationId
        )
          throw new Error('Stored event identity mismatch');
        const token = randomUUID();
        // Capture the actual claim instant, not the transaction's BEGIN time.
        // A transaction can start before a newly committed event becomes visible.
        const [clock] = await tx.$queryRaw<
          Array<{ now: Date }>
        >`SELECT clock_timestamp() AS now`;
        const changed = await tx.notification.updateMany({
          where: {
            id: event.notificationId,
            organizationId: event.organizationId,
            status: 'PENDING',
          },
          data: {
            status: 'PROCESSING',
            processingToken: token,
            processingStartedAt: clock!.now,
          },
        });
        const notification = await tx.notification.findFirstOrThrow({
          where: {
            id: event.notificationId,
            organizationId: event.organizationId,
          },
        });
        if (!changed.count)
          return {
            kind:
              notification.status === 'PROCESSING'
                ? ('busy' as const)
                : ('done' as const),
          };
        const attempt = await tx.deliveryAttempt.create({
          data: { notificationId: notification.id, attemptNumber: 1 },
        });
        return { kind: 'claimed' as const, notification, attempt, token };
      });
    },
    async finish(
      notificationId: string,
      organizationId: string,
      attemptId: string,
      token: string,
      result: DeliveryResult,
    ) {
      const uncertain =
        !result.ok &&
        ['PROVIDER_OUTCOME_UNKNOWN', 'PROVIDER_INVALID_RESPONSE'].includes(
          result.errorCode,
        );
      const status = result.ok ? 'SENT' : uncertain ? 'UNKNOWN' : 'FAILED';
      return database.$transaction(async (tx) => {
        // A stale-claim detector fences late results from a former owner.
        const changed = await tx.notification.updateMany({
          where: {
            id: notificationId,
            organizationId,
            status: 'PROCESSING',
            processingToken: token,
          },
          data: { status, processingToken: null },
        });
        if (!changed.count) return false;
        await tx.deliveryAttempt.update({
          where: { id: attemptId, notificationId },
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
        });
        return true;
      });
    },
    async detectStale(leaseMs: number, limit = 100) {
      return database.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Notification"
          WHERE "status" = 'PROCESSING' AND ("processingStartedAt" IS NULL OR "processingStartedAt" < CURRENT_TIMESTAMP - ${leaseMs} * INTERVAL '1 millisecond')
          ORDER BY "processingStartedAt" NULLS FIRST LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
        if (!rows.length) return 0;
        const ids = rows.map((row) => row.id);
        await tx.notification.updateMany({
          where: { id: { in: ids }, status: 'PROCESSING' },
          data: { status: 'UNKNOWN', processingToken: null },
        });
        await tx.deliveryAttempt.updateMany({
          where: { notificationId: { in: ids }, status: 'PROCESSING' },
          data: {
            status: 'UNKNOWN',
            finishedAt: new Date(),
            errorCode: 'STALE_PROCESSING_UNKNOWN',
            errorMessage:
              'Worker claim expired. Provider acceptance is unknown; manual reconciliation is required. No automatic resend.',
          },
        });
        return ids.length;
      });
    },
  };
}
export type DeliveryRepository = ReturnType<typeof createDeliveryRepository>;
