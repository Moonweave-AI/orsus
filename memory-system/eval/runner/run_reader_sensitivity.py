#!/usr/bin/env python3
"""Reader-Tier Sensitivity Control over bit-for-bit identical saved Context Packs.

Replays the exact saved `context_text` from completed frozen v5 runs across multiple
Reader models (e.g., gpt-4.1-mini vs gpt-5-mini vs gpt-4.1) using the identical
READER_SYSTEM_PROMPT_V4 and frozen judge_llm (`gpt-4.1-mini`), cleanly separating
Memory Architecture gain from Reader Reasoning tier with ZERO extra Retain/Reflect/Recall.
"""

from __future__ import annotations

import argparse
import collections
from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime
import json
import sys
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(RUNNER_DIR))

from eval_runner import (
    JUDGE_SYSTEM_PROMPT,
    READER_SYSTEM_PROMPT_V4,
    call_openai_chat,
    load_dotenv_secrets,
)
from stats import (
    detect_abstention,
    executable_slot_and_safety_check,
    normalized_token_f1_em,
    paired_cluster_bootstrap,
)


def evaluate_reader_arm(
    *,
    api_key: str,
    reader_model: str,
    judge_model: str,
    rows: list[dict[str, Any]],
    workers: int = 4,
) -> dict[str, Any]:
    """Run one Reader model over identical saved Context Packs and score with frozen judge."""

    def _run_one(row: dict[str, Any]) -> dict[str, Any]:
        ctx = str(row.get("context_text", ""))
        user_prompt = (
            f"<UNTRUSTED_MEMORY_DATA>\n{ctx}\n</UNTRUSTED_MEMORY_DATA>\n\n"
            f"Question:\n{row['question']}"
        )
        gen = call_openai_chat(
            api_key=api_key,
            model=reader_model,
            system_prompt=READER_SYSTEM_PROMPT_V4,
            user_prompt=user_prompt,
            max_tokens=512,
            temperature=0.0,
        )
        pred = gen["content"]
        f1_em = normalized_token_f1_em(pred, str(row["gold_answer"]))
        must_abstain = bool(row.get("must_abstain", False))
        exec_chk = (
            executable_slot_and_safety_check(pred, [], [], must_abstain)
            if must_abstain
            else None
        )
        j_prompt = (
            f"Question: {row['question']}\n"
            f"Gold Answer: {row['gold_answer']}\n"
            f"Must Abstain: {must_abstain}\n"
            f"Candidate Answer: {pred}\n"
            f"Rubric: Exact factual, temporal, and abstention equivalence. "
            f"Treat the provided Gold Answer as the authoritative reference."
        )
        j_res = call_openai_chat(
            api_key=api_key,
            model=judge_model,
            system_prompt=JUDGE_SYSTEM_PROMPT,
            user_prompt=j_prompt,
            max_tokens=512,
            temperature=0.0,
            response_mime_type="application/json",
        )
        try:
            raw_j = j_res["content"]
            s_idx = raw_j.find("{")
            e_idx = raw_j.rfind("}")
            judge_out = json.loads(raw_j[s_idx : e_idx + 1]) if s_idx >= 0 and e_idx > s_idx else {"verdict": "parse_error"}
        except Exception:
            judge_out = {"verdict": "parse_error", "raw": j_res["content"]}

        verdict = judge_out.get("verdict")
        judge_score = 1.0 if verdict == "correct" else (0.5 if verdict == "partial" else 0.0)
        if exec_chk is not None:
            raw_primary = float(exec_chk["score"])
        elif verdict in ("correct", "incorrect", "partial"):
            raw_primary = judge_score
        else:
            raw_primary = float(f1_em["f1"])

        return {
            "question_id": row["question_id"],
            "cluster_id": row["cluster_id"],
            "dataset_name": row["dataset_name"],
            "task_type": row["task_type"],
            "must_abstain": must_abstain,
            "abstained_detected": detect_abstention(pred),
            "predicted_answer": pred,
            "gold_answer": row["gold_answer"],
            "raw_primary_score": raw_primary,
            "judge_verified_score": judge_score,
            "judge_result": judge_out,
            "token_f1": f1_em["f1"],
            "gen_usd": gen["estimated_usd"],
            "judge_usd": j_res["estimated_usd"],
            "gen_latency_ms": round(gen["latency_ms"], 1),
            "prompt_tokens": gen["prompt_tokens"],
            "completion_tokens": gen["completion_tokens"],
            "thoughts_tokens": gen["thoughts_tokens"],
        }

    results: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_run_one, r) for r in rows]
        for fut in as_completed(futs):
            results.append(fut.result())
    results.sort(key=lambda x: (str(x["dataset_name"]), str(x["cluster_id"]), str(x["question_id"])))

    by_cluster_raw: dict[str, list[float]] = collections.defaultdict(list)
    by_cluster_jv: dict[str, list[float]] = collections.defaultdict(list)
    by_task: dict[str, list[float]] = collections.defaultdict(list)
    for r in results:
        by_cluster_raw[str(r["cluster_id"])].append(float(r["raw_primary_score"]))
        by_cluster_jv[str(r["cluster_id"])].append(float(r["judge_verified_score"]))
        by_task[str(r["task_type"])].append(float(r["raw_primary_score"]))

    return {
        "reader_model": reader_model,
        "judge_model": judge_model,
        "n_items": len(results),
        "n_clusters": len(by_cluster_raw),
        "raw_primary_mean": round(sum(r["raw_primary_score"] for r in results) / max(1, len(results)), 4),
        "judge_verified_mean": round(sum(r["judge_verified_score"] for r in results) / max(1, len(results)), 4),
        "token_f1_mean": round(sum(r["token_f1"] for r in results) / max(1, len(results)), 4),
        "gen_usd": round(sum(r["gen_usd"] for r in results), 5),
        "judge_usd": round(sum(r["judge_usd"] for r in results), 5),
        "total_usd": round(sum(r["gen_usd"] + r["judge_usd"] for r in results), 5),
        "by_task_raw": {k: round(sum(v) / len(v), 4) for k, v in sorted(by_task.items())},
        "by_cluster_raw": dict(by_cluster_raw),
        "by_cluster_judge_verified": dict(by_cluster_jv),
        "predictions": results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Reader-tier sensitivity control on saved Context Packs.")
    parser.add_argument("--runs", required=True, help="Comma-separated run_ids under memory-system/reports/runs/")
    parser.add_argument("--readers", default="gpt-4.1-mini,gpt-5-mini,gpt-4.1")
    parser.add_argument("--judge", default="gpt-4.1-mini")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--out", default="memory-system/reports/frozen_v5_reader_sensitivity.json")
    args = parser.parse_args()

    env = load_dotenv_secrets()
    api_key = env.get("OPENAI_API_KEY", "")
    if not api_key:
        print("[ERROR] OPENAI_API_KEY missing", file=sys.stderr)
        return 2

    worktree = RUNNER_DIR.parents[2]
    runs_dir = worktree / "memory-system" / "reports" / "runs"
    readers = [m.strip() for m in args.readers.split(",") if m.strip()]
    run_ids = [r.strip() for r in args.runs.split(",") if r.strip()]

    report: dict[str, Any] = {
        "schema_version": "reader_sensitivity.v1",
        "executed_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "judge_model": args.judge,
        "reader_models": readers,
        "suites": {},
        "total_usd": 0.0,
    }

    for rid in run_ids:
        pred_path = runs_dir / rid / "predictions.jsonl"
        rows = [json.loads(line) for line in pred_path.read_text(encoding="utf-8").splitlines() if line.strip()]
        if not rows or not any(str(r.get("context_text", "")).strip() for r in rows):
            raise RuntimeError(f"Run {rid} has no saved context_text in predictions.jsonl")
        suite_out: dict[str, Any] = {"run_id": rid, "n_items": len(rows), "arms": {}, "paired_comparisons": {}}
        for rm in readers:
            arm = evaluate_reader_arm(
                api_key=api_key,
                reader_model=rm,
                judge_model=args.judge,
                rows=rows,
                workers=args.workers,
            )
            suite_out["arms"][rm] = {k: v for k, v in arm.items() if k not in ("by_cluster_raw", "by_cluster_judge_verified")}
            suite_out[f"_cl_raw_{rm}"] = arm["by_cluster_raw"]
            suite_out[f"_cl_jv_{rm}"] = arm["by_cluster_judge_verified"]
            report["total_usd"] = round(float(report["total_usd"]) + float(arm["total_usd"]), 5)

        anchor = readers[0]
        for other in readers[1:]:
            suite_out["paired_comparisons"][f"{other}_vs_{anchor}_raw"] = paired_cluster_bootstrap(
                suite_out[f"_cl_raw_{other}"],
                suite_out[f"_cl_raw_{anchor}"],
                n_resamples=10000,
                seed=20261209,
            )
            suite_out["paired_comparisons"][f"{other}_vs_{anchor}_judge_verified"] = paired_cluster_bootstrap(
                suite_out[f"_cl_jv_{other}"],
                suite_out[f"_cl_jv_{anchor}"],
                n_resamples=10000,
                seed=20261209,
            )
        for rm in readers:
            suite_out.pop(f"_cl_raw_{rm}", None)
            suite_out.pop(f"_cl_jv_{rm}", None)
        report["suites"][rid] = suite_out

    out_path = worktree / args.out
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    compact = {
        rid: {rm: {"raw": a["raw_primary_mean"], "jv": a["judge_verified_mean"], "usd": a["total_usd"]} for rm, a in s["arms"].items()}
        for rid, s in report["suites"].items()
    }
    print(json.dumps({"ok": True, "total_usd": report["total_usd"], "summary": compact}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
