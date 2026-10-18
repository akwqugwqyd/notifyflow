-- Additive migration: existing notification content and UUIDs are preserved.
CREATE TABLE "Organization" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "name" VARCHAR(120) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Organization_name_not_blank" CHECK (btrim("name") <> '')
);
INSERT INTO "Organization" ("id", "name")
SELECT '00000000-0000-4000-8000-000000000001', 'Legacy local data'
WHERE EXISTS (SELECT 1 FROM "Notification");
ALTER TABLE "Notification" ADD COLUMN "organizationId" UUID,
 ADD COLUMN "idempotencyKey" VARCHAR(200), ADD COLUMN "requestHash" VARCHAR(64),
 ADD COLUMN "templateId" UUID;
UPDATE "Notification" SET "organizationId" = '00000000-0000-4000-8000-000000000001';
ALTER TABLE "Notification" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey"
 FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_idempotency_pair"
 CHECK (("idempotencyKey" IS NULL) = ("requestHash" IS NULL));
CREATE UNIQUE INDEX "Notification_organizationId_idempotencyKey_key" ON "Notification"("organizationId", "idempotencyKey");
CREATE INDEX "Notification_organizationId_createdAt_id_idx" ON "Notification"("organizationId", "createdAt" DESC, "id" DESC);
CREATE INDEX "Notification_organizationId_status_createdAt_id_idx" ON "Notification"("organizationId", "status", "createdAt" DESC, "id" DESC);
CREATE TABLE "ApiKey" (
 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "organizationId" UUID NOT NULL,
 "name" VARCHAR(120) NOT NULL, "prefix" VARCHAR(16) NOT NULL, "keyHash" VARCHAR(64) NOT NULL,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "revokedAt" TIMESTAMPTZ(3),
 CONSTRAINT "ApiKey_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");
CREATE INDEX "ApiKey_organizationId_createdAt_idx" ON "ApiKey"("organizationId", "createdAt");
CREATE TABLE "EmailTemplate" (
 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "organizationId" UUID NOT NULL,
 "name" VARCHAR(120) NOT NULL, "subject" VARCHAR(255) NOT NULL, "message" TEXT NOT NULL,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "EmailTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "EmailTemplate_content_valid" CHECK (btrim("name") <> '' AND btrim("subject") <> '' AND char_length("message") BETWEEN 1 AND 10000 AND "message" ~ '[^[:space:]]')
);
CREATE UNIQUE INDEX "EmailTemplate_id_organizationId_key" ON "EmailTemplate"("id", "organizationId");
CREATE INDEX "EmailTemplate_organizationId_createdAt_idx" ON "EmailTemplate"("organizationId", "createdAt");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_templateId_organizationId_fkey"
 FOREIGN KEY ("templateId", "organizationId") REFERENCES "EmailTemplate"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TYPE "AttemptStatus" AS ENUM ('PROCESSING', 'SENT', 'FAILED');
CREATE TABLE "DeliveryAttempt" (
 "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(), "notificationId" UUID NOT NULL,
 "attemptNumber" INTEGER NOT NULL CHECK ("attemptNumber" > 0), "status" "AttemptStatus" NOT NULL DEFAULT 'PROCESSING',
 "provider" VARCHAR(30) NOT NULL DEFAULT 'resend', "providerMessageId" VARCHAR(255), "providerResponse" JSONB,
 "errorCode" VARCHAR(80), "errorMessage" VARCHAR(500),
 "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "finishedAt" TIMESTAMPTZ(3),
 CONSTRAINT "DeliveryAttempt_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DeliveryAttempt_notificationId_attemptNumber_key" ON "DeliveryAttempt"("notificationId", "attemptNumber");
CREATE TABLE "AdminSession" (
 "tokenHash" VARCHAR(64) PRIMARY KEY, "csrfToken" VARCHAR(64) NOT NULL, "credentialVersion" VARCHAR(64) NOT NULL,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "AdminSession_expiresAt_idx" ON "AdminSession"("expiresAt");
