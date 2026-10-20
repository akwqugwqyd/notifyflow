-- A pre-upgrade in-flight request cannot safely be re-sent. Preserve its records
-- while making uncertainty explicit. Separate migration uses newly added enums.
UPDATE "DeliveryAttempt" SET "status" = 'UNKNOWN',
  "errorCode" = COALESCE("errorCode", 'LEGACY_PROCESSING_UNKNOWN'),
  "errorMessage" = 'Pre-upgrade delivery outcome is unknown; manual reconciliation required.',
  "finishedAt" = COALESCE("finishedAt", CURRENT_TIMESTAMP)
WHERE "status" = 'PROCESSING' OR "errorCode" IN ('PROVIDER_OUTCOME_UNKNOWN', 'PROVIDER_INVALID_RESPONSE');
UPDATE "Notification" SET "status" = 'UNKNOWN', "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'PROCESSING' OR EXISTS (
  SELECT 1 FROM "DeliveryAttempt" a WHERE a."notificationId" = "Notification"."id" AND a."status" = 'UNKNOWN'
);
