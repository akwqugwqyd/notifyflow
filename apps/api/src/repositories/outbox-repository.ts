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
            AND (${organizationId ?? null}::uuid IS NULL OR "organizationId" = ${organizationId ?? null}::uuid)
            AND ("lockedUntil" IS NULL OR "lockedUntil" < CURRENT_TIMESTAMP)
          ORDER BY "createdAt", "id" LIMIT 1 FOR UPDATE SKIP LOCKED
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
      await database.outboxEvent.updateMany({
        where: { id, lockToken: token, status: 'PENDING' },
        data: {
          lockToken: null,
          lockedUntil: null,
          lastError: 'KAFKA_PUBLISH_FAILED',
        },
      });
    },
  };
}
export type OutboxRepository = ReturnType<typeof createOutboxRepository>;
