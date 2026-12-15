#!/usr/bin/env python3
"""Compare completed validation runs without model, bridge, or dataset calls."""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
import statistics
from pathlib import Path
from typing import Any

from conditions import reader_tokenizer_settings
from eval_runner import (
    REPORTS_DIR,
    read_retain_projection_protocol,
    retain_projection_receipts_missing,
    summarize_retain_projection,
)
from stats import paired_cluster_bootstrap, stratify_records

SUITES = (
    "zh_heldout", "locomo", "longmemeval_s", "longmemeval_v2_small",
    "mab_Accurate_Retrieval", "mab_Conflict_Resolution",
)
_MATCH_SETTINGS = (
    "validation_manifest_sha256", "provider", "reader_model", "judge_model",
    "strict_judge_prompt_sha256", "bridge_storage_backend", "bridge_model_roles",
)
# Small numbers of independent histories make percentile intervals unreliable.
_MIN_HISTORY_GROUPS_FOR_INTERVAL = 8


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _key(row: dict[str, Any]) -> tuple[str, str]:
    return row["cluster_id"], row["question_id"]


def _load_run(run_root: Path, run_id: str) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
    if Path(run_id).name != run_id or run_id in ("", ".", ".."):
        raise ValueError("Pass run IDs from the validation runs directory")
    folder = (run_root / run_id).resolve()
    if folder.parent != run_root.resolve():
        raise ValueError(f"{run_id} resolves outside the validation runs directory")
    manifest_path = (folder / "manifest.json").resolve()
    if manifest_path.parent != folder:
        raise ValueError(f"{run_id} has an external manifest path")
    manifest = _read_json(manifest_path)
    read_retain_projection_protocol(manifest.get("bridge_retain_projection_protocol"))
    if manifest["split"] != "val" or manifest["plan_freeze"] is not None or manifest["suite"] not in SUITES:
        raise ValueError(f"{run_id} is outside the six-suite validation protocol")
    if not manifest["validation_manifest_sha256"] or run_id != manifest["run_id"]:
        raise ValueError(f"{run_id} lacks matching validation identity")
    summary_path = (folder / "summary.json").resolve()
    predictions_path = (folder / "predictions.jsonl").resolve()
    if summary_path.parent != folder or predictions_path.parent != folder:
        raise ValueError(f"{run_id} has external result paths")
    summary = _read_json(summary_path)
    predictions_bytes = predictions_path.read_bytes()
    rows = [json.loads(line) for line in predictions_bytes.splitlines() if line]
    ids = {(row["condition_id"], *_key(row)) for row in rows}
    if (
        not rows or len(ids) != len(rows)
        or {row["condition_id"] for row in rows} != set(manifest["conditions"])
        or any(row["split"] != "val" or row["run_id"] != run_id for row in rows)
        or summary["run_id"] != run_id or summary["total_predictions"] != len(rows)
    ):
        raise ValueError(f"{run_id} has incomplete or inconsistent validation rows")
    manifest["prediction_artifact_sha256"] = hashlib.sha256(predictions_bytes).hexdigest()
    return manifest, summary["conditions"], rows


def _history_group(suite: str, row: dict[str, Any]) -> str:
    if suite == "longmemeval_s":
        # Question IDs do not resolve overlapping haystack sessions.
        return "unresolved_shared_history"
    if suite == "longmemeval_v2_small":
        return row["cluster_id"].rsplit(":", 1)[0]
    if suite == "mab_Conflict_Resolution":
        # Single- and multi-hop questions at one length can use the same fact list.
        return row["task_type"].rsplit("_", 1)[-1]
    if suite == "mab_Accurate_Retrieval":
        return row.get("source_context_sha256") or "unresolved_shared_history"
    return row["cluster_id"]


def _summarize_latency(values: list[float]) -> dict[str, Any]:
    ordered = sorted(values)
    return {
        "n": len(ordered),
        "p50_ms": statistics.median(ordered) if ordered else None,
        "p95_ms": ordered[math.ceil(len(ordered) * 0.95) - 1] if ordered else None,
    }


def _describe(
    rows: list[dict[str, Any]], summary: dict[str, Any], retain_protocol: str | None = None,
) -> dict[str, Any]:
    phases: dict[str, list[float]] = collections.defaultdict(list)
    native_grades: dict[str, list[float]] = collections.defaultdict(list)
    for row in rows:
        latency = row.get("retrieval_latency_ms")
        if latency is not None:
            phases[row["retrieval_scope_phase"]].append(latency)
        if grade := row.get("memoryagentbench_native_grade"):
            native_grades[grade["metric"]].append(grade["score"])
    writers = {
        row["cluster_id"]: row["cluster_writer_model_calls"] for row in rows
        if type(row.get("cluster_writer_model_calls")) is int
    }
    projection = summarize_retain_projection(rows, retain_protocol)
    missing_projection = rows[0]["condition_id"] in {"V7_orsus_full", "V7_reader_v4"} and retain_projection_receipts_missing(
        retain_protocol, projection,
    )
    if missing_projection and not projection["partial_clusters"]:
        projection.setdefault("reason", "missing_retain_projection")
    return {
        "questions": len(rows),
        "retain_projection": projection,
        "reader_models_returned": sorted({value for row in rows if (value := row.get("reader_model_returned"))}),
        "strict_judge_models_returned": sorted({value for row in rows if (value := row.get("strict_judge_model_returned"))}),
        "runner_clusters": len({_key(row)[0] for row in rows}),
        "strict_score": (
            None if projection["partial_clusters"] or missing_projection
            else statistics.mean(row["primary_score"] for row in rows)
        ),
        "strict_score_bases": dict(collections.Counter(row["primary_score_basis"] for row in rows)),
        "task_coverage": stratify_records(rows, "task_type"),
        "memoryagentbench_native_metrics": {
            metric: {"n": len(scores), "score": statistics.mean(scores)} for metric, scores in native_grades.items()
        },
        "ranked_recall_at_10": summary.get("recall_at_10_mean"),
        "ranked_reciprocal_rank": summary.get("mrr"),
        "presented_source_lineage": summary.get("presented_source_lineage"),
        "claim_faithfulness": None,
        "memory_query_latency_by_scope_phase": {name: _summarize_latency(values) for name, values in phases.items()},
        "retrieval_shared_from_conditions": dict(collections.Counter(
            source for row in rows if (source := row.get("retrieval_shared_from_condition"))
        )),
        "reader_latency": _summarize_latency([
            latency for row in rows if (latency := row.get("generation_latency_ms")) is not None
        ]),
        "all_phase_costs": summary["cost_and_latency"],
        "history_write_cost": summary.get("history_write_cost"),
        "writer_model_calls": sum(writers.values()) if writers else None,
        "writer_call_cluster_count": len(writers),
    }


def _reader_budget(manifest: dict[str, Any], rows: list[dict[str, Any]]) -> dict[str, Any]:
    condition_id = rows[0]["condition_id"]
    overrides = manifest.get("condition_overrides", {}).get(condition_id, {})
    limit = overrides.get("context_pack_budget_tokens")
    encoding, measurement = reader_tokenizer_settings(condition_id, manifest.get("provider", ""), manifest["reader_model"])
    values = [row.get("context_pack_tokens") for row in rows]
    counts = [value for value in values if type(value) is int]
    measurements = collections.Counter(row.get("context_pack_token_measurement") or "unspecified" for row in rows)
    verified = (
        measurement is not None
        and manifest.get("reader_token_measurement") == measurement
        and overrides.get("reader_tokenizer") == encoding
        and type(limit) is int
        and limit > 0
        and all(row.get("context_pack_token_measurement") == measurement for row in rows)
        and len(counts) == len(rows)
        and all(0 <= count <= limit for count in counts)
    )
    return {
        "limit": limit,
        "measurement": next(iter(measurements)) if len(measurements) == 1 else None,
        "counts_by_measurement": dict(measurements),
        "minimum": min(counts, default=None),
        "maximum": max(counts, default=None),
        "verified_encoded_text": verified,
    }


def _compare(
    suite: str,
    candidate: tuple[dict[str, Any], list[dict[str, Any]]],
    control: tuple[dict[str, Any], list[dict[str, Any]]],
) -> dict[str, Any]:
    cm, candidate_rows = candidate
    bm, control_rows = control
    mismatches = [field for field in _MATCH_SETTINGS if cm.get(field) != bm.get(field)]
    candidate_id = candidate_rows[0]["condition_id"]
    control_id = control_rows[0]["condition_id"]
    if candidate_id.startswith("V7_") and control_id.startswith("V7_"):
        for field in ("bridge_artifact_sha256", "bridge_pipeline_version", "bridge_graph_defaults", "bridge_retain_projection_protocol"):
            if cm.get(field) != bm.get(field):
                mismatches.append(field)
    cp = cm["reader_prompt_by_condition"][candidate_id]
    bp = bm["reader_prompt_by_condition"][control_id]
    reader_only = candidate_id == "V7_orsus_full" and control_id == "V7_reader_v4"
    if reader_only:
        candidate_overrides = cm.get("condition_overrides", {}).get(candidate_id)
        control_overrides = bm.get("condition_overrides", {}).get(control_id)
        if candidate_overrides is None or {**candidate_overrides, "reader_prompt_version": "v4"} != control_overrides:
            mismatches.append("reader_ablation_engine_overrides")
        if cp.get("version") != "v5" or bp.get("version") != "v4" or cp.get("sha256") == bp.get("sha256"):
            mismatches.append("reader_ablation_prompt_versions")
    if not cp.get("sha256") or not bp.get("sha256") or (not reader_only and cp != bp):
        mismatches.append("effective_reader_prompt")
    if not all(cm.get(field) for field in _MATCH_SETTINGS):
        mismatches.append("missing_scoring_settings")
    if mismatches:
        return {"status": "incompatible", "settings": mismatches}

    by_key = {_key(row): row for row in control_rows}
    if {_key(row) for row in candidate_rows} != by_key.keys():
        return {"status": "unpaired_selection", "candidate_n": len(candidate_rows), "control_n": len(control_rows)}
    projection = summarize_retain_projection(candidate_rows, cm.get("bridge_retain_projection_protocol"))
    control_projection = summarize_retain_projection(control_rows, bm.get("bridge_retain_projection_protocol"))
    if projection["partial_clusters"] or control_projection["partial_clusters"]:
        return {
            "status": "partial_retain_projection",
            "reason": projection.get("reason") or control_projection.get("reason"),
            "question_count": len(candidate_rows),
            "candidate": projection,
            "control": control_projection,
        }
    if retain_projection_receipts_missing(cm.get("bridge_retain_projection_protocol"), projection) or (
        reader_only and retain_projection_receipts_missing(bm.get("bridge_retain_projection_protocol"), control_projection)
    ):
        return {
            "status": "missing_retain_projection",
            "question_count": len(candidate_rows),
            "candidate": projection,
            "control": control_projection,
        }
    score_a: dict[str, list[float]] = collections.defaultdict(list)
    score_b: dict[str, list[float]] = collections.defaultdict(list)
    source_match_count = 0
    for row in sorted(candidate_rows, key=_key):
        other = by_key[_key(row)]
        fields = (
            "question", "gold_answer", "task_type", "must_abstain", "reader_model_returned",
            "strict_judge_model_returned", "primary_score_basis",
        )
        if any(row.get(field) != other.get(field) for field in fields):
            return {"status": "unpaired_item_inputs_or_scoring"}
        if row["primary_score_basis"] == "token_f1_without_verdict":
            return {"status": "strict_verdict_unavailable"}
        if reader_only and (
            not isinstance(row.get("context_text"), str)
            or row["context_text"] != other.get("context_text")
            or row.get("presented_source_ids") != other.get("presented_source_ids")
        ):
            return {"status": "unpaired_reader_context"}
        group = _history_group(suite, other)
        if row.get("source_context_sha256") and other.get("source_context_sha256"):
            if row["source_context_sha256"] != other["source_context_sha256"]:
                return {"status": "unpaired_source_context"}
            source_match_count += 1
        score_a[group].append(row["primary_score"])
        score_b[group].append(other["primary_score"])
    diff = statistics.mean(
        a - b for group in score_a for a, b in zip(score_a[group], score_b[group], strict=True)
    )
    interval = None
    if len(score_a) >= _MIN_HISTORY_GROUPS_FOR_INTERVAL:
        interval = paired_cluster_bootstrap(score_a, score_b)["ci_95"]
    candidate_budget = _reader_budget(cm, candidate_rows)
    control_budget = _reader_budget(bm, control_rows)
    budget_matched = (
        candidate_budget["verified_encoded_text"] and control_budget["verified_encoded_text"]
        and candidate_budget["measurement"] == control_budget["measurement"]
        and candidate_budget["limit"] == control_budget["limit"]
    )
    return {
        "status": "paired_validation",
        "reader_text_budget_matched": budget_matched,
        "reader_prompt_only": reader_only,
        "question_count": len(candidate_rows),
        "questions_with_matching_source_context_digest": source_match_count,
        "questions_without_two_source_context_digests": len(candidate_rows) - source_match_count,
        "history_group_count": len(score_a),
        "strict_score_delta_pp": 100 * diff,
        "per_history_group_delta_pp": {
            group: 100 * (statistics.mean(score_a[group]) - statistics.mean(score_b[group]))
            for group in sorted(score_a)
        },
        "paired_history_bootstrap_ci95_pp": [100 * value for value in interval] if interval is not None else None,
        "uncertainty_scope": (
            "Conditional on the selected histories. Does not measure model rerun variance."
            if interval is not None else "Too few resolved history groups for a percentile interval."
        ),
        "request_workers": {"candidate": cm.get("workers"), "control": bm.get("workers")},
        "fresh_process_cold_warm_latency": None,
    }


def build_report(run_root: Path, run_ids: list[str]) -> dict[str, Any]:
    """Summarize supplied runs and pair V7 full against available controls."""
    result: dict[str, Any] = {
        "schema": "orsus_v7_validation_comparison.v1",
        "scope": "Certified validation only. Unsupported metrics are null.",
        "latency_scope": (
            "Scope query phases describe request order after construction. "
            "They do not establish OS, model-worker, or provider-cache cold/warm latency."
        ),
        "suites": {suite: {"arms": {}, "paired": {}} for suite in SUITES},
    }
    arms: dict[str, dict[str, tuple[dict[str, Any], list[dict[str, Any]]]]] = collections.defaultdict(dict)
    for run_id in run_ids:
        manifest, summaries, predictions = _load_run(run_root, run_id)
        suite = manifest["suite"]
        for condition_id in manifest["conditions"]:
            if condition_id in arms[suite]:
                raise ValueError(f"Repeated condition {condition_id} for {suite}. Select one run per condition.")
            rows = [row for row in predictions if row["condition_id"] == condition_id]
            arms[suite][condition_id] = (manifest, rows)
            result["suites"][suite]["arms"][condition_id] = {
                "source_run_id": run_id,
                "source_predictions_sha256": manifest["prediction_artifact_sha256"],
                "bridge_engine_version": manifest.get("bridge_engine_version"),
                "bridge_pipeline_version": manifest.get("bridge_pipeline_version"),
                "bridge_retain_projection_protocol": manifest.get("bridge_retain_projection_protocol"),
                "bridge_storage_backend": manifest.get("bridge_storage_backend"),
                "reader_model": manifest["reader_model"],
                "reader_text_budget": _reader_budget(manifest, rows),
                "judge_model": manifest["judge_model"],
                "engine_model_roles": manifest.get("bridge_model_roles"),
                "engine_graph_defaults": manifest.get("bridge_graph_defaults"),
                "workers": manifest.get("workers"),
                "condition_overrides": manifest.get("condition_overrides", {}).get(condition_id),
                "execution_settings_sha256": manifest.get("execution_settings_sha256"),
                **_describe(rows, summaries[condition_id], manifest.get("bridge_retain_projection_protocol")),
            }
    for suite, entries in arms.items():
        candidate = entries.get("V7_orsus_full")
        if candidate is not None:
            result["suites"][suite]["paired"] = {
                name: _compare(suite, candidate, arm)
                for name, arm in entries.items() if name != "V7_orsus_full"
            }
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="append", required=True, help="Completed validation run ID. Repeat per run.")
    parser.add_argument("--out", type=Path, required=True, help="New report path. Existing files are preserved.")
    args = parser.parse_args()
    try:
        result = build_report(REPORTS_DIR, args.run)
        with args.out.open("x", encoding="utf-8") as destination:
            json.dump(result, destination, indent=2, ensure_ascii=False)
            destination.write("\n")
    except (OSError, TypeError, KeyError, ValueError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
