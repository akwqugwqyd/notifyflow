CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL', 'SMS', 'WEBHOOK', 'IN_APP');
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED');

CREATE TABLE "Notification" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient" VARCHAR(320) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Notification_recipient_not_blank" CHECK ("recipient" ~ '[^[:space:]]'),
    CONSTRAINT "Notification_subject_not_blank" CHECK ("subject" ~ '[^[:space:]]'),
    CONSTRAINT "Notification_message_valid" CHECK (
        char_length("message") BETWEEN 1 AND 10000 AND "message" ~ '[^[:space:]]'
    )
);

CREATE INDEX "Notification_createdAt_id_idx" ON "Notification"("createdAt" DESC, "id" DESC);
CREATE INDEX "Notification_status_createdAt_id_idx" ON "Notification"("status", "createdAt" DESC, "id" DESC);
