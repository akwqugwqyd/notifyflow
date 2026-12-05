import { randomUUID } from 'node:crypto';
import type { OutboxEvent, PrismaClient } from '../generated/prisma/client.js';

export function createOutboxRepository(
  database: PrismaClient,
  organizationId?: string,
) {
  return {
    async claim(leaseMs: number) {
      const token = randomUUID();
      const rows = await database.$queryRaw<OutboxEvent[]>`
        UPDATE "OutboxEvent" SET "lockToken" = ${token}::uuid,
          "lockedUntil" = CURRENT_TIMESTAMP + ${leaseMs} * INTERVAL '1 millisecond',
          "publicationAttempts" = "publicationAttempts" + 1
        WHERE "id" = (
          SELECT "id" FROM "OutboxEvent" WHERE "status" = 'PENDING'
            AND "availableAt" <= CURRENT_TIMESTAMP
            AND (${organizationId ?? null}::uuid IS NULL OR "organizationId" = ${organizationId ?? null}::uuid)
            AND ("lockedUntil" IS NULL OR "lockedUntil" < CURRENT_TIMESTAMP)
          ORDER BY "availableAt", "createdAt", "id" LIMIT 1 FOR UPDATE SKIP LOCKED
        ) RETURNING *`;
      return rows[0] ?? null;
    },
    async published(id: string, token: string) {
      const result = await database.outboxEvent.updateMany({
        where: { id, lockToken: token, status: 'PENDING' },
        data: {
          status: 'PUBLISHED',
          publishedAt: new Date(),
          lockToken: null,
          lockedUntil: null,
          lastError: null,
        },
      });
      return result.count === 1;
    },
    async release(id: string, token: string) {
      // Give other ready events a turn if only one topic/event is failing.
      // The database clock also makes publication backoff survive a restart.
      await database.$executeRaw`UPDATE "OutboxEvent" SET "lockToken"=NULL,
        "lockedUntil"=NULL, "lastError"='KAFKA_PUBLISH_FAILED',
        "availableAt"=GREATEST("availableAt",clock_timestamp()+INTERVAL '1 second')
        WHERE "id"=${id}::uuid AND "lockToken"=${token}::uuid AND "status"='PENDING'`;
    },
    async prunePublished(retentionMs: number, limit = 500) {
      if (retentionMs <= 0) return 0;
      return database.$executeRaw`
        DELETE FROM "OutboxEvent"
        WHERE "id" IN (
          SELECT o."id" FROM "OutboxEvent" o
          WHERE o."status" = 'PUBLISHED'
            AND o."publishedAt" IS NOT NULL
            AND o."publishedAt" < clock_timestamp() - ${retentionMs} * INTERVAL '1 millisecond'
            AND (${organizationId ?? null}::uuid IS NULL OR o."organizationId" = ${organizationId ?? null}::uuid)
            AND NOT EXISTS (
              SELECT 1 FROM "Notification" n
              WHERE n."id" = o."notificationId"
                AND n."status" IN ('PENDING', 'PROCESSING')
            )
          ORDER BY o."publishedAt" ASC
          LIMIT ${limit}
        )`;
    },
  };
}
export type OutboxRepository = ReturnType<typeof createOutboxRepository>;
