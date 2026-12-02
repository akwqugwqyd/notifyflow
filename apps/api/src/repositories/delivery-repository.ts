import { randomUUID } from 'node:crypto';
import type {
  PrismaClient,
  Prisma,
  Notification,
} from '../generated/prisma/client.js';
import {
  deliveryEventSchema,
  deliveryAttemptNumber,
  eventTypeOf,
  newDeliveryEvent,
  newDeadLetterEvent,
  type DeliveryEvent,
} from '../messaging/event.js';
import { PoisonMessageError } from '../messaging/poison.js';
import type { DeliveryResult } from '../services/email-provider.js';
import {
  deliveryOutcome,
  readRetryPolicy,
  retryDelayMs,
  type RetryPolicy,
} from '../services/retry-policy.js';

export function createDeliveryRepository(
  database: PrismaClient,
  policy: RetryPolicy = readRetryPolicy(),
  random: () => number = Math.random,
) {
  const now = async (tx: Prisma.TransactionClient) =>
    (
      await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`
    )[0]!.now;
  // Caller owns a row lock: outcome, next state and delivery/DLQ event are atomic.
  async function complete(
    tx: Prisma.TransactionClient,
    notification: Notification,
    attemptId: string,
    result: DeliveryResult,
  ) {
    const at = await now(tx);
    const outcome = deliveryOutcome(result);
    const retry =
      outcome === 'retryable' &&
      notification.attemptCount < notification.maxAttempts;
    const exhausted = outcome === 'retryable' && !retry;
    const nextRetryAt = retry
      ? new Date(
          at.getTime() +
            retryDelayMs(notification.attemptCount, policy, random),
        )
      : null;
    const attemptStatus =
      outcome === 'sent'
        ? 'SENT'
        : outcome === 'unknown'
          ? 'UNKNOWN'
          : 'FAILED';
    await tx.deliveryAttempt.update({
      where: { id: attemptId, notificationId: notification.id },
      data: {
        status: attemptStatus,
        finishedAt: at,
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
    await tx.notification.update({
      where: { id: notification.id },
      data: {
        status: retry ? 'PENDING' : attemptStatus,
        processingToken: null,
        nextRetryAt,
        exhaustedAt: exhausted ? at : null,
        updatedAt: at,
      },
    });
    const event = retry
      ? newDeliveryEvent(
          notification.id,
          notification.organizationId,
          notification.attemptCount + 1,
        )
      : exhausted && !result.ok
        ? newDeadLetterEvent(
            notification.id,
            notification.organizationId,
            notification.attemptCount,
            result.errorCode,
          )
        : null;
    if (event)
      await tx.outboxEvent.create({
        data: {
          id: event.eventId,
          eventType: event.eventType,
          notificationId: notification.id,
          organizationId: notification.organizationId,
          attemptNumber: event.attemptNumber,
          payload: event,
          createdAt: at,
          availableAt: nextRetryAt ?? at,
        },
      });
  }
  return {
    async claim(event: DeliveryEvent) {
      return database.$transaction(async (tx) => {
        const identifiers = {
          originalEventId: event.eventId,
          notificationId: event.notificationId,
          organizationId: event.organizationId,
        };
        const stored = await tx.outboxEvent.findUnique({
          where: { id: event.eventId },
        });
        if (
          !stored ||
          stored.eventType !== eventTypeOf(event) ||
          stored.notificationId !== event.notificationId ||
          stored.organizationId !== event.organizationId
        )
          throw new PoisonMessageError('unrecognized-event', identifiers);
        let payload: DeliveryEvent;
        try {
          payload = deliveryEventSchema.parse(stored.payload);
        } catch {
          throw new PoisonMessageError('identity-mismatch', identifiers);
        }
        const attemptNumber = deliveryAttemptNumber(event);
        if (
          payload.eventId !== event.eventId ||
          payload.organizationId !== event.organizationId ||
          payload.notificationId !== event.notificationId ||
          deliveryAttemptNumber(payload) !== attemptNumber ||
          stored.attemptNumber !== attemptNumber
        )
          throw new PoisonMessageError('identity-mismatch', identifiers);
        const [notification] = await tx.$queryRaw<
          Notification[]
        >`SELECT * FROM "Notification"
          WHERE "id"=${event.notificationId}::uuid AND "organizationId"=${event.organizationId}::uuid FOR UPDATE`;
        if (!notification)
          throw new PoisonMessageError('unrecognized-event', identifiers);
        if (['SENT', 'FAILED', 'UNKNOWN'].includes(notification.status))
          return { kind: 'done' as const };
        if (attemptNumber <= notification.attemptCount)
          return {
            kind:
              notification.status === 'PROCESSING' &&
              attemptNumber === notification.attemptCount
                ? ('busy' as const)
                : ('done' as const),
          };
        if (
          notification.status !== 'PENDING' ||
          attemptNumber !== notification.attemptCount + 1 ||
          attemptNumber > notification.maxAttempts
        )
          throw new PoisonMessageError(
            'invalid-attempt-generation',
            identifiers,
          );
        const at = await now(tx);
        if (notification.nextRetryAt && notification.nextRetryAt > at) {
          // Persist redelivery before acknowledging an early copy; no backoff
          // sleep inside the Kafka consumer and no lost future work.
          await tx.outboxEvent.update({
            where: { id: stored.id },
            data: {
              status: 'PENDING',
              publishedAt: null,
              lockToken: null,
              lockedUntil: null,
              availableAt: notification.nextRetryAt,
            },
          });
          return { kind: 'deferred' as const };
        }
        const token = randomUUID();
        const claimed = await tx.notification.update({
          where: { id: notification.id },
          data: {
            status: 'PROCESSING',
            processingToken: token,
            processingStartedAt: at,
            attemptCount: attemptNumber,
            nextRetryAt: null,
            updatedAt: at,
          },
        });
        const attempt = await tx.deliveryAttempt.create({
          data: {
            notificationId: notification.id,
            attemptNumber,
            startedAt: at,
          },
        });
        return {
          kind: 'claimed' as const,
          notification: claimed,
          attempt,
          token,
        };
      });
    },
    async beginInvocation(
      notificationId: string,
      attemptId: string,
      token: string,
      leaseMs: number,
    ) {
      return database.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          Array<{ id: string }>
        >`SELECT "id" FROM "Notification"
          WHERE "id"=${notificationId}::uuid AND "status"='PROCESSING' AND "processingToken"=${token}::uuid
          AND "processingStartedAt" >= clock_timestamp() - ${leaseMs} * INTERVAL '1 millisecond' FOR UPDATE`;
        if (!rows.length) return false;
        const result = await tx.deliveryAttempt.updateMany({
          where: {
            id: attemptId,
            notificationId,
            status: 'PROCESSING',
            providerStartedAt: null,
          },
          data: { providerStartedAt: await now(tx) },
        });
        return result.count === 1;
      });
    },
    async finish(
      notificationId: string,
      organizationId: string,
      attemptId: string,
      token: string,
      result: DeliveryResult,
    ) {
      return database.$transaction(async (tx) => {
        const [notification] = await tx.$queryRaw<
          Notification[]
        >`SELECT * FROM "Notification"
          WHERE "id"=${notificationId}::uuid AND "organizationId"=${organizationId}::uuid
          AND "status"='PROCESSING' AND "processingToken"=${token}::uuid FOR UPDATE`;
        if (!notification) return false;
        const attempt = await tx.deliveryAttempt.findFirstOrThrow({
          where: {
            id: attemptId,
            notificationId,
            attemptNumber: notification.attemptCount,
            status: 'PROCESSING',
          },
        });
        if (!attempt.providerStartedAt)
          throw new Error('Provider result has no durable invocation marker');
        await complete(tx, notification, attemptId, result);
        return true;
      });
    },
    async detectStale(leaseMs: number, limit = 25) {
      return database.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<
            Notification[]
          >`SELECT * FROM "Notification"
          WHERE "status"='PROCESSING' AND ("processingStartedAt" IS NULL OR "processingStartedAt" < clock_timestamp() - ${leaseMs} * INTERVAL '1 millisecond')
          ORDER BY "processingStartedAt" NULLS FIRST LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
          for (const notification of rows) {
            const attempt = await tx.deliveryAttempt.findFirst({
              where: {
                notificationId: notification.id,
                attemptNumber: notification.attemptCount,
                status: 'PROCESSING',
              },
            });
            if (!attempt) {
              await tx.deliveryAttempt.updateMany({
                where: {
                  notificationId: notification.id,
                  status: 'PROCESSING',
                },
                data: {
                  status: 'UNKNOWN',
                  finishedAt: await now(tx),
                  errorCode: 'STALE_PROCESSING_UNKNOWN',
                  errorMessage:
                    'Claim/attempt metadata is inconsistent. Acceptance is unknown; reconcile manually.',
                },
              });
              await tx.notification.update({
                where: { id: notification.id },
                data: {
                  status: 'UNKNOWN',
                  processingToken: null,
                  nextRetryAt: null,
                },
              });
              continue;
            }
            await complete(
              tx,
              notification,
              attempt.id,
              attempt.providerStartedAt
                ? {
                    ok: false,
                    errorCode: 'STALE_PROCESSING_UNKNOWN',
                    errorMessage:
                      'Worker claim expired after the invocation marker. Acceptance is unknown; reconcile manually. No automatic resend.',
                  }
                : {
                    ok: false,
                    errorCode: 'WORKER_BEFORE_PROVIDER',
                    errorMessage:
                      'Worker claim expired before the invocation marker. Delivery was not invoked; recovery is safe.',
                  },
            );
          }
          return rows.length;
        },
        { timeout: 10_000 },
      );
    },
  };
}
export type DeliveryRepository = ReturnType<typeof createDeliveryRepository>;
