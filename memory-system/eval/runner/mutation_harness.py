#!/usr/bin/env python3
"""Independent Targeted Mutation Testing Harness (Section 8G) for @moonweaveai/orsus-experimental-memory-pg.

NEVER edits packages/experimental/memory-pg/. Copies it into an isolated scratch sandbox under
memory-system/eval/runner/.mutation_sandbox/, verifies unmutated baseline passes 100% against
REAL PostgreSQL 17, then applies 8 surgical invariant-breaking mutations one at a time and
proves every single mutant is KILLED by the real PostgreSQL test suite.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent
WORKTREE = RUNNER_DIR.parents[2]
SRC_PKG = WORKTREE / "packages" / "experimental" / "memory-pg"
SANDBOX_ROOT = RUNNER_DIR / ".mutation_sandbox"
SANDBOX_PKG = SANDBOX_ROOT / "memory-pg"
OUT_PATH = WORKTREE / "memory-system" / "reports" / "mutation_test_report.json"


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
        id="MUT-01_disable_deletion_epoch_check",
        invariant="Consolidation vs Deletion epoch serialization (Ch. 19.5)",
        rel_file="src/repos/facts.ts",
        target="if (expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {",
        replacement="if (false && expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {",
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 4 consolidation-vs-deletion race test fails",
    ),
    TargetedMutation(
        id="MUT-02_swap_valid_and_recorded_time",
        invariant="Bitemporal valid_from/valid_to vs recorded_from/recorded_to separation (Ch. 5.6, 10.4, 24.3)",
        rel_file="src/repos/facts.ts",
        target=(
            "        'valid_from <= $2',\n"
            "        '(valid_to IS NULL OR $2 < valid_to)',\n"
            "        'recorded_from <= $3',\n"
            "        '(recorded_to IS NULL OR $3 < recorded_to)',"
        ),
        replacement=(
            "        'valid_from <= $3',\n"
            "        '(valid_to IS NULL OR $3 < valid_to)',\n"
            "        'recorded_from <= $2',\n"
            "        '(recorded_to IS NULL OR $2 < recorded_to)',"
        ),
        test_file="tests/schema-and-rls.spec.ts",
        expected_catch="Ch. 24.3 bitemporal as-of query test fails",
    ),
    TargetedMutation(
        id="MUT-03_disable_feedback_processed_dedup",
        invariant="Feedback processed-ledger double-counting guard (Ch. 17.3)",
        rel_file="src/repos/feedback.ts",
        target="if (exact !== undefined && exact.processed_at !== null) {",
        replacement="if (false && exact !== undefined && exact.processed_at !== null) {",
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 8 duplicate feedback idempotency / revision replay test fails",
    ),
    TargetedMutation(
        id="MUT-04_mix_same_dim_embedding_spaces",
        invariant="Embedding space isolation across same-dimension models (Ch. 9.10, 23.9#10)",
        rel_file="src/repos/search.ts",
        target="        'er.tenant_id = $1', 'er.embedding_space_id = $2', 'er.namespace = ANY($3::text[])',",
        replacement="        'er.tenant_id = $1', '($2::text IS NOT NULL)', 'er.namespace = ANY($3::text[])',",
        test_file="tests/schema-and-rls.spec.ts",
        expected_catch="pgvector embedding_space_id isolation test fails",
    ),
    TargetedMutation(
        id="MUT-05_disable_job_lease_and_fence_check",
        invariant="Worker job lease expiry + stale fence commit rejection (Ch. 19.8)",
        rel_file="src/repos/jobs.ts",
        target=(
            "  if (currentFence !== lease.fence) {\n"
            "    throw new StaleLeaseError(\n"
            "      `Stale fence on job ${lease.jobId}: claimed ${String(lease.fence)}, current ${String(currentFence)}`,\n"
            "      { jobId: lease.jobId, claimedFence: lease.fence, currentFence },\n"
            "    )\n"
            "  }"
        ),
        replacement="  if (false && currentFence !== lease.fence) { throw new StaleLeaseError('disabled') }",
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 3 stale fence commit rejection test fails",
    ),
    TargetedMutation(
        id="MUT-06_max_position_projection_watermark",
        invariant="Contiguous projection watermark prefix without jumping gaps (Ch. 19.6)",
        rel_file="src/repos/projections.ts",
        target=(
            "    while (completed.has(contiguous + 1)) {\n"
            "      completed.delete(contiguous + 1)\n"
            "      contiguous += 1\n"
            "    }"
        ),
        replacement="    contiguous = Math.max(contiguous, position)",
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 6 projection watermark gap test fails",
    ),
    TargetedMutation(
        id="MUT-07_disable_read_barrier_and_epoch_gate",
        invariant="Final Read Linearization Gate read-barrier & deletion_epoch enforcement (Ch. 19.5, 25.10)",
        rel_file="src/repos/read-gate.ts",
        target=(
            "        if (scope.readBarrierUntil !== null && scope.readBarrierUntil.getTime() > linearizedAt.getTime()) {\n"
            "          barrieredScopes.add(scope.scopeId)\n"
            "        }\n"
            "        const expectedEpoch = request.expectedScopeEpochs?.[scope.scopeId]\n"
            "        if (expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {\n"
            "          epochChangedScopes.add(scope.scopeId)\n"
            "        }"
        ),
        replacement=(
            "        if (false && scope.readBarrierUntil !== null && scope.readBarrierUntil.getTime() > linearizedAt.getTime()) {\n"
            "          barrieredScopes.add(scope.scopeId)\n"
            "        }\n"
            "        const expectedEpoch = request.expectedScopeEpochs?.[scope.scopeId]\n"
            "        if (false && expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {\n"
            "          epochChangedScopes.add(scope.scopeId)\n"
            "        }"
        ),
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 5 read-barrier / mid-render deletion test fails",
    ),
    TargetedMutation(
        id="MUT-08_disable_ingest_content_hash_conflict",
        invariant="IN-01 source identity 409 Conflict when content differs (Ch. 11.2, 23.9#9)",
        rel_file="src/repos/observations.ts",
        target="            || !matchesSourceContent(existingRow)) {",
        replacement="            || false) {",
        test_file="tests/concurrency-barriers.spec.ts",
        expected_catch="Barrier 2 conflicting duplicate ingest 409 test fails",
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
    # Rebase sandbox tsconfig extends path to worktree root tsconfig.base.json
    ts_path = SANDBOX_PKG / "tsconfig.json"
    ts_obj = json.loads(ts_path.read_text(encoding="utf-8"))
    ts_obj["extends"] = str(WORKTREE / "tsconfig.base.json")
    ts_path.write_text(json.dumps(ts_obj, indent=2) + "\n", encoding="utf-8")
    # Symlink package node_modules so pure-JS `pg` resolves identically without touching source package
    src_nm = SRC_PKG / "node_modules"
    if src_nm.exists():
        os.symlink(src_nm, SANDBOX_PKG / "node_modules")
    # Fix relative INFRA_DIR path inside sandbox copy only
    cb_path = SANDBOX_PKG / "tests" / "concurrency-barriers.spec.ts"
    cb_txt = cb_path.read_text(encoding="utf-8")
    infra_abs = str(WORKTREE / "memory-system" / "infra")
    cb_txt = cb_txt.replace(
        "const INFRA_DIR = resolve(import.meta.dirname, '../../../../memory-system/infra')",
        f"const INFRA_DIR = {json.dumps(infra_abs)}",
    )
    cb_path.write_text(cb_txt, encoding="utf-8")
    # Minimal standalone vitest config inside sandbox so vitest executes sandbox tests cleanly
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
        if s.startswith("FAIL ") or s.startswith("× ") or "AssertionError" in s or "expected " in s:
            hits.append(s[:220])
    return hits[:6]


def main() -> int:
    try:
        print("[1/3] Setting up isolated sandbox copy & verifying unmutated baseline against REAL PG17...", flush=True)
        setup_clean_sandbox()
        rc_a, out_a, dt_a = run_sandbox_test("tests/schema-and-rls.spec.ts")
        rc_b, out_b, dt_b = run_sandbox_test("tests/concurrency-barriers.spec.ts")
        if rc_a != 0 or rc_b != 0:
            print("[ERROR] Unmutated sandbox baseline failed! Refusing to attribute failures to mutations.", file=sys.stderr)
            print(out_a[-1500:], file=sys.stderr)
            print(out_b[-1500:], file=sys.stderr)
            return 2
        print(f"  Baseline PASS: schema-and-rls ({dt_a:.2f}s) + concurrency-barriers ({dt_b:.2f}s)", flush=True)

        print(f"[2/3] Executing {len(MUTATIONS)} surgical targeted mutations against REAL PG17...", flush=True)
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
                    "target_file": f"packages/experimental/memory-pg/{m.rel_file}",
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
            "target_package": "@moonweaveai/orsus-experimental-memory-pg",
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
        print(f"[3/3] Mutation Testing Complete: {killed_count}/{len(MUTATIONS)} KILLED -> {OUT_PATH}", flush=True)
        return 0 if killed_count == len(MUTATIONS) else 1
    finally:
        if SANDBOX_ROOT.exists():
            shutil.rmtree(SANDBOX_ROOT)


if __name__ == "__main__":
    raise SystemExit(main())
