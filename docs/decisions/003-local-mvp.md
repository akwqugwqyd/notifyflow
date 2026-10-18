# ADR 003: Local authenticated dashboard and synchronous email MVP

Date: 2026-10-18
Status: implemented for the requested local MVP; supersedes the earlier phase's
no-authentication/no-delivery/no-frontend exclusions.

## Decision and context

Reuse the Express/Prisma modular monolith and npm workspaces. Add an organization
boundary, separate external API keys and local browser administrator sessions,
synchronous Resend sending, attempt records, reusable plain text templates, and
a React/Vite/Tailwind dashboard. Preserve existing notifications using an additive
migration into a legacy organization.

## Alternatives considered

- Browser-stored administrator/API keys: rejected because persistent privileged
  credentials in JavaScript storage increase exposure and complicate revocation.
- Hosted identity provider or full user/membership model: unnecessary for one
  local administrator; revisit before multi-user or public deployment.
- Plaintext passwords or API keys: rejected; use salted scrypt for the human
  password and SHA-256 for random high-entropy credentials.
- Application-only idempotency checks: race under concurrency; use a database
  unique constraint and allow only the insert winner to send.
- Sending inside a database transaction: holds connections/locks during external
  network I/O without making the provider transactional.
- Automatic retries after timeout: may duplicate externally accepted emails.
- A queue or microservices now: adds infrastructure and recovery contracts beyond
  the requested synchronous MVP.
- Resend SDK for one request: native fetch supports bounded HTTP and avoids another
  runtime dependency; a small interface allows tests to inject a fake provider.

## Trade-offs

A global local admin intentionally sees every organization. API keys isolate
external organizations. Sessions expire in eight hours, require exact-origin CSRF
checks, and use secure cookies with HTTPS; local loopback HTTP disables Secure.
Login throttling is local to one process, not a public rate-limiting solution.

A notification can be visible as PENDING/PROCESSING during an identical concurrent
retry. HTTP 201 does not imply email success. Provider timeouts are FAILED with
unknown acceptance and are never automatically resent. Abrupt process/DB failure
can leave PROCESSING after external acceptance. Provider idempotency does not
close every crash window or guarantee inbox delivery.

Templates are reusable plain text snapshots, not a rendering language. Frontend
DTOs are explicitly typed and covered at the boundary, without adding a shared
build/package framework. Migrations and history remain versioned; local secrets,
generated artifacts and existing data stay outside commits.

## Revisit when

Add user/membership RBAC before multi-user/public operation. Add durable outbox,
reconciliation and carefully bounded retries when recovery or throughput targets
require them. Revisit cursor pagination, indexes and pooling with measured queries.
Define retention, backups, audit trails and deployment controls before production.
