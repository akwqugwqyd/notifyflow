# NotifyFlow

**Distributed transactional email notification platform** built with a transactional outbox, Apache Kafka delivery pipeline, claim-token fencing, idempotent retries, poison-message quarantine, and an operations console.

External applications authenticate with organization-scoped API keys; operators use the React dashboard to manage organizations, templates, API keys, delivery attempts, and `UNKNOWN`-outcome reconciliation.

![NotifyFlow Operations Console](apps/web/public/images/workspace-preview.png)

## Features and stack

Node.js 24 LTS, TypeScript strict mode, Express 5, PostgreSQL 17, Prisma 7,
React 19, Vite, Tailwind CSS, Zod, Vitest, Supertest, React Testing Library,
Playwright, Apache Kafka 3.9.1, and KafkaJS 2.2.4. One npm-workspaces lockfile and one modular monolith with API, publisher, and worker processes.

- Organization isolation and revocable, hashed API keys with one-time raw display.
- Expiring HTTP-only administrator sessions with CSRF, origin protection, and trusted proxy client-IP forwarding (`TRUST_PROXY`).
- Per-organization notification rate limiting (`NOTIFICATION_RATE_LIMIT_MAX`, `NOTIFICATION_RATE_LIMIT_WINDOW_MS`) and `X-Request-Id` correlation.
- EMAIL creation, paginated/filterable history, details, and real dashboard counts.
- Concurrent API/worker idempotency, transactional outbox with configurable retention (`OUTBOX_RETENTION_HOURS`), Kafka delivery, and persisted attempts.
- Bounded transient-failure retries, transient `finish()` DB retry recovery, sanitized poison-message quarantine (`notification.delivery.poison.v1`), dead-letter events, and safe claim recovery.
- Admin-only manual reconciliation for `UNKNOWN` notifications (`POST /api/v1/notifications/:id/reconcile`) with preserved audit history.
- Operational `/health`, `/ready` (coalesced dependency probes), and Prometheus `/metrics` (5s cache, 4s query timeout, coalesced collection).
- Reusable plain text templates and a responsive administration dashboard.

```mermaid
flowchart LR
  Dashboard[React :5173] --> Proxy[Vite /api proxy]
  Proxy --> API[Express :3000]
  Client[External client + organization API key] --> API
  API --> DB[(PostgreSQL 17 :5432)]
  API --> Outbox[(Transactional outbox in PostgreSQL)]
  Outbox --> Publisher[Outbox publisher]
  Publisher --> Kafka[Kafka delivery topic]
  Kafka --> Worker[Notification workers]
  Worker --> DB
  Worker --> Resend[Resend HTTPS API]
```

## Repository

```text
apps/api/src/         Express routes, controllers, services, repositories, auth
apps/api/prisma/      Schema and versioned migrations
apps/api/tests/       Database-free, PostgreSQL integration and browser tests
apps/api/scripts/     Database checks, guarded test runner, admin setup
apps/web/src/         React dashboard, typed API client and page components
apps/web/tests/       React Testing Library tests
infra/               PostgreSQL + single-node KRaft Kafka Docker Compose
docs/                Requirements, architecture, API reference and ADRs
.github/workflows/   Quality, PostgreSQL, real Kafka and browser CI checks
```

## Prerequisites and installation

Install Node 24 LTS, npm 11, and Docker Desktop with its Linux engine running.
On Windows, use npm.cmd if PowerShell blocks npm.ps1. Commands below run from
the repository root. Existing configured environments/dependencies can be reused.

```powershell
cd notifyflow
npm.cmd ci

# Copy templates only when the local file does not already exist.
if (!(Test-Path infra/.env)) { Copy-Item infra/.env.example infra/.env }
if (!(Test-Path apps/api/.env)) { Copy-Item apps/api/.env.example apps/api/.env }
if (!(Test-Path apps/api/.env.test)) { Copy-Item apps/api/.env.test.example apps/api/.env.test }
```

Edit placeholders before starting the database. Use distinct development/test
passwords. Changing POSTGRES_PASSWORD does not rotate a database initialized
in an existing volume; preserve existing working credentials.

## Environment configuration

| File               | Variables                                                                        | Purpose                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| infra/.env         | POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, POSTGRES_PORT                     | Development PostgreSQL, default port 5432                                                                    |
| infra/.env         | TEST_POSTGRES_USER, TEST_POSTGRES_PASSWORD, TEST_POSTGRES_DB, TEST_POSTGRES_PORT | Isolated test PostgreSQL, default port 5433                                                                  |
| apps/api/.env      | DATABASE_URL                                                                     | PostgreSQL URL matching development credentials; URL-encode special characters                               |
| apps/api/.env      | PORT=3000, NODE_ENV=development                                                  | Local backend                                                                                                |
| apps/api/.env      | APP_ORIGIN=http://127.0.0.1:5173                                                 | Exact dashboard origin, no trailing slash                                                                    |
| apps/api/.env      | ADMIN_PASSWORD_HASH                                                              | Salted scrypt hash generated by admin:setup                                                                  |
| apps/api/.env      | RESEND_API_KEY, EMAIL_FROM                                                       | Worker-only provider credentials and sender                                                                  |
| apps/api/.env.test | TEST_DATABASE_URL                                                                | Dedicated database whose name ends in _test                                                                  |
| apps/api/.env      | KAFKA_BROKERS, KAFKA_TOPIC, KAFKA_GROUP_ID, WORKER_CONCURRENCY                   | Optional overrides; local defaults and leases are documented in [async operations](docs/async-operations.md) |
| apps/api/.env      | OUTBOX_RETENTION_HOURS=168                                                       | Hours to retain terminal `PUBLISHED` outbox rows (`0` disables pruning)                                      |
| apps/api/.env      | NOTIFICATION_RATE_LIMIT_MAX=300, NOTIFICATION_RATE_LIMIT_WINDOW_MS=60000         | Per-organization `POST /api/v1/notifications` limit (`0` disables)                                           |
| apps/api/.env      | TRUST_PROXY                                                                      | API defaults to `loopback, linklocal, uniquelocal`; web sets `1` on Railway (`TRUST_PROXY=1`)                |
| apps/api/.env      | PROCESS_HEALTH_ENABLED                                                           | `true`/`false` to expose `/health` and `/ready` on `publisher`, `worker`, or `delivery-runtime`              |
| apps/api/.env.test | TEST_KAFKA_BROKERS=127.0.0.1:19092                                               | Isolated real-broker tests                                                                                   |

The frontend needs no secrets or .env file. It calls relative /api URLs through
Vite's proxy to 127.0.0.1:3000. If changing the API port, update that proxy target
using the server-only API_PROXY_TARGET environment variable. Use 127.0.0.1
consistently rather than mixing localhost and 127.0.0.1.

## Database and administrator setup

```powershell
npm.cmd run db:up
npm.cmd run db:deploy
npm.cmd run db:check
npm.cmd run kafka:up
npm.cmd run admin:setup
```

admin:setup generates a strong random password, prints it once to your terminal,
and stores only its scrypt hash in the ignored API .env. Save the displayed
password in your password manager. It does not overwrite an existing account.
To replace a forgotten password, run npm.cmd run admin:setup -- --replace and
restart the backend. Existing browser sessions then fail the credential-version
check. NOTIFYFLOW_ADMIN_PASSWORD can optionally supply a 16..256-character password
to the setup process; remove it from your shell afterward. Never put it in Vite.

db:deploy applies existing versioned migrations without generating new ones.
The MVP migration preserves legacy notification UUIDs/content under a Legacy
local data organization. It does not send those existing records. Never use
prisma db push or reset the database for normal setup. After changing the schema,
use npm.cmd run db:migrate -- --name describe_change and review the generated SQL.
Prisma Client generation is included in dev/build/typecheck/test scripts.

## Start the API, publisher, workers and frontend

Terminal 1:

```powershell
npm.cmd run dev:api
```

Terminal 2 (outbox publisher), from the repository root:

```powershell
npm.cmd run dev:publisher
```

Terminal 3 (delivery worker):

```powershell
npm.cmd run dev:worker
```

Terminal 4 (dashboard):

```powershell
npm.cmd run dev:web
```

Open **http://127.0.0.1:5173** and sign in with the generated admin password.
The API runs at **http://127.0.0.1:3000**, with public GET /health.
Keep all four terminals open. Avoid starting a second API if one already occupies 3000.
Use Ctrl+C in its terminal to stop a foreground process.

For compiled builds: npm.cmd run build builds both apps. npm.cmd start runs the
compiled API (build first). Vite development proxying remains the local dashboard
setup. Railway staging uses the production web server, private API gateway and
an API service and a `delivery-runtime` service supervising separate publisher
and worker processes. After building, `npm.cmd run start:delivery` starts the
combined runtime locally; see [Railway staging](docs/railway-staging.md) for its
production command, health checks and five-service setup.

The Railway public HTTPS URL opens the same administrator login page directly.
Enter the administrator password once; a valid session opens the dashboard.
The production web server serves the SPA and proxies same-origin `/api` requests
to the private API. It requires no separate reviewer username/password or browser
authentication popup. The API still enforces salted scrypt passwords, secure
HttpOnly/SameSite cookies, CSRF, Origin checks and login rate limits. Organization
isolation and API key authentication are unchanged.

For staging, keep `VITE_API_BASE_URL` empty/unset, set the web service's runtime
`API_UPSTREAM_URL` to the private API origin, and set the API's `APP_ORIGIN` to the
exact public HTTPS frontend origin and `ADMIN_PASSWORD_HASH` to the staging
scrypt hash. Keep the API private. The web start command from the repository root
is `node apps/web/dist-server/index.js` after building (`npm.cmd run start:web`
also works). See the [staging guide](docs/railway-staging.md) for dashboard settings.

## Email provider setup

1. Create a Resend account and API key.
2. Put RESEND_API_KEY and EMAIL_FROM only in apps/api/.env; restart the workers.
3. For initial testing, use onboarding@resend.dev as sender and your Resend account's
   own verified recipient address. To send to other real recipients, verify a domain
   and use an authorized sender for it.
4. Sign into the dashboard, create/select an organization, optionally create a
   template, and submit a notification. Inspect its details and delivery attempt.

See [Resend testing restrictions](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)
and [send API](https://resend.com/docs/api-reference/emails/send-email).

Without credentials, the API still accepts requests as 202/PENDING. When a worker
processes them, it records FAILED with PROVIDER_NOT_CONFIGURED. Automated tests
always mock external delivery.
SENT means provider accepted the request; it does not confirm inbox delivery.

A timeout/network error records PROVIDER_OUTCOME_UNKNOWN and UNKNOWN, with acceptance
unknown. It is never automatically retried. Explicit 429/503 rejections can retry
up to three total attempts, with approximately 5s/10s exponential backoff and jitter.
Dashboard details show the next retry time and attempt history. Exhausted confirmed
failures become FAILED and enqueue a dead-letter event. Inspect Resend before
deciding on a replacement for an uncertain send.
The stable notification UUID is used as the provider idempotency key; Resend's
[documented idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys)
does not replace durable application idempotency.

## Manual workflow and API testing

In the dashboard:

1. Create an organization and confirm it is selected in the header.
2. Generate an API key, copy it once, and dismiss it.
3. Create a reusable template.
4. Send a notification with that template; open its details and attempt history.
5. Inspect the Overview counts and filter History by status/channel.
6. Revoke the key and confirm external requests with it return 401.
7. Switch organizations and verify each has separate data.

External API example in PowerShell (replace the key locally; do not commit it):

```powershell
$base = 'http://127.0.0.1:3000'
$headers = @{
    Authorization = 'Bearer YOUR_NEW_ORGANIZATION_API_KEY'
    'Idempotency-Key' = 'local-example-1'
}
Invoke-RestMethod "$base/health"
Invoke-RestMethod "$base/ready"
Invoke-RestMethod "$base/metrics"
$body = @{
    recipient = 'your-verified-recipient@example.com'
    subject = 'Local test'
    message = 'Hello from NotifyFlow'
    channel = 'EMAIL'
} | ConvertTo-Json

$created = Invoke-RestMethod -Method Post -Uri "$base/api/v1/notifications" -Headers $headers -ContentType 'application/json' -Body $body
$created.data | Format-List
Invoke-RestMethod "$base/api/v1/notifications/$($created.data.id)" -Headers $headers
Invoke-RestMethod "$base/api/v1/notifications?page=1&limit=20&channel=EMAIL" -Headers $headers
```

Operational endpoints on the API (`:3000` locally):

- `GET /health` — liveness check (`{ status: "ok", service }`).
- `GET /ready` — coalesced readiness probe (8s deadline) verifying migrated PostgreSQL tables (`api`), plus Kafka topic leaders and consumer membership (`publisher`/`worker`/`delivery-runtime`).
- `GET /metrics` — Prometheus text exposition (`notifyflow_http_requests_total`, `notifyflow_http_request_errors_total`, `notifyflow_notifications_total`, `notifyflow_delivery_attempts_total`, `notifyflow_outbox_pending_total`, `notifyflow_outbox_oldest_pending_age_seconds`, `notifyflow_dead_letter_events_total`, `notifyflow_retry_events_total`) with a 5-second DB cache, request coalescing, and 4-second query timeout.
- `POST /api/v1/notifications/:id/reconcile` — admin-only (CSRF + `X-Organization-Id`) endpoint to record a verified `SENT` or `FAILED` outcome for an `UNKNOWN` notification without triggering a resend.

Kafka topic bootstrap:

- Auto-topic creation is disabled (`allowAutoTopicCreation: false`). Run `npm.cmd run kafka:topics` locally (or `node apps/api/dist/setup-kafka.js` in production) once the Kafka broker is healthy. `ensureMessagingTopics` is idempotent—it safely leaves existing topics intact and waits for partition leaders—and is kept out of `api` pre-deploy to avoid startup races before the broker is ready.

POST returns HTTP 202 with PENDING after the notification and its outbox event commit.
The API never calls Resend. Delivery happens in workers; the details page polls every two seconds while pending/processing, and history/dashboard have refresh controls.
Reusing the same key/body returns 200 with that notification; changing the body
returns 409. A simultaneous retry can observe PENDING/PROCESSING; poll GET for
the final status. A database failure can return a safe 500/503 after a record has
already been persisted; always reuse your original idempotency key for a retry.

Unknown routes return JSON 404. Missing/invalid credentials return 401.
Invalid UUIDs/payloads return 400 after authentication. Unsupported channels fail.
Administrative routes reject organization keys with 403.

## Tests and quality checks

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
npm.cmd test
npm.cmd run format:check

npm.cmd run db:test:up
npm.cmd run test:integration

npm.cmd run kafka:test:up
npm.cmd run test:kafka

# One-time browser installation, then full UI + API + database workflow:
npm.cmd exec -- playwright install chromium
npm.cmd run test:e2e

npm.cmd run kafka:test:down
npm.cmd run db:test:down
```

Database-free tests cover HTTP validation, safe errors, password/configuration,
provider transport, and React data/auth/form behavior. PostgreSQL tests cover
admin sessions, keys/revocation, tenant isolation, templates, counts/history,
attempts, constraints and concurrent idempotency. Browser tests launch isolated
servers on ports 3100 and 5174 against TEST_DATABASE_URL and inject a fake provider;
no automated test sends real email. Those ports must be free.

All database-backed test modes require a guarded _test database distinct from development
and apply migrations only there. Cleanup targets test-created IDs; there is no reset
or truncate. An unavailable database fails explicitly. CI runs quality, PostgreSQL
integration, real Kafka, and Chromium workflow tests without real Resend credentials.
Kafka process tests also require port 3101 to be free. React tests verify queued
status polling continues through unchanged responses and stops at a terminal state.

## Development workflow and limitations

For isolated k6 load tests, mock-provider failures, duplicate requests, and a
controlled delivery crash experiment, see [the benchmark guide](docs/benchmarks/README.md).
These commands use a separate disposable database and never send real email.

Keep changes scoped, review migration SQL, run checks before a commit, and keep
.env files, generated Client, database data and secrets out of Git. Deployment
configuration is prepared, but nothing has been deployed. npm.cmd run db:down removes containers but retains development
data in the named volume; do not delete that volume to restart the application.

The local application has one global administrator, asynchronous email delivery,
bounded safe retries and no inbox-confirmation webhooks. There is no multi-user
RBAC, Redis, user scheduling or automatic dead-letter replay.
Rate limiters for login and notification creation are in-memory (single `api` replica).
Stale PROCESSING jobs can retry only when the durable invocation marker proves
the provider was not invoked. Other abandoned claims become UNKNOWN and require
manual reconciliation (available in the notification details UI and via
`POST /api/v1/notifications/:id/reconcile`). Non-retriable poison events are
quarantined to the dead-letter topic without blocking partitions, and require
manual operator inspection. Legacy PENDING rows
without outbox events remain untouched. The single broker is a local setup,
not a high-availability production cluster. See [async operations and recovery](docs/async-operations.md).

## Design references

- [Requirements](docs/requirements.md)
- [Architecture, authentication and data relationships](docs/architecture.md)
- [REST API reference](docs/api.md)
- [ADR 001: modular monolith](docs/decisions/001-initial-architecture.md)
- [ADR 002: PostgreSQL persistence](docs/decisions/002-notification-persistence.md)
- [ADR 003: authenticated synchronous MVP](docs/decisions/003-local-mvp.md)
- [ADR 004: Kafka outbox and delivery guarantees](docs/decisions/004-kafka-async-delivery.md)
- [Async startup, scaling, failure tests and recovery](docs/async-operations.md)
- [Retry policy, dead letters and recovery](docs/delivery-reliability.md)
- [ADR 005: delivery reliability](docs/decisions/005-delivery-reliability.md)
- [Railway staging services, secrets, migrations and rollback](docs/railway-staging.md)
