# ADR 002: PostgreSQL notification records with Prisma and a local management API

Date: 2026-10-17

Status: implemented for Issue #2. Payload bounds and pagination are initial
engineering choices open to review. Delivery and public product behavior remain
outside this decision.

## Context

The existing modular monolith has one Express API and no business persistence.
Issue #2 requires PostgreSQL 17, Prisma, and notification creation/retrieval/listing.
Only EMAIL may be created through the API. Other channels and statuses need enum
representation without introducing delivery work, authentication, or extra entities.

## Decision

- Keep the monolith and existing folder structure. Add one Notification table,
  Zod schemas, and ordinary route/controller/service/repository modules.
- Use PostgreSQL 17 in Compose with a persistent development volume, environment
  credentials, health checks, and loopback-only network access.
- Pin matching Prisma 7.10.1 CLI/Client/adapter packages on the stable supported
  line. Use `prisma-client`, explicit generated output, ESM, `prisma.config.ts`,
  and `PrismaPg`. Do not adopt the release-candidate next major.
- Generate UUIDs in PostgreSQL, store enums and TIMESTAMPTZ(3), and default new
  records to PENDING. Add NOT NULL, length/nonblank constraints, and indexes for
  chronological and status-filtered reads.
- Restrict creation to EMAIL in Zod; never accept client-supplied identity, status,
  or timestamps. Return 201 only after a committed insert. Do not send anything.
- Use page/limit pagination with a maximum limit of 100, newest-first ordering,
  and UUID tie-breaking. Read count/rows in repeatable read for one-response consistency.
- Reuse one lazily initialized Prisma Client per process. Verify connectivity
  before listening; disconnect after draining HTTP requests on shutdown.
- Preserve app/server separation and add one repository injection seam for tests.
  Keep ordinary tests database-free and a separate real PostgreSQL suite guarded
  against development URLs, with targeted cleanup only.
- Bind the API to 127.0.0.1 while authentication is absent. Do not deploy publicly.

## Alternatives considered

| Alternative                                          | Reason not selected                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| In-memory or SQLite storage                          | Does not validate the requested PostgreSQL semantics or durability                               |
| Prisma's next release candidate                      | Avoids adopting an unstable major for a foundational integration                                 |
| Raw SQL for all application queries                  | More mapping/type boilerplate than the selected Prisma stack requires                            |
| Auto-increment identity                              | UUIDs expose no simple record sequence and support future distributed creation patterns          |
| VARCHAR for channel/status                           | Database enums enforce the finite states required by the current contract                        |
| A table for each channel/provider/attempt            | No delivery use case yet justifies these entities                                                |
| Cursor pagination immediately                        | Page/limit is simple for initial clients; a cursor is better justified by scale or feed behavior |
| Separate count and row queries without a transaction | Concurrent inserts could make one response's count/rows disagree                                 |
| A mock-only test strategy                            | Cannot verify SQL constraints, migrations, or committed persistence                              |
| Shared development database for tests                | Risks user data and makes tests sensitive to development state                                   |
| Migration execution during server startup            | Couples process availability to schema changes and can race across instances                     |

## Trade-offs

- PostgreSQL enums require reviewed migrations as values evolve. Reserved enum
  values are not implemented channels or approved future delivery scope.
- TIMESTAMPTZ stores an instant, not an original sender timezone. Prisma maintains
  updatedAt; direct SQL updates must set it themselves.
- Payload bounds are concrete initial limits, not measured product requirements.
  No payload or recipient uniqueness constraint implements idempotency.
- Offset pagination can shift across requests and becomes expensive for deep
  pages. The count transaction adds a query/transaction per list request.
- Two secondary indexes speed primary read paths and increase write/storage cost.
  Channel filtering currently scans ordered candidates; add channel indexes only
  when multiple channels and query plans justify them.
- One pool per process multiplies database connections when replicas are added.
  Ten connections is an initial local setting, not a production capacity decision.
- The test container is another instance of the same PostgreSQL engine for
  isolation. It is intentionally disposable; development storage is persistent.
- Mocked HTTP tests are fast, but real persistence requires Docker/PostgreSQL.
  Missing infrastructure is reported as blocked validation.
- The API still lacks identity, authorization, retention rules, readiness monitoring,
  retry processing, and email delivery. Local binding is not an authentication scheme.

## Conditions for revisiting

Revisit pagination/indexes with real query plans, data volume, filter distribution,
and client navigation needs. Revisit pool settings with replica counts and PostgreSQL
connection limits. Revisit enums and schema when approved channels, tenancy,
providers, or delivery-attempt semantics require new contracts.

Before exposing the API publicly, approve and implement authentication,
authorization, tenant boundaries, rate limiting, secret management, privacy/retention,
and operational readiness. Introduce workers/outbox/broker only after defining
durable acceptance, retries, idempotency, and recovery requirements.
