-- Additive migration: no tables/data are dropped and legacy PENDING is not queued.
ALTER TYPE "NotificationStatus" ADD VALUE 'UNKNOWN';
ALTER TYPE "AttemptStatus" ADD VALUE 'UNKNOWN';
ALTER TABLE "Notification" ADD COLUMN "processingStartedAt" TIMESTAMPTZ(3),
    ADD COLUMN "processingToken" UUID;
CREATE UNIQUE INDEX "Notification_id_organizationId_key" ON "Notification"("id", "organizationId");
CREATE INDEX "Notification_status_processingStartedAt_idx" ON "Notification"("status", "processingStartedAt");
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED');
CREATE TABLE "OutboxEvent" (
    "id" UUID PRIMARY KEY,
    "eventType" VARCHAR(80) NOT NULL,
    "notificationId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "publishedAt" TIMESTAMPTZ(3),
    "lockToken" UUID,
    "lockedUntil" TIMESTAMPTZ(3),
    "publicationAttempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(80),
    CONSTRAINT "OutboxEvent_notificationId_organizationId_fkey" FOREIGN KEY ("notificationId", "organizationId") REFERENCES "Notification"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OutboxEvent_publication_state_check" CHECK (("status" = 'PUBLISHED') = ("publishedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX "OutboxEvent_notificationId_key" ON "OutboxEvent"("notificationId");
CREATE UNIQUE INDEX "OutboxEvent_notificationId_organizationId_key" ON "OutboxEvent"("notificationId", "organizationId");
CREATE INDEX "OutboxEvent_status_createdAt_idx" ON "OutboxEvent"("status", "createdAt");
