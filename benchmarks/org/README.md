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

`pnpm run test:bench` builds libraries and workers and runs the benchmark inventory serially; this directory's `*.bench.ts` and `*.bench.client.ts` files join it automatically, and the `node 24 / benchmarks` CI job runs them through `pnpm run check:ci:bench`. With artifacts built, select this directory through `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/org`. The Host workers are compiled into `benchmarks/.dsh-build/org/` by [tsdown.config.ts](../tsdown.config.ts) and run under plain Node against the built `lib/` entries. The view case needs Chromium installed through the benchmark workspace.

## Measurements

| Case | Workload | Verdict |
|---|---|---|
| [admission.bench.ts](admission.bench.ts) | 1,000 events through `ctx.duties.deliver` to 8 residents: unrouted kinds, repeated dedupe keys inside the cooldown, a resident inside quiet hours, deterministic triage refusals, and activations | Median over 5 fresh processes of the per-event 50th and 95th percentile; ratio of the last 100 to the first 100 deliveries |
| [heartbeat.bench.ts](heartbeat.bench.ts) | 24 residents with the production heartbeat source over 24 simulated hours (30 ± 5 minutes) and three empty agenda providers | Exact zero triage turns, thread opens, emitted events, and ledger records; median process CPU per 1,000 beats |
| [bus.bench.ts](bus.bench.ts) | Default limits. 2,000 sends over 100 four-resident threads; 100 sends from one resident to another against the 30-per-hour pair limit; 50 reply chains that deliver seven envelopes and escalate the eighth at the hop limit | Exact delivered, rejected, and escalated counts; median throughput, rejected-send 95th percentile, chain 95th percentile, and fan-out growth ratio |
| [views.bench.client.ts](views.bench.client.ts) | Inbox with 500 items (400 in the visible section): 300 `j` and `k` key presses, then select all and approve the 267 items that accept approval, which the page sends after its undo window; organization page role list over 120 circles of 12 roles: 60 circles opened in the team drawer with trusted clicks | Each input is checked against its UI endpoint before timings count: the detail title after the `j` and `k` sweeps, the clicked team name and the drawer heading of every opened circle, the exact approved ids and the remaining rows after the batch. Median over 3 fresh browsers of frame-interval 95th percentile and maximum, main-thread task time per input step, and batch-decision commit |
| [budgets.bench.ts](budgets.bench.ts) | The budget data, statistics, failure reporting, and synthetic regressions | Rejects malformed data and series that must fail |

The admission, heartbeat, and bus cases run the production `duty` and `agent-bus` plugins over the in-memory storage domain and a fake clock. Resident threads, the resident registry, the triage service, and the human inbox are stubs that only count calls. The model is never reachable: the triage stub counts the requests that would open a model turn. Timing covers the awaited service call (admission and bus) or the whole simulated day including timers and the awaited agenda providers (heartbeat); fixture setup, thread opening, and fake-clock advances sit outside the timed interval. The in-memory storage domain stands in for SQLite, so storage latency is excluded. The heartbeat ledger is a counter because the Host's `HeartbeatLedger` writer is not part of the plugin.

The heartbeat case also runs a control phase in which one resident has an agenda item at every beat. That phase must reach triage, so a zero count in the idle phase cannot come from an unwired counter.

The view case bundles the shipped `Inbox`, `OrgPage`, and `OrgDrawer` components with in-memory ports through Vite and drives them with trusted input, as the [space views benchmark](../space-views/README.md) does. Completion is detected with a read-only probe; frame sampling stops only after the endpoint checks have the final state. Two animation frames show a rendering opportunity, not hardware presentation. Space database views (list, board, Gantt) are measured there. The harness places the team drawer beside the page where the application shell shows its side peek; the force graph tab and the shell are not measured. The harness bypasses the Host controllers, so Remote transport and persistence are excluded.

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

### Browser budgets

The browser metrics have baselines in [view-budgets.client.ts](view-budgets.client.ts), not CI budgets. Each baseline is the median of five whole-benchmark runs (each already a median over 3 fresh Chromium instances) on one arm64 laptop; the machine was not idle, with load averages from 3 to 13 during the runs. Candidate budgets are the baseline times a browser-specific scale of 3 and 1.5 headroom (4.5 in all). The browser scale is separate from the Host 2× scale because frame intervals follow the display and compositor, not the Node CPU ratio. The case fails on a budget only when `ORG_VIEWS_ENFORCE_BUDGETS=1`; otherwise it prints the metrics over their candidate budget and records the medians in the report without a budget line.

| Metric | Baseline (median of 5 runs) | Run medians | Candidate budget |
|---|---|---|---|
| Inbox frame interval, 95th percentile | 18.6 ms | 18.6 each | 84 ms |
| Inbox frame interval, maximum | 18.8 ms | 18.7 to 64.9 | 85 ms |
| Inbox task time per key press | 13.7 ms | 12.1 to 30.6 | 62 ms |
| Inbox batch decision commit | 48.1 ms | 31.2 to 68.8 | 217 ms |
| Chart frame interval, 95th percentile | 18.3 ms | 17.9 to 18.6 | 83 ms |
| Chart frame interval, maximum | 18.7 ms | 18.6 to 18.8 | 85 ms |
| Chart task time per circle selection | 7.8 ms | 6.4 to 12.8 | 36 ms |

The Inbox task time shows that one key press re-renders all 400 visible rows because the Inbox does not window its list. The larger run medians came from the two runs under a load average of about 12.

The chart rows were measured on a circle list with a detail pane, which has less on screen than the measured role list (1,440 rows) and team drawer; they are not a baseline for this workload until a runner is recalibrated.

To calibrate a runner, run `pnpm exec vitest run --config vitest.bench.config.ts benchmarks/org/views.bench.client.ts` at least five times on it, take the median of each metric's run medians from the printed JSON, put them in `VIEW_BASELINES_MS`, check that no run median exceeds its candidate budget, and then set `ORG_VIEWS_ENFORCE_BUDGETS=1` in that job. The first CI runs of the `node 24 / benchmarks` job have not been used for this yet, so the values above describe this laptop only and CI needs recalibration. Negative controls are synthetic: the budget checks run on slow series that must fail, and the heartbeat control phase proves the model-call counter is live. No production code was regressed to test the budgets.

## Known Findings

- Quiet hours: `checkQuietHours` in `duty` evaluates one formatted time per minute of the window for every event that targets a resident with quiet hours. In the admission workload the 100 deferred events (10%) take 14 to 68 ms at the median (lighter to heavily loaded machine) and set the overall 95th percentile; the other outcomes take 0.1 to 2 ms at the 95th percentile. Precomputing the next window boundary per resident would remove the cost; the 95th percentile budget would then need to be tightened.
- Bus sends: `commitEnvelope` scans every stored envelope for each recipient to enforce the pair limit, so send latency grows with history. Over 2,000 sends the median of the last 200 is 6 to 10 times the first 200's. The growth budget bounds the slope; an index by sender and recipient would flatten it.

<a id="dev-note"></a>

## Dev Note

The Client-face statistics in [view-support.client.ts](view-support.client.ts) repeat the Host-face ones in [stats.ts](stats.ts) because each face compiles its own program, and their even-count median differs (mean of the two middle values versus the upper middle value). The browser measurement helpers repeat those of the space views benchmark; they move to `benchmarks/support/` when both directories are edited together.
