# Agent Note: Tier-0 embedded memory recall and reply-path retain benchmark

Status: implemented

English | [中文](2026-12-16-memory-recall-turn-benchmark.zh.md)

## Problem

Orsus runs its embedded memory engine (`@moonweaveai/orsus-experimental-memory-embedded` and `@moonweaveai/orsus-experimental-memory-pipeline`) locally inside `node:sqlite` with zero external services. Turn-start recall must remain responsive as a local store grows to 50,000 active facts (`<= 300 ms` at p95, `PF-2`), and reply-path retain must stay asynchronous so background extraction or flushing never blocks assistant turn completion (`0 ms` flush wait added). In addition, pre-creating the hidden full-screen control bar and display overlay windows at desktop startup must stay within `+100 ms` (`PF-4`).

## Decision

[memory-recall-turn.bench.ts](../../../../benchmarks/memory-recall-turn/memory-recall-turn.bench.ts) gates Tier-0 embedded recall and asynchronous reply-path retain in three fresh compiled plain-Node worker processes ([memory-recall-turn.worker.ts](../../../../benchmarks/memory-recall-turn/memory-recall-turn.worker.ts)) importing the built `lib/` entries of `@moonweaveai/orsus-experimental-memory-embedded`, `@moonweaveai/orsus-experimental-memory-pipeline`, `@moonweaveai/orsus-experimental-memory-math`, and `@moonweaveai/orsus-session` without a TypeScript loader.

### Workload and timing boundary

Each worker creates a private temporary directory, opens a WAL SQLite database via `openEmbeddedDatabase`, seeds 50,000 deterministic active facts into `fact_versions` and `memory_fts` inside one `BEGIN IMMEDIATE` transaction from reviewed source constants (including 30 distributed target needles), closes the seeding handle, and reopens the database through `createEmbeddedMemoryStorage`. After 5 unmeasured warm-up queries, the worker runs 30 measured `MemoryPipeline.search` calls (`retrieval_mode: 'bm25_only'`, `evidenceMode: 'fact'`, `disable_reranker: true`, offline Tier-0 model port) and verifies 30/30 needle hits. It then compares 40 reply turns (`turn/start`, `user/message`, `turn/end`) with `SessionFlushLifecycleController` disabled versus enabled against a 25 ms simulated asynchronous `executeFlush`, verifying `syncFlushBlocks === 0` and measuring the clamped p95 reply-turn delta.

### Memory endpoint and budgets

Each worker reports whole-process peak RSS (`process.resourceUsage().maxRSS / 1024`) to `recordPeakMemory` and reports `Tier-0 recall p50 (50k facts)`, `Tier-0 recall p95 (50k facts)`, `30 recalls total` (with process `cpuMs`), and `reply p95 delta (retain on vs off)` to `recordTimings`. [budgets.ts](../../../../benchmarks/memory-recall-turn/budgets.ts) sets reference-machine expectations of `recallP50Ms: 40` (`ciTimeBudget` = `100 ms`), `recallP95Ms: 120` (`ciTimeBudget` = `300 ms`, enforcing `PF-2`), and `retainReplyDeltaP95Ms: 2` (`ciTimeBudget` = `5 ms`, strictly below the 25 ms simulated background flush). Shared percentile helpers live in [latency.ts](../../../../benchmarks/support/latency.ts).

### Desktop pre-created window startup measurement (`PF-4`)

Pre-creating the Electron bar and per-display overlay windows requires a live Electron main process with native window server access, which headless plain-Node CI benchmark runners cannot host. Following the Chapter 06 rule for non-CI main-process startup paths, `PF-4` is instrumented in `apps/desktop/src/main.ts` and `apps/desktop/src/screen-shell.ts` behind `ORSUS_DESKTOP_TIMINGS=1` (`process.hrtime.bigint()`) and verified during desktop acceptance. Across three paired sequential launches on Apple Silicon (`darwin arm64`, Node `v26.12.0`), `desktop.main-window-create` measured 63.480 ms median (`ORSUS_DESKTOP_MINIMAL=1`) versus 59.318 ms median (`ORSUS_DESKTOP_MINIMAL=0`), `screen.shell-start` measured 0.199 ms median, and `desktop.screen-shell-init` measured 29.840 ms median (worst 32.266 ms), well within the `+100 ms` budget.

## Calibration evidence

On 2026-12-16, Apple M5 (`arm64`, Node `v26.12.0`) ran three fresh worker samples (50,000 seeded active facts, 30 measured Tier-0 recall queries with 30/30 needle hits, and 40 paired reply turns per sample).

| Measurement | Median across 3 samples | Sample range | CI budget |
|---|---:|---:|---:|
| Tier-0 recall p50 over 50k facts (ms) | 79.945 | 43.467–84.409 | 100 |
| Tier-0 recall p95 over 50k facts (ms) | 122.477 | 106.496–125.353 | 300 |
| Tier-0 recall max over 50k facts (ms) | 137.004 | 128.146–274.084 | — |
| 30 recalls wall / CPU (ms) | 2653.645 / 2220.249 | 1701.538–2765.930 / 1589.642–2231.823 | — |
| Reply p95 with retain off / on (ms) | 0.468 / 0.386 | 0.193–0.594 / 0.313–0.611 | — |
| Reply p95 delta (ms) | 0.017 | 0.000–0.193 | 5 |
| Whole-process peak RSS (MB) | 95.9 | — | — |

## Alternatives considered

- Benchmarking against recorded LLM sessions or live embedding workers: adds network and GPU variance that cannot run reliably inside keyless CI runners; Tier-1 local embedding and rerank latency remains covered by package diagnostics.
- Running a real Electron binary inside `vitest.bench.config.ts`: fails on headless Linux CI runners without a display server and mixes Electron launch jitter into Node benchmark budgets; opt-in `ORSUS_DESKTOP_TIMINGS=1` marks isolate main-process window creation cleanly during desktop acceptance.

## Consequences

Every CI benchmark run enforces the 300 ms Tier-0 50k-fact recall budget and the non-blocking reply-path retain guarantee against compiled `lib/` artifacts, while desktop acceptance tracks `desktop.screen-shell-init` against the `+100 ms` pre-created window budget.
