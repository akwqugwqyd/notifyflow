# Running asynchronous NotifyFlow locally

The API, publisher and workers are separate Node processes from the same modular
monolith and share PostgreSQL. The dashboard shows queued acceptance, retry times,
attempt history, terminal failures and UNKNOWN. Bounded safe retries and an
exhaustion dead-letter topic reuse the existing outbox. No service deployment,
Redis or workflow engine is introduced. See [reliability policy](delivery-reliability.md).

## Upgrade and startup

Stop all old API, publisher and worker processes before upgrading. Preserve existing `.env` files
and database volumes. From the repository root:

```powershell
npm.cmd ci
npm.cmd run db:up
npm.cmd run db:deploy
npm.cmd run kafka:up
```

Versioned migrations add outbox/claim fields and reliability metadata without
resetting data. The latest migration backfills attempt counts and conservatively
marks legacy in-flight attempts as potentially invoked. IDs, content, history,
organizations, templates and keys are retained. Legacy PENDING notifications
without events are not enqueued. Do not reset data or use `prisma db push`.
Version-one queued events remain supported; do not mix old and new worker code.

In four terminals, each from the repository root:

```powershell
# Terminal 1
npm.cmd run dev:api
# Terminal 2
npm.cmd run dev:publisher
# Terminal 3
npm.cmd run dev:worker
# Terminal 4
npm.cmd run dev:web
```

Frontend: <http://127.0.0.1:5173>. API: <http://127.0.0.1:3000>.
Configure administrator credentials as documented in README if not already set.
New POST requests return 202/PENDING. GET returns the latest persisted state.
Details poll every two seconds while pending/processing. Dashboard/history can
be refreshed explicitly. An API outage response is not permission to change an
idempotency key; repeat the same key and payload to discover the accepted row.

For compiled execution, run `npm.cmd run build`, then in separate terminals use
`npm.cmd start`, `npm.cmd run start:publisher`, and `npm.cmd run start:worker`.
There is no worker HTTP port. To scale locally, start another terminal running
the same worker command with the same group/topic configuration. Two workers
with concurrency three can use all six partitions; additional instances can be
idle. They must share the same database and consumer group.

## Configuration

Keep these server-side settings in the ignored `apps/api/.env`. Defaults work
with the checked-in local Compose setup; existing `.env` files need not be
replaced. Resend credentials are used only by workers, never by the API handler.

| Variable                       | Default                               | Purpose                                         |
| ------------------------------ | ------------------------------------- | ----------------------------------------------- |
| `DATABASE_URL`                 | Required, existing value              | Shared PostgreSQL database                      |
| `KAFKA_BROKERS`                | `127.0.0.1:9092`                      | Comma-separated bootstrap host:port addresses   |
| `KAFKA_TOPIC`                  | `notifyflow.notification-delivery.v1` | Delivery event topic                            |
| `KAFKA_GROUP_ID`               | `notifyflow-delivery-v1`              | Shared delivery consumer group                  |
| `WORKER_CONCURRENCY`           | `3`                                   | Concurrent partitions per worker, 1..12         |
| `WORKER_CLAIM_LEASE_MS`        | `60000`                               | Stale delivery cutoff, 30000..600000 ms         |
| `OUTBOX_LEASE_MS`              | `60000`                               | Recoverable publication lease, 30000..600000 ms |
| `OUTBOX_POLL_MS`               | `500`                                 | Empty-outbox polling interval, 100..10000 ms    |
| `DELIVERY_MAX_ATTEMPTS`        | `3`                                   | Total attempts captured by API, 1..10           |
| `DELIVERY_RETRY_BASE_MS`       | `5000`                                | Nominal first retry delay                       |
| `DELIVERY_RETRY_MAX_MS`        | `60000`                               | Backoff cap                                     |
| `DELIVERY_RETRY_JITTER_RATIO`  | `0.2`                                 | Delay jitter fraction, 0..0.5                   |
| `KAFKA_DEAD_LETTER_TOPIC`      | `${KAFKA_TOPIC}.dead-letter`          | Separate exhaustion topic                       |
| `RESEND_API_KEY`, `EMAIL_FROM` | Required for real delivery            | Existing worker provider configuration          |

The provider operation retains its ten-second timeout. Set the delivery lease
comfortably above provider, database and shutdown delays. Expiration is a
conservative detection threshold; only a missing invocation marker proves safe
recovery. A delayed live
worker can also become UNKNOWN; its old token cannot overwrite the recorded
uncertainty with a late result. There is no lease-renewal or automatic UNKNOWN resend path.

## Broker and topic

Compose uses the official `apache/kafka:3.9.1` JVM image, single-node KRaft,
without ZooKeeper. The broker runs as UID 1000; a one-shot initializer owns only
its named volume directory before startup. Persistent data is in `kafka_data`.
Internal clients use `kafka:29092`; host Node processes use `127.0.0.1:9092`.
The controller listener stays inside the container network on 9093.

`kafka:up` waits for health and runs `kafka:topics`. Custom topic settings in the
API `.env` are honored by topic setup for delivery and dead letters. Topics have six partitions, replication
factor one and seven-day retention. Automatic topic creation is disabled.
Notification UUID is the Kafka key: a notification's events share a partition,
while different notifications in one organization can run in parallel.
There is no promise of organization-wide order. Do not change partitions casually
when depending on key ordering; replay/DB idempotency remains necessary.

Replication one, plaintext loopback listeners and local volumes are development
choices, not a production availability/security configuration. Backups, TLS/SASL,
multi-broker replication and operational supervision remain future work. KafkaJS
2.2.4 is pinned and tested with this broker/Node 24. It can emit Node 24's benign
`TimeoutNegativeWarning` from its scheduling code; it does not indicate delivery
failure. No dependency source was patched or warnings globally suppressed.

## Shutdown

Use Ctrl+C in each Node/Vite terminal. The API closes HTTP/database connections.
The publisher finishes its current bounded operation before disconnecting.
Workers finish active provider/state writes and stop consuming before disconnecting.
An unclean exit or the 30-second shutdown deadline leaves recoverable publication
leases or delivery claims. Recovery reschedules only claims proven uninvoked;
possibly invoked claims become UNKNOWN.

```powershell
npm.cmd run kafka:down
npm.cmd run db:down
```

`db:down` removes the development Compose project containers, including Kafka,
but retains named PostgreSQL/Kafka volumes. Never append `-v` to restart normally.
Stopping just `kafka:down` does not stop PostgreSQL. Resume with `db:up`/`kafka:up`.

## Failure checks and recovery

- **Broker outage:** stop only Kafka with `kafka:down`, submit a synthetic request,
  and inspect its PENDING row/outbox. The API still accepts requests while
  PostgreSQL is healthy. Restart `kafka:up`; the publisher reconnects and publishes
  retained events. Do not run this experiment on a database containing real
  deliveries unless sending those queued notifications is intended.
- **Publisher crash:** an unacknowledged or unmarked event stays in the outbox.
  A replacement publisher reclaims it after lease expiration. Kafka publication
  may duplicate after acknowledgement but before the PUBLISHED database update.
- **Worker crash:** the Kafka offset remains uncommitted. Another worker can see
  the event, but cannot take a PROCESSING row. Every worker scans at startup and
  every five seconds, at most 25 rows per transaction. A null invocation marker
  allows a bounded retry with WORKER_BEFORE_PROVIDER; a non-null marker produces
  UNKNOWN without resend. Late owners are fenced from new invocation markers
  and completion writes; a paused post-marker call may still resume.
- **Unknown provider outcome:** inspect the attempt and reconcile with the
  provider before any human-authorized replacement send. Neither API replay nor
  duplicate Kafka events retry UNKNOWN, SENT or FAILED notifications.
- **Invalid event:** malformed or unrecognized events are not acknowledged and
  block that partition with a safe log message. Inspect/fix the source/event
  operationally. Exhaustion dead letters do not silently discard poison events.
- **Transient rejection:** explicit 429/503 failures record each failed attempt
  and schedule a due outbox event with exponential backoff. Exhaustion records
  FAILED and a durable dead-letter event, even while Kafka is unavailable.
- **Database outage after acceptance:** outbox/worker operations retry safely.
  If the provider accepted but the result could not be saved, stale detection
  records UNKNOWN. A lost HTTP response is handled by the original API key and
  idempotency key, not by a new request key.

Logs exclude headers, credentials and content. Useful inspection commands:

```powershell
docker compose --env-file infra/.env -f infra/compose.yml ps
docker compose --env-file infra/.env -f infra/compose.yml logs --tail 100 kafka
docker compose --env-file infra/.env -f infra/compose.yml exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:29092 --describe --group notifyflow-delivery-v1
```

Outbox rows retain publication attempts/error codes. Published events are not
automatically purged. Kafka retention exhaustion or loss of the only broker's
disk can require manual republishing of still-PENDING jobs with no attempts;
do not republish PROCESSING/UNKNOWN jobs as a substitute for reconciliation.

## Isolated tests and benchmarks

```powershell
npm.cmd test
npm.cmd run db:test:up
npm.cmd run test:integration
npm.cmd run kafka:test:up
npm.cmd run test:kafka
npm.cmd run test:e2e
```

PostgreSQL tests use the guarded TEST_DATABASE_URL on 5433. Real Kafka tests use
only `TEST_KAFKA_BROKERS=127.0.0.1:19092`, run-specific test topics/groups, and mock
providers. CI runs the real-broker tests too. Browser tests use a test-only
asynchronous outbox pump against PostgreSQL; Kafka transport is tested separately.
No automated test sends email. Cleanup deletes only suite-owned rows/topics.

Topic setup waits for usable partition leaders on both delivery and dead-letter
topics, including when the topics already exist. KafkaJS 2.2.4's built-in
`createTopics` leader wait retries `LEADER_NOT_AVAILABLE` but can fail on
`UNKNOWN_TOPIC_OR_PARTITION` while a newly created topic's metadata propagates.
NotifyFlow uses an explicit metadata check with a 30-second polling budget and
retries only those transient topic/leader errors; individual Kafka requests retain
their configured timeouts. Authorization and other unexpected errors fail
immediately. See the [pinned KafkaJS implementation](https://github.com/tulios/kafkajs/blob/v2.2.4/src/admin/index.js).

In GitHub Actions, `.env.test not found` is expected because CI supplies test
variables directly. A Prisma update notice also does not indicate a failed test.
Use the first failed assertion or error stack to diagnose a failing run.

```powershell
npm.cmd run bench:async:up
$env:BENCH_ARCHITECTURE = 'async' # or sync for the frozen benchmark baseline
npm.cmd run bench
npm.cmd run bench:crash
npm.cmd run bench:db:down
npm.cmd run kafka:test:down
npm.cmd run db:test:down
```

Benchmarks use another PostgreSQL/Kafka project on 5544/19592, synthetic data and
an injected mock. See [benchmark instructions](benchmarks/README.md) for k6 setup
and [comparison findings](benchmarks/async-comparison.md). Never use production
credentials or topic names for failure testing.

## Historical asynchronous-foundation validation (2026-10-19)

Type checking, ESLint and production builds passed for the API/dashboard.
Automated validation passed: 96 API tests, seven React tests, 27 PostgreSQL
integration tests, five real-Kafka tests, and one Chromium workflow (136 total).
The process tests exercise the real API and publisher entrypoints with a separate
mock-only worker, including a hard exit after acceptance and restart to UNKNOWN.
No automated email was sent through Resend.

The final normal/slow/rejection async benchmarks passed against isolated resources;
the [comparison](benchmarks/async-comparison.md) retains raw reports and explains
failed/interrupted diagnostics, clock corrections and measurement limits.
Development migrations were applied without resetting data. Benchmark containers
were removed after testing; development PostgreSQL/Kafka remain available.

Prettier passes with `--end-of-line auto`. The default `format:check` flags 54
untouched files checked out with Windows CRLF against the configured LF rule;
changed/new files use the configured style. This implementation does not rewrite
unrelated files to normalize that existing checkout condition. Git whitespace
checks pass. A scan of Git-eligible files found no matches for configured local
secret values, literal organization API keys or private keys; ignored environment
files and local diagnostics are excluded from Git.
