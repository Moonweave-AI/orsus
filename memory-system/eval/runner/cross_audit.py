#!/usr/bin/env python3
"""Independent cross-auditor for spec-ledger, math-kernel, pg-infra, model-runtime, and pipeline-api.

Performs read-only independent checks against the verbatim 309KB spec and AGENTS.md rules.
NEVER edits implementation files under packages/ or other workers' owned directories.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent
WORKTREE = RUNNER_DIR.parents[2]
RAW_SPEC_PATH = Path("/Users/chikakomari/Downloads/Agent_Memory_Complete_System_2026-12-09.md")
VERBATIM_SPEC_SHA256 = "294ffb842b682650596a46a31f4c28d8bfb214bc45f7c8953038e0dfda247273"
OUT_PATH = WORKTREE / "memory-system" / "reports" / "cross_audit_summary.json"

BANNED_WORD_RE = re.compile("prove" + "nance", re.IGNORECASE)
UNKNOWN_CAST_RE = re.compile(r"\bas\s+unknown\b|(?<![A-Za-z0-9_$])<\s*unknown\s*>\s*(?=[A-Za-z0-9_$(\[{])")


def strip_ts_comments(source: str) -> str:
    """Strip // and /* */ comments so comment prose mentioning rules does not trigger false positives."""
    no_block = re.sub(r"/\*[\s\S]*?\*/", "", source)
    return re.sub(r"//[^\n]*", "", no_block)


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse_raw_spec_ground_truth(spec_path: Path) -> dict[str, Any]:
    """Fence-aware independent extraction of display equation tags, mermaid blocks, and ref IDs."""
    text = spec_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_lang = ""
    mermaid_count = 0
    display_tags: list[str] = []
    ref_defs: list[str] = []
    chapters: list[str] = []

    ref_def_re = re.compile(r"^\[([RTPMS]\d+)\]:\s+https?://")
    tag_re = re.compile(r"\\tag\{([^}]+)\}")

    for line in lines:
        stripped = line.lstrip()
        if not in_fence:
            m = re.match(r"^(`{3,}|~{3,})(.*)$", stripped)
            if m:
                in_fence = True
                fence_char = m.group(1)[0]
                fence_len = len(m.group(1))
                fence_lang = m.group(2).strip().lower()
                if fence_lang.startswith("mermaid"):
                    mermaid_count += 1
                continue
            if line.startswith("## "):
                chapters.append(line[3:].strip())
            for tm in tag_re.finditer(line):
                display_tags.append(tm.group(1).strip())
            rm = ref_def_re.match(line.strip())
            if rm:
                ref_defs.append(rm.group(1))
        else:
            if re.match(rf"^{re.escape(fence_char)}{{{fence_len},}}\s*$", stripped):
                in_fence = False
                fence_char = ""
                fence_len = 0
                fence_lang = ""

    return {
        "sha256": sha256_file(spec_path),
        "bytes": spec_path.stat().st_size,
        "lines": len(lines),
        "chapters_count": len(chapters),
        "display_tags": display_tags,
        "unique_display_tags": sorted(set(display_tags)),
        "mermaid_count": mermaid_count,
        "ref_defs": sorted(set(ref_defs)),
    }


def audit_packages_agents_hygiene(pkg_dir: Path) -> list[str]:
    """Check AGENTS.md compliance inside a packages/experimental/memory-* package."""
    issues: list[str] = []
    if not pkg_dir.exists():
        return [f"missing_package_dir:{pkg_dir.name}"]
    pkg_json_path = pkg_dir / "package.json"
    if not pkg_json_path.exists():
        issues.append("missing_package_json")
    else:
        pj = json.loads(pkg_json_path.read_text(encoding="utf-8"))
        name = pj.get("name", "")
        if not name.startswith("@moonweaveai/orsus-experimental-"):
            issues.append(f"invalid_package_name_prefix:{name}")
        if pj.get("type") != "module":
            issues.append("missing_type_module")
        if "private" in pj:
            issues.append("unexpected_private_field_in_experimental_pkg")
        if pj.get("publishConfig", {}).get("access") != "public":
            issues.append("missing_publishConfig_public")

    src_dir = pkg_dir / "src"
    if src_dir.exists():
        for ts in sorted(src_dir.rglob("*.ts")):
            raw = ts.read_bytes()
            if raw and not raw.endswith(b"\n"):
                issues.append(f"missing_trailing_newline:{ts.relative_to(pkg_dir)}")
            txt = raw.decode("utf-8")
            if BANNED_WORD_RE.search(txt):
                issues.append(f"banned_origin_label_found:{ts.relative_to(pkg_dir)}")
            code_only = strip_ts_comments(txt)
            if UNKNOWN_CAST_RE.search(code_only):
                issues.append(f"forbidden_unknown_cast:{ts.relative_to(pkg_dir)}")
    return issues


def audit_spec_ledger() -> dict[str, Any]:
    gt = parse_raw_spec_ground_truth(RAW_SPEC_PATH)
    spec_copy = WORKTREE / "memory-system" / "spec" / "Agent_Memory_Complete_System_2026-12-09.md"
    ledgers_dir = WORKTREE / "memory-system" / "ledgers"
    findings: list[str] = []

    if not spec_copy.exists():
        return {"status": "waiting_for_deliverable", "findings": ["spec copy not yet created"]}
    copy_sha = sha256_file(spec_copy)
    if copy_sha != VERBATIM_SPEC_SHA256:
        findings.append(f"P0: spec copy SHA-256 mismatch ({copy_sha} != {VERBATIM_SPEC_SHA256})")

    required_ledgers = [
        "requirements.jsonl",
        "math_inventory.json",
        "symbol_registry.json",
        "algorithm_profiles.yaml",
        "diagrams_map.json",
        "traceability.jsonl",
        "reference_adoption.md",
    ]
    missing_ledgers = [f for f in required_ledgers if not (ledgers_dir / f).exists()]
    if missing_ledgers:
        return {
            "status": "incomplete",
            "missing_ledgers": missing_ledgers,
            "spec_copy_sha256_ok": copy_sha == VERBATIM_SPEC_SHA256,
            "findings": findings + [f"missing ledgers: {missing_ledgers}"],
        }

    # Verify all 122 display equation tags are present in math_inventory.json
    math_inv = json.loads((ledgers_dir / "math_inventory.json").read_text(encoding="utf-8"))
    math_text = json.dumps(math_inv, ensure_ascii=False)
    missing_tags = [t for t in gt["unique_display_tags"] if t not in math_text]
    if missing_tags:
        findings.append(f"P0: {len(missing_tags)} display equation tags missing from math_inventory.json: {missing_tags[:10]}")

    # Verify all 15 diagrams in diagrams_map.json
    diag_map = json.loads((ledgers_dir / "diagrams_map.json").read_text(encoding="utf-8"))
    diag_text = json.dumps(diag_map, ensure_ascii=False)
    missing_figs = [f"fig-{i:02d}" for i in range(1, 16) if f"fig-{i:02d}" not in diag_text]
    if missing_figs:
        findings.append(f"P0: missing Mermaid figures in diagrams_map.json: {missing_figs}")

    # Verify all 130 reference IDs in reference_adoption.md
    ref_md = (ledgers_dir / "reference_adoption.md").read_text(encoding="utf-8")
    missing_refs = [r for r in gt["ref_defs"] if f"[{r}]" not in ref_md]
    if missing_refs:
        findings.append(f"P0: {len(missing_refs)} reference IDs missing from reference_adoption.md: {missing_refs[:10]}")

    # Check symbol_registry homonym isolation (D, p, H, L, R, B)
    sym_reg = json.loads((ledgers_dir / "symbol_registry.json").read_text(encoding="utf-8"))
    syms = sym_reg if isinstance(sym_reg, list) else sym_reg.get("symbols", sym_reg.get("entries", []))
    sym_ids = [s.get("symbol_id") for s in syms if isinstance(s, dict)]
    if len(sym_ids) != len(set(sym_ids)):
        findings.append("P0: duplicate symbol_id found in symbol_registry.json")
    d_entries = [s for s in syms if isinstance(s, dict) and s.get("symbol") in ("D", "`D`")]
    if len(d_entries) < 2:
        findings.append(f"P1: homonym 'D' should have >=2 distinct scoped entries (FSRS difficulty vs dim/deletion), found {len(d_entries)}")

    # Check requirements.jsonl prose invariants (bilingual semantic token groups)
    req_lines = [json.loads(l) for l in (ledgers_dir / "requirements.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    req_blob = json.dumps(req_lines, ensure_ascii=False).lower()
    math_blob = math_text.lower()
    key_invariant_groups = {
        "independent_evidence": ("独立证据", "independent evidence"),
        "one_based_rank": ("从1开始", "从 1 开始", "1-based"),
        "no_future_leak": ("未来", "future", "lookahead", "causal"),
        "r_note_erratum": ("r_note", "math-033"),
        "unobserved_not_failure": ("未观察", "unobserved"),
        "reranker_not_truth": ("高分", "reranker", "truth"),
        "old_state_parallel_update": ("旧状态", "old state", "pre-update"),
    }
    missing_inv = [
        label
        for label, aliases in key_invariant_groups.items()
        if not any(a in req_blob or a in math_blob for a in aliases)
    ]
    if missing_inv:
        findings.append(f"P1: prose invariant coverage missing groups: {missing_inv}")

    return {
        "status": "passed" if not findings else "findings_reported",
        "spec_sha256_verified": copy_sha == VERBATIM_SPEC_SHA256,
        "ground_truth_counts": {
            "chapters": gt["chapters_count"],
            "unique_display_tags": len(gt["unique_display_tags"]),
            "mermaid_diagrams": gt["mermaid_count"],
            "references": len(gt["ref_defs"]),
        },
        "ledger_counts": {
            "requirements_rows": len(req_lines),
            "symbol_registry_rows": len(syms),
        },
        "findings": findings,
    }


def main() -> int:
    summary: dict[str, Any] = {
        "audited_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "spec_ledger": audit_spec_ledger(),
    }
    for key, pkg_name in (
        ("math_kernel", "memory-math"),
        ("pg_infra", "memory-pg"),
        ("model_runtime", "memory-models"),
        ("pipeline_api", "memory-pipeline"),
    ):
        pkg_dir = WORKTREE / "packages" / "experimental" / pkg_name
        hygiene = audit_packages_agents_hygiene(pkg_dir)
        summary[key] = {
            "status": "hygiene_checked_awaiting_peer_done" if not hygiene else "hygiene_findings",
            "package_dir": str(pkg_dir.relative_to(WORKTREE)),
            "hygiene_issues": hygiene,
        }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
