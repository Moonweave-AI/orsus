# Independent Mathematical Oracle Verification

English | [中文](README.zh.md)

`verify_math_oracles.py` cross-checks `@moonweaveai/orsus-experimental-memory-math` against completely independent high-precision implementations written directly from `Agent_Memory_Complete_System_2026-12-09.md`, Rust `fsrs` 5.2.0 (`model.rs`, `inference.rs`), and pinned `open-spaced-repetition/srs-benchmark` `models/fsrs_v7.py`.

## Pinned Upstream References

- **FSRS-6**: Rust crate `fsrs` `5.2.0`, archive SHA-256 `cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e`.
- **FSRS-7**: `open-spaced-repetition/srs-benchmark`, `models/fsrs_v7.py`, commit `b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2`, file SHA-256 `b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e`.

- **RRF** sums one reciprocal rank per contributing list. [Cormack, Clarke, and Büttcher](https://cormack.uwaterloo.ca/cormack/cormacksigir09-rrf.pdf)
- **Personalized PageRank** normalizes each source node's outgoing edge weights and uses the seed distribution for dangling nodes. [Gleich, §3.1](https://arxiv.org/pdf/1407.5107)

## Floating-Point Tolerance Policy

| Formula Class | Tolerance | Rationale |
|---|---:|---|
| Closed-form algebraic formulas (IEEE-754 f64 vs 50-digit Decimal) | `1e-12` | Direct f64 transcendental/arithmetic evaluation against 50-digit Decimal ground truth |
| Compound multi-step FSRS-6 / FSRS-7 recurrences | `1e-11` | Amplified stability values up to ~30 days across chained exponentials and powers |
| Iterative Authorized Subgraph PPR (`toleranceL1 = 1e-13`) vs 50-digit Gaussian elimination `(1-α)(I-αP^T)^(-1)v_q` | `1e-10` | Power-iteration termination residual bound |
| BOCPD log-space posterior (`logGamma` Lanczos vs `math.lgamma`) | `1e-10` | Lanczos approximation + log-sum-exp normalization over 20 steps |
| FSRS-7 bisection root finder retention residual `|R(Δ*) - ρ|` | `1e-9` | Default `toleranceRetention = 1e-10` |
| FSRS-7 bisection solved interval `|Δ*_TS - Δ*_Decimal|` | `1e-6` | Default `toleranceDays = 1e-7` |
| Spec-printed 6-decimal numeric examples (Sections 6.3, 8.7, 24.4) | `1e-6` | Rounding precision of printed tables in the specification |
| Orsus Memory v2 formulas (WritePolicy salience, MemR3 gap coverage & `Stop_k`, multi-layer RRF with dedup key, chronological supersession timeline) | `1e-12` (exact for discrete decisions, statuses, and error codes) | Verified against independent 50-digit Decimal arithmetic and Ch. 24.3 bitemporal rows |

The [PageRank unit tests](../../packages/experimental/memory-math/tests/retrieval.spec.ts) check a two-node graph against its analytic stationary distribution at the smallest and largest positive finite weights and at unit weights. The solver scales each outgoing row before summation and renormalizes seed vectors accepted within the input tolerance.

## Usage

```sh
python3 memory-system/oracles/verify_math_oracles.py
```

Writes machine-readable results to `memory-system/oracles/oracle_report.json` and exits non-zero on any discrepancy.
