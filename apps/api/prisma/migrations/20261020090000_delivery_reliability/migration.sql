-- Preserve all existing notification IDs, attempts and queued delivery events.
ALTER TABLE "Notification" ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "nextRetryAt" TIMESTAMPTZ(3), ADD COLUMN "exhaustedAt" TIMESTAMPTZ(3);
ALTER TABLE "DeliveryAttempt" ADD COLUMN "providerStartedAt" TIMESTAMPTZ(3);
UPDATE "Notification" n SET "attemptCount" = a.count, "maxAttempts" = GREATEST(3, a.count)
FROM (SELECT "notificationId", MAX("attemptNumber") AS count FROM "DeliveryAttempt" GROUP BY "notificationId") a
WHERE n.id = a."notificationId";
-- Old workers had no invocation marker: never assume an old claim was unsent.
UPDATE "DeliveryAttempt" SET "providerStartedAt" = "startedAt" WHERE "status" = 'PROCESSING';
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_attempt_bounds_check"
  CHECK ("attemptCount" >= 0 AND "maxAttempts" BETWEEN 1 AND 10 AND "attemptCount" <= "maxAttempts"),
  ADD CONSTRAINT "Notification_retry_state_check" CHECK ("nextRetryAt" IS NULL OR "status" = 'PENDING'),
  ADD CONSTRAINT "Notification_exhausted_state_check" CHECK ("exhaustedAt" IS NULL OR "status" = 'FAILED');
DROP INDEX "OutboxEvent_notificationId_key";
DROP INDEX "OutboxEvent_notificationId_organizationId_key";
DROP INDEX "OutboxEvent_status_createdAt_idx";
ALTER TABLE "OutboxEvent" ADD COLUMN "attemptNumber" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE UNIQUE INDEX "OutboxEvent_notificationId_eventType_attemptNumber_key"
  ON "OutboxEvent"("notificationId", "eventType", "attemptNumber");
CREATE INDEX "OutboxEvent_status_availableAt_createdAt_idx" ON "OutboxEvent"("status", "availableAt", "createdAt");
