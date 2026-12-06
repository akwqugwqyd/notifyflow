-- CreateIndex
CREATE INDEX "OutboxEvent_status_publishedAt_idx" ON "OutboxEvent"("status", "publishedAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_eventType_attemptNumber_idx" ON "OutboxEvent"("eventType", "attemptNumber");
