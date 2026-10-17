# ADR 001: Start with a modular monolith in an npm workspace

Date: 2026-10-17

Status: **proposed**. Issue #1 implements this starting structure. This record is
an initial engineering proposal for review; it does not approve MVP features or
future infrastructure.

## Decision

Start NotifyFlow with one Node.js 24/TypeScript/Express 5 API as a modular monolith.
Keep the API in `apps/api` within an npm workspace. Reserve `apps/web` and `infra`
without implementing them. Separate HTTP composition from process startup, enable
strict TypeScript, and verify behavior with Vitest/Supertest.

Use ordinary modules for routes, controllers, and middleware. Reserve services
and repositories for actual future use cases and persistence. Keep one lockfile,
shared root development tooling, and only Express as a direct runtime dependency.
Use Node's native environment-file loading and a small validated port configuration.

## Context

NotifyFlow aims to unify email, in-app notifications, and webhooks. Its domain,
traffic profile, first channel/provider, authentication model, and delivery
guarantees have not been approved. The repository initially contained a license
and Node-oriented `.gitignore` and no application code.

Issue #1 requires a testable HTTP foundation, tooling, and understandable design
documentation. PostgreSQL/Prisma belong to a later phase; frontend code, Kafka,
Redis, containers, and microservices are explicitly outside this change. The
project is also an SDE-1 learning exercise, so the design should make request flow
and failure handling easy to inspect.

## Alternatives considered

| Alternative                                                                          | Benefit                                                       | Why it was not selected initially                                                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Microservices by notification channel                                                | Independent releases, scaling, and failure boundaries         | Unproven domain boundaries; requires distributed contracts, networking, deployment, and recovery immediately |
| A flat single-file Express application                                               | Fastest initial setup                                         | Mixes process startup with HTTP behavior and makes future responsibilities harder to separate                |
| A standalone API repository                                                          | Fewer initial folders                                         | The requested direction includes a future web app and shared documentation/infrastructure                    |
| A monorepo framework such as Nx or Turborepo                                         | Build graphs, caching, and orchestration across many projects | One implemented app has no measured need for those tools                                                     |
| Introduce a broker and workers now                                                   | Starts asynchronous execution early                           | Durable acceptance, retries, idempotency, storage, and scale requirements are still undefined                |
| Add dependency injection, base repositories, and generalized provider interfaces now | Standardized extension points                                 | No business behavior exists yet to establish useful contracts                                                |

## Why this approach

- One process reduces operational work and makes debugging and tests approachable.
- Small modules establish responsibility boundaries using familiar function calls.
- An exported Express app allows integration testing independently of port
  configuration and process lifecycle; the separate server owns listening and shutdown.
- npm workspaces support the requested layout without another orchestration tool.
- Strict TypeScript and `NodeNext` make types and runtime module resolution explicit;
  separate checking/build configurations keep tests out of production output.
- Express 5 supports promise-aware error forwarding, reducing wrapper boilerplate.
- Built-in JSON parsing and environment-file support keep runtime dependencies small.
- Console-based request logging is adequate for the health-only foundation; a
  dedicated logging library can be justified by concrete future requirements.
- PostgreSQL and asynchronous processing can be designed around approved use cases
  instead of shaping those use cases around infrastructure selected prematurely.

## Trade-offs

- A process failure affects the entire API. Modules share resources and scale together.
- Module boundaries are conventions enforced through review, not network isolation.
- Root development dependencies couple tool upgrades across future workspace apps;
  move tooling when requirements actually diverge.
- The controller for health is deliberately small, and reserved folders add some
  structure before business behavior exists. No service/repository indirection is
  added for a static response.
- A liveness response cannot prove database readiness or notification delivery.
- Basic logs lack correlation IDs, metrics, tracing, aborted-request coverage,
  centralized collection, and comprehensive redaction.
- There is no persistent state, retry mechanism, crash recovery, authentication,
  tenant isolation, rate limiting, or delivery guarantee in this foundation.
- Introducing asynchronous delivery later will require explicit API/state contracts,
  idempotency, operational ownership, and a durable acceptance strategy.

## Conditions for revisiting

Revisit the deployment and module boundaries when measurements show different
resource needs for API and delivery work, independent scaling is necessary, a
provider failure must be isolated, or separate teams need independent ownership
and release cycles. Establish load/latency/availability targets and measure them
before deciding on extraction.

Revisit synchronous processing when delivery latency or provider availability
cannot be coupled to an HTTP request and durable background execution is required.
Evaluate a transactional outbox with persistence to address atomic acceptance and
event publishing; choose a broker using actual delivery and ordering requirements.

Revisit console logging and local configuration when operations require request
correlation, redaction, metrics, managed secrets, or centralized log retention.
Revisit workspace tooling when multiple real apps create build or dependency
management problems that npm scripts no longer handle clearly.

These are review triggers, not scheduled commitments. Approval of later designs
belongs in subsequent issues and decision records.
