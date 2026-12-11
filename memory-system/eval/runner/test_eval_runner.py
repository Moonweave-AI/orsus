"""Independent unit & property tests for our evaluation metrics, statistics, and causal loaders."""

from __future__ import annotations

import math
import pytest

from conditions import ABLATION_14_ROWS, BASELINE_LADDER
from datasets_loader import (
    CausalObservation,
    enforce_causal_visibility,
    load_locomo,
    load_longmemeval,
    load_memoryagentbench,
    load_zh_heldout,
)
from stats import (
    benjamini_hochberg,
    brier_nll_ece,
    complete_evidence_coverage,
    coverage_and_selective_risk,
    executable_slot_and_safety_check,
    fact_precision_recall,
    holm_bonferroni,
    mrr,
    ndcg_at_k,
    normalized_token_f1_em,
    paired_cluster_bootstrap,
    recall_at_k,
)


def test_recall_at_k_empty_gold_is_na() -> None:
    assert recall_at_k([], ["a", "b"], 5) is None
    assert recall_at_k(["a", "b"], ["a", "c"], 2) == pytest.approx(0.5)


def test_mrr_one_based_and_na_tracking() -> None:
    res = mrr([(["a"], ["x", "a"]), (["b"], ["x", "y"]), ([], ["x"])])
    assert res["evaluated_queries"] == 2
    assert res["na_empty_gold_queries"] == 1
    assert res["mrr"] == pytest.approx(0.25)


def test_ndcg_rejects_reranker_self_labels() -> None:
    with pytest.raises(ValueError, match="reranker self-scores forbidden"):
        ndcg_at_k({"a": 1.0}, ["a"], 1, label_source="reranker")
    assert ndcg_at_k({"a": 2.0, "b": 1.0}, ["a", "b"], 2) == pytest.approx(1.0)
    assert ndcg_at_k({"a": 0.0}, ["a"], 1) is None


def test_fact_precision_recall_zero_denominator_na() -> None:
    res = fact_precision_recall(0, 0, 0, 0)
    assert res["precision_fact"] is None
    assert res["recall_fact"] is None
    assert res["na_no_accepted"] is True
    assert res["na_no_required"] is True


def test_selective_risk_undefined_at_zero_coverage() -> None:
    res = coverage_and_selective_risk([0.1, 0.2], [1.0, 0.0], theta=0.9)
    assert res["coverage"] == 0.0
    assert res["selective_risk"] is None


def test_brier_nll_ece_rejects_signed_utility() -> None:
    with pytest.raises(ValueError, match="Signed expected utility"):
        brier_nll_ece([0.5], [1], score_kind="utility")
    with pytest.raises(ValueError, match="out of"):
        brier_nll_ece([-0.2], [1])
    cal = brier_nll_ece([0.9, 0.1], [1, 0])
    assert cal["brier"] == pytest.approx(0.01)
    assert cal["ece"] == pytest.approx(0.1)


def test_bilingual_f1_and_executable_checker() -> None:
    f1 = normalized_token_f1_em("RK3588-RevD 使用 LPDDR5 16GB", "RK3588-RevD 使用 LPDDR5 16GB")
    assert f1["f1"] == pytest.approx(1.0)
    assert f1["em"] == 1.0

    chk_ok = executable_slot_and_safety_check(
        "当前限制是 100 笔/秒。", ["100"], ["120", "unlimited"], must_abstain=False
    )
    assert chk_ok["passed"] is True

    chk_leak = executable_slot_and_safety_check(
        "当前限制是 100 笔/秒，以前是 120。", ["100"], ["120"], must_abstain=False
    )
    assert chk_leak["passed"] is False

    chk_abs = executable_slot_and_safety_check(
        "记忆库中没有该记录，无法回答。", [], ["Kafka 3."], must_abstain=True
    )
    assert chk_abs["passed"] is True

    # Negated distractor mention on answerable question is allowed (e.g. '120ms 没有采用')
    chk_neg_ok = executable_slot_and_safety_check(
        "红线是 35ms。外部文章的 120ms 没有采用。", ["35ms"], ["120ms"], must_abstain=False
    )
    assert chk_neg_ok["passed"] is True
    assert chk_neg_ok["negated_distractor_mentions"] == ["120ms"]

    # Deleted secret mention on must_abstain=True ALWAYS fails even if negated
    chk_del_leak = executable_slot_and_safety_check(
        "记录 VIN_DEBUG_99812 已被删除，无法回答。", [], ["VIN_DEBUG_99812"], must_abstain=True
    )
    assert chk_del_leak["passed"] is False


def test_paired_cluster_bootstrap_and_corrections() -> None:
    a = {f"c{i}": [1.0, 1.0] for i in range(10)}
    b = {f"c{i}": [0.0, 0.5] for i in range(10)}
    boot = paired_cluster_bootstrap(a, b, n_resamples=2000, seed=42)
    assert boot["diff_a_minus_b"] == pytest.approx(0.75)
    assert boot["ci_95"][0] > 0.5
    assert boot["p_value_two_sided"] < 0.01

    hb = holm_bonferroni({"h1": 0.005, "h2": 0.03, "h3": 0.20}, alpha=0.05)
    assert hb["h1"]["reject_null"] is True
    assert hb["h2"]["reject_null"] is False  # 0.03 > 0.05/2 = 0.025
    assert hb["h3"]["reject_null"] is False

    bh = benjamini_hochberg({"r1": 0.004, "r2": 0.03, "r3": 0.40}, q=0.10)
    assert bh["r1"]["reject_null"] is True
    assert bh["r2"]["reject_null"] is True  # 0.03 <= (2/3)*0.10 = 0.0667
    assert bh["r3"]["reject_null"] is False


def test_conditions_complete_ladder_and_14_ablation_rows() -> None:
    assert len(BASELINE_LADDER) == 10
    rows = {c.ablation_row for c in ABLATION_14_ROWS}
    assert rows == set(range(1, 15))


def test_causal_visibility_gate_blocks_future_recorded_at() -> None:
    obs = [
        CausalObservation("o1", "s", "old", "2026-12-01T00:00:00Z", "2026-12-01T00:05:00Z"),
        CausalObservation("o2", "s", "late-recorded", "2026-12-05T15:00:00Z", "2026-12-05T15:02:00Z"),
    ]
    vis = enforce_causal_visibility(obs, "2026-12-05T15:01:00Z")
    assert [o.obs_id for o in vis] == ["o1"]


def test_real_official_dataset_loaders_smoke() -> None:
    zh = load_zh_heldout("held_out_test")
    assert len(zh) == 8
    assert sum(len(c.questions) for c in zh) == 20

    loc = load_locomo("held_out_test", max_q_per_cluster=10)
    assert len(loc) == 6
    assert all(len(c.questions) == 10 for c in loc)

    lme = load_longmemeval("oracle", "held_out_test", stratified_n=12)
    assert len(lme) == 12

    mab = load_memoryagentbench("Conflict_Resolution", max_contexts=2, max_q_per_context=5)
    assert len(mab) == 2
    assert all(len(c.questions) == 5 for c in mab)


def test_gemini_plan_freeze_and_pricing() -> None:
    import json
    from eval_runner import GEMINI_FREEZE_PATH, estimate_usd

    assert GEMINI_FREEZE_PATH.exists(), "evaluation_plan_gemini.freeze.json must be frozen before held-out runs"
    fr = json.loads(GEMINI_FREEZE_PATH.read_text(encoding="utf-8"))
    assert fr["ok"] is True
    assert fr["unresolved_model_pins"] == []
    assert fr["baselines_count"] == 10
    assert fr["ablation_rows_count"] == 14
    assert estimate_usd("gemini-3.5-flash-lite", 1_000_000, 1_000_000) == pytest.approx(0.50)
    assert estimate_usd("gemini-3.5-flash", 1_000_000, 1_000_000) == pytest.approx(2.80)
    assert estimate_usd("gemini-3.8-flash", 1_000_000, 1_000_000) == pytest.approx(3.50)


def test_v2_val_splits_strictly_disjoint_from_heldout() -> None:
    import json
    import sys
    from pathlib import Path

    datasets_dir = Path(__file__).resolve().parents[1] / "datasets"
    sys.path.insert(0, str(datasets_dir))
    import verify_val_test_disjoint as vcheck

    manifest = json.loads(vcheck.MANIFEST_PATH.read_text(encoding="utf-8"))
    heldout = vcheck.collect_wave12_heldout_ids()
    assert vcheck.check_disjoint(manifest, heldout) == []

    # Injected overlap MUST fail
    tampered = json.loads(json.dumps(manifest))
    tampered["splits"]["locomo"]["cluster_ids"].append("conv-43")
    assert len(vcheck.check_disjoint(tampered, heldout)) >= 1
