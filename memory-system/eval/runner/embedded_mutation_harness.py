#!/usr/bin/env python3
"""Independent Targeted Mutation Testing Harness (Section 8G) for @moonweaveai/orsus-experimental-memory-embedded.

NEVER edits packages/experimental/memory-embedded/. Copies it into an isolated scratch sandbox under
memory-system/eval/runner/.mutation_sandbox_embedded/, verifies unmutated baseline passes 100% against
real file-backed node:sqlite, then applies 8 surgical invariant-breaking mutations one at a time and
proves every single mutant is KILLED by the embedded test suite.
"""

from __future__ import annotations

import datetime
import json
import os
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent
WORKTREE = RUNNER_DIR.parents[2]
SRC_PKG = WORKTREE / "packages" / "experimental" / "memory-embedded"
SANDBOX_ROOT = RUNNER_DIR / ".mutation_sandbox_embedded"
SANDBOX_PKG = SANDBOX_ROOT / "memory-embedded"
OUT_PATH = WORKTREE / "memory-system" / "reports" / "embedded_mutation_test_report.json"


@dataclass(frozen=True)
class TargetedMutation:
    id: str
    invariant: str
    rel_file: str
    target: str
    replacement: str
    test_file: str
    expected_catch: str


MUTATIONS: list[TargetedMutation] = [
    TargetedMutation(
        id="EMUT-01_disable_deletion_epoch_check",
        invariant="Consolidation vs Deletion epoch serialization (Ch. 19.5)",
        rel_file="src/storage.ts",
        target="      if (scope.deletion_epoch !== input.expected_scope_epoch) {",
        replacement="      if (false && scope.deletion_epoch !== input.expected_scope_epoch) {",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Unrelated delete advancing deletion_epoch must abort stale consolidation",
    ),
    TargetedMutation(
        id="EMUT-02_swap_valid_and_recorded_time",
        invariant="Bitemporal valid_from/valid_to vs recorded_from/recorded_to separation (Ch. 5.6, 10.4, 24.3)",
        rel_file="src/storage.ts",
        target=(
            '      const cutoff = Date.parse(input.recorded_time_cutoff)\n'
            '      if (!Number.isFinite(cutoff)) return []\n'
            '      const iso = new Date(cutoff).toISOString()\n'
            '      clauses.push("unixepoch(f.recorded_from, \'subsec\') <= unixepoch(?, \'subsec\')",\n'
            '        "(f.recorded_to IS NULL OR unixepoch(?, \'subsec\') < unixepoch(f.recorded_to, \'subsec\'))")\n'
            '      params.push(iso, iso)\n'
            '    }\n'
            '    const time = input.valid_time\n'
            "    if (time !== undefined && time.relation !== 'any') {\n"
            '      const now = input.recorded_time_cutoff ?? new Date().toISOString()\n'
            "      if (time.relation === 'at') {\n"
            '        const at = Date.parse(time.at_utc ?? now)\n'
            '        if (!Number.isFinite(at)) return []\n'
            '        const iso = new Date(at).toISOString()\n'
            '        clauses.push("unixepoch(f.valid_from, \'subsec\') <= unixepoch(?, \'subsec\')",\n'
            '          "(f.valid_to IS NULL OR unixepoch(?, \'subsec\') < unixepoch(f.valid_to, \'subsec\'))")\n'
            '        params.push(iso, iso)\n'
        ),
        replacement=(
            '      const cutoff = Date.parse(input.recorded_time_cutoff)\n'
            '      if (!Number.isFinite(cutoff)) return []\n'
            '      const iso = new Date(cutoff).toISOString()\n'
            '      clauses.push("unixepoch(f.valid_from, \'subsec\') <= unixepoch(?, \'subsec\')",\n'
            '        "(f.valid_to IS NULL OR unixepoch(?, \'subsec\') < unixepoch(f.valid_to, \'subsec\'))")\n'
            '      params.push(iso, iso)\n'
            '    }\n'
            '    const time = input.valid_time\n'
            "    if (time !== undefined && time.relation !== 'any') {\n"
            '      const now = input.recorded_time_cutoff ?? new Date().toISOString()\n'
            "      if (time.relation === 'at') {\n"
            '        const at = Date.parse(time.at_utc ?? now)\n'
            '        if (!Number.isFinite(at)) return []\n'
            '        const iso = new Date(at).toISOString()\n'
            '        clauses.push("unixepoch(f.recorded_from, \'subsec\') <= unixepoch(?, \'subsec\')",\n'
            '          "(f.recorded_to IS NULL OR unixepoch(?, \'subsec\') < unixepoch(f.recorded_to, \'subsec\'))")\n'
            '        params.push(iso, iso)\n'
        ),
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Bitemporal Ch. 24.3 historical query test fails",
    ),
    TargetedMutation(
        id="EMUT-03_disable_feedback_processed_dedup",
        invariant="Feedback processed-ledger double-counting guard (Ch. 17.3)",
        rel_file="src/storage.ts",
        target="      if (existing !== undefined && colNullableString(existing['processed_at']) !== null) {",
        replacement="      if (false && existing !== undefined && colNullableString(existing['processed_at']) !== null) {",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Duplicate feedback idempotency / revision replay test fails",
    ),
    TargetedMutation(
        id="EMUT-04_mix_same_dim_embedding_spaces",
        invariant="Embedding space isolation across same-dimension models (Ch. 9.10, 23.9#10)",
        rel_file="src/storage.ts",
        target="         AND embedding_space_id = ?",
        replacement="         AND (? IS NOT NULL)",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Dense vector search embedding_space_id isolation test fails",
    ),
    TargetedMutation(
        id="EMUT-05_disable_job_fence_check",
        invariant="Worker job stale fence commit rejection even by same worker (Ch. 19.8)",
        rel_file="src/storage.ts",
        target="      || fence !== assertion.fence",
        replacement="      || (false && fence !== assertion.fence)",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Same-worker stale fence commit rejection test fails",
    ),
    TargetedMutation(
        id="EMUT-06_max_position_projection_watermark",
        invariant="Contiguous projection watermark prefix without jumping gaps (Ch. 19.6)",
        rel_file="src/lexical.ts",
        target=(
            "    while (completed.has(contiguous + 1)) {\n"
            "      completed.delete(contiguous + 1)\n"
            "      contiguous += 1\n"
            "    }"
        ),
        replacement="    contiguous = Math.max(contiguous, position)",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Projection watermark gap test (pos 41 fail, pos 42 pass => stays 40) fails",
    ),
    TargetedMutation(
        id="EMUT-07_disable_read_barrier_and_tombstone_gate",
        invariant="Final Read Linearization Gate read-barrier & tombstone filtering (Ch. 19.5, 25.10)",
        rel_file="src/storage.ts",
        target=(
            "        if (scope.read_barrier_until !== null && Date.parse(scope.read_barrier_until) > nowMs) {\n"
            "          throw new EmbeddedMemoryError(\n"
            "            'READ_BARRIER_ACTIVE',\n"
            "            `Read barrier active on scope \"${ns}\" until ${scope.read_barrier_until}`,\n"
            "            { namespace: ns, read_barrier_until: scope.read_barrier_until },\n"
            "          )\n"
            "        }"
        ),
        replacement=(
            "        if (false && scope.read_barrier_until !== null && Date.parse(scope.read_barrier_until) > nowMs) {\n"
            "          throw new EmbeddedMemoryError('READ_BARRIER_ACTIVE', 'disabled')\n"
            "        }"
        ),
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Active read-barrier enforcement test fails",
    ),
    TargetedMutation(
        id="EMUT-08_disable_ingest_content_hash_conflict",
        invariant="IN-01 source identity 409 Conflict when content differs (Ch. 11.2, 23.9#9)",
        rel_file="src/storage.ts",
        target=(
            "          || (existingRow['canonical_content_sha256'] == null\n"
            "            ? existingRow['content_sha256'] !== (canonicalDigest === null\n"
            "              ? observation.content_sha256 : sha256Hex(canonicalContent ?? rawIdentity))\n"
            "            : existingRow['canonical_content_sha256'] !== incomingCanonicalDigest)) {"
        ),
        replacement="          || false) {",
        test_file="tests/embedded-storage.spec.ts",
        expected_catch="Conflicting duplicate observation ingest 409 test fails",
    ),
]


def setup_clean_sandbox() -> None:
    if SANDBOX_ROOT.exists():
        shutil.rmtree(SANDBOX_ROOT)
    SANDBOX_PKG.mkdir(parents=True, exist_ok=True)
    for sub in ("src", "tests"):
        shutil.copytree(SRC_PKG / sub, SANDBOX_PKG / sub)
    for f in ("package.json", "tsconfig.json"):
        shutil.copy2(SRC_PKG / f, SANDBOX_PKG / f)
    ts_path = SANDBOX_PKG / "tsconfig.json"
    ts_obj = json.loads(ts_path.read_text(encoding="utf-8"))
    ts_obj["extends"] = str(WORKTREE / "tsconfig.base.json")
    ts_path.write_text(json.dumps(ts_obj, indent=2) + "\n", encoding="utf-8")
    src_nm = SRC_PKG / "node_modules"
    if src_nm.exists():
        os.symlink(src_nm, SANDBOX_PKG / "node_modules")
    (SANDBOX_PKG / "vitest.sandbox.config.ts").write_text(
        "import { defineConfig } from 'vitest/config'\n"
        f"export default defineConfig({{ root: {json.dumps(str(SANDBOX_PKG))}, test: {{ include: ['tests/**/*.spec.ts'], testTimeout: 30000 }} }})\n",
        encoding="utf-8",
    )


def run_sandbox_test(test_rel_path: str) -> tuple[int, str, float]:
    t0 = time.perf_counter()
    proc = subprocess.run(
        [
            "pnpm",
            "exec",
            "vitest",
            "run",
            "--config",
            str(SANDBOX_PKG / "vitest.sandbox.config.ts"),
            test_rel_path,
        ],
        cwd=str(WORKTREE),
        capture_output=True,
        text=True,
    )
    dt = time.perf_counter() - t0
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    return proc.returncode, combined, dt


def extract_failing_lines(output: str) -> list[str]:
    hits: list[str] = []
    for line in output.splitlines():
        s = line.strip()
        if s.startswith("FAIL ") or s.startswith("× ") or "AssertionError" in s or "expected " in s or "EmbeddedMemoryError" in s:
            hits.append(s[:220])
    return hits[:6]


def main() -> int:
    try:
        print("[1/3] Setting up isolated sandbox copy & verifying unmutated baseline on real node:sqlite...", flush=True)
        setup_clean_sandbox()
        rc_a, out_a, dt_a = run_sandbox_test("tests/embedded-storage.spec.ts")
        rc_b, out_b, dt_b = run_sandbox_test("tests/legacy-migration.spec.ts")
        if rc_a != 0 or rc_b != 0:
            print("[ERROR] Unmutated sandbox baseline failed! Refusing to attribute failures to mutations.", file=sys.stderr)
            print(out_a[-1500:], file=sys.stderr)
            print(out_b[-1500:], file=sys.stderr)
            return 2
        print(f"  Baseline PASS: embedded-storage ({dt_a:.2f}s) + legacy-migration ({dt_b:.2f}s)", flush=True)

        print(f"[2/3] Executing {len(MUTATIONS)} surgical targeted mutations against real node:sqlite...", flush=True)
        results: list[dict[str, Any]] = []
        killed_count = 0

        for m in MUTATIONS:
            setup_clean_sandbox()
            target_path = SANDBOX_PKG / m.rel_file
            original = target_path.read_text(encoding="utf-8")
            occurrences = original.count(m.target)
            if occurrences != 1:
                raise RuntimeError(f"Mutation {m.id}: expected 1 occurrence in {m.rel_file}, found {occurrences}")
            mutated = original.replace(m.target, m.replacement, 1)
            target_path.write_text(mutated, encoding="utf-8")

            rc, out, dt = run_sandbox_test(m.test_file)
            killed = rc != 0
            if killed:
                killed_count += 1
            evidence = extract_failing_lines(out)
            print(f"  [{m.id}] killed={killed} ({dt:.2f}s) -> {evidence[:2]}", flush=True)
            results.append(
                {
                    "id": m.id,
                    "invariant": m.invariant,
                    "target_file": f"packages/experimental/memory-embedded/{m.rel_file}",
                    "test_file": m.test_file,
                    "expected": m.expected_catch,
                    "killed": killed,
                    "exit_code": rc,
                    "duration_sec": round(dt, 2),
                    "evidence": " | ".join(evidence),
                }
            )

        report = {
            "schema_version": "mutation_test_report.v1",
            "executed_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "target_package": "@moonweaveai/orsus-experimental-memory-embedded",
            "source_package_untouched": True,
            "unmutated_baseline_passed": True,
            "total": len(MUTATIONS),
            "killed": killed_count,
            "survived": len(MUTATIONS) - killed_count,
            "kill_rate": killed_count / len(MUTATIONS),
            "mutations": results,
        }
        OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        OUT_PATH.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"[3/3] Embedded Mutation Testing Complete: {killed_count}/{len(MUTATIONS)} KILLED -> {OUT_PATH}", flush=True)
        return 0 if killed_count == len(MUTATIONS) else 1
    finally:
        if SANDBOX_ROOT.exists():
            shutil.rmtree(SANDBOX_ROOT)


if __name__ == "__main__":
    raise SystemExit(main())
