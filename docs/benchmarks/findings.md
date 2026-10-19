# Measured synchronous-delivery findings

These are actual local measurements from 2026-10-18 UTC (2026-10-18/19 in
Asia/Kolkata). Ten k6 load runs and one controlled crash experiment executed.
No real email was sent. The development database and application architecture
were not changed. The linked JSON files contain the underlying measurements.

## Environment and method

- Windows `10.0.26100`, Intel i3-1115G4, four logical CPUs, approximately 11.73 GiB
  host RAM. Node `24.20.0`, native Windows k6 `1.3.0`.
- PostgreSQL `17.11` in the separate benchmark Docker project, limited to two CPUs
  and 1 GiB RAM. The target API uses its existing maximum pool of ten connections.
  Reports record the actual database image ID and version. `postgres:17` is a
  moving tag; compare those identities and retain the same image for repeat runs.
- The benchmark target runs compiled JavaScript with the unchanged application
  services/repositories, authentic bearer-key requests, and a network-free mock
  fetch injected into the real Resend transport.
- Source revision: `8cc864d34630353014793ce6603c02c4e95cd272`, with uncommitted
  benchmark changes (`dirtyWorkingTree: true`). No commit or push was performed.
- Runs were sequential. Each received a new organization in the same disposable
  benchmark database; earlier runs' rows remained until benchmark teardown.
  Other activity on the shared host was not isolated or controlled.
- Normal/failure/mixed runs used 25 ms provider delay. The initial slow run used
  2000 ms, duplicates used 1000 ms, and timeout mode simulated 15000 ms against
  the real transport's 10000 ms timeout.
- Most runs scheduled ten requests/second for 15 seconds with 30 allocated/max
  VUs. Timeout mode scheduled one/second for 12 seconds. The final two slow runs
  used five VUs for ten seconds, first in fixed-VU mode, then at ten arrivals/sec.
  Scheduling boundaries can produce one extra iteration; the recorded totals
  below are not rounded to an expected request count.

## Throughput and persisted outcomes

`Terminal/s` counts unique database notifications in `SENT` or `FAILED`, divided
by k6's measured duration including completion after the scheduling window.
It excludes compilation, migrations and server startup. Consequently a short
slow/timeout run's full-window average is below its arrival rate even with zero
dropped iterations. This is not a measurement of maximum sustainable capacity.

| Run                                                                             | Requests | HTTP req/s | SENT | FAILED | Terminal/s | Dropped |
| ------------------------------------------------------------------------------- | -------: | ---------: | ---: | -----: | ---------: | ------: |
| [Normal 1](results/2026-10-18T16-44-52-243Z-normal-cfda4480.json)               |      150 |      9.992 |  150 |      0 |      9.992 |       0 |
| [Normal 2](results/2026-10-18T19-21-09-386Z-normal-98b5bd66.json)               |      151 |     10.026 |  151 |      0 |     10.026 |       0 |
| [Normal 3](results/2026-10-18T19-21-35-667Z-normal-2eb56c5d.json)               |      150 |      9.993 |  150 |      0 |      9.993 |       0 |
| [Slow, 30 VUs, rate mode](results/2026-10-18T16-45-46-526Z-slow-f638299d.json)  |      151 |      8.859 |  151 |      0 |      8.859 |       0 |
| [Provider rejection](results/2026-10-18T16-46-18-568Z-failure-379cc456.json)    |      151 |     10.015 |    0 |    151 |     10.015 |       0 |
| [Mixed rejection](results/2026-10-18T19-19-03-626Z-mixed-5f154f2e.json)         |      150 |      9.991 |  120 |     30 |      9.991 |       0 |
| [Duplicate requests](results/2026-10-18T19-19-33-000Z-duplicates-926fd953.json) |      151 |     10.053 |    1 |      0 |      0.067 |       0 |
| [Provider timeout](results/2026-10-18T19-19-59-437Z-timeout-e1352483.json)      |       13 |      0.589 |    0 |     13 |      0.589 |       0 |
| [Slow, 5 fixed VUs](results/2026-10-18T19-22-01-081Z-slow-86d2b7ad.json)        |       25 |      2.384 |   25 |      0 |      2.384 |       0 |
| [Slow, 5 VUs, rate mode](results/2026-10-18T19-22-22-864Z-slow-ea135c03.json)   |       25 |      2.281 |   25 |      0 |      2.281 |      75 |

All ten runs had zero HTTP error rate. Provider rejection/timeout were recorded
as delivery failures while the API returned HTTP 201. All load-run persistence
invariants passed: one attempt and mock call per unique notification, no extra
attempts, and no unfinished notifications. The final five-user rate run
**intentionally failed** its `dropped_iterations == 0` threshold (k6 exit 99,
npm exit 1). Its backend remained alive; it was not a passing throughput test.

## HTTP latency

All values below are measured milliseconds across notification-creation HTTP
responses, including duplicate replays. They are not provider-only timings.

| Run                     |      p50 |      p95 |      p99 |
| ----------------------- | -------: | -------: | -------: |
| Normal 1                |    63.13 |    89.14 |   306.13 |
| Normal 2                |    61.77 |    79.11 |   121.44 |
| Normal 3                |    60.47 |    75.74 |    92.03 |
| Slow, 30 VUs, rate mode |  2033.16 |  2049.84 |  2076.46 |
| Provider rejection      |    64.91 |   100.38 |   195.79 |
| Mixed rejection         |    61.54 |    77.70 |   129.82 |
| Duplicate requests      |    12.92 |    61.66 |   211.08 |
| Provider timeout        | 10037.25 | 10083.70 | 10107.42 |
| Slow, 5 fixed VUs       |  2068.75 |  2181.99 |  2182.23 |
| Slow, 5 VUs, rate mode  |  2035.07 |  2053.62 |  2119.16 |

Normal-run p95 ranged from 75.74 to 89.14 ms at the tested offered rate. The
three runs' p99 variation illustrates why these short samples cannot establish
a production tail-latency guarantee. No estimate is substituted for a missing
measurement, and percentiles are not averaged together.

## Observed constraints and failure behavior

1. **Provider wait remains on the HTTP request path.** The two-second mock
   response produced approximately two-second HTTP latency. The timeout run
   remained open for approximately ten seconds before persisting failure.
   This demonstrates latency coupling, not event-loop blocking.
2. **Limited in-flight users can prevent the generator reaching its target.**
   Five users with two-second responses completed only 25 requests during the
   ten-second experiments. In arrival-rate mode, another 75 arrivals could not
   start. This is the configured VU ceiling; it does not establish the backend's
   maximum capacity or a PostgreSQL connection-pool bottleneck.
3. **HTTP success and successful delivery differ.** All rejected deliveries
   returned successful creation responses. Delivery outcome counts are necessary
   alongside HTTP error-rate charts.
4. **Duplicate throughput is not unique processing throughput.** The duplicate
   run produced 150 replays plus one creation, with exactly one stored attempt
   and mock call. Most responses reused an existing row; their low latency must
   not be presented as new-email creation performance.
5. **No spontaneous backend crash was observed in these load runs.** Database
   saturation, lock contention, steady-state CPU limits and memory leaks were
   not established by these experiments. Resource samples are included for
   investigation; no database/query profiler or long-duration soak was run.

## Controlled crash evidence

The [crash report](results/2026-10-18T19-20-32-132Z-crash-5bb7ec1b.json)
records a deliberately injected process exit, code 86, immediately after mock
provider acceptance and before saving the delivery result. The HTTP connection
closed without a complete response. One notification and one attempt remained
`PROCESSING`. After restart, replaying the same key returned HTTP 200 with that
same `PROCESSING` notification and made zero calls to the restarted provider.

This confirms the current recovery limitation: idempotency prevents another
send, but does not recover unfinished work after a crash. It is not evidence
of a spontaneous production crash. See the [controlled investigation procedure](README.md#controlled-crash-investigation).

## Next measurements and architecture implications

The mock excludes internet latency, TLS, provider quotas and inbox behavior.
Only the normal baseline was repeated three times; other scenarios have one
run each. Data growth, other host activity, logging/sampling overhead and short
sample windows limit comparability. These results are local observations,
not a production SLO, capacity forecast, or assertion that the database is fast
enough for any particular business workload.

Before capacity claims, use longer warmups/runs, repeat every scenario, hold
dataset/image versions constant, increase arrival rates gradually with adequate
VU headroom, and correlate CPU/RSS/loop samples with database query/connection
measurements. Distinguish dropped load from failed completed requests.

Asynchronous delivery is worth considering when provider-dependent request
latency or durable recovery becomes unacceptable. A future outbox plus durable
job processor could separate acceptance from delivery while retaining the
modular monolith. It would need bounded concurrency, backoff, provider-level
idempotency, and reconciliation of ambiguous outcomes. It would not make email
delivery exactly-once automatically. None of those architecture changes were
implemented as part of this suite.

## Implementation verification

Type checking, ESLint, production builds, and all 102 database-free tests passed
(96 API tests, including 13 new benchmark guard/mock tests, and six React tests).
All new/modified files passed Prettier, and the full repository passed a read-only
check with `--end-of-line auto`. The default full-repository formatting check
flags pre-existing CRLF Windows checkout files against the configured LF policy;
those unrelated files were left untouched. Git whitespace checks passed.

Saved report counters and crash/threshold exit evidence were independently
cross-checked. A scan of Git-eligible files found no known local credential
values. The disposable benchmark container was removed after execution;
development containers and servers were not stopped. Raw diagnostics and the
checksum-verified portable k6 executable remain in ignored `.cache/`.
