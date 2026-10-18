# NotifyFlow architecture

NotifyFlow is a local modular monolith: one Express API, one React dashboard,
one PostgreSQL database, and a synchronous connection to Resend.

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
  Services --> Provider[Resend HTTPS API]
  Provider --> Services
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
6. A new notification is committed PENDING. A short transaction claims PROCESSING
   and creates attempt 1. The synchronous provider request runs outside transactions.
7. Another short transaction records the attempt outcome and terminal notification
   status. The response includes the current record and its delivery attempts.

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
Only the insert winner may send; losing requests retrieve the winner and compare
a SHA-256 fingerprint of the validated request in a fixed field order. Identical
retries return the existing resource; different payloads return 409. Template
content is snapshotted at creation and replay checks the original request rather
than re-rendering a template. Keys are retained with records, with no cleanup job.

Resend receives notification/<UUID> as its provider idempotency key. Provider
keys are an additional bounded defense, not a permanent exactly-once guarantee.
There are no automatic retries, including after provider timeouts. Native fetch
has a ten-second abort signal; metadata is allowlisted instead of persisting raw
provider bodies. Plain text content needs no HTML rendering or escaping.

```mermaid
stateDiagram-v2
  [*] --> PENDING: insert committed
  PENDING --> PROCESSING: claim + attempt committed
  PROCESSING --> SENT: provider accepted
  PROCESSING --> FAILED: rejection / timeout / configuration failure
```

HTTP 201 means a new notification resource was created. Its status determines
delivery outcome. SENT means accepted by Resend, not delivered to an inbox.
Provider rejection and uncertainty are visible in attempt metadata. A crash,
forced shutdown or DB outage after sending can leave PROCESSING; no recovery
worker or unsafe resend endpoint is provided.

## Why a modular monolith?

One process keeps transactions, debugging, tests and deployment boundaries
understandable while domain requirements are evolving. Ordinary modules provide
separation without network service overhead. The email-provider interface is a
small seam needed for external I/O and deterministic tests, not a plugin framework.

Synchronous sending occupies HTTP capacity and shares process failure/scaling.
Revisit when measured latency, throughput or recovery requirements justify a
transactional outbox, worker claims, reconciliation and bounded retry policies.
Kafka/Redis/workers are not part of this MVP.

## Validation and external references

Database-free tests exercise HTTP validation, security utilities and mocked
provider transport. Dedicated PostgreSQL tests exercise real migrations,
authentication, tenant boundaries, uniqueness races and attempt transactions.
React Testing Library tests cover authenticated pages, data, submission and errors.
External email calls are mocked in automated tests.

- [Resend send API](https://resend.com/docs/api-reference/emails/send-email)
- [Resend provider idempotency semantics](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [Tailwind's Vite integration](https://tailwindcss.com/docs/installation/using-vite)
- [ADR 003](decisions/003-local-mvp.md)
