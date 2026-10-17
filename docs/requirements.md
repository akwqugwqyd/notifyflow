# NotifyFlow requirements

Status: **initial proposal for discussion**. This document distinguishes the
implemented foundation from possible MVP scope. Proposed features and targets
are not approved product commitments.

## Problem statement

Businesses often implement email, in-app notifications, and webhooks separately.
Each integration repeats request validation, provider interaction, delivery status
tracking, and failure handling. NotifyFlow aims to offer a unified API and a
consistent way to understand delivery outcomes while keeping provider details
behind the platform boundary.

## Target users

- Application developers integrating transactional notifications into products.
- Business engineering teams operating notification integrations.
- Support or operations users who need to investigate delivery outcomes, if an
  operational interface is approved for the MVP.

## Proposed MVP features

The following features are candidates requiring approval and later issues:

- Accept notification requests through a documented API with validated inputs.
- Support email, in-app notifications, and webhooks as the long-term channel set;
  decide which single channel or subset belongs in the first MVP.
- Persist notification records and delivery attempts with queryable status.
- Integrate one provider per approved external channel before supporting multiple
  providers or automatic failover.
- Define idempotency behavior to limit duplicate requests and delivery attempts.
- Define retryable failures, bounded retries, and visibility into terminal failures.
- Establish caller identity and tenant boundaries before exposing business APIs.

Asynchronous delivery, provider choice, authentication design, and exact status
semantics require explicit decisions before implementation. No notification
endpoint or schema is specified by this foundation.

## Issue #1 acceptance criteria

- One Express API in a simple monorepo with strict TypeScript.
- `GET /health` returns HTTP 200 and exactly
  `{ "status": "ok", "service": "notifyflow-api" }` as JSON.
- Unknown routes return HTTP 404 with a JSON error response.
- App composition is separate from process startup.
- Environment configuration, request logging, JSON parsing, and centralized error
  handling are present.
- Development, production build/start, linting, formatting, and test commands work.
- HTTP integration tests execute without a database or external infrastructure.
- Requirements, architecture, and the initial decision record are documented.

## Non-functional requirements

### Foundation expectations implemented now

- Maintainability: small modules with clear HTTP responsibilities and strict types.
- Reproducibility: Node 24 declared in project metadata, one npm lockfile, and CI
  that installs from that lockfile.
- Testability: HTTP behavior can be exercised independently of server startup.
- Basic diagnostics: completed requests log method, path, status code, and duration
  to stdout. Query strings, headers, and request bodies are omitted.
- Error handling: malformed JSON yields a client error; unexpected errors yield a
  generic HTTP 500 response. Internal errors are logged server-side.
- Bounded input and startup behavior: a 100 KB JSON body limit and validation of
  the configured port before listening.
- Shutdown: stop accepting connections on termination signals and bound request
  draining to ten seconds.

Paths and internal error logs can still contain sensitive data; a broader log
redaction and retention policy remains future work.

### Future targets requiring agreement

- Reliability: retain accepted work durably, define retry limits and recovery, and
  make failures observable. An HTTP success response must have explicit semantics.
- Scalability: establish measured throughput and latency targets before choosing
  queue infrastructure, worker concurrency, or service boundaries.
- Fault tolerance: handle process crashes and provider outages without silently
  losing accepted work. Delivery guarantees and duplicate handling must be specified.
- Security: approve tenant isolation, authentication, authorization, webhook URL
  restrictions, secret storage, and retention rules before accepting real traffic.
- Observability: define structured error logs, request correlation, metrics, alerts,
  and dependency readiness as actual components are introduced.

No numerical availability, latency, throughput, recovery, or retention target has
been approved. This implementation does not demonstrate production capacity or
end-to-end delivery guarantees.

## Explicit exclusions

Issue #1 excludes notification APIs, provider integrations, database setup,
PostgreSQL/Prisma configuration, authentication, frontend code, Kafka, Redis,
Docker configuration, microservices, Kubernetes, deployment, and load testing.
Directories reserved for future work contain no implementations. Issue #2 is not
part of this change.

MVP exclusions proposed for discussion include campaigns/marketing automation,
SMS/push channels, multi-region delivery, automatic provider failover, billing,
advanced templates, and an assumption of exactly-once delivery. None should be
introduced without a separate scope decision.

## Open questions requiring approval

1. Which channel ships first, and which provider should serve it?
2. Who can call the API? Is the first version single-tenant or multi-tenant, and
   what identity and authorization scheme is required?
3. Does accepting a request mean it is durably recorded, queued, or delivered?
   What delivery states and provider acknowledgments should callers see?
4. What are the expected request volume, payload size, peak throughput, latency,
   availability, and recovery targets?
5. What is the idempotency scope and retention window? What duplicate delivery
   risk is acceptable, particularly after ambiguous provider timeouts?
6. Which failures are retryable? What attempt limit, backoff, and manual replay
   behavior should apply?
7. What recipient data is retained, for how long, and under which privacy and
   operational requirements?
8. Are a dashboard, templates, scheduling, or notification preferences needed in
   the first MVP, or should the first interface be API-only?
9. What deployment environment and provider/webhook security constraints apply?

These questions do not block the health-only foundation. They must be resolved
before the affected product capabilities are designed or implemented.
