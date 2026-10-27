# NotifyFlow architecture

NotifyFlow is a local modular monolith: one Express API, one React dashboard,
one PostgreSQL database, a Kafka broker, and publisher/worker processes from the same codebase. Only workers call Resend.

```mermaid
flowchart LR
  Browser[React dashboard :5173] --> Proxy[Vite same-origin /api proxy]
  Proxy --> Auth[HTTP-only admin session + CSRF]
  External[External application] --> Key[Hashed organization API key]
  Auth --> API[Express modular monolith :3000]
  Key --> API
  API --> Services[Organization, notification, template services]
  Services --> Prisma[Prisma PostgreSQL adapter]
  Prisma --> DB[(PostgreSQL 17)]
  Services --> Outbox[(Notification + outbox transaction)]
  Outbox --> Publisher[Outbox publisher]
  Publisher --> Kafka[Kafka: 6 partitions]
  Publisher --> DeadLetters[Kafka dead-letter topic]
  Kafka --> Worker[Bounded delivery workers]
  Worker --> DB
  Worker --> Provider[Resend HTTPS API]
```

## Request lifecycle

1. Node loads backend environment configuration and verifies the admin password
   hash and database connectivity before listening on 127.0.0.1.
2. Express logs method/path/status/duration, sets safe response headers, and parses
   bounded JSON. Headers, bodies and query strings are excluded from request logs.
3. Authentication resolves either a persisted admin session or hashed API key.
   Browser mutations require the exact configured Origin and session CSRF token.
4. Admin callers select an organization with X-Organization-Id. API-key callers
   derive it only from the key; a supplied organization header cannot override it.
5. Controllers validate inputs with Zod. Services enforce use cases. Repositories
   scope every tenant read/write and use Prisma transactions/constraints.
6. A short transaction commits the PENDING notification and a versioned outbox
   event together. The API returns HTTP 202/PENDING and never contacts Resend.
7. A publisher leases an unpublished event with SKIP LOCKED, publishes to Kafka
   with acknowledgements from all available replicas, then marks it PUBLISHED.
   Failed or interrupted publication is retried; duplicate publication is possible.
8. A worker validates the event against the persisted outbox, atomically claims
   PENDING to PROCESSING and creates the next numbered attempt. It commits an
   invocation marker under the claim's ownership before provider I/O.
9. A token-fenced transaction saves the attempt and terminal notification state;
   only then is Kafka's next offset committed. Confirmed transient rejections
   atomically schedule a due outbox event instead. Busy duplicate events are not sent.
10. Startup/periodic scans safely recover uninvoked claims; possibly invoked
    expired claims become UNKNOWN without resend. Exhausted retries record FAILED
    and a durable dead-letter event.
    GET/status polling exposes the eventual persisted state to the dashboard.

app.ts composes the app and accepts explicit test dependencies without opening a
port. server.ts owns listening, startup checks and shutdown. Routes/controllers,
services, repositories, validation and middleware retain their existing roles.
The frontend's api.ts centralizes cookies, CSRF, organization headers and errors;
typed DTOs describe its wire contracts. No server secrets enter the frontend.

## Authentication

One local administrator password is configured as a salted scrypt hash in the
ignored backend .env. admin:setup generates a random password and displays it once.
There is no shipped/default password and no browser-stored privileged API key.

Sessions contain a SHA-256 token hash, a random CSRF token, the credential version,
creation time and fixed eight-hour expiry. The browser gets the opaque token in an
HttpOnly, SameSite=Strict cookie scoped to /api. Secure is enabled for HTTPS and
required in production; plain HTTP is permitted only for loopback development.
Changing the password hash and restarting invalidates prior credential versions.
Login rotates the current session; logout deletes it. Expired sessions are cleaned
on login. Rate limiting blocks after five failed sign-ins for fifteen minutes and
is intentionally limited to a bounded in-process map for this local application.

API keys contain 256 random bits. SHA-256 is appropriate for those unguessable
tokens; human passwords use slow salted scrypt. Raw keys appear only in a creation
response and component memory until dismissed/navigation; inventory excludes hashes
and full keys. Key authentication checks revocation on every request.

Use the same origin through Vite's proxy; permissive credentialed CORS is not
enabled. Production hosting/TLS/reverse proxy configuration is not implemented.

## Database relationships

```mermaid
erDiagram
  Organization ||--o{ ApiKey : authorizes
  Organization ||--o{ Notification : owns
  Organization ||--o{ EmailTemplate : owns
  EmailTemplate o|--o{ Notification : snapshots
  Notification ||--o{ DeliveryAttempt : records
  Notification ||--o{ OutboxEvent : queues
  AdminSession {
    string tokenHash PK
    string csrfToken
    string credentialVersion
    timestamptz expiresAt
  }
```

The additive migration backfills old notifications into a fixed Legacy local data
organization without sending them or changing their IDs/content. New organizationId
values are required foreign keys. A composite template relation enforces that a
notification cannot reference another organization's template. Attempts belong to
a notification and are exposed only after scoped parent lookup. Notification
history has organization/time and organization/status/time indexes.

## Idempotency and delivery

A unique (organizationId, idempotencyKey) index arbitrates concurrent inserts.
Only the insert winner creates an outbox event; losing requests retrieve the winner and compare
a SHA-256 fingerprint of the validated request in a fixed field order. Identical
retries return the existing resource; different payloads return 409. Template
content is snapshotted at creation and replay checks the original request rather
than re-rendering a template. Keys are retained with records, with no cleanup job.

Resend receives notification/<UUID> as its provider idempotency key. Provider
keys are an additional bounded defense, not a permanent exactly-once guarantee.
Confirmed 429/503 rejections can retry within the captured budget; provider
timeouts are UNKNOWN and never automatically retried. Native fetch
has a ten-second abort signal; metadata is allowlisted instead of persisting raw
provider bodies. Plain text content needs no HTML rendering or escaping.

```mermaid
stateDiagram-v2
  [*] --> PENDING: insert committed
  PENDING --> PROCESSING: claim + attempt committed
  PROCESSING --> SENT: provider accepted
  PROCESSING --> PENDING: confirmed transient failure + nextRetryAt + outbox
  PROCESSING --> FAILED: permanent failure / retries exhausted
  PROCESSING --> UNKNOWN: uncertain provider result / possibly invoked stale claim
```

HTTP 202 means the notification and delivery intent are committed, not sent.
SENT means provider acceptance, not confirmed inbox delivery. Identical API
replays return HTTP 200 with current state; no replay requeues or resends.
UNKNOWN is terminal for automatic processing and requires manual reconciliation.

## Publisher leases, consumer groups and recovery

Outbox events have a unique UUID, event type, notification/organization reference,
JSON versioned payload, creation/publication times, publication status, lease
ownership/expiry and publication-attempt count. A composite foreign key enforces
that the event references the correct organization. A unique notification/event
type/attempt constraint permits one event per delivery generation and a final
dead-letter intent. The status/availableAt/time index supports due-event polling.
No email content or credential is published to Kafka.
Creation/outbox timestamps and worker claim times use the PostgreSQL clock so
queue-delay measurements do not mix Windows and Docker VM clocks. Wall-clock
corrections can still affect ages; synchronize clocks and use a conservative
stale cutoff.

Leases coordinate multiple publishers without holding SQL transactions during
Kafka network calls. An expired lease can be reclaimed. Acknowledged publication
may be duplicated across a crash before the database marker update; this is safe
because workers rely on PostgreSQL state, not message uniqueness. Idempotent Kafka
producer settings reduce transport duplicates within a producer session, not
across outbox publication/restarts, and do not make external email exactly-once.

The default topic is notifyflow.notification-delivery.v1, with six partitions,
one local replica and seven-day retention. The key is notification UUID. Members
of notifyflow-delivery-v1 divide partitions; messages within a partition are
processed serially, while WORKER_CONCURRENCY bounds simultaneous partitions per
process. Different notifications in one organization need not be ordered.

Worker claims lock the parent row and validate state, due time and event attempt
generation, with an existing unique attempt-number constraint. The claim token
fences invocation and completion updates. Already terminal events
are acknowledged without another provider call. A busy event waits for completion
or stale detection. Database errors leave offsets uncommitted; replay never calls
the provider again for a PROCESSING row. Invalid events also remain unacknowledged
and block the partition pending investigation. The exhaustion dead-letter topic
is not a poison-message discard path.

A startup/5-second scan locks at most 25 expired claims using SKIP LOCKED. A null
providerStartedAt marker proves no invocation was permitted: it records the failed
attempt and schedules a bounded retry, or exhausts the budget. A non-null marker
means acceptance may have happened, so it records UNKNOWN and never resends.
The marker itself commits before external I/O under an unexpired owner. A late
owner cannot commit a new invocation marker or overwrite a fenced outcome. A
process paused after its marker may resume its original call, so that claim must
not be retried. Claims have no automatic lease
renewal; tune the conservative cutoff accordingly. Deadline/outbox scheduling
survives restarts and does not sleep inside a Kafka partition.

Exhausted confirmed failures atomically save FAILED/exhaustedAt and a dead-letter
outbox event. The publisher routes it to `${KAFKA_TOPIC}.dead-letter` by default,
with the same durable publication retries. Duplicate dead-letter messages carry
the same event ID; they never trigger delivery. PostgreSQL is authoritative and
there is no automatic replay consumer. See [ADR 005](decisions/005-delivery-reliability.md).

## Why this remains a modular monolith

One codebase, shared domain modules and one database preserve understandable
transactions and ownership boundaries. Separately runnable API/publisher/worker
entrypoints let HTTP acceptance and delivery have independent process lifetimes.
They are not independently owned/deployed microservices. No Redis, Kubernetes,
workflow engine or service decomposition is introduced.

The API remains available during Kafka/provider outages while PostgreSQL is
healthy; eventual delivery requires publisher and worker processes to run.
The outbox adds writes, polling and retention overhead; Kafka adds partitions,
offsets and operational cost. Single-node local Kafka is not high availability.
Future work includes production security/replication, retention/lag monitoring,
reconciliation tooling, global provider rate limiting and safe administrative replay.

See [ADR 004](decisions/004-kafka-async-delivery.md) for alternatives and delivery
guarantees, [operations](async-operations.md) for startup/recovery, and the
[actual comparison](benchmarks/async-comparison.md) for measurements/limitations.

## Validation and external references

The [Railway staging preparation](railway-staging.md) adds independently runnable
production entrypoints for the four existing application roles. Only the web
static server/gateway is public; it forwards same-origin browser requests to the
private API. PostgreSQL and Kafka stay private. For staging, a `delivery-runtime`
service supervises the separate publisher and worker processes in one container,
with an aggregate readiness check and a shared restart/deployment boundary.
The schema, transactional outbox and retry/UNKNOWN transitions are unchanged.
See that guide for KRaft persistence, health checks and deployment boundaries.

Database-free tests exercise HTTP validation, security utilities and mocked
provider transport. Dedicated PostgreSQL tests exercise real migrations,
authentication, tenant boundaries, uniqueness races and attempt transactions.
React Testing Library tests cover authenticated pages, data, submission and errors.
External email calls are mocked in automated tests.

- [Resend send API](https://resend.com/docs/api-reference/emails/send-email)
- [Resend provider idempotency semantics](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Tailwind's Vite integration](https://tailwindcss.com/docs/installation/using-vite)
- [ADR 003](decisions/003-local-mvp.md)
