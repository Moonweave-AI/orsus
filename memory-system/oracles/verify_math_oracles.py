#!/usr/bin/env python3
"""Independent 50-digit Decimal & pure-Python mathematical oracle verifier.

Cross-checks `@moonweaveai/orsus-experimental-memory-math` against completely
independent formulas written directly from:
  - Agent_Memory_Complete_System_2026-12-09.md (Sections 5-9, 14-18, 22-24, 28)
  - Rust crate `fsrs` 5.2.0 (`model.rs`, `inference.rs`, archive SHA-256
    cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e)
  - Pinned `open-spaced-repetition/srs-benchmark` `models/fsrs_v7.py`
    (commit b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2,
     file SHA-256 b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e)

NEVER calls TypeScript to generate expected values. Exits non-zero on any mismatch.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
from decimal import Decimal, getcontext
from itertools import permutations
from pathlib import Path
from typing import Any

# 50 decimal digits of precision for independent closed-form ground truth
getcontext().prec = 50

D = Decimal

# Pinned Rust fsrs 5.2.0 exact 21 parameters
FSRS6_W = [
    D("0.212"), D("1.2931"), D("2.3065"), D("8.2956"),
    D("6.4133"), D("0.8334"), D("3.0194"), D("0.001"),
    D("1.8722"), D("0.1666"), D("0.796"), D("1.4835"),
    D("0.0614"), D("0.2629"), D("1.6483"), D("0.6014"),
    D("1.8729"), D("0.5425"), D("0.0912"), D("0.0658"),
    D("0.1542"),
]

# Pinned official FSRS-7 exact 34 parameters (open-spaced-repetition/srs-benchmark @ b4b02549...)
FSRS7_W = [
    D("0.1104"), D("2.2395"), D("3.9221"), D("11.7841"),
    D("6.1686"), D("0.6457"), D("3.6807"), D("1.9795"),
    D("0.0"), D("1.3826"), D("0.7024"), D("0.5999"),
    D("0.8146"), D("0.6398"), D("1.0"), D("1.3207"),
    D("0.6707"), D("3.8668"), D("0.4416"), D("0.0934"),
    D("1.8631"), D("0.6162"), D("1.0869"), D("0.1567"),
    D("0.0801"), D("0.2421"), D("0.9464"), D("0.1433"),
    D("0.7145"), D("0.0"), D("0.5667"), D("0.3734"),
    D("0.5333"), D("0.3048"),
]


def d_pow(base: Decimal, exp: Decimal) -> Decimal:
    """High-precision Decimal base**exp for positive base."""
    if base == 0:
        return D(0)
    return (exp * base.ln()).exp()


def d_clip(x: Decimal, lo: Decimal, hi: Decimal) -> Decimal:
    return min(hi, max(lo, x))


def d_sigmoid(x: Decimal) -> Decimal:
    if x >= 0:
        return D(1) / (D(1) + (-x).exp())
    ex = x.exp()
    return ex / (D(1) + ex)


# ---------- Independent FSRS-6 Oracle (50-digit Decimal) ----------
def oracle_fsrs6_factor(w: list[Decimal]) -> Decimal:
    alpha = w[20]
    return (-D("0.9").ln() / alpha).exp() - D(1)


def oracle_fsrs6_r(delta: Decimal, s: Decimal, w: list[Decimal]) -> Decimal:
    alpha = w[20]
    kappa = oracle_fsrs6_factor(w)
    return d_pow(D(1) + kappa * (delta / s), -alpha)


def oracle_fsrs6_derivs(delta: Decimal, s: Decimal, w: list[Decimal]) -> tuple[Decimal, Decimal]:
    alpha = w[20]
    kappa = oracle_fsrs6_factor(w)
    pw = d_pow(D(1) + kappa * (delta / s), -alpha - D(1))
    dr_ddelta = -(alpha * kappa / s) * pw
    dr_ds = (alpha * kappa * delta / (s * s)) * pw
    return dr_ddelta, dr_ds


def oracle_fsrs6_interval(rho: Decimal, s: Decimal, w: list[Decimal]) -> Decimal:
    alpha = w[20]
    kappa = oracle_fsrs6_factor(w)
    return (s / kappa) * (d_pow(rho, -D(1) / alpha) - D(1))


def oracle_fsrs6_d0_unclipped(g: int, w: list[Decimal]) -> Decimal:
    return w[4] - (w[5] * D(g - 1)).exp() + D(1)


def oracle_fsrs6_next_d(old_d: Decimal, g: int, w: list[Decimal]) -> Decimal:
    delta_d = -w[6] * D(g - 3)
    d_tilde = old_d + ((D(10) - old_d) / D(9)) * delta_d
    regressed = w[7] * oracle_fsrs6_d0_unclipped(4, w) + (D(1) - w[7]) * d_tilde
    return d_clip(regressed, D(1), D(10))


def oracle_fsrs6_s_success(old_s: Decimal, old_d: Decimal, r: Decimal, g: int, w: list[Decimal]) -> Decimal:
    bh = w[15] if g == 2 else D(1)
    be = w[16] if g == 4 else D(1)
    delta_s = (
        w[8].exp()
        * (D(11) - old_d)
        * d_pow(old_s, -w[9])
        * ((w[10] * (D(1) - r)).exp() - D(1))
        * bh
        * be
    )
    return old_s * (D(1) + delta_s)


def oracle_fsrs6_s_fail_raw(old_s: Decimal, old_d: Decimal, r: Decimal, w: list[Decimal]) -> Decimal:
    return (
        w[11]
        * d_pow(old_d, -w[12])
        * (d_pow(old_s + D(1), w[13]) - D(1))
        * (w[14] * (D(1) - r)).exp()
    )


def oracle_fsrs6_s_fail(old_s: Decimal, old_d: Decimal, r: Decimal, w: list[Decimal]) -> Decimal:
    raw = oracle_fsrs6_s_fail_raw(old_s, old_d, r, w)
    cap = old_s / (w[17] * w[18]).exp()
    return min(raw, cap)


def oracle_fsrs6_s_short(old_s: Decimal, g: int, variant: str, w: list[Decimal]) -> Decimal:
    gain = (w[17] * (D(g - 3) + w[18])).exp() * d_pow(old_s, -w[19])
    threshold = 3 if variant == "rust_fsrs_5_2_0" else 2
    eff = max(D(1), gain) if g >= threshold else gain
    return old_s * eff


# ---------- Independent FSRS-7 Oracle (50-digit Decimal) ----------
def oracle_fsrs7_short_recall(delta: Decimal, s_short: Decimal, w: list[Decimal]) -> Decimal:
    decay1_mag = d_clip(w[23] * d_pow(s_short, w[33] - D("0.3")), D("0.01"), D("0.95"))
    decay1 = -decay1_mag
    factor1 = min(w[25].ln() / decay1, D(60)).exp() - D(1)
    return d_pow((delta / s_short) * factor1 + D(1), decay1)


def oracle_fsrs7_curve(
    delta: Decimal, s_long: Decimal, s_short: Decimal, d_val: Decimal, w: list[Decimal]
) -> dict[str, Decimal]:
    r1 = oracle_fsrs7_short_recall(delta, s_short, w)
    decay2 = -d_clip(w[24], D("0.01"), D("0.95"))
    factor2 = d_pow(w[26], D(1) / decay2) - D(1)
    d_timescale = ((d_val - D(5)) * (w[32] - D("0.3"))).exp()
    r2 = d_pow((delta / s_long) * factor2 * d_timescale + D(1), decay2)

    w1 = w[27] * d_pow(s_short, -w[29])
    w2 = w[28] * d_pow(s_long, w[30]) * ((d_val - D(5)) * (w[31] - D("0.5"))).exp()
    raw_mix = (w1 * r1 + w2 * r2) / (w1 + w2)
    eps = D("1e-5")
    retention = raw_mix * (D(1) - D(2) * eps) + eps
    return {
        "rShort": r1,
        "rLong": r2,
        "weightShort": w1,
        "weightLong": w2,
        "rawMixture": raw_mix,
        "retention": retention,
    }


def oracle_fsrs7_next_s(
    last_s: Decimal, last_d: Decimal, r: Decimal, rating: int, start: int, w: list[Decimal]
) -> Decimal:
    hard_p = w[start + 6] if rating == 2 else D(1)
    easy_b = w[start + 7] if rating == 4 else D(1)
    new_s_fail = w[start + 3] * (d_pow(last_s + D(1), w[start + 4]) - D(1)) * ((D(1) - r) * w[start + 5]).exp()
    pls = min(last_s, new_s_fail)
    if rating == 1:
        return pls
    sinc = (
        (w[start] - D("1.5")).exp()
        * (D(11) - last_d)
        * d_pow(last_s, -w[start + 1])
        * (((D(1) - r) * w[start + 2]).exp() - D(1))
        * hard_p
        * easy_b
        + D(1)
    )
    return max(pls, last_s * sinc)


def oracle_fsrs7_next_d(last_d: Decimal, rating: int, retention: Decimal, w: list[Decimal]) -> Decimal:
    delta_d = -w[6] * D(rating - 3)
    if rating == 1:
        delta_d = delta_d * (retention + D("0.1"))
    new_d = last_d + delta_d * (D(10) - last_d) / D(9)
    init_d4 = w[4] - (w[5] * D(3)).exp() + D(1)
    new_d = D("0.01") * init_d4 + D("0.99") * new_d
    return d_clip(new_d, D(1), D(10))


def oracle_fsrs7_step(
    state: tuple[Decimal, Decimal, Decimal] | None, rating: int, delta_t: Decimal, w: list[Decimal]
) -> tuple[Decimal, Decimal, Decimal]:
    s_min, s_max = D("0.0001"), D("36500")
    if state is None:
        s_long = d_clip(w[rating - 1], s_min, s_max)
        s_short = d_clip(D("0.8") * w[rating - 1], s_min, s_max)
        d_val = d_clip(w[4] - (w[5] * D(rating - 1)).exp() + D(1), D(1), D(10))
        return s_long, s_short, d_val
    last_sl, last_ss, last_d = state
    curve = oracle_fsrs7_curve(delta_t, last_sl, last_ss, last_d, w)
    upd_sl = oracle_fsrs7_next_s(last_sl, last_d, curve["retention"], rating, 7, w)
    upd_ss = oracle_fsrs7_next_s(last_ss, last_d, curve["rShort"], rating, 15, w)
    if rating == 1:
        upd_ss = min(upd_ss, D("0.8") * upd_sl)
    upd_d = oracle_fsrs7_next_d(last_d, rating, curve["retention"], w)
    return d_clip(upd_sl, s_min, s_max), d_clip(upd_ss, s_min, s_max), d_clip(upd_d, D(1), D(10))


def oracle_fsrs7_interval(
    rho: Decimal, state: tuple[Decimal, Decimal, Decimal], w: list[Decimal]
) -> Decimal:
    lo = D(0)
    hi = max(state[0], D(1))
    while oracle_fsrs7_curve(hi, state[0], state[1], state[2], w)["retention"] > rho:
        lo = hi
        hi *= D(2)
    for _ in range(160):
        mid = (lo + hi) / D(2)
        val = oracle_fsrs7_curve(mid, state[0], state[1], state[2], w)["retention"]
        if val > rho:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / D(2)


# ---------- Independent Linear-System PPR Oracle (MATH-061 in 50-digit Decimal) ----------
def solve_linear_system_decimal(a_mat: list[list[Decimal]], b_vec: list[Decimal]) -> list[Decimal]:
    """Exact Gaussian elimination with partial pivoting in 50-digit Decimal."""
    n = len(b_vec)
    aug = [row[:] + [b_vec[i]] for i, row in enumerate(a_mat)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(aug[r][col]))
        aug[col], aug[pivot] = aug[pivot], aug[col]
        piv_val = aug[col][col]
        for j in range(col, n + 1):
            aug[col][j] /= piv_val
        for r in range(n):
            if r == col:
                continue
            factor = aug[r][col]
            for j in range(col, n + 1):
                aug[r][j] -= factor * aug[col][j]
    return [aug[i][n] for i in range(n)]


def oracle_ppr_exact(
    n: int, edges: list[tuple[int, int, Decimal]], vq: list[Decimal], alpha: Decimal
) -> list[Decimal]:
    """Solve r = (1 - alpha) * (I - alpha * P_eff^T)^(-1) * v_q where dangling rows jump to v_q."""
    p_mat = [[D(0) for _ in range(n)] for _ in range(n)]
    out_sum = [D(0) for _ in range(n)]
    for u, v, w in edges:
        out_sum[u] += w
    for u, v, w in edges:
        p_mat[u][v] += w / out_sum[u]
    for u in range(n):
        if out_sum[u] == 0:
            for v in range(n):
                p_mat[u][v] = vq[v]
    # Build A = I - alpha * P^T, rhs = (1 - alpha) * v_q
    a_mat = [
        [(D(1) if i == j else D(0)) - alpha * p_mat[j][i] for j in range(n)]
        for i in range(n)
    ]
    rhs = [(D(1) - alpha) * vq[i] for i in range(n)]
    return solve_linear_system_decimal(a_mat, rhs)


# ---------- Independent BOCPD Oracle (pure Python math.lgamma, pre-obs switch) ----------
def oracle_bocpd_sequence(seq: list[float], h: float = 0.05) -> list[dict[str, Any]]:
    def log_student_t(x: float, mu: float, kappa: float, alpha: float, beta: float) -> float:
        df = 2.0 * alpha
        scale_sq = beta * (kappa + 1.0) / (kappa * alpha)
        return (
            math.lgamma(0.5 * (df + 1.0))
            - math.lgamma(0.5 * df)
            - 0.5 * math.log(math.pi * df * scale_sq)
            - 0.5 * (df + 1.0) * math.log(1.0 + ((x - mu) ** 2) / (df * scale_sq))
        )

    def lse(vals: list[float]) -> float:
        m = max(vals)
        if m == -math.inf:
            return -math.inf
        return m + math.log(sum(math.exp(v - m) for v in vals if v > -math.inf))

    prior = (0.0, 0.1, 1.0, 1.0)  # mu0, kappa0, alpha0, beta0

    def upd(st: tuple[float, float, float, float], x: float) -> tuple[float, float, float, float]:
        mu, kappa, alpha, beta = st
        nk = kappa + 1.0
        na = alpha + 0.5
        nmu = (kappa * mu + x) / nk
        nb = beta + 0.5 * (kappa / nk) * ((x - mu) ** 2)
        return (nmu, nk, na, nb)

    hyps: list[tuple[int, float, tuple[float, float, float, float]]] = []
    out: list[dict[str, Any]] = []
    for t_idx, x in enumerate(seq, start=1):
        if t_idx == 1:
            hyps = [(1, 0.0, upd(prior, x))]
            out.append({"stepIndex": 1, "cpProb": 1.0, "mapRunLength": 1})
            continue
        log_p0 = log_student_t(x, *prior)
        sw_mass = log_p0 + lse([math.log(h) + lp for _, lp, _ in hyps])
        cands: list[tuple[int, float, tuple[float, float, float, float]]] = [(1, sw_mass, upd(prior, x))]
        for r, lp, st in hyps:
            if r + 1 <= 64:
                cands.append((r + 1, log_student_t(x, *st) + math.log(1.0 - h) + lp, upd(st, x)))
        lz = lse([lm for _, lm, _ in cands])
        norm = [(r, lm - lz, st) for r, lm, st in cands]
        best_r = max(norm, key=lambda item: item[1])[0]
        pruned = [item for item in norm if item[0] == 1 or item[0] == best_r or item[1] >= math.log(1e-12)]
        plz = lse([lp for _, lp, _ in pruned])
        hyps = [(r, lp - plz, st) for r, lp, st in pruned]
        cp_prob = next(math.exp(lp) for r, lp, _ in hyps if r == 1)
        map_r = max(hyps, key=lambda item: item[1])[0]
        out.append({"stepIndex": t_idx, "cpProb": cp_prob, "mapRunLength": map_r})
    return out


# ---------- Independent Exact Shapley via All Permutations ----------
def oracle_shapley_permutations(items: list[str], value_fn) -> dict[str, Decimal]:
    totals = {k: D(0) for k in items}
    count = 0
    for perm in permutations(items):
        count += 1
        prev = value_fn(set())
        prefix: set[str] = set()
        for item in perm:
            prefix.add(item)
            curr = value_fn(prefix)
            totals[item] += curr - prev
            prev = curr
    return {k: v / D(count) for k, v in totals.items()}


def main() -> int:
    worktree_root = Path(__file__).resolve().parents[2]
    bridge_path = Path(__file__).resolve().parent / "ts_math_bridge.ts"
    report_path = Path(__file__).resolve().parent / "oracle_report.json"

    bocpd_seq = [
        0.05, -0.02, 0.03, -0.04, 0.01, -0.01, 0.02, -0.03, 0.04, -0.02,
        0.01, 0.0, -0.01, 0.03, -0.02,
        12.1, 11.9, 12.05, 11.95, 12.02,
    ]

    proc = subprocess.run(
        ["node", "--import", "tsx/esm", str(bridge_path)],
        input=json.dumps({"bocpdSeq": bocpd_seq}),
        text=True,
        capture_output=True,
        cwd=str(worktree_root),
        check=False,
    )
    if proc.returncode != 0:
        print(f"ERROR: TS bridge failed (exit {proc.returncode}):\n{proc.stderr}", file=sys.stderr)
        return 1

    ts = json.loads(proc.stdout)

    checks: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []

    def check_close(name: str, expected: Decimal | float, actual: float, abs_tol: float, category: str) -> None:
        exp_f = float(expected)
        err = abs(actual - exp_f)
        passed = math.isfinite(actual) and err <= abs_tol
        rec = {
            "name": name,
            "category": category,
            "expected": str(expected) if isinstance(expected, Decimal) else repr(expected),
            "actual": actual,
            "absError": err,
            "tolerance": abs_tol,
            "passed": passed,
        }
        checks.append(rec)
        if not passed:
            failures.append(rec)

    def check_exact(name: str, expected: Any, actual: Any, category: str) -> None:
        passed = expected == actual
        rec = {
            "name": name,
            "category": category,
            "expected": expected,
            "actual": actual,
            "passed": passed,
        }
        checks.append(rec)
        if not passed:
            failures.append(rec)

    # ---- 1. Spec Section 8.7 & FSRS-6 50-digit Decimal Cross-Checks ----
    d0_good = d_clip(oracle_fsrs6_d0_unclipped(3, FSRS6_W), D(1), D(10))
    d0_easy_raw = oracle_fsrs6_d0_unclipped(4, FSRS6_W)
    r_7_7 = oracle_fsrs6_r(D(7), D(7), FSRS6_W)
    s_good_7 = oracle_fsrs6_s_success(D(7), D(5), r_7_7, 3, FSRS6_W)
    d_good_7 = oracle_fsrs6_next_d(D(5), 3, FSRS6_W)
    s_again_7 = oracle_fsrs6_s_fail(D(7), D(5), r_7_7, FSRS6_W)
    d_again_7 = oracle_fsrs6_next_d(D(5), 1, FSRS6_W)
    s_hard_7 = oracle_fsrs6_s_success(D(7), D(5), r_7_7, 2, FSRS6_W)
    d_hard_7 = oracle_fsrs6_next_d(D(5), 2, FSRS6_W)
    s_easy_7 = oracle_fsrs6_s_success(D(7), D(5), r_7_7, 4, FSRS6_W)
    d_easy_7 = oracle_fsrs6_next_d(D(5), 4, FSRS6_W)

    # First verify spec-printed Section 8.7 numbers against our 50-digit Decimal oracle!
    check_close("spec_8.7_S0_good", FSRS6_W[2], 2.3065, 1e-12, "spec_numeric_example")
    check_close("spec_8.7_D0_good_rounded", d0_good, 2.118104, 1e-6, "spec_numeric_example")
    check_close("spec_8.7_S_good_prime_rounded", s_good_7, 23.362691, 1e-6, "spec_numeric_example")
    check_close("spec_8.7_D_good_prime_rounded", d_good_7, 4.990228, 1e-6, "spec_numeric_example")
    check_close("spec_8.7_S_again_prime_rounded", s_again_7, 1.152919, 1e-6, "spec_numeric_example")

    # Now cross-check TS FSRS-6 outputs against 50-digit Decimal to <= 1e-12
    f6 = ts["fsrs6"]
    check_close("fsrs6_factor", oracle_fsrs6_factor(FSRS6_W), f6["factor"], 1e-12, "fsrs6")
    check_close("fsrs6_init_good_S0", FSRS6_W[2], f6["initGoodS0"], 1e-12, "fsrs6")
    check_close("fsrs6_init_good_D0", d0_good, f6["initGoodD0"], 1e-12, "fsrs6")
    check_close("fsrs6_unclipped_d0_easy", d0_easy_raw, f6["unclippedD0Easy"], 1e-12, "fsrs6")
    check_close("fsrs6_R_7_7", r_7_7, f6["rAt7_7"], 1e-12, "fsrs6")
    check_close("fsrs6_R_0_7", D(1), f6["rAt0_7"], 1e-12, "fsrs6")
    check_close("fsrs6_R_12_7", oracle_fsrs6_r(D(12), D(7), FSRS6_W), f6["rAt12_7"], 1e-12, "fsrs6")
    dr_dd, dr_ds = oracle_fsrs6_derivs(D("5.5"), D("12.3"), FSRS6_W)
    check_close("fsrs6_dR_dDelta", dr_dd, f6["derivs55_123"]["dRdDelta"], 1e-12, "fsrs6")
    check_close("fsrs6_dR_dS", dr_ds, f6["derivs55_123"]["dRdS"], 1e-12, "fsrs6")
    check_close("fsrs6_target_interval", oracle_fsrs6_interval(D("0.85"), D(10), FSRS6_W), f6["targetInterval85_10"], 1e-11, "fsrs6")
    check_close("fsrs6_good7_S", s_good_7, f6["good7S"], 1e-11, "fsrs6")
    check_close("fsrs6_good7_D", d_good_7, f6["good7D"], 1e-12, "fsrs6")
    check_close("fsrs6_again7_S", s_again_7, f6["again7S"], 1e-12, "fsrs6")
    check_close("fsrs6_again7_D", d_again_7, f6["again7D"], 1e-12, "fsrs6")
    check_close("fsrs6_hard7_S", s_hard_7, f6["hard7S"], 1e-11, "fsrs6")
    check_close("fsrs6_hard7_D", d_hard_7, f6["hard7D"], 1e-12, "fsrs6")
    check_close("fsrs6_easy7_S", s_easy_7, f6["easy7S"], 1e-11, "fsrs6")
    check_close("fsrs6_easy7_D", d_easy_7, f6["easy7D"], 1e-12, "fsrs6")
    check_close("fsrs6_fail_raw_capped_case", oracle_fsrs6_s_fail_raw(D("0.05"), D(1), D("0.05"), FSRS6_W), f6["failRawCappedCase"], 1e-12, "fsrs6")
    check_close("fsrs6_fail_capped_case", oracle_fsrs6_s_fail(D("0.05"), D(1), D("0.05"), FSRS6_W), f6["failCappedCase"], 1e-12, "fsrs6")
    check_close("fsrs6_short_hard_rust", oracle_fsrs6_s_short(D(10), 2, "rust_fsrs_5_2_0", FSRS6_W), f6["shortTermHardRust"], 1e-12, "fsrs6")
    check_close("fsrs6_short_hard_py", oracle_fsrs6_s_short(D(10), 2, "py_fsrs_main", FSRS6_W), f6["shortTermHardPy"], 1e-12, "fsrs6")
    check_close("fsrs6_short_good_rust", oracle_fsrs6_s_short(D(10), 3, "rust_fsrs_5_2_0", FSRS6_W), f6["shortTermGoodRust"], 1e-12, "fsrs6")
    check_close("fsrs6_short_again_rust", oracle_fsrs6_s_short(D(10), 1, "rust_fsrs_5_2_0", FSRS6_W), f6["shortTermAgainRust"], 1e-12, "fsrs6")
    check_close("fsrs6_surprise_boost", D("2.3065") * (D(1) + D("0.5") * D("0.8")), f6["surpriseBoosted"], 1e-12, "fsrs6")
    cal_loss_exp = -(D("2.5") * D("0.9").ln() + D("1.5") * D("0.85").ln())
    check_close("fsrs6_calibration_loss", cal_loss_exp, f6["calibrationLoss"], 1e-12, "fsrs6")
    r_replay = oracle_fsrs6_r(D(4), FSRS6_W[2], FSRS6_W)
    s_replay_exp = oracle_fsrs6_s_success(FSRS6_W[2], d0_good, r_replay, 3, FSRS6_W)
    check_close("fsrs6_replay_resolved_S", s_replay_exp, f6["replayResolvedS"], 1e-11, "fsrs6")

    # ---- 2. Errata & Historical Curves (MATH-033, MATH-034) ----
    r_note_7_7 = d_pow(D(1) + D(7) / (D(9) * D(7)), D("-0.5"))
    r_note_14_7 = d_pow(D(1) + D(14) / (D(9) * D(7)), D("-0.5"))
    check_close("spec_6.3_R_note_S_S_rounded", r_note_7_7, 0.948683, 1e-6, "spec_numeric_example")
    check_close("errata_R_note_7_7", r_note_7_7, ts["errata"]["rNote7_7"], 1e-12, "errata")
    check_close("errata_R_4_7_7", D("0.9"), ts["errata"]["r4_7_7"], 1e-12, "errata")
    check_close("errata_R_4.5_7_7", D("0.9"), ts["errata"]["r45_7_7"], 1e-12, "errata")
    check_close("errata_R_note_14_7", r_note_14_7, ts["errata"]["rNote14_7"], 1e-12, "errata")

    # ---- 3. Pinned 34-param FSRS-7 (MATH-047) ----
    f7_s1 = oracle_fsrs7_step(None, 3, D(0), FSRS7_W)
    f7_c0 = oracle_fsrs7_curve(D(0), f7_s1[0], f7_s1[1], f7_s1[2], FSRS7_W)
    f7_c35 = oracle_fsrs7_curve(D("3.5"), f7_s1[0], f7_s1[1], f7_s1[2], FSRS7_W)
    f7_s2 = oracle_fsrs7_step(f7_s1, 3, D("3.5"), FSRS7_W)
    f7_s3 = oracle_fsrs7_step(f7_s2, 1, D("10.25"), FSRS7_W)
    f7_s4 = oracle_fsrs7_step(f7_s3, 2, D("1.5"), FSRS7_W)
    f7_i90 = oracle_fsrs7_interval(D("0.9"), f7_s2, FSRS7_W)
    f7_i80 = oracle_fsrs7_interval(D("0.8"), f7_s2, FSRS7_W)

    f7 = ts["fsrs7"]
    check_close("fsrs7_init_sLong", f7_s1[0], f7["init"]["stabilityLong"], 1e-12, "fsrs7")
    check_close("fsrs7_init_sShort", f7_s1[1], f7["init"]["stabilityShort"], 1e-12, "fsrs7")
    check_close("fsrs7_init_D", f7_s1[2], f7["init"]["difficulty"], 1e-12, "fsrs7")
    check_close("fsrs7_curve0_retention", f7_c0["retention"], f7["curve0"]["retention"], 1e-12, "fsrs7")
    check_close("fsrs7_curve35_rShort", f7_c35["rShort"], f7["curve35"]["rShort"], 1e-12, "fsrs7")
    check_close("fsrs7_curve35_rLong", f7_c35["rLong"], f7["curve35"]["rLong"], 1e-12, "fsrs7")
    check_close("fsrs7_curve35_retention", f7_c35["retention"], f7["curve35"]["retention"], 1e-12, "fsrs7")
    check_close("fsrs7_step2_sLong", f7_s2[0], f7["step2"]["stabilityLong"], 1e-11, "fsrs7")
    check_close("fsrs7_step2_sShort", f7_s2[1], f7["step2"]["stabilityShort"], 1e-11, "fsrs7")
    check_close("fsrs7_step2_D", f7_s2[2], f7["step2"]["difficulty"], 1e-12, "fsrs7")
    check_close("fsrs7_step3_lapse_sLong", f7_s3[0], f7["step3Lapse"]["stabilityLong"], 1e-11, "fsrs7")
    check_close("fsrs7_step3_lapse_sShort", f7_s3[1], f7["step3Lapse"]["stabilityShort"], 1e-11, "fsrs7")
    check_close("fsrs7_step3_lapse_D", f7_s3[2], f7["step3Lapse"]["difficulty"], 1e-12, "fsrs7")
    check_close("fsrs7_step4_hard_sLong", f7_s4[0], f7["step4Hard"]["stabilityLong"], 1e-11, "fsrs7")
    check_close("fsrs7_step4_hard_sShort", f7_s4[1], f7["step4Hard"]["stabilityShort"], 1e-11, "fsrs7")
    check_close("fsrs7_step4_hard_D", f7_s4[2], f7["step4Hard"]["difficulty"], 1e-12, "fsrs7")
    check_exact("fsrs7_replay_matches_step4", True, f7["replayedMatchesStep4"], "fsrs7")
    check_close("fsrs7_bisect_interval_90", f7_i90, f7["interval90"]["intervalDays"], 1e-6, "fsrs7_bisection")
    check_close("fsrs7_bisect_achieved_90", D("0.9"), f7["interval90"]["achievedRetention"], 1e-9, "fsrs7_bisection")
    check_close("fsrs7_bisect_interval_80", f7_i80, f7["interval80"]["intervalDays"], 1e-6, "fsrs7_bisection")
    check_close("fsrs7_bisect_achieved_80", D("0.8"), f7["interval80"]["achievedRetention"], 1e-9, "fsrs7_bisection")

    # ---- 4. Segmentation, BOCPD & Information/Belief ----
    sb = ts["segmentationAndBelief"]
    dot_td = D(1 * 4 + 2 * (-1) + 3 * 2)
    cos_td = dot_td / ((D(14).sqrt()) * (D(21).sqrt()))
    check_close("topic_distance", (D(1) - cos_td) / D(2), sb["topicDist"], 1e-12, "segmentation")
    b_lin = D("-1.8") + D("2.1") * D("0.72") + D("0.45") * (D(1) + D(2400) / D(600)).ln() + D("1.4") * D("0.85") + D("0.6") * D("0.4")
    check_close("boundary_logit", b_lin, sb["boundary"]["logit"]["value"], 1e-12, "segmentation")
    check_close("boundary_prob", d_sigmoid(b_lin), sb["boundary"]["probability"]["value"], 1e-12, "segmentation")

    py_bocpd = oracle_bocpd_sequence(bocpd_seq, h=0.05)
    for py_s, ts_s in zip(py_bocpd, sb["bocpdTrace"]):
        check_close(f"bocpd_step_{py_s['stepIndex']}_cpProb", py_s["cpProb"], ts_s["cpProb"], 1e-10, "bocpd")
        check_exact(f"bocpd_step_{py_s['stepIndex']}_mapR", py_s["mapRunLength"], ts_s["mapRunLength"], "bocpd")
    check_exact("bocpd_step_change_spike_gt_0.9", True, sb["bocpdTrace"][15]["cpProb"] > 0.9, "bocpd")

    check_close("shannon_bits", D(3), sb["shannonBits"], 1e-12, "information")
    check_close("shannon_nats", -D("0.2").ln(), sb["shannonNats"], 1e-12, "information")
    check_close("length_norm_nll_bits", D(2), sb["lengthNormNll"], 1e-12, "information")
    kl_exp = (
        D("0.7") * (D("0.7") / D("0.4")).ln()
        + D("0.2") * (D("0.2") / D("0.4")).ln()
        + D("0.1") * (D("0.1") / D("0.2")).ln()
    )
    check_close("bayesian_surprise_kl", kl_exp, sb["klNats"], 1e-12, "information")
    bp_exp = (D("0.85") * D("0.25")) / (D("0.85") * D("0.25") + D("0.15") * D("0.75"))
    check_close("bayesian_posterior", bp_exp, sb["bayesPost"], 1e-12, "belief")
    lo_exp = D("0.5") + D("0.8") * D("3.5").ln() + D("1.0") * D("0.5").ln()
    check_close("log_odds_update_L", lo_exp, sb["logOddsUpdated"]["logOdds"]["value"], 1e-12, "belief")
    check_close("log_odds_update_p", d_sigmoid(lo_exp), sb["logOddsUpdated"]["probability"]["value"], 1e-12, "belief")
    check_close("temp_scale", d_sigmoid(D("2.4") / D("1.6")), sb["tempScaled"], 1e-12, "belief")
    check_close("beta_bernoulli_mean", D(7) / D(12), sb["betaUpdated"]["mean"], 1e-12, "belief")
    check_exact("bitemporal_current_visible", True, sb["bitemporalCurrent"], "bitemporal")
    check_exact("bitemporal_past_not_visible", False, sb["bitemporalPastKnowledge"], "bitemporal")

    # ---- 5. Retrieval, Section 24.4 RRF & Exact Matrix-Inverse PPR ----
    ret = ts["retrieval"]
    idf_pg = (D(1) + (D(1000) - D(37) + D("0.5")) / (D(37) + D("0.5"))).ln()
    idf_idx = (D(1) + (D(1000) - D(120) + D("0.5")) / (D(120) + D("0.5"))).ln()
    lnorm = D(1) - D("0.75") + D("0.75") * (D(42) / D(50))
    bm25_exp = (
        idf_pg * (D(3) * D("2.2") / (D(3) + D("1.2") * lnorm))
        + idf_idx * (D(1) * D("2.2") / (D(1) + D("1.2") * lnorm))
    )
    check_close("bm25_idf", idf_pg, ret["bm25Idf"], 1e-12, "retrieval")
    check_close("bm25_score", bm25_exp, ret["bm25"], 1e-12, "retrieval")
    cos_exp = D(1 * 2 + (-2) * 1 + 3 * (-1) + 4 * 5) / (D(30).sqrt() * D(31).sqrt())
    check_close("dense_cosine", cos_exp, ret["cosine"], 1e-12, "retrieval")
    check_close("mrl_dim0", D("0.6"), ret["mrl2"][0], 1e-12, "retrieval")
    check_close("mrl_dim1", D("0.8"), ret["mrl2"][1], 1e-12, "retrieval")

    # Spec Section 24.4 exact numbers
    s_a_60 = D(2) / D(61)
    s_b_60 = D(1) / D(75) + D(1) / D(78)
    check_close("spec_24.4_sA_rounded", s_a_60, 0.032787, 1e-6, "spec_numeric_example")
    check_close("spec_24.4_sB_rounded", s_b_60, 0.026154, 1e-6, "spec_numeric_example")
    check_close("spec_24.4_sA_RA_rounded", s_a_60 * D("0.25"), 0.008197, 1e-6, "spec_numeric_example")
    check_close("spec_24.4_sB_RB_rounded", s_b_60 * D("0.95"), 0.024846, 1e-6, "spec_numeric_example")

    check_close("rrf60_A", s_a_60, ret["rrf60A"], 1e-12, "retrieval")
    check_close("rrf60_B", s_b_60, ret["rrf60B"], 1e-12, "retrieval")
    check_close("rrf30_A", D(2) / D(31), ret["rrf30A"], 1e-12, "retrieval")
    check_close("rrf30_B", D(1) / D(45) + D(1) / D(48), ret["rrf30B"], 1e-12, "retrieval")
    check_close("fsrs_gate_raw_A", s_a_60 * D("0.25"), ret["exGateA"], 1e-12, "retrieval")
    check_close("fsrs_gate_raw_B", s_b_60 * D("0.95"), ret["exGateB"], 1e-12, "retrieval")
    check_close("fsrs_gate_floor_A", s_a_60 * d_pow(D("0.4") + D("0.6") * D("0.25"), D("0.25")), ret["exFloorA"], 1e-12, "retrieval")
    check_close("fsrs_gate_floor_B", s_b_60 * d_pow(D("0.4") + D("0.6") * D("0.95"), D("0.25")), ret["exFloorB"], 1e-12, "retrieval")
    check_close("reranker_yes_no_diff", D("4.5"), ret["yesNo"]["logitDiff"]["value"], 1e-12, "retrieval")
    check_close("reranker_yes_no_proxy", d_sigmoid(D("4.5")), ret["yesNo"]["proxyRelevance"]["value"], 1e-12, "retrieval")
    # Late interaction: q0=[1,2] -> max([1.5, 0, 0])=1.5; q1=[-1,3] -> max([1.0, -5, 5])=5.0 -> 6.5
    check_close("late_interaction", D("6.5"), ret["lateInteraction"], 1e-12, "retrieval")
    mf_exp = D("1.1") * D("0.82") + D("0.5") * D("-0.15") + D("0.4") * D("0.9") - D("0.2") * D("0.3")
    check_close("multi_feature_rank", mf_exp, ret["multiFeature"], 1e-12, "retrieval")

    ppr_exact = oracle_ppr_exact(
        4,
        [(0, 1, D(2)), (0, 2, D(1)), (1, 2, D(1)), (1, 3, D(3)), (2, 0, D(1))],
        [D("0.7"), D("0.3"), D(0), D(0)],
        D("0.65"),
    )
    for i in range(4):
        check_close(f"ppr_exact_vs_iterative_n{i}", ppr_exact[i], ret["pprConverged"][f"n{i}"], 1e-10, "ppr")
    check_exact("ppr_converged_status", "converged", ret["pprConvergedStatus"], "ppr")
    check_exact("ppr_truncated_status", "truncated_approx", ret["pprTruncatedStatus"], "ppr")

    check_exact("ctx01_memory_budget", 8192 - 600 - 250 - 350 - 900 - 2048 - 128, ret["budget"]["memoryBudgetTokens"], "context")
    check_exact("math079_request_budget_fits", True, ret["reqBudget"]["fits"], "context")
    check_close("compression_proxy_loss", D("0.005") * D(350) + D(4) * D(2) + D(9) * D(1), ret["compressionLoss"], 1e-12, "context")
    check_exact("mmr_selected_ids", ["d1", "d3"], ret["mmrIds"], "context")
    # Independent Python density-greedy coverage solver in 50-digit Decimal
    cov_cands = [
        ("c1", D(120), {"s1": D("0.9"), "s2": D("0.2")}, D("0.5")),
        ("c2", D(80), {"s1": D("0.3"), "s2": D("0.95")}, D("0.4")),
        ("c3", D(150), {"s1": D("0.8"), "s2": D("0.8")}, D("0.6")),
    ]
    cov_reqs = {"s1": D("2.0"), "s2": D("1.5")}
    cov_mu = D("0.25")
    cov_budget = D(220)

    def cov_util(sel):
        total = D(0)
        for sid, w_s in cov_reqs.items():
            total += w_s * max((c[2].get(sid, D(0)) for c in sel), default=D(0))
        total += cov_mu * sum((c[3] for c in sel), D(0))
        return total

    chosen_cov = []
    rem_cov = list(cov_cands)
    used_tok = D(0)
    cur_u = D(0)
    while rem_cov:
        best_c = None
        best_ratio = D(-1)
        for c in rem_cov:
            if used_tok + c[1] > cov_budget:
                continue
            gain = cov_util(chosen_cov + [c]) - cur_u
            if gain <= 0:
                continue
            ratio = gain / c[1]
            if best_c is None or ratio > best_ratio or (ratio == best_ratio and c[0] < best_c[0]):
                best_c = c
                best_ratio = ratio
        if best_c is None:
            break
        chosen_cov.append(best_c)
        rem_cov.remove(best_c)
        used_tok += best_c[1]
        cur_u = cov_util(chosen_cov)

    check_exact("coverage_selected_ids", [c[0] for c in chosen_cov], ret["coverageSelectedIds"], "context")
    check_close("coverage_utility", cur_u, ret["coverageUtility"], 1e-12, "context")
    check_close("coverage_empty_set", D(0), ret["coverageEmpty"], 1e-12, "context")

    # ---- 6. Attribution, Decision Theory, Off-Policy Eval, Calibration & EVAL ----
    ae = ts["attributionAndEval"]
    check_close("utility_ema", D("0.8") * D("0.3") + D("0.2") * D("-0.7"), ae["utilityEma"], 1e-12, "attribution")
    check_close("loo_contribution", D("0.35"), ae["loo"], 1e-12, "attribution")

    def py_game(s: set[str]) -> Decimal:
        v = D(0)
        if "m1" in s and "m2" in s:
            v += D("1.2")
        if "m2" in s and "m3" in s:
            v += D("0.6")
        if "m1" in s:
            v += D("0.3")
        if "m3" in s:
            v += D("0.4")
        if "m1" in s and "m2" in s and "m3" in s:
            v += D("0.5")
        return v

    py_shap = oracle_shapley_permutations(["m1", "m2", "m3"], py_game)
    for k, exp_v in py_shap.items():
        check_close(f"shapley_{k}", exp_v, ae["shapley"][k], 1e-12, "attribution")
    check_close("shapley_efficiency", D(0), ae["shapleyEfficiencyResidual"], 1e-12, "attribution")

    # POMDP 3-state independent verification
    b = [D("0.3"), D("0.5"), D("0.2")]
    t_mat = [[D("0.7"), D("0.2"), D("0.1")], [D("0.1"), D("0.6"), D("0.3")], [D("0.2"), D("0.3"), D("0.5")]]
    o_lik = [D("0.8"), D("0.25"), D("0.4")]
    unnorm = [o_lik[sp] * sum(t_mat[s][sp] * b[s] for s in range(3)) for sp in range(3)]
    z_obs = sum(unnorm)
    for sp in range(3):
        check_close(f"pomdp_posterior_{sp}", unnorm[sp] / z_obs, ae["pomdp"]["posterior"][sp], 1e-12, "decision")

    # Discrete VOI independent verification
    prior_voi = [D("0.4"), D("0.6")]
    u_mat = [[D(12), D(-2)], [D(-4), D(10)], [D(3), D(3)]]
    obs_mod = [[D("0.85"), D("0.15")], [D("0.15"), D("0.85")]]
    base_eu = max(sum(prior_voi[s] * row[s] for s in range(2)) for row in u_mat)
    post_eu = D(0)
    for z in range(2):
        pz = sum(prior_voi[s] * obs_mod[z][s] for s in range(2))
        bz = [prior_voi[s] * obs_mod[z][s] / pz for s in range(2)]
        post_eu += pz * max(sum(bz[s] * row[s] for s in range(2)) for row in u_mat)
    check_close("voi_net", post_eu - base_eu - D("0.75"), ae["voi"]["voi"], 1e-12, "decision")
    check_close("voi_gross", post_eu - base_eu, ae["voi"]["grossInformationValue"], 1e-12, "decision")

    ips_exp = (D("0.7") / D("0.35") * D("1.2") + D("0.2") / D("0.5") * D("-0.4") + D("0.9") / D("0.45") * D("0.8")) / D(3)
    check_close("ips_estimate", ips_exp, ae["ips"]["estimate"], 1e-12, "off_policy")
    check_close("ips_clipped_estimate", (D(4) * D(2) + D(1) * D(1)) / D(2), ae["ipsClipped"]["estimate"], 1e-12, "off_policy")
    check_exact("ips_clipped_count", 1, ae["ipsClipped"]["clippedCount"], "off_policy")
    check_exact("ips_clipped_threshold_reported", 4.0, ae["ipsClipped"]["clippingThreshold"], "off_policy")
    dr_exp = (
        (D("0.85") + (D("0.7") / D("0.35")) * (D("1.2") - D("1.0")))
        + (D("0.6") + (D("0.2") / D("0.5")) * (D("-0.4") - D("0.1")))
        + (D("0.7") + (D("0.9") / D("0.45")) * (D("0.8") - D("0.75")))
    ) / D(3)
    check_close("dr_estimate", dr_exp, ae["dr"]["estimate"], 1e-12, "off_policy")

    check_exact("model_routing_selected", "m_mid", ae["routing"]["selected"]["modelId"], "decision")
    rp_exp = (D("1.2") * D("0.9") + D("0.8") * D("0.7") + D("1.5") * D("0.8") + D("0.6") * D("0.5")) / (D("2.4") + D("0.1"))
    check_close("replay_priority", rp_exp, ae["replayPriority"], 1e-12, "lifecycle")

    brier_exp = (D("0.1") ** 2 + D("0.7") ** 2 + D("0.3") ** 2 + D("0.9") ** 2) / D(4)
    nll_exp = -(D("0.9").ln() + D("0.3").ln() + D("0.7").ln() + D("0.1").ln()) / D(4)
    check_close("brier_score", brier_exp, ae["brier"], 1e-12, "calibration")
    check_close("binary_nll", nll_exp, ae["nll"], 1e-12, "calibration")
    check_close("ece_uniform", (D("0.9") + D("0.3") + D("0.7") + D("0.1")) / D(4), ae["eceUniform"], 1e-12, "calibration")

    check_close("recall_at_3", D(2) / D(3), ae["recallDefined"]["value"], 1e-12, "eval")
    check_exact("recall_empty_gold_status", "not_applicable_abstention", ae["recallEmptyGold"]["status"], "eval")
    check_exact("recall_empty_gold_value", None, ae["recallEmptyGold"]["value"], "eval")
    check_close("mrr", (D(1) / D(3) + D(1) + D(0)) / D(3), ae["mrr"], 1e-12, "eval")
    dcg3_exp = D(7) / (D(2).ln() / D(2).ln()) + D(3) / (D(3).ln() / D(2).ln()) + D(1) / (D(4).ln() / D(2).ln())
    check_close("dcg_at_3", dcg3_exp, ae["dcg3"], 1e-12, "eval")
    ndcg_num = D(1) / D(1) + D(7) / (D(3).ln() / D(2).ln()) + D(3) / D(2)
    check_close("ndcg_at_3", ndcg_num / dcg3_exp, ae["ndcg3"]["value"], 1e-12, "eval")
    check_exact("fact_pr_zero_precision_na", "na", ae["factPRZero"]["precision"]["status"], "eval")
    check_exact("fact_pr_zero_recall_na", "na", ae["factPRZero"]["recall"]["status"], "eval")
    check_close("fact_pr_defined_precision", D("0.7"), ae["factPRDefined"]["precision"]["value"], 1e-12, "eval")
    check_close("fact_pr_defined_recall", D("0.875"), ae["factPRDefined"]["recall"]["value"], 1e-12, "eval")
    check_exact("selective_zero_cov_risk_na", "na", ae["selectiveZeroCov"]["selectiveRisk"]["status"], "eval")
    check_close("selective_partial_cov", D("0.75"), ae["selectivePartial"]["coverage"], 1e-12, "eval")
    check_close("selective_partial_risk", D(1) / D(3), ae["selectivePartial"]["selectiveRisk"]["value"], 1e-12, "eval")

    # ---- 7. Operations & Spec Table 9.8.1 / Section 9.6.3 Numbers ----
    ops = ts["operations"]
    gib = D(1024 ** 3)
    check_exact("ops_dense_1M_1024_bytes", 4096000000, ops["dense1M1024"]["bytes"], "operations")
    check_close("spec_9.6.3_dense_gib", D(4096000000) / gib, ops["dense1M1024"]["gibibytesBinary"], 1e-12, "operations")
    check_close("spec_9.8.1_0.6B_bf16_gib", D("0.6e9") * D(2) / gib, ops["gpu06B_bf16"], 1e-12, "operations")
    check_close("spec_9.8.1_4B_bf16_gib", D("4e9") * D(2) / gib, ops["gpu4B_bf16"], 1e-12, "operations")
    check_close("spec_9.8.1_9B_bf16_gib", D("9e9") * D(2) / gib, ops["gpu9B_bf16"], 1e-12, "operations")
    check_close("spec_9.8.1_27B_bf16_gib", D("27e9") * D(2) / gib, ops["gpu27B_bf16"], 1e-12, "operations")
    check_close("spec_9.8.1_27B_4bit_gib", D("27e9") * D("0.5") / gib, ops["gpu27B_4bit"], 1e-12, "operations")
    check_exact("ops_kv_bytes", 2 * 24 * 2 * 8192 * 8 * 128 * 2, ops["kvBytes"], "operations")
    cost_exp = D("0.0006") + D(2) * (D("0.003") + D("0.0018")) + D("0.006")
    check_close("ops_task_avg_cost", cost_exp, ops["taskAvgCost"], 1e-12, "operations")
    check_close("ops_littles_law", D("6.3"), ops["littles"], 1e-12, "operations")
    check_exact("ops_critical_path_ms", 18 + 12 + 41 + 55 + 9, ops["criticalPathMs"], "operations")
    check_close("ops_backoff_ms", D(1200) * D("1.25"), ops["backoff"], 1e-12, "operations")

    # ---- 8. Orsus Memory v2: WritePolicy Salience, MemR3, Multi-layer RRF, Temporal ----
    v2 = ts["v2"]
    sal = v2["salience"]
    check_close("v2_novelty_from_cos_028", (D(1) - D("0.28")) / D(2), sal["noveltyFromCos028"], 1e-12, "v2_salience")

    # Case A: noModel (w_nov=0.3, w_surp=0.25, w_struct=0.25 => denom=0.8; role=user => 1.0)
    struct_base_a = (D("0.45") * D("0.7") + D("0.3") * D("0.4") + D("0.25") * D("0.6")) / (D("0.45") + D("0.3") + D("0.25"))
    struct_score_a = struct_base_a * D("1.0")
    denom_a = D("0.3") + D("0.25") + D("0.25")
    base_sal_a = (D("0.3") * D("0.62") + D("0.25") * D("0.48") + D("0.25") * struct_score_a) / denom_a
    check_close("v2_salience_no_model_score", base_sal_a, sal["noModel"]["score"]["value"], 1e-12, "v2_salience")
    check_close("v2_salience_no_model_struct", struct_score_a, sal["noModel"]["breakdown"]["structuralScore"], 1e-12, "v2_salience")
    check_exact("v2_salience_no_model_action", "encode_episode", sal["noModel"]["action"], "v2_salience")
    check_exact("v2_salience_no_model_consolidate", True, sal["noModel"]["shouldConsolidate"], "v2_salience")

    # Case B: withModel (denom=1.0; role=tool => 0.9)
    struct_base_b = (D("0.45") * D("0.85") + D("0.3") * D("0.5") + D("0.25") * D("0.72")) / (D("0.45") + D("0.3") + D("0.25"))
    struct_score_b = struct_base_b * D("0.9")
    denom_b = D("0.3") + D("0.25") + D("0.25") + D("0.2")
    base_sal_b = (D("0.3") * D("0.74") + D("0.25") * D("0.66") + D("0.25") * struct_score_b + D("0.2") * D("0.88")) / denom_b
    check_close("v2_salience_with_model_score", base_sal_b, sal["withModel"]["score"]["value"], 1e-12, "v2_salience")
    check_close("v2_salience_with_model_term", (D("0.2") * D("0.88")) / denom_b, sal["withModel"]["breakdown"]["modelProbabilityTerm"], 1e-12, "v2_salience")
    check_exact("v2_salience_with_model_action", "propose_fact", sal["withModel"]["action"], "v2_salience")

    check_exact("v2_salience_low_action", "keep_raw", sal["low"]["action"], "v2_salience")
    check_exact("v2_salience_defer_action", "defer", sal["defer"]["action"], "v2_salience")
    check_close("v2_salience_directive_floor", D("0.85"), sal["directive"]["score"]["value"], 1e-12, "v2_salience")
    check_exact("v2_salience_directive_action", "propose_fact", sal["directive"]["action"], "v2_salience")
    check_exact("v2_salience_ignored_action", "ignore_derived", sal["ignored"]["action"], "v2_salience")
    check_exact("v2_salience_ignored_consolidate", False, sal["ignored"]["shouldConsolidate"], "v2_salience")
    check_exact("v2_salience_local_only_action", "keep_raw", sal["localOnly"]["action"], "v2_salience")

    # MemR3 weighted gap coverage & Stop_k
    m3 = v2["memr3"]
    cov1_w = (D("2.5") * D("0.9") + D("1.5") * D("0.35") + D("1.0") * D(0)) / (D("2.5") + D("1.5") + D("1.0"))
    cov1_req = (D("2.5") * D("0.9") + D("1.5") * D("0.35")) / (D("2.5") + D("1.5"))
    cov2_w = (D("2.5") * D("0.9") + D("1.5") * D("0.85") + D("1.0") * D("0.6")) / (D("2.5") + D("1.5") + D("1.0"))
    cov2_req = (D("2.5") * D("0.9") + D("1.5") * D("0.85")) / (D("2.5") + D("1.5"))
    check_close("v2_memr3_cov1_weighted", cov1_w, m3["covRound1"]["weightedCoverage"]["value"], 1e-12, "v2_memr3")
    check_close("v2_memr3_cov1_required", cov1_req, m3["covRound1"]["requiredCoverage"]["value"], 1e-12, "v2_memr3")
    check_exact("v2_memr3_cov1_gaps", ["time_constraint"], m3["covRound1"]["unresolvedRequiredSlotIds"], "v2_memr3")
    check_close("v2_memr3_cov2_weighted", cov2_w, m3["covRound2"]["weightedCoverage"]["value"], 1e-12, "v2_memr3")
    check_close("v2_memr3_cov2_required", cov2_req, m3["covRound2"]["requiredCoverage"]["value"], 1e-12, "v2_memr3")
    check_exact("v2_memr3_cov2_all_resolved", True, m3["covRound2"]["allRequiredResolved"], "v2_memr3")
    check_exact("v2_memr3_cov_empty_na", None, m3["covEmpty"]["weightedCoverage"]["value"], "v2_memr3")
    check_close("v2_memr3_progress_delta", cov2_w - cov1_w, m3["progress"]["coverageDelta"], 1e-12, "v2_memr3")
    check_exact("v2_memr3_progress_stall_reset", 0, m3["progress"]["nextStallRounds"], "v2_memr3")
    check_exact("v2_memr3_stop_expand_flag", False, m3["stopExpand"]["stop"], "v2_memr3")
    check_exact("v2_memr3_stop_expand_action", "expand_source", m3["stopExpand"]["recommendedAction"], "v2_memr3")
    check_exact("v2_memr3_stop_answer_flag", True, m3["stopAnswer"]["stop"], "v2_memr3")
    check_exact("v2_memr3_stop_answer_action", "answer", m3["stopAnswer"]["recommendedAction"], "v2_memr3")
    check_exact("v2_memr3_stop_budget_reasons", ["seconds_exhausted"], m3["stopBudget"]["reasons"], "v2_memr3")
    check_exact("v2_memr3_stop_budget_action", "abstain", m3["stopBudget"]["recommendedAction"], "v2_memr3")

    # Multi-layer RRF with dedup key
    ml = v2["multiLayerRrf"]
    preserve_a = D("1.0") / D(61) + D("0.75") / D(64) + D("1.35") / D(62)
    preserve_b = D("1.0") / D(63) + D("0.75") / D(61)
    check_exact("v2_ml_rrf_preserve_order", ["obs_A", "obs_B"], [e["dedupKey"] for e in ml["preserve"]], "v2_multi_rrf")
    check_close("v2_ml_rrf_preserve_a", preserve_a, ml["preserve"][0]["score"], 1e-12, "v2_multi_rrf")
    check_close("v2_ml_rrf_preserve_b", preserve_b, ml["preserve"][1]["score"], 1e-12, "v2_multi_rrf")
    check_exact("v2_ml_rrf_preserve_rep_a", "fA", ml["preserve"][0]["representativeId"], "v2_multi_rrf")
    check_exact("v2_ml_rrf_preserve_layers_a", ["L0", "L1", "L2"], ml["preserve"][0]["contributingLayers"], "v2_multi_rrf")

    # Compact after dedup with k=30: obs_A ranks (1, 2, 1), obs_B ranks (2, 1)
    compact_a = D("1.0") / D(31) + D("0.75") / D(32) + D("1.35") / D(31)
    compact_b = D("1.0") / D(32) + D("0.75") / D(31)
    check_close("v2_ml_rrf_compact_a", compact_a, ml["compact"][0]["score"], 1e-12, "v2_multi_rrf")
    check_close("v2_ml_rrf_compact_b", compact_b, ml["compact"][1]["score"], 1e-12, "v2_multi_rrf")
    check_exact("v2_ml_rrf_compact_ranks_b", {"l0_bm25": 2, "l1_episode": 1}, ml["compact"][1]["listRanks"], "v2_multi_rrf")

    # Chronological supersession ordering & Ch. 24.3 bitemporal timeline
    tmp = v2["temporal"]
    check_exact(
        "v2_temporal_past1501",
        [
            {"id": "F1-r1", "status": "current_latest", "visible": True},
            {"id": "F1-r2", "status": "not_yet_recorded", "visible": False},
            {"id": "F2-r1", "status": "not_yet_recorded", "visible": False},
        ],
        tmp["past1501"],
        "v2_temporal",
    )
    check_exact(
        "v2_temporal_current1505",
        [
            {"id": "F1-r1", "status": "superseded", "visible": False},
            {"id": "F1-r2", "status": "earlier", "visible": False},
            {"id": "F2-r1", "status": "current_latest", "visible": True},
        ],
        tmp["current1505"],
        "v2_temporal",
    )
    check_exact(
        "v2_temporal_future_and_null",
        [
            {"id": "F1-r1", "status": "superseded"},
            {"id": "F1-r2", "status": "earlier"},
            {"id": "F2-r1", "status": "current_latest"},
            {"id": "future_plan", "status": "scheduled_future"},
            {"id": "undated", "status": "earlier"},
        ],
        tmp["withFutureAndNull"],
        "v2_temporal",
    )
    check_exact("v2_temporal_nulls_first_cmp", -1, tmp["nullsFirstCmp"], "v2_temporal")
    check_exact("v2_temporal_fallback_cmp", 1, tmp["fallbackCmp"], "v2_temporal")
    check_exact("v2_temporal_asof_current_f2", True, tmp["asOfCurrentF2"], "v2_temporal")

    # ---- 9. Guard & Boundary Error-Code Enforcement ----
    g = ts["guards"]
    check_exact("guard_erratum_blocked", "ERRATUM_BLOCKED_IN_PRODUCTION", g["erratumBlockedProduction"], "guards")
    check_exact("guard_negative_activation_gate", "NEGATIVE_SCORE_FOR_ACTIVATION_GATE", g["negativeActivationGate"], "guards")
    check_exact("guard_kl_invalid_support", "INVALID_SUPPORT", g["klInvalidSupport"], "guards")
    check_exact("guard_ips_zero_propensity", "INVALID_SUPPORT", g["ipsZeroPropensity"], "guards")
    check_exact("guard_negative_fsrs_interval", "INVALID_INTERVAL", g["negativeFsrsInterval"], "guards")
    check_exact("guard_surprise_boost_disabled", "EXPERIMENTAL_FLAG_DISABLED", g["surpriseBoostDisabled"], "guards")
    check_exact("guard_unauthorized_ppr_node", "OUT_OF_DOMAIN", g["unauthorizedPprNode"], "guards")
    check_exact("guard_contradicts_ppr_edge", "INVALID_PARAMETERS", g["contradictsPprEdge"], "guards")
    check_exact("guard_v2_salience_zero_weights", "EMPTY_DENOMINATOR", g["salienceZeroBaseWeights"], "guards")
    check_exact("guard_v2_salience_inverted_thresholds", "INVALID_PARAMETERS", g["salienceInvertedThresholds"], "guards")
    check_exact("guard_v2_salience_late_interaction", "OUT_OF_DOMAIN", g["salienceLateInteractionNovelty"], "guards")
    check_exact("guard_v2_memr3_unexpanded_gt_acquired", "OUT_OF_DOMAIN", g["memr3UnexpandedExceedsAcquired"], "guards")
    check_exact("guard_v2_multi_rrf_empty_dedup", "INVALID_PARAMETERS", g["multiLayerRrfEmptyDedupKey"], "guards")
    check_exact("guard_v2_temporal_inverted_interval", "INVALID_INTERVAL", g["temporalInvertedValidInterval"], "guards")

    max_err_by_cat: dict[str, float] = {}
    for c in checks:
        if "absError" in c:
            cat = c["category"]
            max_err_by_cat[cat] = max(max_err_by_cat.get(cat, 0.0), float(c["absError"]))

    report = {
        "oraclePrecisionDigits": 50,
        "pinnedReferences": {
            "fsrs6RustCrate": {
                "crate": "fsrs",
                "version": "5.2.0",
                "archiveSha256": "cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e",
                "parameterFingerprint": f6["fingerprint"],
            },
            "fsrs7Upstream": {
                "repository": "open-spaced-repetition/srs-benchmark",
                "path": "models/fsrs_v7.py",
                "commitSha": "b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2",
                "fileSha256": "b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e",
                "parameterFingerprint": f7["fingerprint"],
            },
        },
        "tolerancePolicy": {
            "closedFormAlgebraicF64": 1e-12,
            "compoundMultiStepF64": 1e-11,
            "iterativePprVsExactInverse": 1e-10,
            "bocpdLogSpacePosterior": 1e-10,
            "fsrs7BisectionRetentionResidual": 1e-9,
            "fsrs7BisectionIntervalDays": 1e-6,
            "specPrinted6DecimalExamples": 1e-6,
        },
        "summary": {
            "totalChecks": len(checks),
            "passedChecks": len(checks) - len(failures),
            "failedChecks": len(failures),
            "maxAbsErrorByCategory": max_err_by_cat,
        },
        "failures": failures,
        "checks": checks,
    }

    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print(f"Independent Math Oracle Verification: {report['summary']['passedChecks']}/{report['summary']['totalChecks']} PASSED")
    for cat, max_e in sorted(max_err_by_cat.items()):
        print(f"  [{cat}] max_abs_err = {max_e:.3e}")

    if failures:
        print("\nFAILURES:", file=sys.stderr)
        for fail in failures:
            print(f"  - {fail['name']}: expected={fail['expected']} actual={fail['actual']}", file=sys.stderr)
        return 1

    print(f"Report written to {report_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
