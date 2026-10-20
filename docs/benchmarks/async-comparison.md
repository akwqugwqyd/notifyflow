# Local synchronous versus Kafka delivery measurements

Measured on 2026-10-19 (UTC), using synthetic emails only. These are short local
experiments, not production capacity results or approved SLOs. Raw reports remain
under [results](results/); reports with a non-null `problem` are failed runs.

## Method

Both modes used the same authenticated creation endpoint, validation, idempotency,
PostgreSQL 17.11 schema, mock Resend transport and machine. The synchronous
baseline is a frozen benchmark-only copy of the pre-Kafka service/repository.
There is no production configuration that restores synchronous delivery.

- Node 24.20.0, k6 1.3.0, Windows 11, Intel i3-1115G4, four logical CPUs,
  approximately 11.7 GiB host RAM. PostgreSQL container: two CPUs/1 GiB limit.
- Rate executor: ten requests/second for ten seconds, 30 preallocated/max VUs,
  unique keys except the separate duplicate experiment. Comparison runs below
  accepted 100 or 101 requests because of boundary scheduling.
- Normal/rejection provider delay: 25 ms; slow provider delay: 2,000 ms.
  Rejection uses fake HTTP 503. No Resend network traffic or real credentials.
- Isolated benchmark PostgreSQL on 5544 and Kafka on 19592; fresh organization,
  key, topic and group for each run. Earlier benchmark rows remain in the same
  disposable database. Development database data is not used.
- Async: six partitions, two consumer instances, concurrency three each,
  ten database connections per worker pool plus the API/publisher pool.
  Sync: one pool of ten. The benchmark cohosts async components in one Node
  process; normal application entrypoints use separate processes.

HTTP throughput uses k6's request window, including graceful completion of
in-flight HTTP requests. Async processing throughput uses elapsed time from k6
launch through final queue drain and telemetry; sync uses the k6 window.
Compilation, migration and startup time are excluded. Queue delay is creation
to worker claim, not time to provider acceptance. Draining polls one scoped
database count every 500 ms and allows up to 120 seconds.

## Actual comparison

All six runs below passed k6 thresholds and persistence invariants: zero HTTP
errors, zero dropped arrivals, one attempt/provider call per notification, and
zero unfinished notifications after drain. A provider rejection is a persisted
delivery failure, not an HTTP acceptance error.

| Scenario / mode   | HTTP p50 / p95 / p99 (ms)   | HTTP requests/s | Terminal notifications/s | Queue p50 / p95 / p99 (ms)   | SENT / FAILED |
| ----------------- | --------------------------- | --------------: | -----------------------: | ---------------------------- | ------------- |
| Normal / sync     | 86.73 / 212.93 / 260.85     |            9.77 |                     9.77 | N/A                          | 101 / 0       |
| Normal / async    | 30.09 / 158.56 / 216.70     |           10.05 |                     9.19 | 389 / 630 / 761              | 101 / 0       |
| Slow / sync       | 2090.00 / 2230.37 / 2309.70 |            8.38 |                     8.38 | N/A                          | 101 / 0       |
| Slow / async      | 26.19 / 82.16 / 136.72      |            9.99 |                     1.99 | 14229.5 / 30056.6 / 36374.47 | 100 / 0       |
| Rejection / sync  | 70.80 / 152.11 / 229.21     |           10.02 |                    10.02 | N/A                          | 0 / 101       |
| Rejection / async | 29.12 / 66.76 / 118.78      |            9.99 |                     9.26 | 342.5 / 502.15 / 515.05      | 0 / 100       |

Sources:

- [Normal sync](results/2026-10-19T15-42-27-278Z-normal-d357337d.json),
  [normal async](results/2026-10-19T16-59-46-254Z-normal-903a8b7f.json).
- [Slow sync](results/2026-10-19T15-43-02-669Z-slow-a316f115.json),
  [slow async](results/2026-10-19T17-00-21-969Z-slow-ba8bf743.json).
- [Rejection sync](results/2026-10-19T15-43-30-159Z-failure-920326ff.json),
  [rejection async](results/2026-10-19T17-01-31-821Z-failure-550bdadd.json).

The slow async run required 50.25 seconds of processing/drain for 100 jobs.
Observed mock concurrency reached six. Its p95 queue delay was 30.06 seconds:
fast HTTP acceptance did not imply fast delivery. The synchronous run allowed
more simultaneous provider calls through concurrent HTTP handlers. A nominal
six concurrent calls taking two seconds implies **an estimated upper bound of
three calls/second before overhead**, not a measured system capacity. Actual
processing here was 1.99/second. These concurrency/topology differences prevent
claiming an equal-capacity comparison even though offered load and provider
behavior match.

## Duplicate and crash experiments

The [duplicate run](results/2026-10-19T11-58-08-100Z-duplicates-424538c3.json)
sent 101 concurrent-overlapping requests sharing one key, with 1,000 ms mock
delay. It persisted one notification, one attempt and one provider call; final
state SENT, queue delay 400 ms, HTTP p95 51.88 ms, zero HTTP errors/dropped arrivals.
Its throughput of unique notifications is intentionally tiny: 100 responses are
idempotent replays, not additional deliveries.

The [controlled crash](results/2026-10-19T10-07-41-487Z-crash-cd0a1b47.json)
returned HTTP 202, exited with injected code 86 after mock acceptance and before
outcome persistence, and left one PROCESSING notification/attempt. The harness
aged only its own claim past the cutoff, restarted, and observed HTTP 200/UNKNOWN
on replay, one attempt, and zero additional provider calls. This validates
uncertainty handling; it does not measure a real lease timeout. Separate Kafka
process tests also kill a worker while keeping API/publisher processes alive.

## Diagnostics and corrected measurements

- [Earlier slow run](results/2026-10-19T11-59-48-114Z-slow-abe3e1d1.json):
  k6 completed with zero HTTP errors, but a three-second monitoring fetch timed
  out during drain. Final recorded state was 94 SENT, five PENDING, two
  PROCESSING. This is a failed/incomplete run, not a throughput result. The
  runner now polls one lightweight count instead of repeatedly fetching provider
  telemetry and five aggregates; final telemetry has bounded retries. The
  passing slow rerun above used that correction with zero telemetry failures.
- [Earlier duplicate run](results/2026-10-19T09-58-25-886Z-duplicates-11770fe2.json)
  contains an **invalid negative queue delay (-419 ms)**. Timestamp sources were
  inconsistent: transaction-start time can precede row visibility, and Prisma's
  client-side creation clock can drift from the Docker database clock after
  sleep. Creation/outbox timestamps and worker claims now all explicitly use
  PostgreSQL `clock_timestamp()`. Keep the raw report as diagnostic evidence;
  it is not a valid queue-delay measurement. Wall clocks can still jump; time
  synchronization remains an operational requirement.
- Setup-only failures from an initial broker volume ownership error and startup
  deadlines remain in ignored local diagnostics. They contain no successful
  measured workload. The broker initialization and startup budget were fixed.
- A later validation process was paused for roughly 49 minutes and reported a
  test-worker startup timeout plus clock-sensitive failures. This prompted the
  shared database-clock correction above. Crash fixtures also age only their
  own claims using database time instead of the Windows clock. All 27 database
  integration tests passed after that correction. This interrupted test run
  supplies no benchmark capacity evidence.

## Bottlenecks, limitations and next investigations

The directly observed bottleneck was bounded provider processing under slow
responses: six busy partitions could not drain a ten/second arrival rate, so
queue delay grew. Kafka decouples acceptance from that limit; it does not remove
it. Per-partition serial processing also creates uneven queues. Empty-outbox
polling adds up to roughly 500 ms before publication, consistent with normal
queue-delay observations, but these measurements do not isolate every cause.
Database transactions, extra outbox writes and host scheduling contribute
overhead; no query profiler establishes their individual costs.

This is one short selected run per configuration, with additional exploratory
runs retained. Short p99 samples, shared host resources, observed scheduling/
process pauses, retained database growth, different pool counts, and cohosted
workers limit comparability. Runs were sequential, not simultaneous. There is
no statistical significance claim, sustained saturation test, maximum-capacity
claim, provider quota simulation or real-email delivery measurement.

Before tuning, repeat each configuration at least three times on a quiet host
with a fresh benchmark dataset, then use longer steady-state/soak runs. Measure
Kafka consumer lag, outbox age, acceptance-to-terminal time, database query/pool
waits and provider quotas. Increasing workers helps only up to active partitions
and downstream capacity; approve rate/backpressure policy before raising limits.
Use separate benchmark worker processes to study process isolation. Add durable
reconciliation tooling and an explicit retry policy before retry scheduling or
DLQs. UNKNOWN must remain protected from an automatic resend; exactly-once
external email delivery is not guaranteed.

See [commands and scenarios](README.md) and [ADR 004](../decisions/004-kafka-async-delivery.md).
