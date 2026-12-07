---
description: "Evaluator-guided program evolution with an environment-persisted MAP-Elites population store, deterministic perf stat and cgroup RSS measurement, diversity selection, and evidence lineage claims."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-evolve

English | [中文](README.zh.md)

## Summary

Runs evaluator-guided program search inside the Session's environment (`ctx.evolve`). A seed artifact evolves across bounded generations using model-proposed diffs, a MAP-Elites and multi-island population store persisted inside the environment, deterministic correctness checks (property tests and brute-force differential oracles), and deterministic performance measurement (`perf stat` instruction counts and cgroup `memory.peak` or `/usr/bin/time` peak RSS across repeated runs — never wall-clock time alone). Every candidate evaluation, lineage link, and final improvement verdict is recorded as an evidence claim in `ctx.evidence` and optionally verified via `ctx.verifiers`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when an algorithm or kernel needs automated iterative optimization backed by reproducible evidence rather than ad-hoc timing benchmarks. Mount `@moonweaveai/cantilune-experimental-evidence` (and its storage domain) before loading this plugin; mount `@moonweaveai/cantilune-experimental-verify` as well to register the `evolve-stability` verifier. All commands and file writes execute through `ctx.subprocess` and `ctx.fs`, so the bound environment owns execution with no host-only fallback.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-evolve'
  config:
    maxGenerations: 10
    maxEvaluations: 50
    maxCostUsd: 5
    populationPath: '.evolve/population.json'
    proposerProvider: coder-provider
    proposerModel: coder-model
    measure:
      repetitions: 3
      instructionToleranceRatio: 0.02
      rssToleranceRatio: 0.05
```

| Field | Default | Meaning |
|---|---|---|
| `maxGenerations` | `10` | Hard cap on evolution generations per run. |
| `maxEvaluations` | `50` | Hard cap on total candidate evaluations (including the seed) per run. |
| `maxCostUsd` | `5` | Hard cap on cumulative proposer spend in US dollars per run. |
| `populationPath` | `.evolve/population.json` | Relative POSIX path inside the environment where the population store JSON is persisted. |
| `islandCount` | `4` | Number of islands in the MAP-Elites diversity archive. |
| `elitesPerNiche` | `1` | Maximum elites retained per island-and-feature niche. |
| `maxPopulationSize` | `200` | Maximum historical candidates retained in storage (seed, active elites, and their ancestors are always preserved). |
| `proposalsPerGeneration` | `3` | Number of candidate proposals attempted per generation. |
| `migrationInterval` | `3` | Generations between cross-island elite sharing during parent selection. |
| `measure.perfCommand` | `[perf, stat, -x,, -e, instructions]` | Command prefix wrapping benchmark execution to record instruction counts. |
| `measure.cgroupMemoryPeakPath` | `/sys/fs/cgroup/memory.peak` | Environment path read for cgroup v2 peak memory bytes; empty string skips direct cgroup reads. |
| `measure.timeCommand` | `[/usr/bin/time, -v]` | Fallback RSS wrapper used when cgroup `memory.peak` is unavailable. |
| `measure.repetitions` | `3` | Repeated benchmark executions per candidate used to check variance (minimum `2`). |
| `measure.instructionToleranceRatio` | `0.02` | Maximum relative spread `(max - min) / median` accepted for instruction counts. |
| `measure.rssToleranceRatio` | `0.05` | Maximum relative spread `(max - min) / median` accepted for peak RSS bytes. |
| `measure.instructionWeight` | `1` | Positive weight on normalized instruction counts in composite ranking. |
| `measure.rssWeight` | `0.25` | Non-negative weight on normalized peak RSS bytes in composite ranking. |
| `measure.wallClockWeight` | `0` | Optional non-negative secondary weight on wall-clock time; never used alone. |
| `processTimeoutMs` | `120000` | Milliseconds before an evaluation subprocess is terminated. |
| `processGraceMs` | `5000` | Milliseconds a terminated subprocess has to exit cleanly. |
| `maxOutputBytes` | `262144` | Bytes of stdout and stderr retained from the tail. |
| `maxFileBytes` | `8388608` | Largest file read from the environment. |
| `maxDiffBytes` | `262144` | Largest candidate patch accepted from a proposer. |
| `subagentProvider` | `spawn` | Registered subagent provider running model proposers in this process. |
| `proposerProvider`, `proposerModel` | empty | Model route of the diff proposer; both must be set together or left empty. |

Unknown top-level or `measure.*` keys, half-set proposer routes, escaping paths (`..`), `measure.repetitions < 2`, `measure.instructionWeight <= 0`, and non-positive budget caps fail at load before `ctx.evolve` mounts.

### Running an evolution loop

```ts
import type { Context } from '@moonweaveai/cordis'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-experimental-evolve'

declare const ctx: Context

const result = await ctx.evolve.run({
  objective: 'Reduce instruction count of solver.js while preserving exact outputs',
  cwd: '/workspace/project',
  targetPath: 'src/solver.js',
  evaluator: {
    propertyTestCommand: ['node', 'tests/properties.mjs'],
    differentialOracleCommand: ['node', 'tests/oracle.mjs'],
    benchmarkCommand: ['node', 'bench/run.mjs'],
  },
  evidence: {
    createdBy: { kind: 'resident', id: EvidenceActorId('optimizer-1') },
    session: SessionId('session-1'),
    seq: 4,
  },
})
```

`ctx.evolve.measure(evaluator, options)` runs the deterministic correctness and repeated measurement harness directly without mutating the population store. `ctx.evolve.loadPopulation(cwd)` reads and validates the persisted population snapshot from the environment.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Deterministic measurement.** `measureCandidate` requires at least one of `propertyTestCommand` or `differentialOracleCommand` and executes correctness checks before performance benchmarking; a failing candidate is rejected immediately even if it would execute fewer instructions. Benchmarks run `measure.repetitions` times inside the environment. `parsePerfStatOutput` extracts retired instruction counts from `perf stat -x,` CSV, human-readable output, or structured telemetry and rejects `<not counted>` or `<not supported>`. Peak RSS is read from cgroup output, `measure.cgroupMemoryPeakPath`, or the `measure.timeCommand` fallback (`/usr/bin/time -v` or `-l`). Missing instruction counts or peak RSS raises `EVOLVE_MEASUREMENT_UNPARSEABLE`. `checkStability` verifies that both relative spreads stay within tolerance before admitting a candidate.

**MAP-Elites population store.** `PopulationStore` persists versioned JSON (`version: 1`) inside the environment through `FilePort` and validates every load with Zod, raising `EVOLVE_STORE_CORRUPT` on malformed data or dangling archive references. Accepted candidates are placed into branded `NicheKey` cells across `islandCount` islands using either a caller-supplied `featureExtractor` or the built-in memory-ratio, size-bucket, and strategy-tag descriptor. Parent selection cycles across distinct niches per island with cross-island migration every `migrationInterval` generations, and history pruning always preserves the seed, active archive elites, and every ancestor in their lineage chains.

**Evidence and cleanup.** Each evaluation records a complete `EvidenceRunRecord` reproducibility tuple and an `experiment-run` source in `ctx.evidence`, linked to a `result` claim (`supported` when accepted) or a `fact` claim (`contradicted` on correctness failure, `unverified` on unstable measurements). When `ctx.verifiers` is mounted, the plugin registers `evolve-stability` inside `ctx.effect()` and records verification claims through it. On normal completion, budget exhaustion, or abort, the best accepted candidate is written back to `targetPath` so a rejected mutation is never left in the workspace.

| Source | Role |
|---|---|
| [`src/ids.ts`](src/ids.ts) | Branded `CandidateId`, `EvolutionRunId`, and `NicheKey` constructors |
| [`src/errors.ts`](src/errors.ts) | Structured `EvolveError` and machine-routable failure codes |
| [`src/settings.ts`](src/settings.ts) | Fail-loud config resolution and relative environment path checks |
| [`src/ports.ts`](src/ports.ts) | Process, file, and subagent proposer ports over `ctx.subprocess`, `ctx.fs`, and `ctx.subagents` |
| [`src/measure.ts`](src/measure.ts) | Correctness execution, `perf stat` and cgroup/time RSS parsers, stability check, and composite scoring |
| [`src/patch.ts`](src/patch.ts) | Bounded unified-diff and full-file patch application |
| [`src/population.ts`](src/population.ts) | Environment-persisted MAP-Elites and island diversity population store |
| [`src/evidence-recorder.ts`](src/evidence-recorder.ts) | `ctx.evidence` run/claim recording and `evolve-stability` verifier |
| [`src/service.ts`](src/service.ts) | `ctx.evolve` loop, hard budget enforcement, and abort/disposal lifecycle |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Evidence ledger subsystem](../../../docs/subsystems/evidence.md): claims, sources, and reproducibility tuples recorded by `ctx.evolve`.
- [Verifier registry subsystem](../../../docs/subsystems/verify.md): how `evolve-stability` integrates with `ctx.verifiers`.

<a id="model-experience"></a>
## Model Experience

### Evolution engine

#### What the model sees

This package registers no prompt text and no model tools. When the built-in subagent proposer runs, each mutation request sends one prompt containing the objective, target path, parent metrics, current archive elites, recent rejection feedback, remaining budget, and the parent source fenced between `<<<SOURCE` and `SOURCE>>>` markers labeled as data. The proposer replies with a schema-validated JSON object (`patch`, `patchKind`, `rationale`, optional `costUsd` and `strategyTag`). Failures surface as structured `EvolveError` codes with sanitized messages containing no Host paths or credentials.

#### Token effect

Zero direct token effect on prompts or tool schemas. Each model-proposed mutation runs as one child Session of the caller's `parentAgent`, bounded by `maxGenerations`, `maxEvaluations`, and `maxCostUsd`.

#### KV Cache effect

This package modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No model tool surface yet.** `ctx.evolve` is a same-process service; dedicated model tools and workflow operators sit in separate work packages.
- **Measurement tools must exist in the environment.** `perf` and cgroup v2 `memory.peak` (or `/usr/bin/time`) are not installed by this package; missing programs fail with `EVOLVE_TOOL_UNAVAILABLE`.
- **Single target file per run.** Each `run` mutates one relative `targetPath` inside `cwd`; multi-file patch sets require an external coordinator or wrapper.
- **Per-run budget overrides can only tighten.** `request.budget` may lower `maxGenerations`, `maxEvaluations`, or `maxCostUsd` below deployment config ceilings, never raise them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
