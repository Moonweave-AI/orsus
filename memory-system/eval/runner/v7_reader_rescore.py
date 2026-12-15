#!/usr/bin/env python3
"""Score issued V7 Full validation packs with the v4 reader prompt."""

from __future__ import annotations

import argparse
import collections
import fcntl
import hashlib
import json
import os
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import eval_runner as runner
import v7_validation_report as report
from conditions import ALL_CONDITIONS, V7_OPENAI_READER_MODEL
from datasets_loader import EvalCluster, VAL_MANIFEST_PATH
from v7_release import _exclusive_json, re_model_snapshot
from validation_receipts import _digest

FULL = "V7_orsus_full"
RAW = "V7_raw_rag"
CONTROL = "V7_reader_v4"


def _prompt(condition: str, version: str) -> dict[str, str]:
    prompt, resolved = runner._reader_for_condition("openai", ALL_CONDITIONS[condition], version)
    return {"version": resolved, "sha256": hashlib.sha256(prompt.encode()).hexdigest()}


def _read_bytes(directory: Path, filename: str) -> bytes:
    path = (directory / filename).resolve()
    if path.parent != directory.resolve():
        raise ValueError(f"{filename} resolves outside the original validation directory")
    return path.read_bytes()


def _certified_clusters(
    manifest: dict[str, Any], rows: list[dict[str, Any]],
) -> list[EvalCluster]:
    grouped: dict[str, dict[str, dict[str, Any]]] = collections.defaultdict(dict)
    for row in rows:
        grouped[row["cluster_id"]][row["question_id"]] = row
    selected = []
    for cluster in runner.load_suite_clusters(manifest["suite"], "val", None, manifest["seed"]):
        cluster_rows = grouped.pop(cluster.cluster_id, None)
        if cluster_rows is None:
            continue
        history = hashlib.sha256("".join(
            json.dumps(obs.content, ensure_ascii=False) + "\n"
            for obs in sorted(cluster.observations, key=lambda obs: obs.recorded_at)
        ).encode()).hexdigest()
        questions = []
        for question in cluster.questions:
            row = cluster_rows.pop(question.question_id, None)
            if row is None:
                continue
            if (
                row.get("source_context_sha256") != history
                or any(row.get(key) != getattr(question, key) for key in (
                    "question", "gold_answer", "task_type", "must_abstain",
                ))
            ):
                raise ValueError("Original result does not match its certified question and source history")
            questions.append(question)
        if cluster_rows:
            raise ValueError("Original result contains questions outside the certified validation selection")
        selected.append(replace(cluster, questions=questions))
    if grouped:
        raise ValueError("Original result contains histories outside the certified validation selection")
    return selected


def _issued_pack(
    checkpoint_dir: Path, cluster_key: str, original: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any], str]:
    checkpoint = json.loads(_read_bytes(checkpoint_dir, f"bridge__{FULL}__{cluster_key}.json"))
    records = [
        json.loads(line) for line in _read_bytes(checkpoint_dir, f"receipts__{FULL}__{cluster_key}.jsonl").splitlines()
    ]
    if len(records) < 2 or (
        records[0]["state"] != "requested" or records[1]["state"] != "received"
        or records[0]["phase"] != "bridge" or records[1]["phase"] != "bridge"
        or records[0]["request"] != 1 or records[1]["request"] != 1
        or records[0]["request_sha256"] != records[1]["request_sha256"]
        or records[1]["http_status"] != 200 or records[1].get("response_sha256") != _digest(checkpoint)
    ):
        raise ValueError("Original bridge checkpoint has no matching successful response receipt")
    issued = checkpoint["questions"]
    if len(issued) != len(original) or {item["question_id"] for item in issued} != original.keys():
        raise ValueError("Original bridge checkpoint and reader result have different question coverage")
    for item in issued:
        row = original[item["question_id"]]
        if (
            not isinstance(item.get("context_text"), str)
            or not isinstance(item.get("presented_source_ids"), list)
            or checkpoint.get("retain_projection") != row.get("cluster_retain_projection")
            or any(item.get(key) != row.get(key) for key in (
                "context_text", "presented_source_ids", "context_pack_tokens", "context_pack_token_measurement",
                "retain_projection",
            ))
        ):
            raise ValueError("Original reader did not use this exact rendered pack")
    return {
        "storage_backend": checkpoint["storage_backend"],
        "retain_projection": checkpoint.get("retain_projection"),
        "questions": [
            {**item, "retrieval_latency_ms": None, "retrieval_shared_from_condition": FULL} for item in issued
        ],
    }, records[1]["response_sha256"]


def rescore(source_id: str, *, resume: bool) -> Path:
    """Run the strict paired reader control without sending an evaluation bridge request."""
    source, summaries, original = report._load_run(runner.REPORTS_DIR, source_id)
    original = [row for row in original if row["condition_id"] == FULL]
    retain_protocol = source.get("bridge_retain_projection_protocol")
    projection = runner.summarize_retain_projection(original, retain_protocol)
    if projection["partial_clusters"]:
        raise ValueError("Exact-pack re-scoring cannot use V7 Full with unresolved Retain transitions")
    if runner.retain_projection_receipts_missing(retain_protocol, projection):
        raise ValueError("Exact-pack re-scoring requires V7 Full Retain projection receipts")
    reader, judge = source["reader_model"], source["judge_model"]
    expected_judge = hashlib.sha256(runner.JUDGE_SYSTEM_PROMPT.encode()).hexdigest()
    if (
        not original or set(source["conditions"]) - {FULL, RAW} or source.get("shared_snapshot_arms")
        or source.get("bridge_engine_version") != "v7" or source["provider"] != "openai"
        or not source.get("bridge_artifact_sha256") or not source.get("bridge_model_bindings")
        or source["validation_manifest_sha256"] != hashlib.sha256(VAL_MANIFEST_PATH.read_bytes()).hexdigest()
        or source["reader_prompt_by_condition"][FULL] != _prompt(FULL, "v5")
        or source["strict_judge_prompt_sha256"] != expected_judge
        or reader != V7_OPENAI_READER_MODEL or not isinstance(judge, str) or not re_model_snapshot(judge)
        or not report._reader_budget(source, original)["verified_encoded_text"]
        or any(row["reader_model_returned"] != reader or row["strict_judge_model_returned"] != judge
               or row["primary_score_basis"] == "token_f1_without_verdict" for row in original)
    ):
        raise ValueError("Exact-pack re-scoring requires a completed isolated pinned OpenAI V7 Full validation run")
    overrides = runner._bridge_overrides(ALL_CONDITIONS[CONTROL], "openai", reader)
    if {**source["condition_overrides"][FULL], "reader_prompt_version": "v4"} != overrides:
        raise ValueError("Original Full configuration differs by more than the reader prompt")
    original_cost = summaries[FULL]["cost_and_latency"]
    shared_cost = {phase: original_cost[phase] for phase in ("construction", "retrieval", "maintenance")}
    source_dir = (runner.REPORTS_DIR / source_id).resolve()
    checkpoint_dir = (source_dir / "checkpoints").resolve()
    if checkpoint_dir.parent != source_dir:
        raise ValueError("Original validation checkpoints resolve outside the original run")
    clusters = _certified_clusters(source, original)
    original_by_cluster: dict[str, dict[str, dict[str, Any]]] = collections.defaultdict(dict)
    for row in original:
        original_by_cluster[row["cluster_id"]][row["question_id"]] = row
    packs = {}
    for cluster in clusters:
        key = hashlib.sha256(cluster.cluster_id.encode()).hexdigest()
        packed, receipt_digest = _issued_pack(checkpoint_dir, key, original_by_cluster[cluster.cluster_id])
        if packed["storage_backend"] != source["bridge_storage_backend"]:
            raise ValueError("Original pack has a different storage backend than the validation manifest")
        packs[key] = packed, receipt_digest
    run_id = f"{source_id}.reader-v4"
    output = runner.REPORTS_DIR / run_id
    plan = {
        "source_run_id": source_id,
        "source_manifest_sha256": hashlib.sha256(_read_bytes(source_dir, "manifest.json")).hexdigest(),
        "source_summary_sha256": hashlib.sha256(_read_bytes(source_dir, "summary.json")).hexdigest(),
        "source_predictions_sha256": source["prediction_artifact_sha256"],
        "issued_pack_sha256_by_cluster": {cluster: value[1] for cluster, value in packs.items()},
        "reader": reader, "judge": judge, "reader_prompt": _prompt(CONTROL, "v4"), "judge_prompt_sha256": expected_judge,
        "delivered_code_sha256": {
            entry.name: hashlib.sha256(entry.read_bytes()).hexdigest()
            for entry in (Path(__file__), Path(runner.__file__), Path(report.__file__))
        },
    }
    api_key = runner.load_dotenv_secrets().get("OPENAI_API_KEY")
    if not api_key:
        raise ValueError("Exact-pack re-scoring requires OPENAI_API_KEY")
    if resume:
        if not output.is_dir() or output.is_symlink():
            raise ValueError("Exact-pack resume requires an existing incomplete run directory")
    else:
        output.mkdir(mode=0o700)
    with (output / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (output / "summary.json").exists():
            raise ValueError("The exact-pack result already exists")
        if resume:
            if json.loads((output / "plan.json").read_bytes()) != plan:
                raise ValueError("Exact-pack inputs changed since the original dispatch")
        else:
            _exclusive_json(output / "plan.json", plan)
            (output / "checkpoints").mkdir(mode=0o700)
        rows = []
        incremental_cost = collections.defaultdict(float)
        for cluster in clusters:
            key = hashlib.sha256(cluster.cluster_id.encode()).hexdigest()
            checkpoint = output / "checkpoints" / f"{key}.json"
            if checkpoint.is_file():
                saved = json.loads(checkpoint.read_bytes())
            else:
                with runner._validation_transport(
                    output / "checkpoints" / f"receipts__{CONTROL}__{key}.jsonl",
                    resume=resume, bridge_checkpoint=None,
                ):
                    predictions, buckets = runner.run_condition_on_cluster(
                        run_id=run_id, condition=ALL_CONDITIONS[CONTROL], cluster=cluster,
                        pipeline_url=None, bridge_url=None, provider="openai", api_key=api_key, deepseek_base_url="",
                        reader_model=reader, judge_model=judge, use_judge=True, reader_prompt_version="v4",
                        precomputed_bridge_outputs=packs[key][0],
                        retain_projection_protocol=retain_protocol,
                    )
                    saved = {"predictions": predictions, "incremental_cost": {
                        phase: buckets[phase]["estimated_usd"] for phase in ("generation", "judge")
                    }}
                    _exclusive_json(checkpoint, saved)
            rows.extend(saved["predictions"])
            for phase, cost in saved["incremental_cost"].items():
                incremental_cost[phase] += cost
        manifest = {
            **source, "run_id": run_id, "conditions": [CONTROL], "reader_prompt_by_condition": {CONTROL: plan["reader_prompt"]},
            "condition_overrides": {CONTROL: overrides}, "reader_prompt_version": "v4", "exact_pack_rescore": plan,
            "execution_settings_sha256": _digest(plan), "comparison_protocols": {}, "comparison_rubric_sha256": None,
            "workers": 1,
        }
        del manifest["prediction_artifact_sha256"]
        pair = report._compare(source["suite"], (source, original), (manifest, rows))
        if pair["status"] != "paired_validation" or not pair["reader_text_budget_matched"]:
            raise ValueError(f"Exact-pack results did not pair: {pair}")
        summary = {
            "run_id": run_id, "total_predictions": len(rows), "paired": pair,
            "conditions": {CONTROL: {
                "cost_and_latency": {phase: {"estimated_usd": cost} for phase, cost in incremental_cost.items()},
                "source_construction_and_retrieval": shared_cost,
            }},
        }
        with (output / "predictions.jsonl").open("w", encoding="utf-8") as predictions:
            for row in rows:
                predictions.write(json.dumps(row, ensure_ascii=False) + "\n")
            predictions.flush()
            os.fsync(predictions.fileno())
        if (output / "manifest.json").exists():
            if json.loads((output / "manifest.json").read_bytes()) != manifest:
                raise ValueError("Published exact-pack manifest does not match the sealed inputs")
        else:
            _exclusive_json(output / "manifest.json", manifest)
        _exclusive_json(output / "summary.json", summary)
    return output


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-run", required=True, help="Completed isolated V7 Full validation run ID")
    parser.add_argument("--resume", action="store_true", help="Reuse complete checkpoints without repeating earlier requests")
    args = parser.parse_args()
    try:
        output = rescore(args.source_run, resume=args.resume)
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        print(f"Exact-pack reader evaluation stopped. {exc}", file=sys.stderr)
        return 1
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
