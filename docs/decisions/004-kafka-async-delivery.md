# ADR 004: transactional outbox and Kafka delivery

Status: accepted for local implementation; supersedes the synchronous delivery
portion of ADR 003. Product policy for retries/reconciliation remains open.

## Context and decision

Synchronous benchmarks demonstrate provider delay on the HTTP request path and
an unfinished PROCESSING state after a crash. Separate acceptance from delivery
without splitting the codebase into microservices. The Express API commits a
PENDING notification and one versioned outbox event in a PostgreSQL transaction,
then returns 202. A separate publisher sends events to Kafka; separate workers
own provider delivery and durable outcomes. Existing auth, tenant scoping,
validation, idempotency, templates and history remain in the same modules.

An API replay keeps HTTP 200 and returns the latest record. Only a new insertion
gets HTTP 202/PENDING; a worker racing immediately after commit must not change
that acceptance response to SENT/FAILED. Kafka need not be available for acceptance.

## Why an outbox?

Writing PostgreSQL then publishing directly can lose delivery on a crash between
those operations. Publishing before commit can send an event for a rolled-back
notification. A single database transaction makes notification and publication
intent atomic. Kafka acknowledgement and a database PUBLISHED update cannot be
one PostgreSQL transaction: a crash between them can publish twice. Retained
events plus downstream idempotency deliberately provide at-least-once handoff.
No distributed transaction or exactly-once external delivery is claimed.

The outbox uses recoverable leases and PostgreSQL SKIP LOCKED to coordinate
publishers without holding a transaction open during Kafka I/O. Tokens fence
stale publishers' database updates. Only acknowledged publication is marked
PUBLISHED. Temporary failures leave a durable row and a safe error code. The
loop backs off one second; there is no advanced delivery retry scheduler.

## Worker ownership and acknowledgement

A version-1 event carries only event, notification and organization UUIDs. The
worker validates it against the persisted outbox; it does not trust topic data
to choose another tenant or supply email content. An atomic PENDING-to-PROCESSING
update and insertion of attempt 1 occur in one transaction. A unique attempt
constraint plus status transition elect one owner across workers/duplicate events.
Provider I/O runs outside transactions. Outcome and attempt are committed
together, conditioned on the ownership token. Kafka's next offset is committed
only after durable terminal state. A replay sees existing work; it never sends
again. Busy duplicates wait without acknowledgement until state becomes terminal.

Consumer groups distribute six partitions. UUID keys spread different
notifications across partitions, including within one organization. One message
at a time per partition and configurable concurrent partitions bound delivery
concurrency. Two default workers can use six active partitions in total.
KafkaJS reconnects on retriable transport failures; unrecoverable consumer stops
surface as a process failure instead of an idle successful worker. SIGINT/SIGTERM
drain current operations with a bounded process deadline.

## Uncertainty and stale work

UNKNOWN is explicit on both notification and attempt. Timeouts, invalid provider
acceptance responses, and unhandled provider exceptions are uncertain. A crash
after provider acceptance but before persistence is indistinguishable from some
other crashes; blindly resending could send twice. Startup/periodic bounded scans
therefore mark expired PROCESSING claims UNKNOWN instead of reclaiming for send.
A conservative cutoff can classify a delayed live worker UNKNOWN; ownership
tokens prevent its late result from overwriting that decision. Reconciliation
is manual. Existing FAILED rows with known ambiguous error codes and pre-upgrade
PROCESSING rows are conservatively reclassified, with history retained.

## Alternatives considered

- Keep synchronous delivery: simplest, but cannot isolate provider latency or
  decouple request availability from delivery availability.
- Publish directly after saving: fewer components, but has a lost-event window.
- PostgreSQL-only polling worker: viable simpler alternative. Kafka is introduced
  here because this issue explicitly studies durable event handoff and consumer
  groups, not because measurements prove PostgreSQL polling cannot suffice.
- Distributed transactions: add operational complexity and do not transact with
  external email acceptance.
- Reclaim stale jobs and resend automatically: improves liveness but risks
  duplicate email; rejected until explicit retry and reconciliation policy exists.
- Microservices/Redis/workflow engines: unnecessary for the current boundary.

## Trade-offs and revisiting

The outbox adds write amplification, polling, leases and retention work. Kafka
adds operational cost, eventual status updates, consumer offsets and partition
capacity limits. Malformed events block a partition because there is no DLQ yet.
No provider retries are automatic; safe detection does not guarantee successful
delivery or recovery without human action. Kafka replication factor one and
local volumes are not a high-availability deployment. The broker uses the official
Apache 3.9.1 KRaft image, with a KafkaJS version pinned and tested against it.

Revisit after sustained measured workloads, production availability requirements,
retention pressure, explicit retry/DLQ policy, requirements for ordered per-tenant
delivery, or a provider reconciliation API. Consider outbox cleanup, lag alerts,
multi-broker replication/security, better consumer supervision, lease renewal
with fencing, and operational replay tools before claiming production readiness.

References: [Kafka KRaft](https://kafka.apache.org/39/operations/kraft/),
[Kafka listeners](https://kafka.apache.org/39/security/listener-configuration/),
[KafkaJS consumer offsets/concurrency](https://kafka.js.org/docs/consuming),
[KafkaJS producers](https://kafka.js.org/docs/producing).
