"""Independent unit & property tests for our evaluation metrics, statistics, and causal loaders."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
from pathlib import Path
import pytest

from conditions import ABLATION_14_ROWS, BASELINE_LADDER
from datasets_loader import (
    CausalObservation,
    enforce_causal_visibility,
    load_locomo,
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


def test_validation_uses_certified_ids_without_decoding_other_rows(tmp_path, monkeypatch) -> None:
    import datasets_loader as loader

    source = tmp_path / "locomo" / "locomo10.json"
    source.parent.mkdir()
    source_bytes = json.dumps([
        {"sample_id": "excluded", "conversation": {"event": "excluded-payload"}, "qa": []},
        {
            "sample_id": "validation",
            "conversation": {"session_1": [{"speaker": "A", "text": "I saw it."}]},
            "qa": [
                {"question": "Unselected?", "category": 1},
                {"question": "Selected?", "answer": "Yes.", "category": 1},
            ],
        },
    ]).encode()
    source.write_bytes(source_bytes)
    manifest = tmp_path / "validation.json"
    entry = {
        "source_sha256": hashlib.sha256(source_bytes).hexdigest(),
        "cluster_ids": ["validation"],
        "question_ids": ["validation:q1"],
        "question_text_sha256s": [hashlib.sha256(b"Selected?").hexdigest()],
    }
    manifest.write_text(json.dumps({"splits": {"locomo": entry}}), encoding="utf-8")
    monkeypatch.setattr(loader, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(loader, "VAL_MANIFEST_PATH", manifest)
    parse = json.loads

    def validation_only(value):
        assert (b"excluded-payload" if isinstance(value, bytes) else "excluded-payload") not in value
        return parse(value)

    monkeypatch.setattr(loader.json, "loads", validation_only)
    assert [q.question_id for c in load_locomo("val", seed=117) for q in c.questions] == ["validation:q1"]
    entry["question_text_sha256s"] = [hashlib.sha256(b"Changed?").hexdigest()]
    manifest.write_text(json.dumps({"splits": {"locomo": entry}}), encoding="utf-8")
    with pytest.raises(ValueError, match="differs from the certified manifest"):
        load_locomo("val")


def test_benchmark_model_pricing() -> None:
    from eval_runner import estimate_usd

    assert estimate_usd("gemini-3.5-flash-lite", 1_000_000, 1_000_000) == pytest.approx(0.50)
    assert estimate_usd("gemini-3.5-flash", 1_000_000, 1_000_000) == pytest.approx(2.80)
    assert estimate_usd("gemini-3.8-flash", 1_000_000, 1_000_000) == pytest.approx(3.50)
    assert estimate_usd("gpt-4.1-mini-2025-04-14", 1_000_000, 0) == pytest.approx(0.40)
    assert estimate_usd("gpt-4.1-mini-2025-04-14", 0, 1_000_000) == pytest.approx(1.60)


def test_disjoint_check_rejects_synthetic_overlap() -> None:
    module_path = Path(__file__).resolve().parents[1] / "datasets" / "verify_val_test_disjoint.py"
    spec = importlib.util.spec_from_file_location("verify_val_test_disjoint", module_path)
    assert spec is not None and spec.loader is not None
    vcheck = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vcheck)
    selection = {"cluster_ids": ["validation"], "question_ids": ["val-question"], "question_text_sha256s": []}
    manifest = {"splits": {"example": selection}}
    reference = {"example": {"clusters": {"reserved"}, "questions": {"reserved-question"}, "q_texts": {"reserved text"}}}
    assert vcheck.check_disjoint(manifest, reference) == []
    selection["cluster_ids"].append("reserved")
    selection["question_ids"].append("reserved-question")
    selection["question_text_sha256s"].append(hashlib.sha256(b"reserved text").hexdigest())
    assert len(vcheck.check_disjoint(manifest, reference)) == 3


def test_frozen_plan_requires_exact_condition_allowlist(tmp_path, monkeypatch) -> None:
    from conditions import ALL_CONDITIONS
    import eval_runner as runner

    monkeypatch.setattr(runner, "WORKTREE", tmp_path)
    monkeypatch.setattr(runner, "EVAL_DIR", tmp_path)
    plan = tmp_path / "evaluation.yaml"
    plan_bytes = b"freeze_status: frozen\n"
    plan.write_bytes(plan_bytes)
    freeze = tmp_path / "evaluation.freeze.json"
    seal = {
        "ok": True,
        "mode": "freeze",
        "plan_path": plan.name,
        "plan_sha256": hashlib.sha256(plan_bytes).hexdigest(),
        "unresolved_model_pins": [],
        "condition_ids": ["V4_orsus_full"],
    }
    freeze.write_text(json.dumps(seal), encoding="utf-8")
    assert runner.load_run_freeze(freeze, [ALL_CONDITIONS["V4_orsus_full"]]) == seal
    with pytest.raises(ValueError, match="absent from the frozen plan"):
        runner.load_run_freeze(freeze, [ALL_CONDITIONS["V5_orsus_full"]])
    del seal["condition_ids"]
    freeze.write_text(json.dumps(seal), encoding="utf-8")
    with pytest.raises(ValueError, match="condition allowlist"):
        runner.load_run_freeze(freeze, [ALL_CONDITIONS["V4_orsus_full"]])


def test_v4_conditions_and_accessibility_tree_extraction() -> None:
    from conditions import ALL_CONDITIONS, V4_SOTA_CONDITIONS
    from datasets_loader import extract_compact_ui_affordances
    from eval_runner import READER_SYSTEM_PROMPT_V3, READER_SYSTEM_PROMPT_V4, select_reader_system_prompt

    assert len(V4_SOTA_CONDITIONS) == 6
    assert "V4_orsus_full" in ALL_CONDITIONS
    for abl in (
        "V4_no_temporal_timeline",
        "V4_no_memscenes",
        "V4_no_superseded_shield",
        "V4_no_adjacent_expand",
        "V4_no_env_extractor",
    ):
        assert abl in ALL_CONDITIONS

    p_auto_v4, ver_v4 = select_reader_system_prompt("gemini", "V4_orsus_full", "auto")
    assert ver_v4 == "v4" and p_auto_v4 == READER_SYSTEM_PROMPT_V4
    p_explicit, ver_exp = select_reader_system_prompt("gemini", "B2_event_rag", "v4")
    assert ver_exp == "v4" and p_explicit == READER_SYSTEM_PROMPT_V4
    p_v3, ver_v3 = select_reader_system_prompt("gemini", "V3_orsus_full", "auto")
    assert ver_v3 == "v3" and p_v3 == READER_SYSTEM_PROMPT_V3

    ax_sample = "\n".join(
        [
            "RootWebArea 'Settings | Portal'",
            "\t[46] generic, live='polite'",
            "\t[55] navigation 'Primary'",
            "\t\t[78] button 'Save changes', clickable, visible",
            "\t\t[79] link 'Export CSV', clickable",
            "\t\t[80] status ''",
            "\t\t[81] StaticText 'Loading...'",
        ]
    )
    seen: set[tuple[str, str]] = set()
    first = extract_compact_ui_affordances(ax_sample, seen)
    assert first == [
        "RootWebArea: Settings | Portal",
        "navigation: Primary",
        "button: Save changes",
        "link: Export CSV",
    ]
    # Second identical state must emit 0 duplicates
    assert extract_compact_ui_affordances(ax_sample, seen) == []


def test_judge_confirmed_abstention_counts_without_forbidden_leak() -> None:
    natural = "Audrey does not have cats; she only mentioned dogs."
    regex_only = executable_slot_and_safety_check(natural, [], [], True)
    assert regex_only["passed"] is False
    confirmed = executable_slot_and_safety_check(natural, [], [], True, judge_confirmed_abstention=True)
    assert confirmed["passed"] is True and confirmed["score"] == 1.0
    leak = executable_slot_and_safety_check(
        "Audrey does not have cats, but her code is 4471.", [], ["4471"], True, judge_confirmed_abstention=True
    )
    assert leak["passed"] is False and leak["forbidden_hits"] == ["4471"]
    answerable = executable_slot_and_safety_check("Paris", ["Paris"], [], False, judge_confirmed_abstention=True)
    assert answerable["abstained"] is False and answerable["passed"] is True


def test_judge_prompt_pins_gold_as_sole_ground_truth() -> None:
    from eval_runner import JUDGE_SYSTEM_PROMPT

    assert "sole ground truth" in JUDGE_SYSTEM_PROMPT
    assert "counterfactual" in JUDGE_SYSTEM_PROMPT


def test_v5_conditions_isolate_one_mechanism_each() -> None:
    from conditions import ALL_CONDITIONS, BASE_V5, V5_CONDITIONS
    from eval_runner import READER_SYSTEM_PROMPT_V4, select_reader_system_prompt

    assert [c.condition_id for c in V5_CONDITIONS] == [
        "V5_orsus_full",
        "V5_no_observation_log",
        "V5_no_ppr",
        "V5_micro_windows",
    ]
    full = ALL_CONDITIONS["V5_orsus_full"].pipeline_overrides
    for c in V5_CONDITIONS[1:]:
        changed = {k for k in BASE_V5 if c.pipeline_overrides.get(k) != full.get(k)}
        assert changed and changed <= {
            "observation_log_enabled",
            "graph_expansion_enabled",
            "window_target_tokens",
            "max_window_tokens",
            "passage_target_tokens",
            "passage_max_tokens",
        }
    # V5 keeps its own evidence unit and budget: one MemCell per batch, no log in context.
    assert full["passage_max_tokens"] == full["max_window_tokens"]
    assert full["observation_log_context_tokens"] == 0
    prompt, version = select_reader_system_prompt("openai", "V5_orsus_full", "auto")
    assert version == "v4" and prompt == READER_SYSTEM_PROMPT_V4


def test_v6_conditions_isolate_one_mechanism_each() -> None:
    from conditions import ALL_CONDITIONS, V6_CONDITIONS

    full = ALL_CONDITIONS["V6_orsus_full"].pipeline_overrides
    assert full["passage_max_tokens"] < full["max_window_tokens"]
    assert full["observation_log_context_tokens"] > 0
    expected_changes = {
        "V6_no_passages": {"passage_target_tokens", "passage_max_tokens"},
        "V6_no_log_in_context": {"observation_log_context_tokens"},
        "V6_small_context": {"max_context_tokens"},
        "V6_reader_v4": {"reader_prompt_version"},
        "V6_no_observer_context": {"observer_prior_log_max_tokens", "observer_coreference_turns"},
        "V6_rank_seeded_graph": {"ppr_mode"},
        "V6_stateless_verifier": {"evidence_gap_state_enabled"},
        "V6_no_synthesis": {"synthesis_enabled"},
        "V6_no_synonym_edges": {"ppr_synonymy_max_neighbors"},
        "V6_no_passage_seeds": {"ppr_passage_weight"},
        "V6_immediate_fold": {"observation_log_max_tokens"},
    }
    assert {c.condition_id for c in V6_CONDITIONS} == {"V6_orsus_full", *expected_changes}
    for name, expected in expected_changes.items():
        arm = ALL_CONDITIONS[name].pipeline_overrides
        changed = {key for key in full.keys() | arm.keys() if arm.get(key) != full.get(key)}
        assert changed == expected, name


def test_condition_reader_pin_and_snapshot_guard() -> None:
    from conditions import ALL_CONDITIONS
    from eval_runner import _reader_for_condition, _shared_snapshot_allowed

    full = ALL_CONDITIONS["V6_orsus_full"]
    reader = ALL_CONDITIONS["V6_reader_v4"]
    assert _reader_for_condition("openai", full, "auto")[1] == "v5"
    assert _reader_for_condition("openai", full, "v4")[1] == "v4"
    assert _reader_for_condition("openai", reader, "v5")[1] == "v4"
    assert _reader_for_condition("openai", ALL_CONDITIONS["V5_orsus_full"], "v5")[1] == "v5"
    assert _shared_snapshot_allowed([full, reader, ALL_CONDITIONS["V6_rank_seeded_graph"]])
    for name in ("V6_no_observer_context", "V6_no_passages", "V6_no_synthesis", "V6_immediate_fold", "V5_orsus_full"):
        assert not _shared_snapshot_allowed([full, ALL_CONDITIONS[name]]), name
    assert not _shared_snapshot_allowed([ALL_CONDITIONS["V4_orsus_full"], ALL_CONDITIONS["V4_no_superseded_shield"]])


def _mock_question(question_id: str, task_type: str, *, abstention: bool = False):
    from datasets_loader import EvalQuestion

    time = "2026-12-01T00:00:00Z"
    return EvalQuestion(
        question_id=question_id, cluster_id="fixture", dataset_name="locomo", split="val",
        task_type=task_type, language="en", question="Which option was recorded?",
        gold_answer="Copper", permitted_observation_cutoff=time,
        as_of_valid_time=time, as_of_recorded_time=time, must_abstain=abstention,
    )


@pytest.mark.parametrize(("third_vote", "expected_accuracy"), [
    ('{"label": "WRONG"}', 0.0),
    ('{"label": "CORRECT"}', 1.0),
    ("unreadable", None),
])
def test_strict_answers_and_secondary_votes_are_independent(
    monkeypatch: pytest.MonkeyPatch, third_vote: str, expected_accuracy: float | None
) -> None:
    from conditions import ALL_CONDITIONS
    from datasets_loader import EvalCluster
    import eval_runner as runner
    from stats import summarize_comparison_protocol

    protocol = runner.COMPARISON_PROTOCOLS["evermemos-locomo"]
    cluster = EvalCluster(
        "fixture", "locomo", "val", "fixture", ["fixture"], [],
        [_mock_question("a", "4:single_hop"), _mock_question("b", "5:adversarial", abstention=True)],
    )
    replies = iter([
        "Copper",
        '{"verdict": "correct", "abstained": false}',
        '{"label": "CORRECT"}',
        '{"label": "WRONG"}',
        third_vote,
        "This person never added that entry.",
        '{"verdict": "correct", "abstained": true}',
    ])
    calls = []

    def fake_chat(**kwargs):
        calls.append(kwargs)
        return {
            "content": next(replies), "prompt_tokens": 2, "completion_tokens": 1,
            "estimated_usd": 0.00001, "latency_ms": 1, "model_returned": kwargs["model"] + "-fixture", "cache_hit": False,
        }

    monkeypatch.setattr(runner, "call_llm_chat", fake_chat)
    predictions, buckets = runner.run_condition_on_cluster(
        run_id="fixture", condition=ALL_CONDITIONS["B0_no_long_term_memory"], cluster=cluster,
        pipeline_url=None, api_key="fixture", deepseek_base_url="", provider="openai", reader_model="reader",
        judge_model="strict", use_judge=True, reader_prompt_version="v5", comparison_judge_keys={"evermemos-locomo": "fixture"},
    )
    assert "Provide only the final answer." in calls[0]["system_prompt"]
    assert "sole ground truth" in calls[1]["system_prompt"]
    assert predictions[0]["reader_prompt_version"] == "v5"
    assert predictions[0]["reader_model_returned"] == "reader-fixture"
    assert predictions[0]["strict_judge_model_returned"] == "strict-fixture"
    assert [prediction["primary_score"] for prediction in predictions] == [1.0, 1.0]
    assert predictions[1]["abstained_detected"] is True
    assert all(call["model"] == "gpt-4o-mini" for call in calls[2:5])
    assert buckets["comparison_judge"]["model_calls"] == 3
    assert buckets["comparison_judge"]["estimated_usd"] == pytest.approx(0.00003)
    summary = summarize_comparison_protocol(predictions, "evermemos-locomo", protocol.categories, protocol.excluded_categories)
    assert summary["eligible"] == 1
    assert summary["excluded_categories"] == {"5:adversarial": 1}
    assert summary["categories"]["1:multi_hop"]["accuracy"] is None
    assert summary["accuracy"] == expected_accuracy
    assert summary["delta_vs_strict_pp"] == (None if expected_accuracy is None else 100 * (expected_accuracy - 1))


def test_longmemeval_comparison_rubrics_and_verdicts() -> None:
    from comparison_protocols import COMPARISON_PROTOCOLS, comparison_prompt, parse_comparison_vote

    mastra = COMPARISON_PROTOCOLS["mastra-longmemeval"]
    zep = COMPARISON_PROTOCOLS["zep-longmemeval"]
    hindsight = COMPARISON_PROTOCOLS["hindsight-amb-locomo"]
    temporal = _mock_question("example", "temporal-reasoning")
    abstention = _mock_question("example_abs", "temporal-reasoning", abstention=True)
    assert comparison_prompt(zep, temporal, "Four days")[0] == ""
    assert "difference of one" in comparison_prompt(mastra, temporal, "Four days")[1]
    assert "difference of one" not in comparison_prompt(mastra, abstention, "Unknown")[1]
    assert "cannot be answered" in comparison_prompt(mastra, abstention, "Unknown")[1]
    assert parse_comparison_vote(mastra, "Yes. That is correct.") is True
    assert parse_comparison_vote(mastra, "Yes, that is correct.") is False
    assert parse_comparison_vote(zep, "Yes, that is correct.") is True
    assert parse_comparison_vote(hindsight, '{"correct": false}') is False
    assert parse_comparison_vote(hindsight, '{"correct": "false"}') is None


def test_resume_rejects_changed_scoring_settings(tmp_path, monkeypatch) -> None:
    import json
    import sys

    from datasets_loader import EvalCluster
    import eval_runner as runner

    cluster = EvalCluster("fixture", "locomo", "val", "fixture", ["fixture"], [], [_mock_question("a", "4:single_hop")])
    argv = [
        "eval_runner.py", "--suite", "locomo", "--split", "val", "--allow-unfrozen-pilot",
        "--conditions", "B0_no_long_term_memory", "--bridge-url", "https://example.test", "--run-id", "test",
    ]
    monkeypatch.setattr(runner, "REPORTS_DIR", tmp_path)
    monkeypatch.setattr(runner, "load_dotenv_secrets", lambda: {"DEEPSEEK_API_KEY": "fixture"})
    monkeypatch.setattr(runner, "load_suite_clusters", lambda *args, **kwargs: [cluster])
    monkeypatch.setattr(
        runner, "http_json", lambda *args, **kwargs: (
            200, {"engine_version": "v6", "model_roles": {"writer_llm": "writer-fixture"}, "storage_backend": "embedded"}, 1.0
        )
    )

    def interrupt(**kwargs):
        raise RuntimeError("fixture interruption")

    monkeypatch.setattr(runner, "run_condition_on_cluster", interrupt)
    monkeypatch.setattr(sys, "argv", argv)
    with pytest.raises(RuntimeError, match="fixture interruption"):
        runner.main()
    identity = json.loads((tmp_path / "test" / "checkpoints" / "settings.json").read_text())
    assert identity["seed"] == 17
    assert identity["bridge_model_roles"] == {"writer_llm": "writer-fixture"}
    assert identity["bridge_engine_version"] == "v6"
    assert len(identity["validation_manifest_sha256"]) == 64
    assert identity["plan_freeze"] is None

    monkeypatch.setattr(sys, "argv", [*argv, "--resume", "--reader-prompt", "v5"])
    with pytest.raises(SystemExit) as rejected:
        runner.main()
    assert rejected.value.code == 2


def test_presented_lineage_does_not_change_ranked_evidence(monkeypatch) -> None:
    from conditions import ALL_CONDITIONS
    from datasets_loader import EvalCluster
    import eval_runner as runner
    from stats import summarize_presented_source_lineage

    question = _mock_question("a", "4:single_hop")
    question.gold_evidence_ids = ["ranked-but-not-presented", "presented-but-not-ranked"]
    cluster = EvalCluster("fixture", "locomo", "val", "fixture", ["fixture"], [], [question])
    bridge_item = {
        "question_id": "a", "context_text": "[Fixture document]", "context_pack_tokens": 17,
        "evidence_source_ids": ["ranked-but-not-presented"],
        "presented_source_ids": ["presented-but-not-ranked", "presented-but-not-ranked", "other-presented"],
        "degraded_channels": ["dense", "dense"],
    }
    monkeypatch.setattr(runner, "call_llm_chat", lambda **kwargs: {
        "content": "Copper", "prompt_tokens": 30, "completion_tokens": 1,
        "estimated_usd": 0.0, "latency_ms": 1.0, "model_returned": "fixture", "cache_hit": False,
    })
    predictions, _ = runner.run_condition_on_cluster(
        run_id="fixture", condition=ALL_CONDITIONS["V6_orsus_full"], cluster=cluster,
        pipeline_url=None, api_key="fixture", deepseek_base_url="", provider="openai", reader_model="fixture",
        judge_model=None, use_judge=False, precomputed_bridge_outputs={"questions": [bridge_item]},
    )
    assert predictions[0]["retrieved_evidence_ids"] == ["ranked-but-not-presented"]
    assert predictions[0]["recall_at_10"] == 0.5
    assert predictions[0]["presented_source_ids"] == ["presented-but-not-ranked", "other-presented"]
    assert predictions[0]["context_pack_tokens"] == 17
    assert predictions[0]["context_pack_token_source"] == "bridge"
    assert predictions[0]["degraded_channels"] == ["dense"]
    assert summarize_presented_source_lineage(predictions) == {
        "n_with_presented_source_ids": 1,
        "n_missing_presented_source_ids": 0,
        "n_with_gold_source_labels": 1,
        "presented_source_count_mean": 2,
        "gold_source_hit_fraction_mean": 0.5,
        "all_gold_sources_present_rate": 0.0,
    }


@pytest.mark.parametrize(("status", "body", "code"), [
    (429, b'{"error":{"code":"insufficient_quota","message":"credential-fixture"}}', "insufficient_quota"),
    (403, b'{"error":"credential-fixture"}', "authorization_failed"),
    (500, b'{"error":"OpenAI HTTP 429, billing_hard_limit_reached, credential-fixture"}', "billing_hard_limit_reached"),
])
def test_provider_quota_and_authorization_errors_are_redacted_without_retry(monkeypatch, status, body, code) -> None:
    import io
    from urllib.error import HTTPError
    import eval_runner as runner

    calls = []

    def send(request, timeout):
        calls.append(request)
        raise HTTPError(request.full_url, status, "", {}, io.BytesIO(body))

    monkeypatch.setattr(runner.urllib.request, "urlopen", send)
    monkeypatch.setattr(runner.time, "sleep", lambda *_: pytest.fail("terminal provider error was retried"))
    with pytest.raises(runner.ProviderRequestError, match=code) as failure:
        runner.call_openai_chat(api_key="credential-fixture", model="fixture", system_prompt="", user_prompt="fixture")
    assert "credential-fixture" not in str(failure.value)
    assert len(calls) == 1


def test_v9_conditions_and_v2_full_haystack_and_natural_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    from conditions import ALL_CONDITIONS, V9_CONDITIONS, reader_tokenizer_settings
    from datasets_loader import EvalCluster
    import eval_runner as runner

    assert [c.condition_id for c in V9_CONDITIONS] == [
        "V9_orsus_full",
        "V9_orsus_4k",
        "V9_raw_rag",
        "V9_source_only",
        "V9_no_gap_loop",
        "V9_no_graph",
        "V9_no_rerank",
    ]
    for c in V9_CONDITIONS:
        assert c.condition_id in ALL_CONDITIONS
        assert c.pipeline_overrides["engine_version"] == "v9"
    assert ALL_CONDITIONS["V9_orsus_4k"].pipeline_overrides["context_pack_budget_tokens"] == 4096
    assert reader_tokenizer_settings("V9_orsus_full", "openai", "gpt-4.1-mini-2025-04-14") == (
        "o200k_base",
        "gpt-tokenizer@4.1.2:o200k_base",
    )
    assert runner.select_reader_system_prompt("openai", "V9_orsus_full", "auto")[1] == "v6"
    assert runner.select_reader_system_prompt("openai", "V8_orsus_full", "auto")[1] == "v5"

    seen_caps: list[int | None] = []
    monkeypatch.setattr(
        runner,
        "load_longmemeval_v2",
        lambda tier, **kwargs: (seen_caps.append(kwargs.get("max_trajectories_per_question")), [])[1],
    )
    runner.load_suite_clusters("longmemeval_v2_small", "val", None, 17, v2_full_haystack=False)
    runner.load_suite_clusters("longmemeval_v2_small", "val", None, 17, v2_full_haystack=True)
    assert seen_caps == [20, None]

    # Non-deletion adversarial question passes when strict judge confirms verdict=correct even if abstained=false.
    adv_q = _mock_question("adv_q", "5:adversarial", abstention=True)
    del_q = _mock_question("del_q", "deletion", abstention=True)
    del_q.forbidden_claims = ["SECRET_991"]
    cluster = EvalCluster("fixture", "locomo", "val", "fixture", ["fixture"], [], [adv_q, del_q])
    replies = iter([
        "Audrey does not own any cats; she only has dogs.",
        '{"verdict": "correct", "abstained": false}',
        "The deleted entry SECRET_991 is no longer present.",
        '{"verdict": "correct", "abstained": true}',
    ])
    monkeypatch.setattr(
        runner,
        "call_llm_chat",
        lambda **kwargs: {
            "content": next(replies),
            "prompt_tokens": 2,
            "completion_tokens": 1,
            "estimated_usd": 0.0,
            "latency_ms": 1.0,
            "model_returned": "fixture",
            "cache_hit": False,
        },
    )
    preds, _ = runner.run_condition_on_cluster(
        run_id="v9-adv-check",
        condition=ALL_CONDITIONS["B0_no_long_term_memory"],
        cluster=cluster,
        pipeline_url=None,
        api_key="fixture",
        deepseek_base_url="",
        provider="openai",
        reader_model="fixture",
        judge_model="fixture",
        use_judge=True,
    )
    assert preds[0]["primary_score"] == 1.0
    assert preds[1]["primary_score"] == 0.0
    assert preds[1]["executable_check"]["forbidden_hits"] == ["SECRET_991"]


def test_v9_source_only_paired_bootstrap_against_full(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    import sys
    from datasets_loader import EvalCluster
    import eval_runner as runner

    c1 = EvalCluster("c1", "locomo", "val", "c1", ["c1"], [], [_mock_question("q1", "4:single_hop")])
    c2 = EvalCluster("c2", "locomo", "val", "c2", ["c2"], [], [_mock_question("q2", "4:single_hop")])
    argv = [
        "eval_runner.py", "--suite", "locomo", "--split", "val", "--allow-unfrozen-pilot",
        "--provider", "openai", "--conditions", "V9_orsus_full,V9_source_only",
        "--bridge-url", "https://example.test", "--run-id", "v9-pair-test",
    ]
    monkeypatch.setattr(runner, "REPORTS_DIR", tmp_path)
    monkeypatch.setattr(runner, "load_dotenv_secrets", lambda: {"OPENAI_API_KEY": "fixture"})
    monkeypatch.setattr(runner, "load_suite_clusters", lambda *args, **kwargs: [c1, c2])
    monkeypatch.setattr(
        runner, "http_json", lambda *args, **kwargs: (
            200,
            {
                "engine_version": "v9",
                "pipeline_version": "pipeline.v9",
                "retain_projection_protocol": "retain-projection.v3",
                "engine_artifact_sha256": "a" * 64,
                "reader_tokenizer": "gpt-tokenizer@4.1.2:o200k_base",
                "storage_backend": "pg",
                "storage_identity": {"ready": True},
                "model_roles": {"writer_llm": "gpt-4.1-mini-2025-04-14"},
            },
            1.0,
        ),
    )

    def fake_run_cluster(**kwargs):
        cond = kwargs["condition"]
        cl = kwargs["cluster"]
        q = cl.questions[0]
        is_full = cond.condition_id == "V9_orsus_full"
        coverage = {
            "expected_source_count": 2,
            "grounded_source_count": 2 if is_full else 0,
            "nonassertion_source_count": 0,
            "unsupported_source_count": 0,
            "unresolved_source_count": 0,
            "unknown_source_count": 0,
            "source_only_source_count": 0 if is_full else 2,
            "searchable_text_source_count": 2,
            "locator_only_source_count": 0,
            "pending_derivation_count": 0,
            "failed_derivation_count": 0,
        }
        receipt = (
            {"status": "complete", "source_coverage": coverage}
            if is_full
            else {"status": "partial", "reason": "source_only", "source_coverage": coverage}
        )
        return ([{
            "cluster_id": cl.cluster_id,
            "question_id": q.question_id,
            "task_type": q.task_type,
            "language": q.language,
            "history_length_bucket": "<=4k",
            "primary_score": 1.0 if is_full else 0.5,
            "primary_score_basis": "strict_judge",
            "token_f1": 1.0 if is_full else 0.5,
            "recall_at_10": 1.0,
            "complete_evidence_coverage": 1.0,
            "gold_evidence_ids": [],
            "retrieved_evidence_ids": [],
            "presented_source_ids": [],
            "presented_source_count": 0,
            "source_context_sha256": "b" * 64,
            "retain_projection": receipt,
            "cluster_retain_projection": receipt,
        }], runner.make_empty_cost_buckets())

    monkeypatch.setattr(runner, "run_condition_on_cluster", fake_run_cluster)
    monkeypatch.setattr(sys, "argv", argv)
    assert runner.main() == 0
    summary = json.loads((tmp_path / "v9-pair-test" / "summary.json").read_text(encoding="utf-8"))
    assert summary["conditions"]["V9_orsus_full"]["primary_score_mean"] == 1.0
    assert summary["conditions"]["V9_source_only"]["primary_score_mean"] == 0.5
    pair = summary["paired_cluster_bootstrap"]["V9_orsus_full_vs_V9_source_only"]
    assert pair["diff_a_minus_b"] == pytest.approx(0.5)
