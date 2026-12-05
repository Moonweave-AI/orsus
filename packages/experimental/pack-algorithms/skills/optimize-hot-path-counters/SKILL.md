---
name: optimize-hot-path-counters
description: Profile and optimize a hot path using deterministic hardware instruction counts (perf stat), cgroup peak RSS, Valgrind/Cachegrind, FlameGraph, and ctx.evolve, then plot empirical scaling against theoretical complexity curves with ctx.render.
---

# Optimize a hot path with counter-based measurement

Never optimize from wall-clock timings alone. Wall-clock noise hides algorithmic regressions and invalidates comparisons across runs.

## 1. Lock down correctness before touching performance

- Build a brute-force differential oracle and property test suite via `ctx.algorithmsPack.buildDifferentialHarness(...)`.
- Confirm the unoptimized seed passes every correctness check and sanitizer run before taking baseline numbers.

## 2. Profile with deterministic counters

- Measure retired instructions and peak RSS across at least 3 repetitions using `perf stat -x, -e instructions` paired with cgroup `memory.peak` (or `/usr/bin/time -v` fallback).
- Use `valgrind --tool=cachegrind` to inspect L1/LL cache miss rates and branch mispredictions when instruction counts plateau.
- Capture a flame graph (`perf record -F 99 -g -- ...`, `perf script | stackcollapse-perf.pl | flamegraph.pl > flame.svg`) to locate the true hot path before editing.
- For Rust crates, pair `criterion` microbenchmarks with `perf stat` instruction counting on fixed-seed workloads.

## 3. Drive optimization through `ctx.evolve`

- Construct the evaluator with `ctx.algorithmsPack.buildInstructionCountEvaluator(...)`, requiring `instructionWeight > 0` and at least one correctness command (`differentialOracleCommand` or `propertyTestCommand`).
- Run `ctx.evolve.run(...)` with explicit generation, evaluation, and cost ceilings. Every candidate must clear correctness and pass repeated-run stability checks (`relativeSpread` within configured tolerance) to enter the archive.
- Prefer algorithmic complexity reductions ($O(n^2) \to O(n \log n)$ or $O(n)$) before micro-optimizations (data layout, cache locality, branch elimination, SIMD).

## 4. Verify empirical scaling and render the complexity plot

- Measure seed and best evolved candidate across geometrically spaced input sizes (for example `n = 128, 256, 512, 1024, 2048, 4096`).
- Call `ctx.algorithmsPack.buildComplexityPlotSpec(...)` to fit log-log exponents and generate a Vega-Lite or SVG spec overlaying empirical measurements against theoretical $O(n)$, $O(n \log n)$, and $O(n^2)$ reference curves.
- Render the plot with `ctx.render.render(spec.renderRequest)` and inspect it visually before reporting the improvement.
