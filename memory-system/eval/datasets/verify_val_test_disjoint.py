#!/usr/bin/env python3
"""Build and verify strictly disjoint Orsus Memory v2 validation splits.

Proves mechanically that ZERO validation clusters, ZERO validation question IDs,
and ZERO exact validation question texts overlap ANY Wave 1 or Wave 2 held-out test item.

Usage:
  uv run --with pyarrow python3.12 memory-system/eval/datasets/verify_val_test_disjoint.py --write-manifest
  uv run --with pyarrow python3.12 memory-system/eval/datasets/verify_val_test_disjoint.py --check
  uv run --with pyarrow python3.12 memory-system/eval/datasets/verify_val_test_disjoint.py --self-test
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

DATASETS_DIR = Path(__file__).resolve().parent
EVAL_DIR = DATASETS_DIR.parent
WORKTREE = EVAL_DIR.parents[1]
RUNNER_DIR = EVAL_DIR / "runner"
RUNS_DIR = WORKTREE / "memory-system" / "reports" / "runs"
MANIFEST_PATH = DATASETS_DIR / "v2_val_splits_manifest.json"

sys.path.insert(0, str(RUNNER_DIR))
from datasets_loader import (  # noqa: E402
    EvalCluster,
    load_locomo,
    load_longmemeval,
    load_longmemeval_v2,
    load_memoryagentbench,
    load_zh_heldout,
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_wave12_heldout_ids() -> dict[str, dict[str, set[str]]]:
    """Scan every non-pilot Wave 1 / Wave 2 held-out test run under memory-system/reports/runs/."""
    by_ds: dict[str, dict[str, set[str]]] = {}
    for pred_path in sorted(RUNS_DIR.glob("*/predictions.jsonl")):
        run_id = pred_path.parent.name
        if "pilot" in run_id or "_val_" in run_id:
            continue
        for line in pred_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            if row.get("split") != "held_out_test":
                continue
            ds = str(row.get("dataset_name", "unknown"))
            ent = by_ds.setdefault(ds, {"clusters": set(), "questions": set(), "q_texts": set(), "runs": set()})
            ent["clusters"].add(str(row["cluster_id"]))
            ent["questions"].add(str(row["question_id"]))
            qtxt = str(row.get("question", "")).strip()
            if qtxt:
                ent["q_texts"].add(qtxt)
            ent["runs"].add(run_id)
    return by_ds


def build_val_splits() -> dict[str, tuple[list[EvalCluster], Path]]:
    """Construct the exact deterministic v2 validation splits across all suites."""
    cache = DATASETS_DIR / "cache"
    return {
        "zh_realworld_heldout": (
            load_zh_heldout("val_calibration"),
            EVAL_DIR / "suites" / "zh_realworld_heldout.json",
        ),
        "locomo": (
            load_locomo("val", max_q_per_cluster=10, seed=17),
            cache / "locomo" / "locomo10.json",
        ),
        "longmemeval_s_cleaned": (
            load_longmemeval("s_cleaned", "val", stratified_n=12, seed=17),
            cache / "longmemeval" / "longmemeval_s_cleaned.json",
        ),
        "longmemeval_v2_small": (
            load_longmemeval_v2("small", max_questions=8, seed=17, split="val"),
            cache / "longmemeval_v2" / "questions.jsonl",
        ),
        "memoryagentbench_Conflict_Resolution": (
            load_memoryagentbench("Conflict_Resolution", max_contexts=2, max_q_per_context=10, seed=17, split="val"),
            cache / "memoryagentbench" / "data" / "Conflict_Resolution-00000-of-00001.parquet",
        ),
        "memoryagentbench_Accurate_Retrieval": (
            load_memoryagentbench("Accurate_Retrieval", max_contexts=2, max_q_per_context=10, seed=17, split="val"),
            cache / "memoryagentbench" / "data" / "Accurate_Retrieval-00000-of-00001.parquet",
        ),
    }


def check_disjoint(
    val_manifest: dict[str, Any],
    heldout_by_ds: dict[str, dict[str, set[str]]],
) -> list[str]:
    """Return list of contamination violations; empty list means 100% mathematically disjoint."""
    violations: list[str] = []
    for ds_name, sp in val_manifest.get("splits", {}).items():
        ho = heldout_by_ds.get(ds_name)
        if not ho:
            violations.append(f"Missing Wave 1/2 held-out reference for dataset {ds_name}")
            continue
        val_clusters = set(sp.get("cluster_ids", []))
        val_qids = set(sp.get("question_ids", []))
        val_qtexts = set(sp.get("question_text_sha256s", []))
        ho_qtexts = {hashlib.sha256(t.encode("utf-8")).hexdigest() for t in ho["q_texts"]}

        c_ov = sorted(val_clusters & ho["clusters"])
        q_ov = sorted(val_qids & ho["questions"])
        t_ov = sorted(val_qtexts & ho_qtexts)
        if c_ov:
            violations.append(f"{ds_name}: cluster overlap with held_out_test: {c_ov[:5]}")
        if q_ov:
            violations.append(f"{ds_name}: question_id overlap with held_out_test: {q_ov[:5]}")
        if t_ov:
            violations.append(f"{ds_name}: exact question text overlap with held_out_test ({len(t_ov)} collisions)")
        if not val_clusters or not val_qids:
            violations.append(f"{ds_name}: empty validation split")
    return violations


def build_manifest_dict() -> dict[str, Any]:
    heldout = collect_wave12_heldout_ids()
    val_splits = build_val_splits()
    splits_out: dict[str, Any] = {}
    for ds_name, (clusters, src_path) in val_splits.items():
        c_ids = sorted({c.cluster_id for c in clusters})
        q_ids = sorted(q.question_id for c in clusters for q in c.questions)
        q_hashes = sorted(
            hashlib.sha256(q.question.strip().encode("utf-8")).hexdigest()
            for c in clusters
            for q in c.questions
        )
        ho = heldout.get(ds_name, {"clusters": set(), "questions": set(), "runs": set()})
        splits_out[ds_name] = {
            "source_file": str(src_path.relative_to(WORKTREE)),
            "source_sha256": sha256_file(src_path),
            "val_cluster_count": len(c_ids),
            "val_question_count": len(q_ids),
            "cluster_ids": c_ids,
            "question_ids": q_ids,
            "question_text_sha256s": q_hashes,
            "excluded_heldout_cluster_count": len(ho["clusters"]),
            "excluded_heldout_question_count": len(ho["questions"]),
            "excluded_heldout_runs": sorted(ho["runs"]),
        }
    return {
        "schema_version": "v2_val_splits_manifest.v1",
        "generated_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "seed": 17,
        "anti_contamination_rule": "Zero cluster_id, zero question_id, and zero exact question-text overlap with any Wave 1 or Wave 2 held_out_test run.",
        "splits": splits_out,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build and verify disjoint Orsus Memory v2 validation splits.")
    parser.add_argument("--write-manifest", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--self-test", action="store_true", help="Prove injected overlap fails with exit 1")
    args = parser.parse_args()

    heldout = collect_wave12_heldout_ids()
    if args.write_manifest:
        manifest = build_manifest_dict()
        violations = check_disjoint(manifest, heldout)
        if violations:
            print(json.dumps({"ok": False, "violations": violations}, indent=2), file=sys.stderr)
            return 1
        MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps({
            "ok": True,
            "manifest": str(MANIFEST_PATH.relative_to(WORKTREE)),
            "manifest_sha256": sha256_file(MANIFEST_PATH),
            "splits": {k: {"clusters": v["val_cluster_count"], "questions": v["val_question_count"]} for k, v in manifest["splits"].items()},
            "violations": [],
        }, indent=2))
        return 0

    if args.self_test:
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        # Inject a held-out cluster ID into locomo val and prove check_disjoint catches it!
        tampered = json.loads(json.dumps(manifest))
        tampered["splits"]["locomo"]["cluster_ids"].append("conv-43")
        violations = check_disjoint(tampered, heldout)
        if not violations:
            print("[FAIL] Self-test failed: injected overlap was NOT caught!", file=sys.stderr)
            return 1
        print(json.dumps({"ok": True, "self_test": "injected_overlap_rejected", "caught_violations": violations}, indent=2))
        return 0

    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    violations = check_disjoint(manifest, heldout)
    ok = len(violations) == 0
    print(json.dumps({"ok": ok, "splits_checked": len(manifest.get("splits", {})), "violations": violations}, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
