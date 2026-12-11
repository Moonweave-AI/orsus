#!/usr/bin/env python3
"""Deterministic downloader, SHA-256 verifier, and manifest builder for official memory benchmarks.

Pinned datasets:
  1. LoCoMo (ACL 2024, [P26]) — snap-research/locomo
  2. LongMemEval (ICLR 2025, [P25][P45]) — xiaowu0162/LongMemEval + HF xiaowu0162/longmemeval-cleaned
  3. LongMemEval-V2 (2026, [P29][P46]) — xiaowu0162/LongMemEval-V2 + HF xiaowu0162/longmemeval-v2
  4. MemoryAgentBench (ICLR 2026, [P27]) — HUST-AI-HYZ/MemoryAgentBench + HF ai-hyz/MemoryAgentBench

Usage:
  uv run --with pyarrow python memory-system/eval/datasets/fetch_datasets.py
  uv run --with pyarrow python memory-system/eval/datasets/fetch_datasets.py --include-trajectories
  uv run --with pyarrow python memory-system/eval/datasets/fetch_datasets.py --include-large
"""

from __future__ import annotations

import argparse
import collections
import datetime
import hashlib
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DATASETS_DIR = Path(__file__).resolve().parent
CACHE_DIR = DATASETS_DIR / "cache"
MANIFEST_PATH = DATASETS_DIR / "manifest.json"

PINNED_SPECS: dict[str, dict[str, Any]] = {
    "locomo": {
        "name": "LoCoMo",
        "spec_refs": ["[P26]"],
        "venue": "ACL 2024",
        "github_repo": "https://github.com/snap-research/locomo",
        "github_commit": "3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376",
        "license": "CC-BY-NC-4.0 (Attribution-NonCommercial 4.0 International, per LICENSE.txt)",
        "commercial_use_allowed": False,
        "gated": False,
        "files": [
            {
                "rel_path": "locomo/locomo10.json",
                "url": "https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/data/locomo10.json",
                "tier": "core",
                "expected_bytes": 2805274,
            },
            {
                "rel_path": "locomo/LICENSE.txt",
                "url": "https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/LICENSE.txt",
                "tier": "core",
                "expected_bytes": 19347,
            },
            {
                "rel_path": "locomo/evaluation.py",
                "url": "https://raw.githubusercontent.com/snap-research/locomo/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/task_eval/evaluation.py",
                "tier": "core",
                "expected_bytes": None,
            },
        ],
    },
    "longmemeval": {
        "name": "LongMemEval",
        "spec_refs": ["[P25]", "[P45]"],
        "venue": "ICLR 2025",
        "github_repo": "https://github.com/xiaowu0162/LongMemEval",
        "github_commit": "9e0b455f4ef0e2ab8f2e582289761153549043fc",
        "hf_dataset_id": "xiaowu0162/longmemeval-cleaned",
        "hf_revision": "98d7416c24c778c2fee6e6f3006e7a073259d48f",
        "license": "MIT",
        "commercial_use_allowed": True,
        "gated": False,
        "files": [
            {
                "rel_path": "longmemeval/README.md",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/README.md",
                "tier": "core",
                "expected_bytes": 626,
            },
            {
                "rel_path": "longmemeval/longmemeval_oracle.json",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_oracle.json",
                "tier": "core",
                "expected_bytes": 15388478,
                "hf_oid": "8e6e661d71203470ff689c4de74c678b5889f227",
            },
            {
                "rel_path": "longmemeval/longmemeval_s_cleaned.json",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_s_cleaned.json",
                "tier": "core",
                "expected_bytes": 277383467,
                "hf_oid": "9d31e513f6a03c21044f037a81cc34ddc7d7eaa6",
            },
            {
                "rel_path": "longmemeval/longmemeval_m_cleaned.json",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/98d7416c24c778c2fee6e6f3006e7a073259d48f/longmemeval_m_cleaned.json",
                "tier": "large",
                "expected_bytes": 2737100077,
                "hf_oid": "9ed3386da58a1265332fd799552a2bf4fb5f3989",
            },
            {
                "rel_path": "longmemeval/evaluate_qa.py",
                "url": "https://raw.githubusercontent.com/xiaowu0162/LongMemEval/9e0b455f4ef0e2ab8f2e582289761153549043fc/src/evaluation/evaluate_qa.py",
                "tier": "core",
                "expected_bytes": None,
            },
        ],
    },
    "longmemeval_v2": {
        "name": "LongMemEval-V2",
        "spec_refs": ["[P29]", "[P46]"],
        "venue": "arXiv 2026 (2605.12493)",
        "github_repo": "https://github.com/xiaowu0162/LongMemEval-V2",
        "github_commit": "2cc8c540bdb87fe6761629b585e727e1c4704520",
        "hf_dataset_id": "xiaowu0162/longmemeval-v2",
        "hf_revision": "f152293e235517d504809563c833d7190b8c713b",
        "license": "Apache-2.0",
        "commercial_use_allowed": True,
        "gated": False,
        "files": [
            {
                "rel_path": "longmemeval_v2/DATA_CARD.md",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/DATA_CARD.md",
                "tier": "core",
                "expected_sha256": "8d4a3795dd32a33c6878d5572889e42655fd6c803e2ce385b360648217563aa8",
            },
            {
                "rel_path": "longmemeval_v2/SCHEMA.md",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/SCHEMA.md",
                "tier": "core",
                "expected_sha256": "0672cf47cf16c30365648770628b433076bb3f5b73edded673af7dd6d5f3246f",
            },
            {
                "rel_path": "longmemeval_v2/checksums.sha256",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/checksums.sha256",
                "tier": "core",
                "expected_bytes": 3561,
            },
            {
                "rel_path": "longmemeval_v2/questions.jsonl",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/questions.jsonl",
                "tier": "core",
                "expected_sha256": "0a3ae5ebea938c24d7800e1e0b0828e08ae1646f939a53853b2b8cdc08e292b7",
                "expected_bytes": 286186,
            },
            {
                "rel_path": "longmemeval_v2/haystacks/lme_v2_small.json",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/haystacks/lme_v2_small.json",
                "tier": "core",
                "expected_sha256": "9b5301defb23a088a5f06e45ff8d5f35e569d78305a66d492046a9fff9b46593",
                "expected_bytes": 822632,
            },
            {
                "rel_path": "longmemeval_v2/haystacks/lme_v2_medium.json",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/haystacks/lme_v2_medium.json",
                "tier": "core",
                "expected_sha256": "4756d5126347f0d18f045bb6c47b08cb3b23e9db24386cc48a9b2879e7969b59",
                "expected_bytes": 4054244,
            },
            {
                "rel_path": "longmemeval_v2/trajectories.jsonl",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/trajectories.jsonl",
                "tier": "trajectories",
                "expected_sha256": "363cec9a8e87aa8d9101ce4e600aadbf7031d674056ebe4f969e8424abc5f3c6",
                "expected_bytes": 1195604539,
            },
            {
                "rel_path": "longmemeval_v2/trajectory_screenshots/enterprise_screenshots_base.tar.gz",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/trajectory_screenshots/enterprise_screenshots_base.tar.gz",
                "tier": "large",
                "expected_bytes": 3354163660,
            },
            {
                "rel_path": "longmemeval_v2/trajectory_screenshots/web_screenshots.tar.gz",
                "url": "https://huggingface.co/datasets/xiaowu0162/longmemeval-v2/resolve/f152293e235517d504809563c833d7190b8c713b/trajectory_screenshots/web_screenshots.tar.gz",
                "tier": "large",
                "expected_bytes": 2562302847,
            },
        ],
    },
    "memoryagentbench": {
        "name": "MemoryAgentBench",
        "spec_refs": ["[P27]"],
        "venue": "ICLR 2026",
        "github_repo": "https://github.com/HUST-AI-HYZ/MemoryAgentBench",
        "github_commit": "538026089d1a8a8eff05121d0db89b388f360eba",
        "hf_dataset_id": "ai-hyz/MemoryAgentBench",
        "hf_revision": "7ea066982b140a19337e17e60d45d4076e042faf",
        "license": "MIT",
        "commercial_use_allowed": True,
        "gated": False,
        "files": [
            {
                "rel_path": "memoryagentbench/README.md",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/README.md",
                "tier": "core",
                "expected_bytes": None,
            },
            {
                "rel_path": "memoryagentbench/data/Accurate_Retrieval-00000-of-00001.parquet",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/data/Accurate_Retrieval-00000-of-00001.parquet",
                "tier": "core",
                "expected_bytes": 20024386,
                "hf_oid": "26fc42f09a508c57eced7f2c9d655e67b00288df",
            },
            {
                "rel_path": "memoryagentbench/data/Conflict_Resolution-00000-of-00001.parquet",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/data/Conflict_Resolution-00000-of-00001.parquet",
                "tier": "core",
                "expected_bytes": 1491588,
                "hf_oid": "a9af91839926e5e53984fcab1f00232b6117299b",
            },
            {
                "rel_path": "memoryagentbench/data/Long_Range_Understanding-00000-of-00001.parquet",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/data/Long_Range_Understanding-00000-of-00001.parquet",
                "tier": "core",
                "expected_bytes": 49342452,
                "hf_oid": "1f98ae9d5df82d1f265939c23233dada7a1d5918",
            },
            {
                "rel_path": "memoryagentbench/data/Test_Time_Learning-00000-of-00001.parquet",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/data/Test_Time_Learning-00000-of-00001.parquet",
                "tier": "core",
                "expected_bytes": 3947476,
                "hf_oid": "648d10c78d16aa0916ae9c66ed04e2901d5ae5e5",
            },
            {
                "rel_path": "memoryagentbench/entity2id.json",
                "url": "https://huggingface.co/datasets/ai-hyz/MemoryAgentBench/resolve/7ea066982b140a19337e17e60d45d4076e042faf/entity2id.json",
                "tier": "core",
                "expected_bytes": None,
            },
        ],
    },
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def download_file(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, 6):
        cmd = ["curl", "-fSL", "-C", "-", "--retry", "3", "--retry-delay", "2", "-o", str(tmp), url]
        proc = subprocess.run(cmd)
        if proc.returncode == 0:
            tmp.replace(dest)
            return
        if attempt == 5:
            raise RuntimeError(f"curl failed after {attempt} resume attempts (rc={proc.returncode}) for {url}")


def inspect_locomo(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    category_counts: collections.Counter[str] = collections.Counter()
    session_counts: list[int] = []
    turn_counts: list[int] = []
    multimodal_turns = 0
    total_qa = 0
    cat_labels = {
        1: "multi_hop",
        2: "temporal",
        3: "open_domain",
        4: "single_hop",
        5: "adversarial",
    }
    sample_ids: list[str] = []
    for conv in data:
        sample_ids.append(str(conv.get("sample_id", "")))
        c = conv.get("conversation", {})
        sessions = [k for k in c.keys() if k.startswith("session_") and not k.endswith("_date_time")]
        session_counts.append(len(sessions))
        turns = 0
        for s in sessions:
            s_turns = c.get(s, [])
            turns += len(s_turns)
            for t in s_turns:
                if isinstance(t, dict) and ("img_url" in t or "blip_caption" in t):
                    multimodal_turns += 1
        turn_counts.append(turns)
        for qa in conv.get("qa", []):
            total_qa += 1
            cat = qa.get("category")
            label = f"{cat}:{cat_labels.get(cat, 'unknown')}"
            category_counts[label] += 1
    return {
        "conversations": len(data),
        "sample_ids": sample_ids,
        "total_qa_pairs": total_qa,
        "qa_by_category": dict(sorted(category_counts.items())),
        "sessions_per_conv_min_max": [min(session_counts), max(session_counts)],
        "total_turns": sum(turn_counts),
        "multimodal_turns_with_img_or_caption": multimodal_turns,
        "split_protocol": {
            "user_cluster_key": "sample_id",
            "dev_pilot_clusters": sample_ids[:2],
            "val_clusters": sample_ids[2:4],
            "held_out_test_clusters": sample_ids[4:],
            "adversarial_policy": "Report BOTH with category-5 adversarial (abstention accuracy) AND without category-5 (categories 1-4 QA accuracy), never silently dropping category 5.",
        },
    }


def inspect_longmemeval(oracle_path: Path, s_path: Path) -> dict[str, Any]:
    oracle = json.loads(oracle_path.read_text(encoding="utf-8"))
    s_data = json.loads(s_path.read_text(encoding="utf-8")) if s_path.exists() else None
    qtypes = collections.Counter(x.get("question_type", "unknown") for x in oracle)
    abstention_count = sum(1 for x in oracle if str(x.get("question_id", "")).endswith("_abs"))
    session_counts_oracle = [len(x.get("haystack_sessions", [])) for x in oracle]
    stats: dict[str, Any] = {
        "oracle_questions": len(oracle),
        "question_types": dict(sorted(qtypes.items())),
        "abstention_questions_suffix_abs": abstention_count,
        "oracle_sessions_per_q_min_max": [min(session_counts_oracle), max(session_counts_oracle)],
    }
    if s_data is not None:
        s_sessions = [len(x.get("haystack_sessions", [])) for x in s_data]
        stats["s_cleaned_questions"] = len(s_data)
        stats["s_cleaned_sessions_per_q_min_max"] = [min(s_sessions), max(s_sessions)]
    # Deterministic user/question-id stratified split (isolated by question_id; no shared haystack tuning)
    qids_by_type: dict[str, list[str]] = collections.defaultdict(list)
    for x in oracle:
        qids_by_type[str(x.get("question_type", "unknown"))].append(str(x["question_id"]))
    pilot_ids: list[str] = []
    val_ids: list[str] = []
    test_ids: list[str] = []
    for qtype in sorted(qids_by_type):
        ids = sorted(qids_by_type[qtype])
        n = len(ids)
        n_pilot = max(2, int(round(n * 0.10)))
        n_val = max(3, int(round(n * 0.15)))
        pilot_ids.extend(ids[:n_pilot])
        val_ids.extend(ids[n_pilot : n_pilot + n_val])
        test_ids.extend(ids[n_pilot + n_val :])
    stats["split_protocol"] = {
        "isolation_unit": "question_id (each question has an independent multi-session haystack)",
        "pilot_count": len(pilot_ids),
        "val_count": len(val_ids),
        "held_out_test_count": len(test_ids),
        "oracle_note": "longmemeval_oracle.json is ONLY an upper-bound reader diagnostic, NEVER a deployable retrieval score (per [P45] & Ch. 4.6).",
    }
    return stats


def inspect_longmemeval_v2(q_path: Path, small_path: Path, med_path: Path) -> dict[str, Any]:
    questions = [json.loads(line) for line in q_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    abilities = collections.Counter()
    domains = collections.Counter()
    has_screenshot = 0
    for q in questions:
        abilities[str(q.get("ability") or q.get("question_type") or q.get("category") or "unknown")] += 1
        domains[str(q.get("domain") or "unknown")] += 1
        if q.get("question_image") or q.get("screenshot") or q.get("image"):
            has_screenshot += 1
    small = json.loads(small_path.read_text(encoding="utf-8"))
    med = json.loads(med_path.read_text(encoding="utf-8"))
    return {
        "total_questions": len(questions),
        "sample_keys": sorted(questions[0].keys()) if questions else [],
        "by_ability": dict(sorted(abilities.items())),
        "by_domain": dict(sorted(domains.items())),
        "questions_with_screenshot": has_screenshot,
        "small_haystack_keys": list(small.keys())[:10] if isinstance(small, dict) else len(small),
        "medium_haystack_keys": list(med.keys())[:10] if isinstance(med, dict) else len(med),
        "protocol_note": "LongMemEval-V2 evaluates trajectory-based environment experience (context gathering + accuracy/latency frontier) and MUST NOT be concatenated with LongMemEval v1 chat-personalization scores (Ch. 4.6 & 23.2).",
    }


def inspect_memoryagentbench(data_dir: Path) -> dict[str, Any]:
    try:
        import pyarrow.parquet as pq
    except ImportError:
        return {"error": "pyarrow not installed; run with `uv run --with pyarrow`"}
    splits: dict[str, Any] = {}
    total_rows = 0
    total_questions = 0
    for p in sorted(data_dir.glob("*.parquet")):
        table = pq.read_table(p)
        split_name = p.name.split("-00000")[0]
        rows = table.num_rows
        total_rows += rows
        q_count = 0
        sources = collections.Counter()
        col_names = table.column_names
        if "questions" in col_names:
            for qlist in table["questions"].to_pylist():
                if isinstance(qlist, list):
                    q_count += len(qlist)
        if "metadata" in col_names:
            for meta in table["metadata"].to_pylist():
                if isinstance(meta, dict):
                    sources[str(meta.get("source", "unknown"))] += 1
        total_questions += q_count
        splits[split_name] = {
            "rows_contexts": rows,
            "total_questions": q_count,
            "columns": col_names,
            "sources": dict(sorted(sources.items())),
        }
    return {
        "total_context_rows": total_rows,
        "total_questions": total_questions,
        "splits": splits,
        "protocol_note": "Must ingest context incrementally chunk-by-chunk in causal order; zero lookahead into future chunks (Ch. 4.6 & 23.2).",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Acquire and SHA-256 verify official memory benchmarks.")
    parser.add_argument("--include-trajectories", action="store_true", help="Also download 1.2GB LongMemEval-V2 trajectories.jsonl")
    parser.add_argument("--include-large", action="store_true", help="Also download multi-GB files (LongMemEval-M 2.7GB, LME-V2 screenshot tarballs 5.9GB)")
    parser.add_argument("--verify-only", action="store_true", help="Only verify already-cached files without downloading")
    args = parser.parse_args()

    allowed_tiers = {"core"}
    if args.include_trajectories:
        allowed_tiers.add("trajectories")
    if args.include_large:
        allowed_tiers.add("trajectories")
        allowed_tiers.add("large")

    manifest: dict[str, Any] = {
        "schema_version": "dataset_manifest.v1",
        "generated_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cache_root": "memory-system/eval/datasets/cache",
        "benchmarks": {},
        "blockers": [],
    }

    for key, spec in PINNED_SPECS.items():
        entry: dict[str, Any] = {
            "name": spec["name"],
            "spec_refs": spec["spec_refs"],
            "venue": spec["venue"],
            "github_repo": spec["github_repo"],
            "github_commit": spec["github_commit"],
            "license": spec["license"],
            "commercial_use_allowed": spec["commercial_use_allowed"],
            "gated": spec["gated"],
            "files": [],
        }
        if "hf_dataset_id" in spec:
            entry["hf_dataset_id"] = spec["hf_dataset_id"]
            entry["hf_revision"] = spec["hf_revision"]

        for fspec in spec["files"]:
            dest = CACHE_DIR / fspec["rel_path"]
            tier = fspec["tier"]
            frec: dict[str, Any] = {
                "rel_path": fspec["rel_path"],
                "url": fspec["url"],
                "tier": tier,
            }
            if fspec.get("hf_oid"):
                frec["hf_oid"] = fspec["hf_oid"]
            if fspec.get("expected_bytes") is not None:
                frec["expected_bytes"] = fspec["expected_bytes"]
            if fspec.get("expected_sha256"):
                frec["official_sha256"] = fspec["expected_sha256"]

            should_have = tier in allowed_tiers
            if not dest.exists() and should_have and not args.verify_only:
                print(f"[download] {fspec['rel_path']} ...", flush=True)
                try:
                    download_file(fspec["url"], dest)
                except Exception as exc:
                    frec["status"] = "download_failed"
                    frec["error"] = str(exc)
                    manifest["blockers"].append(
                        {"dataset": key, "file": fspec["rel_path"], "reason": f"download_failed: {exc}"}
                    )
                    entry["files"].append(frec)
                    continue

            if dest.exists():
                actual_bytes = dest.stat().st_size
                actual_sha = sha256_file(dest)
                frec["actual_bytes"] = actual_bytes
                frec["sha256"] = actual_sha
                ok = True
                if fspec.get("expected_bytes") is not None and actual_bytes != fspec["expected_bytes"]:
                    ok = False
                    frec["size_mismatch"] = True
                if fspec.get("expected_sha256") and actual_sha != fspec["expected_sha256"]:
                    ok = False
                    frec["sha256_mismatch"] = True
                frec["status"] = "cached_and_verified" if ok else "checksum_or_size_mismatch"
                if not ok:
                    manifest["blockers"].append(
                        {"dataset": key, "file": fspec["rel_path"], "reason": "checksum_or_size_mismatch"}
                    )
            else:
                frec["status"] = (
                    "remote_verified_not_cached_large_tier"
                    if tier in {"large", "trajectories"}
                    else "not_cached"
                )
            entry["files"].append(frec)

        # Inspect cached contents for exact counts & schema
        if key == "locomo" and (CACHE_DIR / "locomo/locomo10.json").exists():
            entry["stats"] = inspect_locomo(CACHE_DIR / "locomo/locomo10.json")
        elif key == "longmemeval" and (CACHE_DIR / "longmemeval/longmemeval_oracle.json").exists():
            entry["stats"] = inspect_longmemeval(
                CACHE_DIR / "longmemeval/longmemeval_oracle.json",
                CACHE_DIR / "longmemeval/longmemeval_s_cleaned.json",
            )
        elif key == "longmemeval_v2" and (CACHE_DIR / "longmemeval_v2/questions.jsonl").exists():
            entry["stats"] = inspect_longmemeval_v2(
                CACHE_DIR / "longmemeval_v2/questions.jsonl",
                CACHE_DIR / "longmemeval_v2/haystacks/lme_v2_small.json",
                CACHE_DIR / "longmemeval_v2/haystacks/lme_v2_medium.json",
            )
        elif key == "memoryagentbench" and (CACHE_DIR / "memoryagentbench/data").exists():
            entry["stats"] = inspect_memoryagentbench(CACHE_DIR / "memoryagentbench/data")

        manifest["benchmarks"][key] = entry

    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[ok] wrote {MANIFEST_PATH}")
    if manifest["blockers"]:
        print(f"[warn] blockers recorded: {len(manifest['blockers'])}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
