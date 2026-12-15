#!/usr/bin/env python3
"""Validate and cryptographically freeze memory-system/eval/evaluation_plan.yaml.

Enforces Ch. 4.6 & Section 9:
  - All dataset/suite SHA-256 digests in evaluation_plan.yaml must match disk.
  - Freezing refuses any remaining PENDING_MODEL_RUNTIME_PIN or REQUIRED placeholders.
  - Produces memory-system/eval/evaluation_plan.freeze.json recording git commit + SHA-256.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import yaml

EVAL_DIR = Path(__file__).resolve().parent
WORKTREE = EVAL_DIR.parents[1]
PLAN_PATH = EVAL_DIR / "evaluation_plan.yaml"
FREEZE_PATH = EVAL_DIR / "evaluation_plan.freeze.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def find_placeholders(obj: Any, prefix: str = "") -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            hits.extend(find_placeholders(v, f"{prefix}.{k}" if prefix else str(k)))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            hits.extend(find_placeholders(v, f"{prefix}[{i}]"))
    elif isinstance(obj, str):
        if "PENDING_MODEL_RUNTIME_PIN" in obj or "REQUIRED" in obj:
            hits.append(f"{prefix}={obj}")
    return hits


def verify_plan_integrity(plan: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    # Check 10 baselines and 14 ablation rows
    if len(plan.get("baselines", [])) < 10:
        errors.append(f"Expected >= 10 baselines, found {len(plan.get('baselines', []))}")
    ablations = plan.get("ablation_matrix_ch23_8", [])
    if len(ablations) != 14:
        errors.append(f"Expected exactly 14 Ch. 23.8 ablation rows, found {len(ablations)}")

    # Verify suite & dataset SHA-256 digests on disk
    checks = [
        (plan["datasets"]["independent_zh_heldout"]["file"], plan["datasets"]["independent_zh_heldout"]["sha256"]),
        (plan["datasets"]["protocol_acceptance_suite_axis_B_only"]["file"], plan["datasets"]["protocol_acceptance_suite_axis_B_only"]["sha256"]),
        (plan["datasets"]["public_benchmarks"]["locomo"]["file"], plan["datasets"]["public_benchmarks"]["locomo"]["sha256"]),
        (plan["datasets"]["public_benchmarks"]["longmemeval_cleaned"]["files"]["s_cleaned"]["path"], plan["datasets"]["public_benchmarks"]["longmemeval_cleaned"]["files"]["s_cleaned"]["sha256"]),
        (plan["datasets"]["public_benchmarks"]["longmemeval_cleaned"]["files"]["oracle"]["path"], plan["datasets"]["public_benchmarks"]["longmemeval_cleaned"]["files"]["oracle"]["sha256"]),
    ]
    for rel_path, expected_sha in checks:
        p = WORKTREE / rel_path
        if not p.exists():
            errors.append(f"Missing referenced artifact: {rel_path}")
        else:
            actual = sha256_file(p)
            if actual != expected_sha:
                errors.append(f"SHA-256 mismatch for {rel_path}: expected {expected_sha}, got {actual}")
    return errors


def git_head() -> str:
    return subprocess.check_output(["git", "-C", str(WORKTREE), "rev-parse", "HEAD"], text=True).strip()


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate or freeze an evaluation plan YAML")
    parser.add_argument("--plan", default=str(PLAN_PATH), help="Path to evaluation plan YAML")
    parser.add_argument("--freeze-out", default=None, help="Output path for .freeze.json (defaults alongside --plan)")
    parser.add_argument("--check-draft", action="store_true", help="Validate YAML structure and dataset hashes (allows PENDING_MODEL_RUNTIME_PIN)")
    parser.add_argument("--freeze", action="store_true", help="Freeze the plan YAML and write .freeze.json (forbids any placeholders)")
    args = parser.parse_args()

    plan_path = Path(args.plan).resolve()
    freeze_path = Path(args.freeze_out).resolve() if args.freeze_out else plan_path.with_suffix(".freeze.json")

    plan = yaml.safe_load(plan_path.read_text(encoding="utf-8"))
    errors = verify_plan_integrity(plan)
    placeholders = find_placeholders(plan)

    if args.freeze:
        if placeholders:
            errors.append(f"Cannot freeze with unresolved placeholders: {placeholders}")
        if plan.get("freeze_status") != "frozen":
            errors.append(f"Set freeze_status: frozen in {plan_path.name} before calling --freeze")

    if errors:
        print(json.dumps({"ok": False, "errors": errors, "placeholders": placeholders}, indent=2))
        return 1

    plan_sha = sha256_file(plan_path)
    result = {
        "ok": True,
        "mode": "freeze" if args.freeze else "check_draft",
        "plan_path": str(plan_path.relative_to(WORKTREE)),
        "plan_sha256": plan_sha,
        "git_commit": git_head(),
        "baselines_count": len(plan["baselines"]),
        "ablation_rows_count": len(plan["ablation_matrix_ch23_8"]),
        "condition_ids": sorted({
            entry["id"]
            for section in ("baselines", "ablation_matrix_ch23_8", "additional_conditions")
            for entry in plan.get(section, [])
        }),
        "unresolved_model_pins": placeholders,
    }
    if args.freeze:
        result["frozen_at_utc"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with freeze_path.open("x", encoding="utf-8") as destination:
            json.dump(result, destination, indent=2)
            destination.write("\n")
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
