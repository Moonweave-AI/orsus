---
description: "Domain pack algorithms: C++23 and Rust counter-measured optimization, differential oracle and property-test harnesses for evolve and verify, complexity plots for render, SAT/SMT/MIP solver helpers, skills, templates, and evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-algorithms

English | [中文](README.zh.md)

## Summary

Domain pack algorithms (`ctx.algorithmsPack`). The plugin wires counter-based algorithmic optimization and formal verification over `@moonweaveai/cantilune-experimental-evolve`, `@moonweaveai/cantilune-experimental-verify`, and `@moonweaveai/cantilune-experimental-render`. It builds deterministic differential oracle and property-test harnesses, constructs `perf stat` instruction-count and cgroup peak-RSS evaluator plans for `ctx.evolve`, generates Vega-Lite and SVG complexity scaling plots for `ctx.render`, validates and parses SAT/SMT/LP-MIP solver models and outputs, registers a `solver-model` verifier on `ctx.verifiers`, ships three bundled Agent Skills, exports validated role and duty templates, and provides a synchronous keyless evaluation suite covering LiveCodeBench, ALE-Bench, instruction-count optimization, and solver modeling tasks.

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

Choose this pack for agents implementing algorithms, optimizing C++23 or Rust hot paths with hardware counters, or modeling combinatorial problems in SAT, SMT, or LP/MIP. Add `cordis.patch.yml` to the agent's profile to mount `verify`, `evolve`, `render`, and `pack-algorithms` together; `skills` and `verifiers` attach automatically when mounted. List `@moonweaveai/cantilune-experimental-pack-algorithms/suite` in the `suites` of `@moonweaveai/cantilune-experimental-bench` to run the evaluation set.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Pack service `ctx.algorithmsPack` | `src/index.ts`, `src/config.ts` | mounted via `ctx.effect()`, strict config validation, optional `ctx.skills` and `ctx.verifiers` attachment |
| Differential oracle and property harness | `src/harness.ts` | `buildDifferentialHarness` for C++23 (ASan/UBSan/TSan), Rust, Python, and Node; emits runnable driver script and `executable` verifier artifact |
| Instruction-count evaluator builder | `src/harness.ts` | `buildInstructionCountEvaluator` producing `EvaluatorSpec` and `MeasureConfig` for `ctx.evolve` (`perf stat` + cgroup/`/usr/bin/time` peak RSS; refuses wall-clock alone) |
| Complexity plot generator | `src/complexity-plot.ts` | `buildComplexityPlotSpec` emitting Vega-Lite v5 and sanitized SVG `RenderRequest` specs with calibrated `O(n)`, `O(n log n)`, `O(n^2)` reference curves and log-log fits |
| SAT, SMT, and LP/MIP solver helpers | `src/solvers.ts`, `src/verifier.ts` | DIMACS CNF, SMT-LIB2, and CPLEX LP validators, Kissat/CaDiCaL/Z3/HiGHS/SCIP/OR-Tools output parsers, independent CNF verification, and `solver-model` verifier |
| Bundled Agent Skills | `skills/` | `implement-and-prove-algorithm`, `optimize-hot-path-counters`, and `model-mip-sat-smt` |
| Role and duty templates | `src/templates.ts` | three roles (`algorithm-engineer`, `performance-optimizer`, `combinatorial-modeler`) and three duties (`correctness-audit`, `hotpath-evolution`, `solver-verification`) |
| Profile overlay | `cordis.patch.yml` | mounts `@moonweaveai/cantilune-experimental-verify`, `@moonweaveai/cantilune-experimental-evolve`, `@moonweaveai/cantilune-experimental-render`, and `@moonweaveai/cantilune-experimental-pack-algorithms` |
| System image layer | `image/Dockerfile` | C++23 (`g++`/`clang++` with ASan/UBSan/TSan), Rust (`rustc`/`cargo`/`criterion` cache), `linux-perf`, FlameGraph, Valgrind/Cachegrind, Z3, Kissat, CaDiCaL, HiGHS, SCIP |
| Python toolchain | `pixi.toml` | `ortools`, `highspy`, `pyscipopt`, `z3-solver`, `scipy`, `numpy`, and `matplotlib` resolved over `/cache` |
| Evaluation suite | `eval/`, `src/suite.ts` | synchronous manifest loader (zero top-level `await`) and deterministic keyless grader for LiveCodeBench, ALE-Bench, instruction-count optimization, and solver modeling |

### Configuration

`Config` fields control `perfCommand`, `cgroupMemoryPeakPath`, `timeCommand`, `defaultRepetitions`, `instructionToleranceRatio`, `rssToleranceRatio`, `instructionWeight`, `rssWeight`, `wallClockWeight`, `defaultTimeoutMs`, `defaultOracleSeed`, `defaultOracleCases`, `defaultPlotWidth`, `defaultPlotHeight`, and `maxSolverInputBytes`. `resolveConfig` rejects unknown keys, non-positive `instructionWeight`, `defaultRepetitions < 2`, or relative cgroup paths with `ALGORITHMS_CONFIG_INVALID` before registering any service.

### Evaluation and latest results

`eval/manifest.json` declares suite `pack-algorithms` (`minPassRate: 0.8`, `maxCostUsd: 2`, `costPerTaskUsd: 0.15`) over six deterministic tasks in `eval/tasks.json` covering LiveCodeBench (`lcb-inversion-count`, `lcb-weighted-interval-scheduling`), ALE-Bench (`ale-bin-packing-ffd`), internal instruction-count optimization (`opt-two-sum-pairs-instructions`, `opt-range-distinct-instructions`), and SAT modeling (`solver-sat-3sat-witness`). Keyless integration tests verify all six graders and confirm `ctx.evolve` improves a seeded quadratic inversion counter (`4.8M` retired instructions) to an `O(n log n)` merge-sort implementation (`380k` retired instructions, composite score `> 3.6`, differential oracle pass, buggy constant-time mutation rejected, and complexity plot fitted to `O(n^2)` vs `O(n log n)`). No live model campaign has been recorded yet.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/harness.ts` builds self-contained deterministic Node driver scripts seeded with a Mulberry32 PRNG that run explicit edge cases followed by seeded random cases against both the candidate and a brute-force reference oracle, failing on the first counterexample with seed, expected output, actual output, and input. `buildInstructionCountEvaluator` composes those commands with `perf stat -x, -e instructions` and cgroup `memory.peak` (or `/usr/bin/time -v` fallback) settings directly consumable by `ctx.evolve`.

`src/complexity-plot.ts` anchors theoretical reference curves (`O(1)`, `O(log n)`, `O(n)`, `O(n log n)`, `O(n^2)`, `O(n^3)`) to the smallest measured `(n, value)` point, computes log-log OLS slope and minimum log-space residual class fits, and outputs both a Vega-Lite v5 JSON spec and a script-free SVG chart verified clean under `ctx.render`'s SVG sanitizer.

`src/solvers.ts` validates DIMACS CNF, SMT-LIB2, and CPLEX LP formulations within `maxSolverInputBytes`, parses Kissat, CaDiCaL, Z3, HiGHS, SCIP, and OR-Tools outputs into typed results, and checks CNF clause satisfaction independently via `verifyDimacsModel`. `src/verifier.ts` exposes these checks as the `solver-model` verifier on `ctx.verifiers`.

`src/suite.ts` loads `eval/manifest.json` synchronously via `readFileSync` and Zod validation (no top-level `await`), validates `BenchTask` records, and grades each task category deterministically without network or model keys.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and lifecycle rules.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and cost caps.
- [`@moonweaveai/cantilune-experimental-evolve`](../evolve/README.md): counter-based program evolution and population storage.
- [`@moonweaveai/cantilune-experimental-verify`](../verify/README.md): verifier registry and evidence recording.
- [`@moonweaveai/cantilune-experimental-render`](../render/README.md): Vega-Lite and SVG rendering inside the environment.

<a id="model-experience"></a>
## Model Experience

### Algorithms pack skills and overlay

#### What the model sees

When mounted alongside `ctx.skills`, the pack adds three bundled skills (`implement-and-prove-algorithm`, `optimize-hot-path-counters`, and `model-mip-sat-smt`) to the skill catalog. When `cordis.patch.yml` is applied, the model also sees the tools and services contributed by `verify`, `evolve`, and `render`; the pack itself registers no additional model tools.

#### Token effect

The three skill summaries add roughly 120 tokens to the skill catalog; full skill instructions load only on demand when the model selects a skill.

#### KV Cache effect

Skills register at plugin load and remain static for the Session, so existing prompt prefixes stay reusable across turns.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Placeholder image digest.** `eval/manifest.json` pins `cantilune/pack-algorithms` with an all-zero digest until the image is built and published through the image catalog.
- **No committed `pixi.lock`.** Run `pixi lock` inside the target Linux platforms before building the production pack image.
- **No live model benchmark baseline yet.** Current verification covers deterministic keyless unit, grader, and `ctx.evolve` integration tests; live model runs against full LiveCodeBench and ALE-Bench subsets remain scheduled for the flagship campaign.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`tsdown.config.ts` emits `lib/index.js` and `lib/suite.js` as two independent single-entry builds so neither entry depends on shared chunk files outside `package.json`'s published `files` list.

</details>
