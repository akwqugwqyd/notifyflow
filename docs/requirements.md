# NotifyFlow MVP requirements

Status: this local MVP implements the scope requested on 2026-10-18. The earlier
foundation and persistence phases are preserved in ADRs 001 and 002.

## Problem and target users

Developers need a consistent transactional email API; local administrators need
to inspect notification status, failures, organizations, credentials, and templates.
NotifyFlow centralizes those tasks in one application.

## Implemented scope

- Multiple organizations with scoped notifications, templates, and API keys.
- Local administrator login, expiring HTTP-only sessions, origin checking, CSRF
  protection, sign-in throttling, and explicit logout.
- High-entropy organization API keys, SHA-256 storage, metadata-only inventory,
  one-time raw display, and immediate revocation for subsequent requests.
- EMAIL notification creation, UUID lookup, filtered page/limit history, details,
  attempt history, and database-derived dashboard counts.
- Optional organization-scoped Idempotency-Key with concurrent uniqueness and
  payload-conflict detection. Identical retries never repeat provider requests.
- Synchronous Resend sending using backend configuration, a ten-second timeout,
  stable provider idempotency keys, safe error metadata, and persisted outcomes.
- Simple reusable plain text templates with snapshot content on notifications.
- React dashboard for every feature, connected to authenticated HTTP APIs.
- PostgreSQL 17, reviewed migrations, isolated integration tests, frontend tests,
  and CI validation without real email credentials.

## Contracts and non-functional requirements

Health retains its original public response. All application data is protected.
One local administrator can access all organizations; API keys access their own
organization's notifications and statistics, never administrative operations.
This is tenant isolation for external callers, not per-user membership/RBAC.

Creation accepts recipient email (at most 320 characters), EMAIL channel, subject
(at most 255), and message (at most 10,000). A template UUID can supply subject
and message; explicit supplied values override the template. Whitespace-only
content, null characters, unknown fields, invalid IDs and query values fail.
Lists default to page 1 and limit 20; limit is at most 100. Results sort newest
first, UUID descending as a tie breaker. Count and rows share a database snapshot.

New records move PENDING → PROCESSING → SENT or FAILED. SENT means provider
acceptance, not inbox delivery. Creation returns 201 for a new persisted record
even if delivery failed; inspect status/attempts. Identical retries return 200
with the existing record, possibly still PENDING/PROCESSING. Conflicts return 409.
Optional idempotency keys have no automatic expiry while their records exist.

Keep one modular monolith, one database, bounded parsing, loopback listeners,
safe errors/logs, reproducible dependencies, and targeted test cleanup.
Do not reset development data. Preserve old notification IDs/content under
the migration-created Legacy local data organization when old rows exist.

## Exclusions and limitations

No Kafka, Redis, workers, automatic retries, extra channels, cloud deployment,
inbox confirmation, webhooks, scheduling, template interpolation/HTML editor,
billing, organization deletion, notification deletion, or public registration.
Templates currently support creation/listing, not editing/deletion.

A process crash or database failure after provider acceptance can leave a
PROCESSING notification and unfinished attempt. No automatic resend/recovery is
attempted. Ambiguous network outcomes are FAILED with an explicit uncertainty
message. Revocation does not cancel requests already authorized/in progress.
Offset pagination can shift between requests. Local rate limiting is in memory.
No availability, retention, backup, recovery, or throughput SLA is claimed.

## Remaining product decisions

1. Verified sender domain, permitted recipients, and real Resend credentials.
2. Per-user organization membership and production identity management.
3. Retention/deletion, privacy, backup/restore, and audit requirements.
4. Recovery/reconciliation after ambiguous sends or interrupted processing.
5. Measured scale targets that justify outbox/worker infrastructure.
