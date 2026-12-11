#!/usr/bin/env python3
"""Deterministic validator for Ch. 23.9 lifecycle suite and Chinese held-out suite."""

from __future__ import annotations

import collections
import hashlib
import json
import sys
from pathlib import Path

SUITES_DIR = Path(__file__).resolve().parent
LIFECYCLE_PATH = SUITES_DIR / "ch23_9_lifecycle_suite.json"
ZH_HELDOUT_PATH = SUITES_DIR / "zh_realworld_heldout.json"

REQUIRED_LIFECYCLE_FIELDS = {
    "initial_state",
    "input_events",
    "permitted_observation_cutoff",
    "expected_state_changes",
    "forbidden_changes",
    "expected_evidence",
    "budget",
}


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate_lifecycle() -> tuple[list[str], dict]:
    errors: list[str] = []
    data = json.loads(LIFECYCLE_PATH.read_text(encoding="utf-8"))
    cases = data.get("cases", [])
    by_cat: dict[int, set[str]] = collections.defaultdict(set)
    seen_ids: set[str] = set()
    tenants: set[str] = set()
    ch24_found = False

    for c in cases:
        cid = c.get("case_id", "")
        if cid in seen_ids:
            errors.append(f"Duplicate lifecycle case_id: {cid}")
        seen_ids.add(cid)
        if cid == "CH24-E2E-FULL":
            ch24_found = True
        missing = REQUIRED_LIFECYCLE_FIELDS - set(c.keys())
        if missing:
            errors.append(f"{cid} missing required Ch. 23.9 fields: {sorted(missing)}")
        cat = c.get("category_id")
        pol = c.get("polarity")
        if isinstance(cat, int) and pol in {"positive", "negative", "boundary"}:
            by_cat[cat].add(pol)
        t = c.get("initial_state", {}).get("tenant_id")
        if t:
            tenants.add(t)

    for cat_id in range(1, 13):
        pols = by_cat.get(cat_id, set())
        missing_pol = {"positive", "negative", "boundary"} - pols
        if missing_pol:
            errors.append(f"Ch. 23.9 category {cat_id} missing polarities: {sorted(missing_pol)}")

    if not ch24_found:
        errors.append("Missing CH24-E2E-FULL end-to-end reference lifecycle case")

    summary = {
        "file": str(LIFECYCLE_PATH.name),
        "sha256": sha256_file(LIFECYCLE_PATH),
        "total_cases": len(cases),
        "categories_covered": len(by_cat),
        "ch24_e2e_present": ch24_found,
        "tenants": sorted(tenants),
    }
    return errors, summary


def validate_zh_heldout(lifecycle_tenants: set[str]) -> tuple[list[str], dict]:
    errors: list[str] = []
    data = json.loads(ZH_HELDOUT_PATH.read_text(encoding="utf-8"))
    clusters = data.get("clusters", [])
    val_tenants: set[str] = set()
    test_tenants: set[str] = set()
    seen_qids: set[str] = set()
    seen_obs: set[str] = set()
    q_by_split: collections.Counter[str] = collections.Counter()
    q_by_type: collections.Counter[str] = collections.Counter()

    for cl in clusters:
        cid = cl["cluster_id"]
        split = cl["split"]
        tenant = cl["tenant_id"]
        if tenant in lifecycle_tenants:
            errors.append(f"Tenant leak: {tenant} overlaps with lifecycle suite!")
        if split == "val_calibration":
            val_tenants.add(tenant)
        elif split == "held_out_test":
            test_tenants.add(tenant)
        else:
            errors.append(f"Unknown split {split} in cluster {cid}")

        cluster_obs_ids: set[str] = set()
        for sess in cl.get("sessions", []):
            for obs in sess.get("observations", []):
                oid = obs["obs_id"]
                if oid in seen_obs:
                    errors.append(f"Duplicate obs_id: {oid}")
                seen_obs.add(oid)
                cluster_obs_ids.add(oid)

        for q in cl.get("questions", []):
            qid = q["question_id"]
            if qid in seen_qids:
                errors.append(f"Duplicate question_id: {qid}")
            seen_qids.add(qid)
            q_by_split[split] += 1
            q_by_type[q["task_type"]] += 1
            for ev in q.get("gold_evidence_obs_ids", []):
                if ev not in cluster_obs_ids:
                    errors.append(f"{qid} references unknown gold_evidence_obs_id: {ev}")
            if not q.get("human_rubric"):
                errors.append(f"{qid} missing human_rubric")
            if not q.get("permitted_observation_cutoff"):
                errors.append(f"{qid} missing permitted_observation_cutoff")

    overlap = val_tenants & test_tenants
    if overlap:
        errors.append(f"Tenant overlap between val_calibration and held_out_test: {sorted(overlap)}")

    summary = {
        "file": str(ZH_HELDOUT_PATH.name),
        "sha256": sha256_file(ZH_HELDOUT_PATH),
        "clusters": len(clusters),
        "val_calibration_clusters": len(val_tenants),
        "held_out_test_clusters": len(test_tenants),
        "questions_by_split": dict(sorted(q_by_split.items())),
        "questions_by_task_type": dict(sorted(q_by_type.items())),
        "total_observations": len(seen_obs),
    }
    return errors, summary


def main() -> int:
    lc_err, lc_sum = validate_lifecycle()
    zh_err, zh_sum = validate_zh_heldout(set(lc_sum["tenants"]))
    all_err = lc_err + zh_err
    out = {"lifecycle_suite": lc_sum, "zh_realworld_heldout": zh_sum, "errors": all_err}
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 1 if all_err else 0


if __name__ == "__main__":
    raise SystemExit(main())
