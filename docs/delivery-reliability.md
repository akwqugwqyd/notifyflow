# Delivery retries, dead letters and crash recovery

NotifyFlow remains one modular monolith with separately runnable API, publisher
and worker processes. PostgreSQL owns notification state and retry schedules;
Kafka hands off due delivery events. This feature adds no service or queue system.

## Policy and configuration

New notifications default to **three total attempts**: the initial attempt and
at most two retries. `maxAttempts` is captured when the API accepts a notification,
so a later worker configuration change does not silently change an existing
notification's budget. Existing API idempotency still creates one notification;
a replay returns its latest state, including retry information.

Use the existing ignored `apps/api/.env`; defaults require no edits:

| Variable                      | Default                      | Meaning                                                               |
| ----------------------------- | ---------------------------- | --------------------------------------------------------------------- |
| `DELIVERY_MAX_ATTEMPTS`       | `3`                          | Total claim/attempt budget, 1..10; API captures this per notification |
| `DELIVERY_RETRY_BASE_MS`      | `5000`                       | Nominal first retry delay, minimum 100 ms                             |
| `DELIVERY_RETRY_MAX_MS`       | `60000`                      | Backoff cap; must be at least the base; maximum 24 hours              |
| `DELIVERY_RETRY_JITTER_RATIO` | `0.2`                        | Symmetric jitter fraction, 0..0.5; zero is useful in tests            |
| `KAFKA_DEAD_LETTER_TOPIC`     | `${KAFKA_TOPIC}.dead-letter` | Separate delivery-failure topic; must differ from delivery topic      |
| `WORKER_CLAIM_LEASE_MS`       | `60000`                      | Existing stale-claim cutoff, 30000..600000 ms                         |
| `OUTBOX_POLL_MS`              | `500`                        | Existing due-event polling interval                                   |

All API instances should share the attempt-budget setting. All workers should
share backoff/lease settings. Changes require restarting the affected processes.
Already persisted deadlines survive a restart; later failures use the worker's
current delay/jitter policy. Keep the lease comfortably above provider/DB delays.

For failed attempt number `n`, nominal backoff is
`min(maxDelay, baseDelay * 2^(n-1))`. Multiply by a random factor between
`1-jitterRatio` and `1+jitterRatio`, then cap at `maxDelay`.
Defaults therefore schedule the first retry in approximately 4..6 seconds and
the second in 8..12 seconds. These are scheduling delays, not completion SLOs:
polling, Kafka lag, database availability and worker load add time.

| Outcome                                                                                  | Action                                                  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Provider success                                                                         | SENT; stop                                              |
| Explicit HTTP 429 or 503 rejection                                                       | Schedule a retry while budget remains                   |
| Claim expired before invocation marker                                                   | Confirmed unsent; schedule a retry while budget remains |
| Validation/auth/configuration failures, such as 400/401/403/422                          | FAILED; no retry                                        |
| Timeout, connection interruption, invalid success response, unhandled provider exception | UNKNOWN; no automatic retry                             |
| Ambiguous HTTP 409/500/502/504                                                           | UNKNOWN; no automatic retry                             |
| Retryable failure at the attempt limit                                                   | FAILED; atomically record a dead-letter event           |

Native fetch exceptions do not reliably prove whether bytes were accepted, so
this implementation treats all network exceptions conservatively as UNKNOWN.
It does not infer safe retry permission from an exception message. The same
`notification/<UUID>` Resend idempotency key and snapshotted content are reused
for safe retries. Resend's limited idempotency window is an additional defense;
it does not permit automatically resending an uncertain notification.

## Durable scheduling and lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING: notification + initial outbox event
  PENDING --> PROCESSING: due generation claimed + attempt inserted
  PROCESSING --> SENT: acceptance durably recorded
  PROCESSING --> PENDING: confirmed transient failure + nextRetryAt + outbox event
  PROCESSING --> FAILED: permanent failure or exhausted budget
  PROCESSING --> UNKNOWN: uncertain acceptance
```

PENDING with `nextRetryAt = null` means initial queued work; PENDING with a date
means a scheduled retry. A separate retry state is unnecessary: the deadline,
attempt counter and event generation enforce eligibility. Dashboard details show
attempts used, next retry time, terminal exhaustion and the existing full history.
PENDING/PROCESSING details continue polling every two seconds. Overview/history
can be refreshed explicitly; pending counts include scheduled retries.

Each new delivery event contains version 2, stable event/notification/organization
IDs and the intended attempt number. The existing delivery topic name stays
unchanged; version 2 identifies the payload schema. Existing version-1 events
remain readable as attempt 1. A replay of attempt 1 cannot start attempt 2, even after its retry
deadline. Parent row locks and a unique `(notificationId, attemptNumber)` attempt
constraint elect one owner. Terminal notifications are never requeued by replay.

Failure handling saves the failed attempt, PENDING state, next deadline and a
new outbox event in one transaction. The publisher reads only events whose
`availableAt` is due. A Kafka partition is never held sleeping for exponential
backoff. An unexpectedly early copy is acknowledged only after the same outbox
event is durably rearmed for its deadline. Kafka offsets are committed only after
the outcome or retry intent is durable. Database errors leave offsets uncommitted.

Creation, claim, retry and outbox deadline calculations use PostgreSQL time.
Windows/Docker clock differences do not choose retry eligibility. Wall-clock
corrections still matter operationally; this is not a monotonic distributed clock.

## Recovery and the invocation boundary

Claiming creates an attempt with `providerStartedAt = null`. Before any external
provider call, the worker must commit an invocation marker while it still owns
the parent row and its lease is valid. A database failure or expired owner cannot
proceed to provider I/O. Stale recovery and invocation marking lock the same row.

At startup and every five seconds, workers scan at most 25 expired claims with
SKIP LOCKED. Recovery uses the same atomic completion/scheduling transaction:

- No marker: provider invocation was never permitted. Record FAILED with
  WORKER_BEFORE_PROVIDER and schedule the next attempt, or exhaust the budget.
- Marker exists: provider invocation may have occurred. Record UNKNOWN with
  STALE_PROCESSING_UNKNOWN and never resend automatically.
- Missing/inconsistent attempt: conservatively mark UNKNOWN for investigation.

A crash after the marker but before the actual network call remains UNKNOWN.
There is no atomic transaction spanning PostgreSQL and Resend; this conservative
gap is intentional. Pre-invocation crashes consume an attempt slot so repeated
crashes cannot create an infinite recovery loop. An expired owner's token cannot
commit a new invocation marker or overwrite another outcome. A process paused
after its marker may resume its original provider call; this is precisely why
that claim becomes UNKNOWN rather than eligible for another invocation.
There is no lease renewal yet.

If result persistence fails after invocation, including a failed retry-outbox
insert, the transaction rolls back. A later stale scan records UNKNOWN because
the provider's known result was not durably saved. An in-memory 503 response is
not durable proof after a process crash. No blind replacement delivery occurs.

## Dead-letter handling

On exhausted confirmed failures, PostgreSQL atomically records FAILED,
`exhaustedAt`, the last failed attempt and one `notification.delivery.dead-letter.v1`
outbox event. The payload contains IDs, attempt number and a safe error code;
it excludes email content, recipient and credentials. Permanent failures and
UNKNOWN outcomes do not enter this exhaustion topic.

The existing publisher routes that event to the configured dead-letter topic,
using the same leases, acknowledgement-before-PUBLISHED rule and publication
retries. Kafka downtime cannot undo the database terminal state. A publication
failure postpones that event's publication eligibility by one
second, allowing other ready events to proceed instead of starving behind it.
A broker acknowledgement
followed by a publisher crash can produce duplicate dead-letter messages with
the same event ID. Database constraints/terminal transitions prevent a second
exhaustion record or delivery attempt. The topic is an investigation stream;
there is intentionally no consumer that automatically replays it into delivery.
PostgreSQL remains authoritative even if publication is delayed or duplicated.

Both topics default to six partitions, replication factor one and seven-day
retention. Local Kafka is persistent, single-node KRaft, with no HA guarantee.

## Upgrade and local startup

Stop all old API, publisher and worker processes before upgrading. Preserve
existing environment files and volumes; mixed worker versions are unsupported.

```powershell
npm.cmd run db:up
npm.cmd run db:deploy
npm.cmd run kafka:up
```

The additive migration backfills attempt counts and conservatively marks old
in-flight attempts as potentially invoked. It retains existing IDs, statuses,
history and outbox events. Legacy PENDING rows without events are not enqueued;
existing FAILED/UNKNOWN rows are not automatically revived. Do not reset data.

Run each command in its own repository-root terminal:

```powershell
npm.cmd run dev:api
npm.cmd run dev:publisher
npm.cmd run dev:worker
npm.cmd run dev:web
```

Frontend: http://127.0.0.1:5173; API: http://127.0.0.1:3000. Existing Resend
credentials are used only by workers. Start additional workers with the same
command/group. Stop Node processes with Ctrl+C; `kafka:down` stops only Kafka.

## Isolated verification

```powershell
npm.cmd run kafka:test:up
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:kafka
npm.cmd run test:e2e
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
```

Use the existing `.env.test` database on 5433 and test Kafka on 19092. Providers
are mocks; no test sends real email or resets development data. Integration
tests deterministically advance only their own due timestamps. Real Kafka tests
use short configured delays and verify actual retry handoff, two workers,
exhaustion, dead-letter publication and duplicate events. Process fixtures
terminate at known pre-marker/post-acceptance boundaries and restart workers.

To inspect local dead letters without consuming/resubmitting deliveries:

```powershell
docker compose --env-file infra/.env -f infra/compose.yml exec kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server kafka:29092 --topic notifyflow.notification-delivery.v1.dead-letter --from-beginning --timeout-ms 10000
```

Use your configured topic when overridden. Duplicate event IDs are possible;
look up the referenced notification/attempt in PostgreSQL/dashboard. Do not
republish UNKNOWN or exhausted jobs as an automatic recovery action.

## Limits and follow-up work

No exactly-once external delivery, reconciliation API, automatic UNKNOWN retry,
dead-letter replay tool, global provider rate limiter, circuit breaker, Retry-After
header scheduling, lease renewal, outbox purge, metrics dashboard or production
HA/security configuration is introduced. Retained rows/topics need monitoring
and a future retention policy. Human-authorized replacement delivery requires
reconciling provider acceptance first. Historical benchmarks remain historical;
the benchmark harness explicitly uses one attempt for comparable baseline runs.

## Implementation validation (2026-10-20)

The additive migration was applied to the local development and isolated test
databases without a reset. The development database/schema comparison reported
no difference. Development PostgreSQL and Kafka are running; test Kafka was
returned to its original stopped state after verification.

| Check                                            | Actual result |
| ------------------------------------------------ | ------------- |
| API unit/HTTP tests                              | 124 passed    |
| React tests                                      | 9 passed      |
| PostgreSQL integration tests                     | 47 passed     |
| Real-Kafka tests                                 | 8 passed      |
| Chromium workflow                                | 1 passed      |
| Type checking, ESLint, production API/web builds | Passed        |

These are 189 automated tests, all using mock providers. No real email was sent.
The process tests run the actual API and publisher plus a mock-only worker and
verify retry visibility, restart recovery, and hard exits on either side of the
durable invocation marker. The browser test explicitly selects its own
organization after reloading, so it does not assume an empty test database.

Earlier Windows Kafka runs suffered multi-minute process pauses and timeouts.
The final complete Kafka run passed in a temporary `node:24-bookworm` container
(Node 24.22.0), using a sanitized source copy, the isolated PostgreSQL/Kafka
resources, and no development environment file or Resend credentials. Its eight
tests completed in 122.47 seconds. The temporary container was removed afterward.
Host clock/timer warnings were also observed; investigate time synchronization
before interpreting timing or performance results. This verification establishes
functional behavior, not a performance benchmark or production capacity claim.

The existing Windows CRLF checkout issue described in
[async operations](async-operations.md) remains; unrelated files were not
rewritten. No commit, push, deployment or new load benchmark was performed.

References: [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys),
[Resend errors](https://resend.com/docs/api-reference/errors),
[ADR 005](decisions/005-delivery-reliability.md).
