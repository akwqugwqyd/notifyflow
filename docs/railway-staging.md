# Railway staging deployment

Status: deployment preparation only. No Railway resource has been provisioned or
deployed by this change. Local development continues using `infra/compose.yml`.
Configure services explicitly; this guide does not depend on Compose import.

This initial deployment uses **Railway dashboard settings and Dockerfiles**.
Railway's [Config as Code deprecation notice](https://docs.railway.com/config-as-code)
states that new services cannot opt into the old JSON/TOML mechanism. Do not
select a Config File Path or introduce Railway Infrastructure as Code for this
stage. Existing `infra/railway/*.json` files are retained as unused references;
none of the instructions below depends on them. If reusing an older service,
clear any legacy config-file association before editing dashboard settings so
file-based overrides cannot silently replace the values entered there.

## Services and network boundary

Create **five services in one staging environment and region** with these names:

| Service            | Dockerfile path, relative to repository root | Public access      | Persistent volume                   |
| ------------------ | -------------------------------------------- | ------------------ | ----------------------------------- |
| `web`              | `infra/railway/Dockerfile.web`               | One HTTPS domain   | None                                |
| `api`              | `infra/railway/Dockerfile.api`               | None               | None                                |
| `delivery-runtime` | `infra/railway/Dockerfile.api`               | None               | None                                |
| `postgres`         | None; Railway PostgreSQL **17** template     | None; no TCP proxy | Template's PostgreSQL 17 data mount |
| `kafka`            | `infra/railway/Dockerfile.kafka`             | None; no TCP proxy | `/var/lib/kafka/data`               |

The API, publisher and worker share one codebase, schema and release contract.
The `delivery-runtime` service runs a supervisor plus the existing publisher and
worker as separate Node processes in one container. Their business logic remains
separate. Each application service builds from the whole monorepo.

```mermaid
flowchart LR
  Browser[Reviewer browser] -->|HTTPS + administrator session| Web[web: static React + /api gateway]
  Client[Organization API client] -->|HTTPS + Bearer key| Web
  Web -->|private HTTP| API[api]
  API --> PG[(postgres: PostgreSQL 17)]
  subgraph Runtime[delivery-runtime service]
    Supervisor[Supervisor] -. supervises .-> Publisher[Publisher process]
    Supervisor -. supervises .-> Worker[Worker process]
  end
  Publisher --> PG
  Publisher --> Kafka[(kafka: delivery + dead-letter topics)]
  Kafka --> Worker
  Worker --> PG
  Worker -->|HTTPS| Resend[Resend]
```

Only `web` needs a public domain. Its server forwards `/api` to the configured
API origin over Railway's private network. The browser never receives a private
DNS name. Do not add a domain or TCP proxy to the other four services. Disable
serverless/sleeping for the API, delivery runtime and infrastructure; queued
delivery needs running processes. Start with one replica of each service.

Railway internal DNS is environment-scoped. New environments support IPv4/IPv6;
older ones can be IPv6-only. Node HTTP services bind to `::` in production, and
the broker binds its listeners to `[::]`. Private network access is runtime-only;
builds must not connect to PostgreSQL or Kafka. See
[private networking](https://docs.railway.com/networking/private-networking/how-it-works).

## Dashboard build and process settings

For each of the four repository-backed services:

1. Open the service's **Settings** and connect the same repository and reviewed
   branch/ref. Keep automatic deployments disabled while preparing the service.
2. Set **Root Directory** to `/` (repository root). Keep the entire npm workspace
   available; do not choose `apps/api`, `apps/web` or `infra/railway` as the root.
3. In the service's **Variables** tab, set `RAILWAY_DOCKERFILE_PATH` to the exact
   relative Dockerfile path in the table above. This is Railway's documented
   dashboard method for selecting a non-default Dockerfile; it needs no JSON/TOML
   file. A Dockerfile path selector, where shown in Settings, must use the same
   path. Do not confuse either with the deprecated **Config File Path** control.
4. Leave **Custom Build Command** empty. The selected Dockerfile runs its own
   dependency installation and workspace build. Remove inferred Railpack/npm
   build commands and review that the resolved builder is Dockerfile before
   authorizing a deployment. Leave watch paths unrestricted initially so changes
   to the shared lockfile/manifests are included.
5. Enter the following **Deploy** settings manually. All command paths start in
   the image's `/app` working directory, not in an individual workspace.

| Service            | Custom Start Command                     | Healthcheck Path            | Pre-deploy Command  |
| ------------------ | ---------------------------------------- | --------------------------- | ------------------- |
| `web`              | `node apps/web/dist-server/index.js`     | `/health`                   | Empty               |
| `api`              | `node apps/api/dist/server.js`           | `/ready`                    | `npm run db:deploy` |
| `delivery-runtime` | `node apps/api/dist/delivery-runtime.js` | `/ready`                    | Empty               |
| `kafka`            | **Empty; retain the image ENTRYPOINT**   | **Empty; no HTTP endpoint** | Empty               |

Set **Healthcheck Timeout = 120 seconds** on the three Node services, with
`PORT=8080`. On the API, enter its pre-deploy command first, then set the displayed
**Pre-deploy Timeout = 300 seconds**. Do not run migrations on the other services.

For the four repository-backed services, set **Restart Policy = On Failure** and
**Max Retries = 10**, with one replica. Set **Draining Time = 35 seconds** for web
and API, **45 seconds** for delivery-runtime and **60 seconds** for Kafka;
use **Overlap Time = 0 seconds**
for this initial staging setup. These are dashboard settings, not values loaded
from the unused JSON files. If teardown controls are not displayed, the documented
equivalents are `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (`35`, `45` or `60`) and
`RAILWAY_DEPLOYMENT_OVERLAP_SECONDS=0` in that service's Variables tab. See
[deployment teardown](https://docs.railway.com/deployments/deployment-teardown).

Create `postgres` from the PostgreSQL 17 template instead of a repository
Dockerfile. Keep its template start command, credential variables and persistent
data mount; verify `PGDATA` is inside that mount. Check readiness with PostgreSQL's
`pg_isready` inside the service. Do not copy the Node service's HTTP healthcheck,
port or migration settings onto it.

Equivalent local workspace commands, for reference:

| Role             | Equivalent workspace build after `npm ci --include=dev` | Production start from repository/image root |
| ---------------- | ------------------------------------------------------- | ------------------------------------------- |
| Frontend         | `npm run build --workspace=@notifyflow/web`             | `node apps/web/dist-server/index.js`        |
| API              | `npm run build --workspace=@notifyflow/api`             | `node apps/api/dist/server.js`              |
| Delivery runtime | Same API build                                          | `node apps/api/dist/delivery-runtime.js`    |

The Dockerfiles are independent of the legacy JSON files: API and delivery-runtime
use `Dockerfile.api`; frontend uses `Dockerfile.web`; Kafka uses
`Dockerfile.kafka`. Runtime Node processes run as the unprivileged `node` user and
receive SIGTERM directly. TypeScript, Vite and `tsx` are build/development tools;
production uses compiled JavaScript. Prisma CLI is retained as a production
dependency because the API image runs migrations in a pre-deploy container.

`.dockerignore` whitelists source/manifests/migrations/configuration and excludes
local environment files, `.git`, installed packages, tests, reports and caches.
No credentials are Docker build arguments. The only frontend build argument is
the public `VITE_API_BASE_URL`. See
[Dockerfile selection](https://docs.railway.com/builds/dockerfiles) and
[shared monorepos](https://docs.railway.com/deployments/monorepo).

### Delivery supervisor lifecycle

The exact Railway Custom Start Command for `delivery-runtime` is:

```text
node apps/api/dist/delivery-runtime.js
```

Run this command directly so the supervisor receives Railway's signals. Do not
use shell backgrounding (`publisher & worker`) or start another worker manually
inside the container. For a local build, the equivalent root command is
`npm run start:delivery`; it retains the API workspace's local `.env` behavior.
The existing standalone publisher/worker commands remain available for local
development and troubleshooting.

The supervisor launches the compiled `publisher.js` and `worker.js` with inherited
stdout/stderr and an IPC lifetime connection. SIGTERM/SIGINT is forwarded to both.
Children keep their existing 30-second drain deadlines; the supervisor allows
35 seconds, then kills remaining children and exits 1. Railway's 45-second
draining setting must exceed that deadline. A clean requested shutdown exits 0.
Any unexpected child exit, including exit code 0, startup error or IPC disconnect
stops the other child and exits 1. The supervisor does not restart children
individually: Railway's **On Failure** policy restarts the complete service.
Each child also starts shutdown if its supervising parent disappears.

The supervisor's health listener binds `HOST`/`PORT` (staging `::`/`8080`). It
assigns publisher health to `127.0.0.1:8081` and worker health to
`127.0.0.1:8082`, enabling both child probes itself. Reserve these ports; do not
set the supervisor's `PORT` to 8081 or 8082 and do not expose them. `/ready`
requires both children alive and both child `/ready` probes successful. This
retains database/schema checks, Kafka topic leaders and worker membership and
heartbeat checks. Child HTTP probes have seven-second deadlines; the aggregate
handler retains the eight-second response deadline and probe coalescing.
Shutdown closes the health listener and cancels in-flight child probes.

One service still contains two database pools (up to ten connections each), two
Kafka clients and three Node processes. Allow memory/CPU for all three; this
consolidation does not remove the worker's resource needs. Publishing and delivery
now share a deployment/restart/scale boundary. Start with one service replica.
The supervisor itself does not publish, consume, send email or change delivery
state. Outbox leases, manual commits, idempotency, bounded retries, DLQ and UNKNOWN
handling stay in the existing processes.

## Application variables

Set variables in Railway, not in committed files. The examples below use the
exact service names from this guide; references must match your actual names.
Choose `PORT=8080` on each application service to make the private target port
explicit. The programs still read the `PORT` supplied through their environment.

| Variable                  | Services                              | Value/purpose                                                                                      |
| ------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `RAILWAY_DOCKERFILE_PATH` | Each repository-backed service        | Exact path from the service table; selects the Dockerfile through dashboard variables              |
| `NODE_ENV`                | Web, API, delivery-runtime            | `production` (already in Docker images)                                                            |
| `HOST`                    | Web, API, delivery-runtime            | `::` (already in Docker images); accepts private IPv6 and IPv4 on Linux                            |
| `PORT`                    | Web, API, delivery-runtime            | `8080`; separate containers can reuse the same port                                                |
| `DATABASE_URL`            | API, delivery-runtime                 | `${{postgres.DATABASE_URL}}`; verify this is the private URL, not `DATABASE_PUBLIC_URL`            |
| `APP_ORIGIN`              | API                                   | Exact public web origin, such as `https://<web-domain>`; no trailing slash                         |
| `ADMIN_PASSWORD_HASH`     | API                                   | Separate staging administrator's salted scrypt hash                                                |
| `API_UPSTREAM_URL`        | Web runtime                           | `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}`                                             |
| `VITE_API_BASE_URL`       | Web build                             | Leave empty: browser uses same-origin `/api`. Optional exact public HTTPS **web** origin, no slash |
| `KAFKA_BROKERS`           | Delivery runtime; API for topic setup | `${{kafka.RAILWAY_PRIVATE_DOMAIN}}:9092`                                                           |
| `KAFKA_TOPIC`             | Delivery runtime; API for setup       | `notifyflow.notification-delivery.v1`                                                              |
| `KAFKA_DEAD_LETTER_TOPIC` | Same                                  | `notifyflow.notification-delivery.v1.dead-letter`                                                  |
| `KAFKA_GROUP_ID`          | Delivery runtime (worker)             | `notifyflow-staging-delivery-v1`; keep stable across restarts                                      |
| `PROCESS_HEALTH_ENABLED`  | Delivery runtime                      | `true`; enables the supervisor health listener on `PORT`                                           |
| `RESEND_API_KEY`          | Delivery runtime (worker)             | Dedicated staging provider credential                                                              |
| `EMAIL_FROM`              | Delivery runtime (worker)             | Resend-authorized staging sender                                                                   |

The API's normal request path needs only PostgreSQL, not Kafka or Resend. Its
Kafka variables are used by the topic-setup command, not notification acceptance.
Never share development database credentials or copy the development `.env` to
Railway. Do not put credentials, hashes, private DNS names or API keys in `VITE_*`.
Vite values are compiled into public JavaScript; changing one requires rebuilding
`web`, whereas changing `API_UPSTREAM_URL` requires restarting/redeploying it.
See [Vite environment variables](https://vite.dev/guide/env-and-mode).

Existing reliability settings remain supported:

| Variable                      | Services                                     | Default            |
| ----------------------------- | -------------------------------------------- | ------------------ |
| `DELIVERY_MAX_ATTEMPTS`       | API captures budget; keep workers consistent | `3` total attempts |
| `DELIVERY_RETRY_BASE_MS`      | Workers                                      | `5000`             |
| `DELIVERY_RETRY_MAX_MS`       | Workers                                      | `60000`            |
| `DELIVERY_RETRY_JITTER_RATIO` | Workers                                      | `0.2`              |
| `WORKER_CONCURRENCY`          | Workers                                      | `3`                |
| `WORKER_CLAIM_LEASE_MS`       | Workers                                      | `60000`            |
| `OUTBOX_LEASE_MS`             | Publishers                                   | `60000`            |
| `OUTBOX_POLL_MS`              | Publishers                                   | `500`              |

API, publisher and worker each have a maximum pool of ten database connections.
Combining the latter two still uses two pools; the supervisor has no database
pool. Account for migration and readiness activity before adding replicas.

### Per-service variable checklist

Enter these values in the dashboard, replacing angle-bracket placeholders with
real staging values. The blocks are variable lists, not shell commands or files
to commit. Service names in `${{...}}` references are case-sensitive.

First add these common variables to **web, API and delivery-runtime only**:

```dotenv
NODE_ENV=production
HOST=::
PORT=8080
```

Then add the service-specific variables below. The image already defaults to
production/dual-stack binding; entering them explicitly makes the dashboard
configuration visible. Do not apply the Node port to PostgreSQL or Kafka.

**Web** (all values except `VITE_API_BASE_URL` are runtime settings):

```dotenv
RAILWAY_DOCKERFILE_PATH=infra/railway/Dockerfile.web
API_UPSTREAM_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}
VITE_API_BASE_URL=
```

Leaving `VITE_API_BASE_URL` unset also selects same-origin `/api`. Do not set it
to the internal API address. It is the only application build argument declared
by the frontend Dockerfile; the upstream URL stays server-side.

**API** (Kafka variables support the separate topic-initialization command):

```dotenv
RAILWAY_DOCKERFILE_PATH=infra/railway/Dockerfile.api
DATABASE_URL=${{postgres.DATABASE_URL}}
APP_ORIGIN=https://<public-web-domain>
ADMIN_PASSWORD_HASH=<generated-staging-scrypt-hash>
KAFKA_BROKERS=${{kafka.RAILWAY_PRIVATE_DOMAIN}}:9092
KAFKA_TOPIC=notifyflow.notification-delivery.v1
KAFKA_DEAD_LETTER_TOPIC=notifyflow.notification-delivery.v1.dead-letter
DELIVERY_MAX_ATTEMPTS=3
```

**Delivery runtime**:

```dotenv
RAILWAY_DOCKERFILE_PATH=infra/railway/Dockerfile.api
DATABASE_URL=${{postgres.DATABASE_URL}}
KAFKA_BROKERS=${{kafka.RAILWAY_PRIVATE_DOMAIN}}:9092
KAFKA_TOPIC=notifyflow.notification-delivery.v1
KAFKA_DEAD_LETTER_TOPIC=notifyflow.notification-delivery.v1.dead-letter
KAFKA_GROUP_ID=notifyflow-staging-delivery-v1
PROCESS_HEALTH_ENABLED=true
DELIVERY_MAX_ATTEMPTS=3
RESEND_API_KEY=<dedicated-staging-provider-key>
EMAIL_FROM=<authorized-staging-sender>
```

Keep retry/lease/concurrency values at the defaults above unless reviewing a
specific change; all workers must use compatible settings. The API captures
`DELIVERY_MAX_ATTEMPTS` per notification. Put the Resend key only on
`delivery-runtime`; the supervisor strips provider credentials from the publisher
child environment. No Resend key belongs on web, API, PostgreSQL or Kafka.

**Kafka** (no Node `PORT` or HTTP healthcheck):

```dotenv
RAILWAY_DOCKERFILE_PATH=infra/railway/Dockerfile.kafka
CLUSTER_ID=<generate-once-and-retain-with-the-volume>
KAFKA_PRIVATE_HOST=${{kafka.RAILWAY_PRIVATE_DOMAIN}}
KAFKA_HEAP_OPTS=-Xms256m -Xmx512m
```

Create the Kafka volume at `/var/lib/kafka/data` in the dashboard. Railway must
supply its actual volume-mount metadata; do not fake `RAILWAY_VOLUME_MOUNT_PATH`
to bypass the startup guard. The Kafka section below explains identity, listeners
and restart behavior.

**PostgreSQL**: retain the template-generated credentials and private
`DATABASE_URL`; do not paste a development database URL. Verify PostgreSQL 17 and
persistent `PGDATA`, keep public access disabled, and enable backups before data
is created. The other services reference its private URL rather than copying
the password into their own source files.

### Dashboard networking checklist

| Service            | Listener used in staging                                                                             | Networking setting                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `web`              | HTTP `8080` behind Railway HTTPS                                                                     | Generate/attach the single public HTTPS domain, target port `8080` |
| `api`              | Private HTTP `8080`                                                                                  | No public domain or TCP proxy                                      |
| `delivery-runtime` | Private health HTTP `8080`; child probes on loopback `8081`/`8082`; outbound PostgreSQL/Kafka/Resend | No public domain or TCP proxy; do not expose child ports           |
| `postgres`         | Private TCP `5432`                                                                                   | No public access/TCP proxy; use private `DATABASE_URL`             |
| `kafka`            | Private broker TCP `9092`, controller TCP `9093`                                                     | No public domain or TCP proxy                                      |

Keep all services in the same staging environment/region and disable service
sleeping for this initial setup. Private HTTP health listeners do not require
public domains. Confirm the private domains shown in the dashboard match the
references above before authorizing deployment.

## Administrator login and CSRF

Generate a distinct staging administrator locally without replacing local
credentials or writing an environment file:

```powershell
npm.cmd run admin:setup -- --print-hash
```

This prints a new password and hash once; save them securely and put only the
hash into the API's `ADMIN_PASSWORD_HASH` Railway variable. Do not paste either
into Git, screenshots or issue comments. Use the public HTTPS web
origin in `APP_ORIGIN`, never the internal API hostname.

Opening the public web URL loads the existing React administrator login page
directly. Enter the administrator password once to access the dashboard. A valid
existing session opens the dashboard without another login. The SPA and its
static assets are public; dashboard data and mutations require API authentication.
There is no HTTP Basic Authentication challenge or separate reviewer credential.
Production web startup requires `API_UPSTREAM_URL`, not an access username/password.
Existing unused reviewer variables can be removed manually from the web service;
the application no longer reads them. No Railway settings are changed by this work.

The same-origin `/api` gateway connects to the private API; keep the API without
a public domain or TCP proxy. `VITE_API_BASE_URL` remains empty/unset, and
`APP_ORIGIN` on the API must be the exact public HTTPS web origin without a
trailing slash. All administrator protection remains in the API: salted scrypt
password validation, expiring HttpOnly/Secure/SameSite=Strict session cookies,
exact Origin and CSRF token checks for authenticated mutations. Cookies retain
`/api` scope, and Sign out invalidates the stored session.

Anonymous `GET /api/admin/session` returns HTTP 401 with
`{"error":{"message":"Sign in required"}}`. An incorrect password submitted
with the correct Origin returns HTTP 401 with
`{"error":{"message":"Invalid password"}}`. Neither includes a
`WWW-Authenticate` challenge; the React UI handles these responses. Wrong Origin
and missing/invalid CSRF remain HTTP 403; repeated failed logins remain HTTP 429.
No permissive CORS or `trust proxy=true` was added; spoofed forwarding headers
are discarded. The API's existing in-memory login limiter sees the gateway's
address, so its budget is shared by staging reviewers. This is still a shared
administrator account, not per-user identity/RBAC.

Versioned `/api/v1` endpoints retain organization Bearer authentication for
external clients; the backend validates keys and tenant boundaries. A valid
organization API key cannot authenticate an administrator or grant access to
administrator-only routes. The gateway forwards Bearer keys, session cookies,
Origin, CSRF and idempotency headers, and discards unsupported Authorization
schemes.

### Single-login validation (2026-10-30)

| Check                                                                              | Actual result                                                                      |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| API unit/HTTP/process tests, including real authentication through the web gateway | 183 passed, 3 existing Unix-only skips on Windows                                  |
| React and production web-server tests                                              | 16 passed                                                                          |
| Isolated PostgreSQL integration tests                                              | 47 passed; no pending migrations                                                   |
| Type checking, ESLint and API/frontend production builds                           | Passed                                                                             |
| Compiled production web startup without reviewer credentials                       | Passed; SPA and compiled asset HTTP 200                                            |
| Compiled proxy to real API authentication routes                                   | Anonymous session and incorrect password HTTP 401, no `WWW-Authenticate` challenge |

The startup check ran `node apps/web/dist-server/index.js` with a minimal
production environment containing no staging access credentials. Temporary web
and API listeners were bound to loopback and stopped afterward. Database access
was explicitly blocked in that startup check; gateway tests used in-memory
session persistence, while the separate existing PostgreSQL suite verified
stored sessions, tenant isolation and API keys on its guarded test database.
No database was reset, no email was sent, and no Docker volume or Railway service
was changed. Kafka and delivery code were unchanged; their integration suite was
not rerun for this web authentication change.

The running Railway web service keeps its previous behavior until an authorized
release of the updated image. Its Dockerfile, start command, port and health path
are unchanged. Keep the existing administrator hash and correct public HTTPS
`APP_ORIGIN` on the private API, retain the private upstream on web, and remove
unused reviewer variables manually if desired. No deployment, commit or push
was performed by this change.

## PostgreSQL and safe migrations

Create an isolated PostgreSQL 17 service, verify its major version **before**
creating data, attach/retain its data volume, and configure backups. If the
Railway template offers a newer default image, select a supported PostgreSQL 17
image/template first. Never change an existing volume's PostgreSQL major version
by swapping an image tag. Use the private `DATABASE_URL` provided by the service;
the existing Prisma adapter accepts it directly. Do not disable certificate
verification to work around connection errors. See
[Railway PostgreSQL](https://docs.railway.com/databases/postgresql).

Set `npm run db:deploy` only in the **API service's dashboard Pre-deploy Command**.
Without this manual setting no migration runs automatically. The command applies the
checked-in migrations with `prisma migrate deploy`; no migration generation,
reset, seed or truncation occurs. Publisher and worker never run migrations.
Railway pre-deploy commands have private networking but do not mount service
volumes; the CLI therefore changes PostgreSQL through its network connection,
not a local filesystem. A nonzero migration exit prevents the new API deployment.
Set the API's pre-deploy timeout to 300 seconds manually. See
[pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command).

For every release: review SQL, take/verify a staging backup, serialize migrations,
and check compatibility with the old running processes. Pre-deploy does **not**
stop existing API/publisher/worker processes. Quiesce them before incompatible
schema or event changes. This stage adds no database migration of its own.
Do not run a Railway private URL from a laptop or during `docker build`; run
maintenance commands in an attached Railway service shell when authorized.

## Kafka KRaft and persistence

The prepared `Dockerfile.kafka` wraps the existing `apache/kafka:3.9.1` image.
It remains a **single combined broker/controller**, node 1, with no ZooKeeper.
It is suitable for staging exercises, not HA. Do not add replicas to this service.

Set these Kafka service variables manually:

| Variable             | Value                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `CLUSTER_ID`         | Generate once using `docker run --rm --entrypoint /opt/kafka/bin/kafka-storage.sh apache/kafka:3.9.1 random-uuid`; retain with volume |
| `KAFKA_PRIVATE_HOST` | `${{kafka.RAILWAY_PRIVATE_DOMAIN}}` (or omit to use its own `RAILWAY_PRIVATE_DOMAIN`)                                                 |
| `KAFKA_HEAP_OPTS`    | Optional; defaults `-Xms256m -Xmx512m`                                                                                                |

Attach a volume at **`/var/lib/kafka/data`**, before the first start. Use this exact
path: the base image declares a data volume there, so mounting only its parent
can leave the actual logs on anonymous storage. The mount path remains unchanged.
The wrapper performs a read-only storage preflight before creating the selected
broker directory or running the official entrypoint:

| Storage found at the mount                                                                                                         | Action                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Empty mount, or only an empty real `lost+found` directory                                                                          | First initialization in `/var/lib/kafka/data/broker-data`    |
| Empty real `broker-data`, optionally alongside empty `lost+found`                                                                  | First initialization in that empty directory                 |
| Matching canonical KRaft `meta.properties` at the mount root                                                                       | Keep the existing root layout; no migration or new directory |
| Matching identity inside `broker-data`, with only optional empty `lost+found` outside it                                           | Reuse `broker-data`                                          |
| Unknown entries, nonempty `lost+found`, missing/malformed/mismatched identity on nonempty storage, symlinks or conflicting layouts | Refuse startup; operator inspection required                 |

Both logs and KRaft metadata use the selected directory. The legacy root layout
is preserved so existing brokers never silently switch to an empty log directory.
New brokers use a subdirectory because Kafka 3.9.1 scans log-directory children as
topic partitions; leaving `lost+found` inside its log directory can itself prevent
startup. See the [pinned Kafka log-directory implementation](https://github.com/apache/kafka/blob/3.9.1/core/src/main/scala/kafka/log/LogManager.scala).

The preflight does not delete, move or rewrite anything. It checks matching cluster
and node identity, rejects duplicate/noncanonical identity fields and checks
filesystem-inspection errors rather than treating them as an empty directory.
Only the mount root and selected log-directory ownership are adjusted afterward;
filesystem recovery directories are untouched. The official Kafka 3.9.1 launcher
refuses already-formatted storage and continues its normal startup; it does not
force-format it. No repair, reset or automatic migration is introduced. A legacy
root mixed with a `broker-data` or `lost+found` directory requires manual review.
Railway private-DNS and exact-volume-mount guards remain enforced.

### Investigating the nonempty-volume refusal

The original `Nonempty Kafka data has no identity metadata` message only proves
that the mount contains an entry and lacks a regular root `meta.properties`.
It does **not** establish that the entry is filesystem metadata. During this
investigation, read-only Railway inspection confirmed the staging service uses
the expected Dockerfile and a `kafka-data` volume mounted at `/var/lib/kafka/data`,
and runtime logs confirmed repeated preflight refusals before Kafka launched.
The connected tools do not expose the volume filesystem and the local Railway
CLI is unavailable, so its actual directory contents remain unverified. Empty
`lost+found` is a supported case, not a confirmed diagnosis for that live volume.
The dashboard's deployment `SUCCESS` label is not proof the broker is running.

From an already available service shell, collect only a read-only listing:

```sh
ls -la /var/lib/kafka/data
find /var/lib/kafka/data -mindepth 1 -maxdepth 2 -print
```

Do not read notification payloads into logs. If a shell cannot be attached to the
crashing service, obtain a read-only filesystem inspection through an authorized
maintenance procedure or Railway support. Do not change the service command,
deploy a helper, delete/recreate a volume, remove `lost+found`, alter cluster ID,
run a storage formatter or move data as a shortcut. The conditional fix remains
fail-closed when the mounted contents do not match a provably safe state.

Run the classifier regression suite with `npm run test:kafka:storage`. It uses
the pinned Kafka image, read-only test sources and temporary storage, with no
network or existing-volume access. All declared image volumes are overridden.
The CI integration job also runs it. Each accepted/refused fixture is checked
for unchanged file contents, types, ownership and permissions.

The image uses `tini` as PID 1 to forward termination signals and reap exited
child processes. Kafka itself runs as `appuser` after volume permissions are set.

The wrapper sets broker `BROKER://[::]:9092` and controller
`CONTROLLER://[::]:9093` listeners. Broker metadata advertises
`BROKER://<private-host>:9092`, and the static KRaft voter is
`1@<private-host>:9093`. Kafka clients reconnect to **advertised** addresses after
bootstrap; `localhost`, a public domain, or a host-only Docker port would break
the handoff. Do not rename the broker's private host casually; retain/update
both its advertised address and controller voter configuration together.

Topic creation is explicit: six partitions, replication factor one, seven-day
retention for delivery and dead-letter topics. Automatic topic creation is off.
The broker additionally caps retained bytes at 512 MiB **per partition**, with
128 MiB log segments; this is not a global disk quota. Provision storage with
headroom for all partitions, internal topics, indices and retention cleanup.
For planning, 10 GiB is an initial estimate, not a measured capacity guarantee.
Allow JVM/native/page-cache memory beyond the 512 MiB heap; monitor actual use.

Set Kafka's dashboard **On Failure** policy (ten restart attempts) and a
60-second SIGTERM grace period; alert if that budget is exhausted. An optional
`ALWAYS` policy requires a plan that permits it and a reviewed dashboard change.
Volume-backed broker redeploys have downtime.
Keep its volume, identity, offsets and consumer group stable across restarts.
Docker HEALTHCHECK runs the broker CLI locally, but **Railway's deployment
healthcheck is HTTP and does not use this Docker probe**. Check broker logs and
run its CLI, then gate delivery-runtime startup using its aggregate `/ready` endpoint.

Kafka's PLAINTEXT protocol is confined to the encrypted Railway private network.
This trusts services inside that environment; no SASL/ACL system was added.
Never expose ports 9092 or 9093 publicly. A future trust-boundary expansion needs
broker authentication/TLS review. See [Apache Kafka 3.9 KRaft quick start](https://kafka.apache.org/39/getting-started/quickstart/),
[official image configuration](https://github.com/apache/kafka/tree/3.9.1/docker),
[Railway volumes](https://docs.railway.com/volumes/reference), and
[restart policy](https://docs.railway.com/deployments/restart-policy).

## Deployment order (manual, when authorized)

1. Prepare the staging environment and five services in the dashboard. For each
   repository-backed service, select the same repository/ref, Root Directory `/`
   and the exact `RAILWAY_DOCKERFILE_PATH` value. Enter the start, pre-deploy,
   healthcheck, restart and teardown settings from this guide; leave legacy Config
   File Path unset. Keep automatic deployments disabled while reviewing settings.
   Use separate staging secrets and data. Do not apply/deploy staged changes yet.
2. Deploy PostgreSQL and Kafka first. Confirm PostgreSQL 17, volume mounts, broker
   identity, private DNS and no public database/broker TCP proxies.
3. Reserve/generate the web HTTPS domain. Set that exact origin on the API and
   configure the web upstream reference to the private API port.
4. When deployment is authorized, deploy the API. Its explicitly configured
   pre-deploy step applies migrations; `/ready` validates a
   required migrated table/columns. Verify the migration result before continuing.
5. In the running API service shell, execute `node apps/api/dist/setup-kafka.js`
   from `/app` (or `npm run kafka:topics:production`). This uses the private broker
   and creates both topics. This command is idempotent; do not run it during builds.
6. Deploy `delivery-runtime` with the supervisor start command,
   `PROCESS_HEALTH_ENABLED=true` and the 45-second draining setting. Wait for its
   private `/ready` probe to pass; it checks both processes, including the worker's
   consumer-group membership and recent heartbeats.
7. Deploy `web` and connect its HTTPS domain. Verify the single administrator login,
   then run the staging acceptance checks below.

When switching an existing six-service environment, stop the old standalone
publisher and worker before starting `delivery-runtime`, then retire those two
application services after verification. Do not leave old and new runtimes running
unintentionally. Preserve the existing Kafka consumer group, topic names, database
URL, retry settings and PostgreSQL/Kafka volumes. Pending outbox rows and claimed
work use the existing recovery rules; do not reset offsets, tables or volumes.
For a code-compatible rollback to separate processes, stop the combined service
first, then start the old pair with the same configuration.

The Dockerfiles do not create services, reference variables, public domains,
healthcheck settings or volumes in Railway. Those dashboard settings must be
entered before deploying; the unused JSON files will not supply them. A missing
variable, wrong PostgreSQL major version,
unavailable private network, insufficient plan/volume capacity, unverified Resend
sender or missing topics remains a deployment prerequisite, not a reason to
weaken validation or expose infrastructure publicly.

## Delivery-runtime Kafka readiness investigation (2026-10-28)

Read-only inspection of the failed staging runtime deployment showed repeated
`Kafka consumer unavailable; retrying` messages. Kafka 3.9.1 reached
`Kafka Server started`. Runtime DNS logs resolved `kafka.railway.internal` to A
and AAAA records, and network-flow logs showed bidirectional TCP traffic on 9092.
This is evidence against a complete DNS/network outage, **not proof that topic
metadata, advertised broker addresses or consumer-group coordination worked**.
The dashboard has `node apps/api/dist/setup-kafka.js` configured as a runtime
pre-deploy command. That setting alone does not establish that setup succeeded
against the same broker and topic names as the running worker. Variable values
were withheld by the connector, and no shell access was available.

The previous worker retry catch discarded the actual exception; KafkaJS logging
was deliberately disabled to avoid leaking payloads. Topic setup, process
entrypoints and readiness catches also hid useful failure details. Therefore
the historical logs cannot distinguish a missing topic from a metadata or
connection error. No exact cloud root cause is claimed from those logs.
Specifically, this repeated retry message comes from the loop surrounding
`consumer.connect()` and `consumer.subscribe()`, **before `consumer.run()` starts
group joining**. Group coordination is therefore not the direct source of that
particular message; its errors have a separate `CRASH` path. The evidence
narrows this startup failure to connection/subscription without identifying
which operation or exception failed.
The late `Notification worker started` message appeared during container teardown:
the aborted startup loop could return without ever joining the group. Startup
logging now avoids that misleading success message on shutdown.

The worker now logs the operation stage (`consumer-connect`,
`consumer-subscribe`, `consumer-group-join`), retry attempt/delay and validated
broker/topic/group identifiers. Group join, rebalance, request timeout and crash
events provide lifecycle evidence. A `GROUP_JOIN` event, rather than successful
TCP connection or a process-start message, establishes group membership; recent
heartbeats are still required. See the
[KafkaJS instrumentation event definitions](https://kafka.js.org/docs/instrumentation-events).
KafkaJS can retry internally before returning an exception or emitting `CRASH`;
this change does not print every internal library log or alter its retry policy.

Diagnostics follow bounded exception cause chains and emit only allowlisted
error names, protocol types, socket codes, numeric codes/retry counts, retriable
flags and validated broker endpoints. They never print raw exceptions, messages,
stacks, Kafka event payloads, provider keys, database URLs, SASL data or full
environment/configuration objects. Unknown failures remain `unknown` instead of
dumping their contents. Public and loopback readiness responses remain the same
generic 200/503 JSON; detailed failures are server logs only. Repeated identical
readiness failures are logged at most once per 30 seconds, changed failures are
logged immediately, and successful recovery is logged.

| Diagnostic category                       | Interpretation and next check                                                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `topic-missing-or-unknown`                | A required topic/partition is absent or not yet visible. Check both exact topic names and setup output on the same broker. `UNKNOWN_TOPIC_OR_PARTITION` can also be transient metadata propagation; it is not conclusive proof of deletion. |
| `leader-unavailable`                      | A required partition has no usable leader or the request reached a stale leader. Describe topic partitions and check broker/controller health.                                                                                              |
| `dns`                                     | Inspect `ENOTFOUND`/`EAI_AGAIN`, private DNS and environment membership.                                                                                                                                                                    |
| `connectivity`                            | Inspect refused/reset/unreachable socket codes and the failed broker endpoint. Check both bootstrap addresses and advertised listeners; reaching one bootstrap broker is insufficient.                                                      |
| `timeout`                                 | A request or readiness deadline elapsed. Inspect resources, broker pauses and request-timeout events; do not simply extend deployment deadlines.                                                                                            |
| `consumer-group`                          | Inspect coordinator/rebalance/generation/protocol errors, the existing group ID, and broker logs for `__consumer_offsets`. Do not reset group offsets or delete the group.                                                                  |
| `authorization` / `authentication`        | Check topic/group access or listener/security configuration. Never paste credentials into logs or disable security as a workaround.                                                                                                         |
| `consumer-not-joined` / `heartbeat-stale` | The worker has not joined, is rebalancing/disconnected/stopped, or has no recent heartbeat. Correlate worker stage/crash logs; keep readiness enforced.                                                                                     |
| `unknown`                                 | No safe recognized machine field was available. Use read-only broker inspection and sanitized error codes rather than enabling raw payload/exception logging.                                                                               |

When diagnosing an existing environment, use its service shell only if available;
these commands run **inside the Kafka container**, not on a developer laptop.
They are read-only. The topic names below are application defaults: substitute
the exact delivery-runtime values if customized, and use the broker's configured
private hostname if different.

```sh
/opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka.railway.internal:9092 --list
/opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka.railway.internal:9092 --describe --topic notifyflow.notification-delivery.v1
/opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka.railway.internal:9092 --describe --topic notifyflow.notification-delivery.v1.dead-letter
/opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka.railway.internal:9092 --describe --group notifyflow-delivery-v1 --state
```

Compare `KAFKA_BROKERS`, `KAFKA_TOPIC`, `KAFKA_DEAD_LETTER_TOPIC` and
`KAFKA_GROUP_ID` across topic setup and runtime using dashboard values without
sharing unrelated secrets. If missing topics are confirmed, the existing
idempotent setup command is `node apps/api/dist/setup-kafka.js` from `/app` in
the API image, with the same Kafka configuration. It creates delivery and DLQ
topics and waits for their leaders; it does not reset existing topics or offsets.
Running setup is an explicit operational action, not part of this investigation.
If the shell is unavailable, collect setup/deploy/DNS/network logs; do not deploy
a maintenance service, reset Kafka storage or weaken `/ready` to gather evidence.

Aggregate readiness still requires **both** publisher and worker checks. The
worker requires group membership, a heartbeat newer than 30 seconds, migrated
PostgreSQL availability and usable leaders for both delivery and DLQ topics.
The supervisor logs which child's readiness failed, while that child's logs
identify the dependency/category. Retry scheduling, outbox leases, explicit
offset commits, DLQ creation, idempotency and UNKNOWN/manual-reconciliation
behavior are unchanged. These diagnostic changes have not been deployed.

### Local validation of the diagnostic changes (completed 2026-10-29)

| Check                                                                 | Measured result                                   |
| --------------------------------------------------------------------- | ------------------------------------------------- |
| Focused diagnostic, worker lifecycle, topic setup and readiness tests | 43 passed (included in API suite below)           |
| Full API unit/HTTP/process suite                                      | 179 passed, 3 existing Unix-only skips on Windows |
| Frontend regression suite                                             | 16 passed                                         |
| Existing isolated real-Kafka delivery/reliability/process suite       | 8 passed                                          |
| Type checking, ESLint and API/frontend production builds              | Passed                                            |

The first sandboxed full unit run had process-startup and timeout failures. The
affected files passed with normal child-process access (58 tests, 3 existing
skips), and the subsequent complete suite passed. Initial lint errors in cleanup
handlers were corrected before the passing lint run. Kafka tests emitted the
existing `TimeoutNegativeWarning`; this functional run is not a performance
measurement. Tests used mock providers and isolated PostgreSQL on 5433/Kafka on
19092; the test database had no pending migrations. The previously stopped test
broker was returned to its stopped state. Development databases, broker storage
and Railway configuration were not changed. No deployment, commit or push was
performed, and the new diagnostics have not yet observed a live Railway failure.

## Health and testing

| Service          | Liveness                                  | Dashboard Healthcheck Path / readiness                                                                                                                      |
| ---------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web              | Public `/health`                          | Set `/health`, timeout 120 s, `PORT=8080`; bundle must exist before startup                                                                                 |
| API              | `/health`, no DB dependency               | Set `/ready`, timeout 120 s, `PORT=8080`; migrated PostgreSQL schema reachable                                                                              |
| Delivery runtime | `/health` while the supervisor is serving | Set `/ready`, timeout 120 s, `PORT=8080`, `PROCESS_HEALTH_ENABLED=true`; both child probes, migrated database, topic leaders and joined/heartbeating worker |
| PostgreSQL       | Native `pg_isready` command               | Leave HTTP path unset; run `pg_isready -h 127.0.0.1 -p 5432` inside the database service before API migrations                                              |
| Kafka            | Docker's native broker CLI probe          | Leave HTTP path unset; verify native broker readiness, then delivery-runtime `/ready`                                                                       |

Readiness errors return only service/status, never credentials, SQL or broker
errors. Dependency probes are coalesced and HTTP responses have an eight-second
deadline. Readiness is an availability check, not proof of outbox progress,
provider delivery or an empty backlog. API readiness intentionally stays healthy
during Kafka outages so it can retain accepted work. Railway checks readiness at
deployment startup, not continuously; arrange monitoring separately. See
[Railway healthchecks](https://docs.railway.com/deployments/healthchecks).

Run locally before releasing:

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
npm.cmd test
npm.cmd run kafka:test:up
npm.cmd run test:integration
npm.cmd run test:kafka
npm.cmd run test:e2e
docker build -f infra/railway/Dockerfile.api -t notifyflow-api:staging-check .
docker build -f infra/railway/Dockerfile.web -t notifyflow-web:staging-check .
docker build -f infra/railway/Dockerfile.kafka -t notifyflow-kafka:staging-check .
```

Automated suites use isolated PostgreSQL/Kafka and mocks. The new frontend server
tests cover anonymous SPA routes, private API proxying, header/cookie
preservation, Bearer handling and safe upstream failures. API gateway tests use
the real authentication middleware and scrypt checks with test-only in-memory
session persistence: anonymous/invalid logins return no browser challenge, valid
login sets secure cookies, and CSRF, Origin, logout and rate limits still apply.
Existing PostgreSQL integration tests cover stored sessions and tenant isolation. Existing retry,
dead-letter, idempotency, tenant and UNKNOWN tests remain in place.

After an authorized staging deployment, verify:

1. `/health` responds and `/` loads the administrator login page without a browser
   authentication popup. In a fresh browser session, `/api/admin/session` returns
   401 without `WWW-Authenticate`; an incorrect password shows an in-page error.
   API, delivery-runtime, Kafka and PostgreSQL have no public domain/TCP proxy.
2. Sign in once through HTTPS and confirm the dashboard opens. Inspect the session cookie for HttpOnly, Secure,
   SameSite=Strict and `/api` scope. Wrong Origin or missing CSRF must return 403.
3. Create a synthetic organization/template/API key; check tenant isolation and
   key revocation. Keep raw keys only in a password manager/test client.
4. With an explicitly authorized staging Resend recipient, submit one email and
   verify HTTP 202, history, attempt tracking and eventual provider acceptance.
   Automated tests do not send this email; Resend SENT is not inbox confirmation.
5. Stop `delivery-runtime`, submit a notification and verify PENDING; restart it and
   verify processing. Stop Kafka, submit work, restart Kafka and verify outbox
   publication. Restart the broker again and verify the topics/offsets persist.
   In a controlled staging check, terminate one child and verify the supervisor
   stops its sibling, exits nonzero and Railway restarts the pair. Send SIGTERM
   to the supervisor and verify both drain before the 45-second platform deadline.
   Actual worker termination can produce UNKNOWN when provider acceptance is
   uncertain; do not resend such records automatically. Exercise crash boundaries
   with the local mock tests before attempting any authorized staging check.
6. Use the **local mock suites**, not real provider traffic, to verify 429/503
   retries, exhaustion/dead letters, uncertain outcomes and crash boundaries.
   Do not add failure-injection switches to the production worker.

## Rollback and limits

Record image/revision IDs and a backup before each deployment. Stop new writes
and drain/pause workers/publisher for an incompatible release. Roll back the
web/API/delivery-runtime to the last **schema- and event-compatible** revision as
a coordinated release, retaining PostgreSQL/Kafka volumes, cluster ID and group.
Redeploying old code does not undo a migration. Prefer an additive corrective
migration; restore a backup only through an explicit recovery plan that reconciles
accepted notifications, outbox events, Kafka offsets and provider results. Never
run `prisma migrate reset`, drop tables or recreate volumes as a rollback shortcut.

The first staging deployment has no earlier staging release to restore. Pause
affected services and fix forward if necessary; a local-only revision without
the production entrypoints/private-network bind is not a valid staging rollback.

This preparation adds no migration, changes no delivery state, and retains the
existing three-attempt backoff, transactional outbox, dead-letter publication and
conservative UNKNOWN behavior. Broker/publisher retries can duplicate events;
there is no exactly-once external email guarantee. A crash after the invocation
marker remains UNKNOWN and must not be automatically resent.

Single-node PostgreSQL/Kafka and one-region application deployment have no HA
guarantee. Kafka 3.9.1 is retained for compatibility, not declared a current
security-hardened release. Image patch/digest reviews, backups/restore drills,
retention/lag monitoring, continuous health monitoring, global provider rate
limiting, per-user identity and safe dead-letter reconciliation remain future
work. A published event can expire from Kafka before a long-disabled worker
consumes it; monitor lag versus retention. Health checks do not prove capacity.

## Kafka storage investigation validation (2026-10-28)

Read-only Railway configuration/log inspection verified the expected staging
Dockerfile and exact persistent mount, and confirmed repeated pre-Kafka guard
failures. It did not expose the volume directory, so filesystem metadata remains
a hypothesis for the live failure. No cloud settings or deployments were changed.

| Check                                               | Actual result                                                                                                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage classifier in pinned Kafka 3.9.1 image      | All 32 cases passed; every case retained its file bytes, types, permissions and ownership                                                                                    |
| Fresh mount containing empty `lost+found`           | Broker started using `broker-data`; a synthetic record remained readable after restart and identity checksum was unchanged                                                   |
| Initialized legacy root                             | Old entrypoint initialized a separate fixture; the new entrypoint restarted it at the same root, retained its record and identity checksum, and created no managed directory |
| Final guard against actual managed-layout metadata  | Passed read-only against the saved synthetic fixture                                                                                                                         |
| Kafka Docker build and shell syntax                 | Passed                                                                                                                                                                       |
| API/frontend unit tests                             | 159 passed; three pre-existing Unix signal cases skipped on Windows                                                                                                          |
| Type checking, ESLint and API/web production builds | Passed                                                                                                                                                                       |

The first real-broker validation probe timed out despite successful broker
startup; the local test harness was corrected to wait for Kafka's startup event,
and the record-preservation checks above then passed. Initial Docker checks also
auto-created/auto-removed empty test-only anonymous configuration mounts; the
runner now overrides all image volumes explicitly. No pre-existing Docker or
Railway volume was attached, reformatted, moved or deleted. Synthetic restart
fixtures and records remain in ignored `.cache/kafka-storage-validation/` bind
directories. The checks did not reset PostgreSQL or use the development broker.
Kafka remains 3.9.1 with the same KRaft listeners, cluster/node identity, volume
mount and delivery architecture. No commits or pushes were made.

## Delivery-runtime validation (2026-10-26)

The API Dockerfile, dependency lockfile, existing build scripts, database schema,
outbox implementation, Kafka delivery logic and delivery state machine were not
changed. Standalone entrypoints only gained idempotent shutdown handling and
supervisor-disconnect cleanup. The new supervisor is a process owner, not another
delivery implementation.

| Check                                                   | Actual result                                                                                  |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| API unit/HTTP tests on Windows                          | 143 passed; three Unix signal cases skipped on Windows                                         |
| Complete supervisor process suite in Linux/Node 24      | All 11 passed, including the three platform-specific cases                                     |
| Frontend and production gateway tests                   | 16 passed                                                                                      |
| Isolated PostgreSQL integration tests                   | 47 passed                                                                                      |
| Real-Kafka retry/crash/DLQ regression tests             | Eight passed                                                                                   |
| Chromium workflow                                       | One passed                                                                                     |
| Type checking, ESLint, API/web production builds        | Passed                                                                                         |
| Existing API Dockerfile built from repository root      | Passed; compiled supervisor and both entrypoints present                                       |
| Combined production image against test PostgreSQL/Kafka | Aggregate `/ready` passed; duplicate requests retained one notification/outbox event/attempt   |
| Production-image lifecycle                              | SIGTERM drained both children and exited 0; killing its worker stopped the service with exit 1 |

The Linux supervisor suite overlaps the Windows suite; these counts must not be
added as separate distinct tests. Its fixtures are real subprocesses with mock
health endpoints and no database/provider access. The production-image smoke
check used only guarded test services and supplied no Resend credentials; the
worker correctly persisted PROVIDER_NOT_CONFIGURED after outbox publication.
Success/retry/DLQ/UNKNOWN behavior remains covered by the existing mock-provider
and real-Kafka regressions. No actual email was sent.

Windows browser-test teardown required stopping the two test servers owned by
this run after the browser assertion passed. Its mock delivery pump initially
interfered with an overlapping image smoke check; the image check was repeated
successfully after those servers stopped. An initial synthetic request also
omitted the required idempotency hash; the database rejected it and its fixture
was cleaned up before correcting the check. These were validation setup issues,
not changes to application delivery behavior. Existing KafkaJS negative-timer
warnings and host/container clock pauses remain; no capacity/timing conclusions
are drawn from these functional checks.

No staging deployment, cloud configuration, database reset, commit or push was
performed. Development services/data were preserved. Dashboard variables,
networking, volumes, sender verification and the 45-second runtime drain setting
still require manual configuration and verification in Railway.

## Historical dashboard documentation review (2026-10-21)

This follow-up changes only this guide. Application code, Dockerfiles and the
existing unused JSON references remain unchanged. Railway's current official
documentation confirms dashboard selection through `RAILWAY_DOCKERFILE_PATH`;
the settings above do not require Config as Code or Infrastructure as Code.

Validation performed for this review:

| Check                                                                                                         | Actual result                                                                     |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| API image built with `-f infra/railway/Dockerfile.api` and repository-root context                            | Passed; includes Prisma generation and TypeScript compilation                     |
| Web image built with `-f infra/railway/Dockerfile.web` and repository-root context                            | Passed; includes TypeScript checks, Vite bundle and production server compilation |
| Kafka image built with `-f infra/railway/Dockerfile.kafka` and repository-root context                        | Passed                                                                            |
| Documented Dockerfile paths, compiled entrypoints, npm commands and required variables checked against source | Passed                                                                            |
| Guide formatting and repository whitespace checks                                                             | Passed                                                                            |

These are local builds and documentation checks, not a Railway deployment test.
No application containers were started for this review, no databases were
modified, and no cloud resources were configured. The earlier automated test
results below are retained as historical evidence; those suites were not rerun
for this documentation-only change. Actual dashboard configuration, private DNS,
volume attachment and edge routing still need verification during an authorized
staging deployment.

## Application preparation validation (2026-10-21; preceding this documentation review)

| Check                                                           | Actual result                                     |
| --------------------------------------------------------------- | ------------------------------------------------- |
| API unit/HTTP tests                                             | 128 passed                                        |
| React, API-client configuration and production web-server tests | 16 passed                                         |
| Isolated PostgreSQL integration tests                           | 47 passed                                         |
| Real-Kafka regression tests                                     | 8 passed                                          |
| Chromium workflow                                               | 1 passed                                          |
| Type checking, ESLint, API/web production builds                | Passed                                            |
| API, web and Kafka Docker image builds                          | Passed                                            |
| Production npm dependency audit                                 | Zero known advisories reported at validation time |

The 200 automated tests used mock providers. The Kafka suite ran in a temporary
Linux Node 24 container against isolated test resources; the other suites ran
locally. An additional six-container local image check applied all five existing
migrations to a fresh test database and initialized both topics using only the
pruned production API image. No new migration was added and no development data
was reset.

The image check exercised frontend/SPA routing, existing admin login,
Secure/HttpOnly/SameSite cookies, wrong-Origin and invalid-CSRF rejection, API
keys, statistics, HTTP 202 acceptance, outbox publication, worker consumption and
persisted attempt results. It intentionally supplied **no Resend credential**;
delivery therefore ended in the existing PROVIDER_NOT_CONFIGURED failure path
without any external email request. Successful/transient/uncertain provider
outcomes were verified by the mock regression suites.

Storage testing caught the base image's nested-volume behavior and prompted the
exact `/var/lib/kafka/data` mount. A `tini` init was added after Docker reported a
zombie process during the initial shutdown test. The corrected image stopped,
recreated against the named data volume, retained both topics and consumer state,
and processed work accepted while the broker/worker were stopped. Read-only
identity mismatch, missing-metadata and missing-Railway-volume checks all produced
the expected specific startup rejection.

The local environment emitted clock/timer warnings and experienced large process
pauses. A recovery polling check initially exceeded its deadline; a subsequent
check confirmed the persisted result and healthy dependencies. These functional
checks are not latency or capacity measurements. Synchronize host/container time
before interpreting timing or running load tests.

No Railway service, domain, volume, database or secret was created. Railway
private DNS, edge HTTPS and the actual provider sender must still be verified in
the eventual authorized staging environment. Windows CRLF checkout warnings are
handled separately from Git's normalized LF content; unrelated files are not
reformatted as part of this work.

The temporary local validation containers, named/anonymous test data volumes and
network were removed. Test Kafka was returned to its prior stopped state;
development PostgreSQL and Kafka remain running and healthy. Built image tags
and ignored diagnostic files remain local for review. No source files were
staged, committed or pushed.
