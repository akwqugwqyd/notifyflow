# NotifyFlow architecture

Status: **initial proposal**. The HTTP foundation described below exists; product
modules and infrastructure in the future sections are proposals requiring review.
See [requirements](requirements.md) and [ADR 001](decisions/001-initial-architecture.md).

## Initial high-level architecture

NotifyFlow starts as a modular monolith: one API process and one deployment unit,
with responsibilities separated into ordinary TypeScript modules. A monorepo is
the source layout; a monolith is the application's deployment shape. Neither
requires several services or a monorepo build framework.

```mermaid
flowchart LR
  Client[HTTP client] --> Node[Node HTTP server: server.ts]
  Node --> App[Express app: app.ts]
  App --> Middleware[Logging and JSON parsing]
  Middleware --> Route[Health router]
  Route --> Controller[Health controller]
  Controller --> Response[HTTP 200 JSON]
  Middleware --> Errors[404 fallback / error handler]
  Errors --> ErrorResponse[JSON error response]
```

There is no database, queue, cache, provider integration, frontend, or business API
in the running system. `apps/web/` and `infra/` reserve locations only. Health is a
process liveness endpoint: it confirms that the API can respond, not that future
dependencies are available or a notification can be delivered.

## How an HTTP request reaches Express

1. `npm run dev` executes `server.ts` with tsx. A production run executes its
   compiled JavaScript through Node. Node loads the optional API `.env` file;
   environment variables already supplied by the process take precedence.
2. `server.ts` validates the port and calls `app.listen(port)`. Express creates a
   Node HTTP server with the Express application as its request handler.
3. The operating system accepts a TCP connection on that listening port. Node
   parses the HTTP bytes and creates request and response objects.
4. Node invokes Express with those objects. Express processes the middleware and
   routes registered by `app.ts` in registration order.
5. Express writes the HTTP response through Node and back over the connection to
   the client. The logger records completion when the response emits `finish`.

TLS termination, reverse proxies, and deployment networking are outside the current
foundation. For local development the client uses plain HTTP.

## Middleware and request lifecycle

Middleware is a function that receives `req`, `res`, and `next`. It can read or
change the request, end the response, or call `next()` to pass control onward.
Calling `next()` does not stop JavaScript execution in the current function; return
when further execution would incorrectly continue. A handler that neither responds
nor calls `next()` leaves the request unfinished.

The application registers these steps in this order:

1. **Request logger:** records a start time, attaches a response completion
   listener, and immediately calls `next()`. It logs method, path, status, and
   elapsed milliseconds once the response finishes. It omits query strings,
   headers, and bodies. Aborted connections are not currently recorded.
2. **JSON parser:** `express.json({ limit: '100kb' })` parses JSON media types into
   `req.body`. A malformed body produces HTTP 400; a body over the limit produces
   HTTP 413. Parsing is not business input validation; that belongs to future APIs.
3. **Health router/controller:** a matching `GET /health` calls `getHealth`, which
   sends the fixed HTTP 200 JSON response. It requires no service or repository.
4. **404 fallback:** an unmatched request receives a JSON HTTP 404 response. An
   unknown route is an ordinary HTTP outcome rather than an unexpected exception.
   Parser errors can occur before this fallback, even for an unknown path.
5. **Error handler:** errors skip ordinary middleware and reach the final
   four-argument `(error, req, res, next)` function. It preserves valid client error
   statuses, uses safe messages, logs unexpected failures, and returns HTTP 500
   for other errors. If headers were already sent, it delegates to Express.

Express 5 forwards rejected promises from returned asynchronous handlers to its
error path. Errors from detached timers or callback APIs still need explicit
forwarding to `next(error)`; they are not automatically request errors. See the
[Express error handling guide](https://expressjs.com/en/guide/error-handling/).

## Major components and boundaries

| Component       | Responsibility                         | Current behavior                                    |
| --------------- | -------------------------------------- | --------------------------------------------------- |
| `app.ts`        | Compose middleware and routes          | Exports an Express app without listening            |
| `server.ts`     | Own the process HTTP lifecycle         | Listen, report startup failures, handle termination |
| `config.ts`     | Validate startup configuration         | Default port 3000; reject invalid configured ports  |
| `routes/`       | Map HTTP methods/paths to handlers     | Registers `GET /health`                             |
| `controllers/`  | Translate HTTP requests into responses | Sends the static health response                    |
| `middleware/`   | Handle cross-cutting HTTP behavior     | Request logs, JSON 404s, errors                     |
| `services/`     | Future business use cases              | Empty; no speculative classes or interfaces         |
| `repositories/` | Future persistence access              | Empty; no ORM, database client, or schema           |
| `tests/`        | Verify observable behavior             | Vitest and Supertest without infrastructure         |

Future dependency direction should generally be route → controller → service →
repository or provider adapter. A service should express a use case without
depending on Express request/response objects. Add these boundaries only when
real behavior needs them. There are no dependency injection containers, base
repositories, shared packages, or plugin frameworks in this foundation.

## Why separate app.ts and server.ts?

Importing an application should not unexpectedly reserve a network port or install
process signal handlers. `app.ts` builds the HTTP behavior; `server.ts` owns how
that behavior runs as a process. Tests can import the app and let Supertest manage
an ephemeral server without executing startup, reading configuration, or depending
on an existing server. Different hosts could also reuse the same app later.

## Why start with a modular monolith?

The domain model, expected load, team boundaries, and service-level targets are
still unknown. One process makes request execution, debugging, local development,
and integration testing easier to understand. Future business operations can use
local function calls and database transactions without immediately needing remote
contracts, cross-service coordination, or several deployments.

Module boundaries preserve options for growth. They do not automatically create
fault isolation: one process crash affects the whole API, and all modules scale
together. Boundaries must be maintained in code review. Independent scaling or
ownership becomes a reason to extract a component only when evidence supports it.

## Configuration, runtime, and diagnostics

- npm workspaces provide one root install and lockfile. Shared tooling has no
  runtime responsibility; Express is the API's only direct runtime dependency.
- Strict TypeScript checks source, tests, and Vitest configuration. A separate
  build config emits only API source. ESM and `NodeNext` use `.js` import specifiers
  in TypeScript so the compiled imports work directly in Node.
- Node's native `--env-file-if-exists` flag avoids a dotenv dependency. It resolves
  `.env` relative to the API workspace because npm runs its scripts there.
- Startup fails before listening for malformed `PORT`. A listening error is
  reported and produces a nonzero exit status.
- SIGINT/SIGTERM stop accepting connections and allow active requests to drain;
  a ten-second timeout bounds shutdown. Abrupt termination cannot be drained.
- Console output provides basic diagnostics. It is not a metrics, audit, tracing,
  retention, or comprehensive redaction solution. Avoid sensitive path segments;
  raw internal errors may need future redaction before production use.

## Automated tests and quality checks

Vitest discovers `tests/**/*.test.ts` in a Node environment. Supertest passes real
HTTP requests through the exported application using temporary listening sockets.
Assertions check status codes, JSON media type, and exact response bodies rather
than requiring a separately running process or database.

Failure-path tests send invalid/oversized JSON through the real parser. An isolated
test app with a deliberately rejecting handler verifies that unexpected errors use
the centralized error middleware without exposing private messages. That test route
is never registered in the application. Configuration tests exercise valid/default
ports and reject values that could otherwise cause surprising startup behavior.
Mocks capture console output and are restored between tests.

The checks serve different purposes: TypeScript finds type errors, ESLint catches
configured code issues, Prettier enforces formatting, the production build verifies
JavaScript emission, and tests exercise runtime HTTP behavior. None proves that a
future provider will deliver a message. CI runs these checks with Node 24.

## Future evolution toward asynchronous processing

This is a possible direction, not infrastructure introduced by Issue #1:

```mermaid
flowchart LR
  Caller[Client] --> API[API / future use cases]
  API --> DB[(PostgreSQL: notification and outbox)]
  DB --> Relay[Outbox publisher]
  Relay --> Queue[Durable broker: evaluate Kafka later]
  Queue --> Worker[Delivery worker]
  Worker --> Provider[Email provider or webhook destination]
  Worker --> DB
```

1. Approve the first channel, authentication/tenant model, API acceptance semantics,
   and delivery state model before implementing notification behavior.
2. Introduce PostgreSQL/Prisma in a separately scoped phase with schema decisions,
   migrations, and meaningful persistence tests.
3. Once durable asynchronous acceptance is justified, evaluate a transactional
   outbox: commit the notification and publishable event together. A publisher can
   retry after a crash, avoiding a database-write/broker-publish dual-write gap.
4. Introduce a broker and delivery worker only with an agreed reliability need.
   Define bounded retries, backoff, failure records, idempotency, and recovery first.
   A publisher or worker can repeat work after a crash; exactly-once external
   delivery must not be assumed, especially around ambiguous provider responses.
5. Consider Redis for a measured caching/rate-limiting need and separate deployments
   for independently scaling delivery work. Choose microservice boundaries based
   on observed bottlenecks and team ownership rather than channel count alone.

No broker, worker, cache, outbox, database schema, or provider adapter is implemented
here. Throughput, latency, readiness checks, security controls, and delivery
guarantees remain future design and validation work.
