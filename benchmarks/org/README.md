# Organization benchmarks

English | [中文](README.zh.md)

## Summary

Measure the local cost of the resident organization without model calls or network services: duty admission latency over 1,000 trigger events, the cost of idle heartbeats (which must make zero model calls), agent-bus throughput under its default limits, and frame times of the Inbox page and organization page in Chromium. Every input is synthetic and deterministic; budgets are reviewed constants in this directory, and no case spends money.

## Table of Contents

- [Run](#run)
- [Measurements](#measurements)
- [Budgets](#budgets)
- [Known Findings](#known-findings)
- [Dev Note](#dev-note)

<a id="run"></a>

## Run

`pnpm run test:bench` builds libraries and workers and runs the benchmark inventory serially; this directory's `*.bench.ts` and `*.bench.client.ts` files join it automatically, and the `node 24 / benchmarks` CI job runs them through `pnpm run check:ci:bench`. With artifacts built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/org`. The Host workers are compiled into `benchmarks/.orsus-build/org/` by [tsdown.config.ts](../tsdown.config.ts) and run under plain Node against the built `lib/` entries. The view case needs Chromium installed through the benchmark workspace.

## Measurements

| Case | Workload | Verdict |
|---|---|---|
| [admission.bench.ts](admission.bench.ts) | 1,000 events through `ctx.duties.deliver` to 8 residents: unrouted kinds, repeated dedupe keys inside the cooldown, a resident inside quiet hours, deterministic triage refusals, and activations | Median over 5 fresh processes of the per-event 50th and 95th percentile; ratio of the last 100 to the first 100 deliveries |
| [heartbeat.bench.ts](heartbeat.bench.ts) | 24 residents with the production heartbeat source over 24 simulated hours (30 ± 5 minutes) and three empty agenda providers | Exact zero triage turns, thread opens, emitted events, and ledger records; median process CPU per 1,000 beats |
| [bus.bench.ts](bus.bench.ts) | Default limits. 2,000 sends over 100 four-resident threads; 100 sends from one resident to another against the 30-per-hour pair limit; 50 reply chains that deliver seven envelopes and escalate the eighth at the hop limit | Exact delivered, rejected, and escalated counts; median throughput, rejected-send 95th percentile, chain 95th percentile, and fan-out growth ratio |
| [budgets.bench.ts](budgets.bench.ts) | The budget data, statistics, failure reporting, and synthetic regressions | Rejects malformed data and series that must fail |

The admission, heartbeat, and bus cases run the production `duty` and `agent-bus` plugins over the in-memory storage domain and a fake clock. Resident threads, the resident registry, the triage service, and the human inbox are stubs that only count calls. The model is never reachable: the triage stub counts the requests that would open a model turn. Timing covers the awaited service call (admission and bus) or the whole simulated day including timers and the awaited agenda providers (heartbeat); fixture setup, thread opening, and fake-clock advances sit outside the timed interval. The in-memory storage domain stands in for SQLite, so storage latency is excluded. The heartbeat ledger is a counter because the Host's `HeartbeatLedger` writer is not part of the plugin.

The heartbeat case also runs a control phase in which one resident has an agenda item at every beat. That phase must reach triage, so a zero count in the idle phase cannot come from an unwired counter.

## Budgets

[budgets.ts](budgets.ts) holds the Host reference-machine expectations and derives CI budgets at load: durations are the expectation times the shared 2× CI time scale and 1.25× variance headroom, rounded up; the throughput floor is the expectation divided by the same factors, rounded down; growth ratios are used as written. A malformed table (non-positive, non-finite, inverted percentiles, ratio below 1) throws `OrgBenchmarkError` when the module loads. Environment variables do not override Host budgets.

| Quantity | Reference expectation | CI budget |
|---|---|---|
| Admission latency, median | 0.2 ms | 1 ms |
| Admission latency, 95th percentile | 45 ms | 113 ms |
| Admission tail/head latency ratio | 2.6 observed | 5 |
| Idle heartbeat CPU per 1,000 beats | 44 ms | 110 ms |
| Idle heartbeat model calls | 0 | 0 |
| Bus fan-out throughput | 1,800 sends/s | 720 sends/s |
| Bus rejected-send 95th percentile | 1.5 ms | 4 ms |
| Bus eight-send chain 95th percentile | 12 ms | 30 ms |
| Bus fan-out tail/head latency ratio | 6 to 10 observed | 14 |

The Host expectations come from 5-sample runs on an arm64 laptop with concurrent builds running, so spreads are wide. The bus throughput floor (720 sends/s) is the 1,800 sends/s expectation divided by 2.5. Three further runs of the Host cases at load averages of 6 to 12 gave bus throughput of 4,500, 4,600 and 1,370 sends/s (the last while concurrent builds saturated the machine), admission 95th percentile of 15, 14 and 42 ms, and heartbeat CPU of 17, 23 and 42 ms per 1,000 beats. All passed. The earlier floor failure was reported under heavier load and did not reproduce in these runs. A floor of 0.16 times the lightly loaded throughput, and about half the loaded one, fails an order-of-magnitude slowdown of sends but does not detect a 2 times slowdown. The floor stays an absolute value because the work is CPU-bound and a ratio to a reference workload would carry the same variance.

Negative controls are synthetic: the budget checks run on slow series that must fail, and the heartbeat control phase proves the model-call counter is live. No production code was regressed to test the budgets.

## Known Findings

- Quiet hours: `checkQuietHours` in `duty` evaluates one formatted time per minute of the window for every event that targets a resident with quiet hours. In the admission workload the 100 deferred events (10%) take 14 to 68 ms at the median (lighter to heavily loaded machine) and set the overall 95th percentile; the other outcomes take 0.1 to 2 ms at the 95th percentile. Precomputing the next window boundary per resident would remove the cost; the 95th percentile budget would then need to be tightened.
- Bus sends: `commitEnvelope` scans every stored envelope for each recipient to enforce the pair limit, so send latency grows with history. Over 2,000 sends the median of the last 200 is 6 to 10 times the first 200's. The growth budget bounds the slope; an index by sender and recipient would flatten it.

<a id="dev-note"></a>

## Dev Note

Host-face statistics live in [stats.ts](stats.ts).
