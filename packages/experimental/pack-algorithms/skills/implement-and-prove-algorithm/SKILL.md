---
name: implement-and-prove-algorithm
description: Implement an algorithm from a specification, prove its invariants and complexity bounds, compile with ASan/UBSan/TSan where applicable, and verify equivalence against a brute-force differential oracle and property tests through ctx.verifiers.
---

# Implement and prove an algorithm

Follow this sequence for every algorithmic implementation task. Do not claim correctness from manual inspection or sample tests alone.

## 1. State the specification and proof sketch

Before writing code, write down:
- **Preconditions and domain bounds**: input size `n`, value ranges (including 64-bit overflow limits), degenerate inputs (`n = 0`, `n = 1`, all equal elements, negative values, disconnected graphs, duplicate keys).
- **Loop or structural invariant**: what holds before, during, and after every step, and why termination is guaranteed (strictly decreasing variant).
- **Asymptotic time and space bounds**: worst-case and amortized complexity, plus peak working-set memory.

## 2. Build a brute-force reference oracle first

Write a small, obviously correct brute-force oracle that solves small instances directly from the problem definition:
- Keep the oracle simple enough to verify by direct inspection.
- Use `ctx.algorithmsPack.buildDifferentialHarness(...)` to generate a deterministic driver comparing the optimized candidate against the reference oracle over explicit edge cases and a seeded pseudo-random corpus.
- Add structural property tests (for example: permutation invariance, monotonicity, optimality certificates, round-trip reconstruction) alongside the differential oracle.

## 3. Compile and check with sanitizers

- **C++23**: compile debug and oracle builds with `-std=c++23 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer` (and `-fsanitize=thread` for concurrent code).
- **Rust**: run `cargo test` in debug mode (overflow checks enabled) and `cargo clippy --all-targets`.
- **Valgrind**: run `valgrind --error-exitcode=1` on non-ASan builds when checking uninitialized reads or memory leaks.

## 4. Record verification evidence

- Pass the harness's `verifierArtifact` to `ctx.verifiers.verify('executable', artifact, options)` so the differential oracle pass is recorded in `ctx.evidence`.
- On any counterexample, shrink to the smallest failing input, identify which invariant broke, fix the algorithm, and keep the shrunk input in the permanent edge-case corpus.
