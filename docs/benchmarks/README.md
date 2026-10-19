# Synchronous delivery benchmarks

This suite measures the existing authenticated `POST /api/v1/notifications`
endpoint. It keeps the modular monolith and synchronous delivery architecture.
No queue, worker, schema change, production mock switch, or real email is added.

## Safety boundaries

- A separate Compose project, `notifyflow-benchmark`, owns PostgreSQL on
  `127.0.0.1:5544`. The database is exactly `notifyflow_benchmark_test`, with
  synthetic credentials declared in `infra/compose.benchmark.yml`.
- It never loads `infra/.env`, `apps/api/.env`, or `.env.test`. The database URL
  is fixed in benchmark code; `DATABASE_URL` cannot redirect the benchmark.
  Before migrations, the runner checks the Docker project, bound port, database
  name, and database user. It uses a separate Prisma config that loads no env file.
- Development PostgreSQL on 5432 and integration-test PostgreSQL on 5433 are
  untouched. No reset, truncate, or development database migration is performed.
- Each run creates its own organization and API key using existing repository
  functions. Requests exercise real bearer-key authentication, validation,
  idempotency, transactions, and attempt tracking. The key is revoked at the end.
- The benchmark-only server listens on `127.0.0.1:3200`. k6 verifies a matching
  run marker before sending notifications. There is no arbitrary target URL.
- The existing Resend transport receives a **network-free fetch replacement**
  and dummy credentials. It parses fake HTTP responses and retains its actual
  10-second timeout. The replacement cannot contact Resend. Never add real keys.
- Child processes receive only essential OS variables and explicit benchmark
  settings. Raw logs, resource samples and diagnostic reports stay in ignored
  `.cache/benchmarks/`. Node fatal reports exclude environment variables and
  network interface diagnostics. Review diagnostics before sharing them.
- Runs are serialized by `.cache/benchmark.lock`. If a terminal was forcibly
  closed, inspect the recorded child processes/listener before removing a stale
  lock. Never stop a development process to free the benchmark port.

## Prerequisites and first run

Use Node 24, the existing npm dependencies, Docker Desktop with Linux containers,
and a native k6 executable. The runner requires the k6 1.x summary
format and rejects other major versions; the reports record the exact version. k6 1.3.0 is the reproducible
baseline. No Grafana account or cloud service is needed.

Run from the repository root in PowerShell:

```powershell
npm.cmd ci
docker version
k6 version
npm.cmd run bench:db:up
npm.cmd run bench
```

If Docker is missing, install and start
[Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)
and enable its required WSL 2 support. If k6 is missing, download the Windows
AMD64 ZIP and checksum file from the
[official k6 1.3.0 release](https://github.com/grafana/k6/releases/tag/v1.3.0),
verify the archive's SHA256 against the release checksums, and extract it.
Either add the executable directory to PATH or select the portable executable:

```powershell
$env:BENCH_K6_BINARY = 'C:\tools\k6-v1.3.0-windows-amd64\k6.exe'
```

No installer runs automatically. Missing k6/Docker causes an explicit failure;
missing k6 is detected before migrations. The crash experiment does not need k6.
The commands build a separate JavaScript target in `.cache/benchmark-build`
and run it with Node, without the development watch server. Existing API and
frontend processes can remain running on their own ports.

## Configuring load

```powershell
$env:BENCH_SCENARIO = 'normal'
$env:BENCH_EXECUTOR = 'rate'
$env:BENCH_RATE = '20'
$env:BENCH_VUS = '10'
$env:BENCH_MAX_VUS = '40'
$env:BENCH_DURATION = '1m'
npm.cmd run bench
```

| Variable               | Default                     | Meaning                                                         |
| ---------------------- | --------------------------- | --------------------------------------------------------------- |
| `BENCH_SCENARIO`       | `normal`                    | Provider/workload scenario below                                |
| `BENCH_EXECUTOR`       | `rate`                      | `rate` fixes arrival rate; `vus` fixes concurrent virtual users |
| `BENCH_RATE`           | `10`                        | Target notification requests/second in rate mode; maximum 500   |
| `BENCH_VUS`            | `10`                        | Preallocated VUs in rate mode; constant VUs in vus mode         |
| `BENCH_MAX_VUS`        | same as VUs                 | Maximum VUs in rate mode; limit 200                             |
| `BENCH_DURATION`       | `30s`                       | Whole seconds/minutes; maximum 10 minutes                       |
| `BENCH_DELAY_MS`       | `25`; `2000` for slow       | Asynchronous provider delay; maximum 60000 ms                   |
| `BENCH_FAIL_EVERY`     | `5`                         | Every Nth provider call fails in mixed mode                     |
| `BENCH_DUPLICATE_KEYS` | `1`                         | Shared key pool in duplicates mode                              |
| `BENCH_P95_MS`         | `5000`; `15000` for timeout | Exploratory latency threshold, not an approved product SLO      |
| `BENCH_K6_BINARY`      | `k6`                        | Native executable/path                                          |

With `rate`, iterations arrive independently of response time. If all available
VUs are busy, k6 records dropped iterations. With `vus`, each user waits for its
response before sending again; slow responses therefore reduce offered load.
Each iteration makes exactly one creation request, with no sleep or retry.
See Grafana's [arrival-rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/)
and [constant-VU](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-vus/)
documentation. Do not interpret a dropped arrival as an HTTP error: no request
was sent. The suite deliberately fails the rate-mode run when any arrival drops.

## Scenarios

Set `BENCH_SCENARIO`, then run `npm.cmd run bench`:

For the measured slow-provider configuration, also set `BENCH_VUS=30` and
`BENCH_MAX_VUS=30` at ten requests/second. For the measured timeout configuration,
use `BENCH_RATE=1`, 30 VUs and `BENCH_DURATION=12s`. The default ten-VU cap is
insufficient to sustain ten requests/second when each request waits two or ten
seconds; a dropped-arrival threshold failure in that configuration is expected.

| Scenario     | Behavior                                               | Expected outcome                                                      |
| ------------ | ------------------------------------------------------ | --------------------------------------------------------------------- |
| `normal`     | 25 ms fake provider response by default                | HTTP 201, `SENT`                                                      |
| `slow`       | 2000 ms fake response by default                       | HTTP request stays open; eventually `SENT`                            |
| `failure`    | Fake provider HTTP 503                                 | API HTTP 201 with persisted `FAILED` and `PROVIDER_HTTP_503`          |
| `mixed`      | Every Nth fake call returns 503                        | Mixture of `SENT` and `FAILED`                                        |
| `timeout`    | Fake response delayed 15000 ms                         | Real 10000 ms transport timeout; `FAILED`, `PROVIDER_OUTCOME_UNKNOWN` |
| `duplicates` | Concurrent identical payloads share a bounded key pool | One notification/attempt/provider call per used key; HTTP 200 replays |

All scenarios exercise concurrency when VUs exceed one. Unique requests receive
run-specific idempotency keys. Duplicate keys are shared across all VUs, with the
same payload, so the test covers both insert races and later replays. A replay
may return `PENDING`/`PROCESSING` while the winning request is still delivering.
It never waits for or starts a second delivery. Final database counts, rather
than replay responses, establish unique successful/failed notification totals.

To stress overlap on one duplicate key:

```powershell
$env:BENCH_SCENARIO = 'duplicates'
$env:BENCH_EXECUTOR = 'vus'
$env:BENCH_VUS = '20'
$env:BENCH_MAX_VUS = '20'
$env:BENCH_DELAY_MS = '1000'
$env:BENCH_DURATION = '30s'
npm.cmd run bench
```

PowerShell variables persist. Before switching experiments, remove overrides
you no longer want (for example `Remove-Item Env:BENCH_DELAY_MS -ErrorAction SilentlyContinue`).
Use a fresh terminal for a completely default run.

## Measurements and interpretation

Each invocation writes a sanitized JSON report under `docs/benchmarks/results/`.
It includes configuration, timestamps, source revision/dirty state, CPU/OS/RAM,
Node/k6 versions, DB resource limits, k6 metrics, final database counts, mock
provider counters, and per-second backend resource samples. No raw API key or
database URL is written into that report.

| Measurement                                 | Source/meaning                                                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Request throughput                          | `k6Summary.metrics.notification_requests.values.rate`                                                      |
| p50/p95/p99 HTTP latency                    | `notification_http_latency.values.med`, `p(95)`, `p(99)`; milliseconds, all creation responses             |
| HTTP error rate                             | `notification_http_error_rate.values.rate`; non-200/201 responses including transport failures             |
| Unique processing throughput                | `outcome.terminalNotificationsPerSecond`; final DB `(SENT + FAILED)` divided by k6's measured run duration |
| Successful throughput                       | `outcome.sentNotificationsPerSecond`; final DB `SENT` over the same window                                 |
| Successful/failed/pending/processing totals | `finalDatabase.counts`; organization-scoped authoritative counts                                           |
| Duplicate activity                          | `idempotent_replays`, unique DB row/attempt counts, mock call counts                                       |
| Offered load not achieved                   | `dropped_iterations` in rate mode                                                                          |
| Runtime behavior                            | RSS/heap, CPU microseconds per sample interval, event-loop utilization/delay, provider concurrency         |

The throughput window excludes compilation, migrations, and server startup,
but includes graceful completion of requests after the configured duration.
The mock's `accepted` count means synthetic acceptance only. In the real system,
`SENT` means provider acceptance, not confirmed inbox delivery.
Read latency together with errors and dropped arrivals: fast failures are not
evidence of greater successful-delivery capacity.

The harness checks that every created row has one attempt and one mock call,
there are no unfinished rows after a normal run, and duplicates never create
more rows than the configured key pool. HTTP/check/latency/drop thresholds and
these persistence checks produce a nonzero exit on failure. Failure/timeout
scenarios can pass: their expected persisted delivery failure is the behavior
being tested. A report with `problem` or failed invariants is not a passing run.

Warm up with a short run; repeat each measured configuration at least three
times. Compare medians and variability across runs. Increase one parameter at
a time. Keep the same machine, DB limits, dataset size and provider delay.
The disposable DB retains prior runs until its container stops; each run uses
a separate organization, but total table growth still affects comparisons.
For a fresh dataset, stop and recreate **only** the benchmark project:

```powershell
npm.cmd run bench:db:down
npm.cmd run bench:db:up
```

This intentionally discards benchmark data in tmpfs; reports remain on disk.
Do not use `db:down` or delete the development volume for benchmarks.

## Controlled crash investigation

```powershell
npm.cmd run bench:db:up
npm.cmd run bench:crash
```

This command uses one authenticated HTTP request and does not require k6.
Only the benchmark child process is intentionally terminated. The mock provider
first accepts the notification; the server writes a diagnostic marker, then
exits with code 86 before the service saves the outcome. The runner captures
the exit, counts database states, starts a fresh benchmark process, and replays
the same payload/key. Expected evidence:

1. The client loses its HTTP connection.
2. One notification and its delivery attempt remain `PROCESSING`.
3. After restart, the replay returns HTTP 200 with that same unfinished row.
4. The restarted provider receives zero calls; there is no automatic recovery.

This is a deliberate hard-exit experiment at a known boundary, **not evidence
that the existing backend spontaneously crashes**. It demonstrates the current
ambiguity when provider acceptance precedes a database commit. Never blindly
resend a stuck production notification: acceptance may already have happened.

For an unexpected failure during a load run:

1. Preserve the generated report and `.cache/benchmarks/<run-id>/` before cleanup.
   Compare `k6Exit`, backend logs, timestamps, final DB states, resource samples,
   and any `report.*.json` fatal diagnostics. Fatal reports do not exist for a
   deliberate `process.exit(86)`; `injected-crash.json` records that experiment.
2. Check the isolated container with
   `docker compose -f infra/compose.benchmark.yml ps` and
   `docker compose -f infra/compose.benchmark.yml logs --tail 100 postgres`.
   Use `docker stats --no-stream` for current container resource usage.
3. Distinguish process exit/OOM, database unavailability, HTTP errors, client
   timeout, dropped arrivals, and persisted delivery failures. They are different
   failure modes. Resource samples show correlations, not proven root causes.
4. Reproduce with fewer VUs and the same delay/failure settings; increase load
   gradually. Compare normal and slow-provider runs. Do not change schema or
   tune the pool until measurements identify the limiting resource.

If the runner is interrupted, it terminates only its own children and attempts
to write a partial report. Forced OS termination can prevent final reporting
and key revocation. Data is disposable; recreating the benchmark container
removes orphaned benchmark credentials without touching development.

## Limits and future decisions

The mock models delay, rejection and timeout, not Resend networking, quotas,
TLS, internet variation or inbox delivery. It runs inside the backend process;
it is not a provider-capacity measurement. Sampling and request logging add
overhead. The load generator and PostgreSQL share your machine. Short runs
cannot establish a stable p99 or maximum sustainable capacity. There is no
frontend rendering benchmark, production deployment, automatic retry, sustained
soak test, DB query profiler, or distributed load generator here.

Expected hypotheses to investigate, **not measured conclusions**: synchronous
HTTP latency should increase with provider delay; authentication and several
DB operations per creation may constrain throughput; the existing pool allows
10 connections. Provider waiting occurs outside the database transaction, so
slow delivery does not itself hold a connection for its entire duration.

Consider asynchronous delivery when repeated measurements show unacceptable
HTTP latency or missed arrival rates, or when durable recovery/retries become
requirements. A future design can retain the modular monolith, commit an outbox
record with the notification, return an accepted response, and process durable
jobs separately. It would need bounded concurrency, backoff, idempotency at the
provider boundary, recovery for unfinished jobs, and reconciliation of unknown
outcomes. Queueing alone does not guarantee exactly-once email delivery.
These are recommendations; this suite implements none of those changes.

See [measured findings](findings.md) for executed experiments and their limits.
