# Agent Note: Host screen takeover latency benchmark

Status: implemented

English | [中文](2026-12-16-screen-takeover-benchmark.zh.md)

## Problem

Host full-screen computer use spans three packages (`@moonweaveai/orsus-experimental-computer-use-host-screen`, `@moonweaveai/orsus-experimental-screen-session`, and `@moonweaveai/orsus-experimental-environment`). When the person moves the pointer past `thresholdPx` or presses a mouse button or key while an agent is mid-sequence, the harness must pause the screen session, acquire the shared host `InputLease`, cancel any active Tier-3 sequence gate between atomic steps, and invoke `releaseHeldInputs()` within 50 ms at p95 (`PF-1`) so held buttons or modifiers never fight the person.

## Decision

[screen-takeover.bench.ts](../../../../benchmarks/screen-takeover/screen-takeover.bench.ts) gates the end-to-end host takeover path in five fresh compiled plain-Node worker processes ([screen-takeover.worker.ts](../../../../benchmarks/screen-takeover/screen-takeover.worker.ts)) importing the built `lib/` entries of all three packages without a TypeScript loader.

### Workload and timing boundary

Each worker mounts `SessionRegistry`, `createScreenSessionPlugin`, and `HostScreenTakeoverCoordinator` over `FakeHostScreenDriver` with `thresholdPx: 40` and `resumeAfterMs: 2500`, runs 10 unmeasured warm-up cycles, then executes 200 measured takeover cycles on one live screen session. Every cycle opens a `Tier3SequenceGate` (`drag`), holds a shared host `InputLease` guard, marks `left` button and modifier `55` held, sends one synthetic-tagged monitor distractor (`0x4f525355535f4355`) and one 15 px sub-threshold pointer move (asserting neither pauses), then starts the timer right before emitting the genuine untagged trigger (rotating across a 25 px threshold-crossing move, a left button press, and an `Escape` key press). The timer stops once `ScreenSessionService` reaches `paused`, `isHostInputBlocked` is true, `Tier3SequenceGate` is cancelled and aborted, `releaseHeldInputs()` resolves with `['left']` and `[55]` cleared, and the shared host guard releases so the exclusive lease enters `granted`. Fake-clock stillness auto-resume (`2500 ms`) runs outside the timed window between cycles.

### Memory endpoint and budgets

Each worker reports whole-process peak RSS (`process.resourceUsage().maxRSS / 1024`) to `recordPeakMemory` and reports `p50 per takeover`, `p95 per takeover`, and `200 takeovers total` (with process `cpuMs`) to `recordTimings`. [budgets.ts](../../../../benchmarks/screen-takeover/budgets.ts) sets reference-machine expectations of `p50Ms: 2` (`ciTimeBudget` = `5 ms`), `p95Ms: 20` (`ciTimeBudget` = `50 ms`, enforcing `PF-1`), and an unscaled tail-to-head median growth ceiling of `5` across the first and last 40 cycles so `O(n)` growth in session logs or listener maps fails CI.

## Calibration evidence

On 2026-12-16, Apple M5 (`arm64`, Node `v26.12.0`) ran five fresh worker samples (200 measured takeovers per sample, 420 `computer/takeover` events logged per sample).

| Measurement | Median across 5 samples | Sample range | CI budget |
|---|---:|---:|---:|
| Per-takeover p50 (ms) | 0.151 | 0.117–0.189 | 5 |
| Per-takeover p95 (ms) | 0.451 | 0.375–0.457 | 50 |
| Per-takeover max (ms) | 5.123 | 4.177–6.510 | — |
| 200 takeovers wall / CPU (ms) | 43.208 / 57.621 | 39.472–51.424 / 40.454–73.121 | — |
| Tail / head median ratio | 0.705 | 0.650–1.096 | 5 |
| Whole-process peak RSS (MB) | 122.4 | — | — |

## Alternatives considered

- Timing inside a Vitest unit test with `tsx`: runs under a TypeScript loader and shares the test-runner heap, so measurements would not reflect compiled `lib/` execution or isolated peak RSS.
- Including real OS HID hooks (`CGEventTap` / `WH_MOUSE_LL` / `libinput`) in `test:bench`: headless CI runners lack live desktop sessions and accessibility grants, so OS-driver syscall latency stays in platform native helper verification rather than the cross-platform benchmark lane.
- Including the 2500 ms stillness timer inside wall-clock latency: waiting on a real timer measures sleep jitter instead of takeover responsiveness; stillness auto-resume semantics belong to fake-clock unit tests and the recorded session snapshot.

## Consequences

This benchmark enforces the 50 ms `PF-1` takeover ceiling across the JavaScript coordination stack (`HostScreenTakeoverCoordinator`, `ScreenSessionService`, and `InputLeaseController`) on every CI run. Native OS event-tap delivery latency and platform `releaseHeldInputs()` IPC round-trip latency are excluded from this headless gate and are verified separately on native host runners.
