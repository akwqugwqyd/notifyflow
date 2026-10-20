# ADR 005: durable delivery retries and conservative recovery

Status: accepted for local implementation. Supersedes the no-retry/no-DLQ policy
in ADR 004; preserves its outbox, tenant boundaries and uncertainty guarantees.

## Decision and context

Retry confirmed transient rejections with a bounded per-notification attempt
budget. Save nextRetryAt and an availableAt outbox event in the same PostgreSQL
transaction as the failed attempt. Default to three total attempts, exponential
5s/10s delays and bounded jitter. Store exhausted confirmed failures and their
dead-letter publication intent atomically. Keep the API at HTTP 202 and retain
one notification per API idempotency key.

Keep PENDING for scheduled retries rather than introduce another status. The
persisted deadline and attempt-numbered event generation prevent early or old
events from invoking delivery. The dashboard distinguishes waiting-for-retry
using these fields. Outbox rows are now one-to-many per notification, uniquely
identified by notification/event type/attempt; attempts retain their existing
notification/number uniqueness constraint.

Before provider I/O, commit an invocation marker under the same parent-row lock
used for recovery. Only an unexpired owner may mark invocation. A stale claim
without a marker is provably unsent and can consume another bounded attempt.
A claim with a marker is UNKNOWN, including the unavoidable crash gap between
marker commit and actual invocation. Tokens fence late owners' writes.

The existing publisher routes exhausted events to a separate Kafka topic. There
is no automatic dead-letter consumer/replay loop: database failure state is the
source of truth; duplicate topic messages with one stable event ID are harmless
investigation records. Published acknowledgement is not an exactly-once promise.

## Alternatives considered

- Sleep inside a consumer: simple but blocks unrelated partition work and loses
  schedules on restart. Rejected in favor of persisted due outbox rows.
- Retry topics with consumers that wait: add topics/consumer coordination while
  retaining the same time-scheduling problem. Unnecessary at this scale.
- A new scheduler process or Redis queue: existing publisher polling already
  provides durable due-event handoff; another process/system is unnecessary.
- A RETRY_SCHEDULED status: readable, but redundant with nextRetryAt and attempt
  generation here. Keep the existing lifecycle and expose scheduling metadata.
- Reclaim every stale PROCESSING row: risks duplicate external effects. Reject
  unless the invocation marker proves the provider could not have been called.
- Retry all 5xx/network failures: may repeat accepted sends. Only explicit 429/
  503 rejections are allowlisted; ambiguous results remain UNKNOWN.
- Automatic DLQ replay: creates policy and duplicate-delivery risks; leave it
  for explicit reconciliation/administrative tooling.

## Trade-offs and revisit conditions

The marker adds a database transaction per attempt. Row locks coordinate ownership
but can add contention. Deadline/outbox rows add storage and polling overhead;
scheduled retries are PENDING in aggregate counts. Pre-invocation crashes consume
budget even though no email was sent. Stale active workers can become UNKNOWN,
and late successful results cannot overwrite that conservative classification.
The per-notification budget is frozen at acceptance; later delay settings come
from worker configuration. Operators must keep worker settings consistent.

Revisit with measured contention/backlog, global provider quotas, operational
reconciliation requirements, retention pressure, production replication/security
needs, or an approved safe replay policy. Consider lease renewal, rate limiting,
Retry-After scheduling and supervision before raising concurrency or retry limits.
These decisions do not claim production high availability or exactly-once email.

See [reliability operations](../delivery-reliability.md) for configuration, state
transitions, upgrade precautions, failure classifications and test commands.
