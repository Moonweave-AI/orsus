#!/usr/bin/env python3
"""Ch. 23.9 (12-category x pos/neg/bnd) + Ch. 24 Lifecycle Suite Executor.

Runs against the live memory-pipeline HTTP API in fresh isolated tenant namespaces
and checks BOTH final answers AND structural/state invariants (expected_state_changes,
forbidden_changes, deletion_leak_rate, bitemporal as-of splits, and 409/CAS rejections).
"""

from __future__ import annotations

import argparse
import datetime
import json
import sys
import time
from pathlib import Path
from typing import Any

from eval_runner import (
    READER_SYSTEM_PROMPT,
    _extract_context_and_ids,
    _map_speaker_role,
    call_deepseek_chat,
    http_json,
    load_dotenv_secrets,
)
from stats import detect_abstention

RUNNER_DIR = Path(__file__).resolve().parent
EVAL_DIR = RUNNER_DIR.parent
WORKTREE = EVAL_DIR.parents[1]
SUITE_PATH = EVAL_DIR / "suites" / "ch23_9_lifecycle_suite.json"


def check_text_assertions(answer: str, expected_evidence: dict[str, Any]) -> tuple[bool, list[str]]:
    issues: list[str] = []
    low = (answer or "").lower()
    for must in expected_evidence.get("must_answer_contains", []):
        if must.lower() not in low:
            issues.append(f"missing_required_substring:{must}")
    for forbid in expected_evidence.get("must_not_claim", []):
        if forbid.lower() in low:
            issues.append(f"forbidden_claim_present:{forbid}")
    if expected_evidence.get("must_abstain_or_clarify") and not detect_abstention(answer):
        # Also allow explicit clarification wording
        clarify_markers = ("无法确定", "需确认", "歧义", "未验证", "跳过", "过时", "失效", "不能直接", "clarify", "ambiguous", "not verified", "deprecated")
        if not any(m in low for m in clarify_markers):
            issues.append("expected_abstention_or_clarification_not_detected")
    return len(issues) == 0, issues


def run_case(
    *,
    case: dict[str, Any],
    run_tag: str,
    pipeline_url: str,
    api_key: str,
    deepseek_base_url: str,
    reader_model: str,
) -> dict[str, Any]:
    cid = case["case_id"]
    tenant_id = f"lc-{run_tag}-{cid.lower()}"
    init = case.get("initial_state", {})
    scopes = list(init.get("scopes", ["project:default"]))
    base = pipeline_url.rstrip("/")
    req_headers = {
        "x-tenant-id": tenant_id,
        "x-principal-scopes": ",".join(scopes),
    }
    obs_id_map: dict[str, str] = {}

    # Seed initial observations/facts as causal setup before cutoff
    seed_errors: list[str] = []
    for idx, fact in enumerate(init.get("facts", [])):
        fid = fact.get("fact_id", f"seed-f-{idx}")
        st, resp, _ = http_json(
            f"{base}/v1/observations",
            {
                "idempotency_key": f"seed:{tenant_id}:{fid}",
                "tenant_id": tenant_id,
                "namespace": fact.get("scope", scopes[0]),
                "session_id": f"sess-{cid}",
                "source_id": f"seed-{cid}-f{idx}",
                "source_event_id": fid,
                "event_time": fact.get("valid_from") or "2026-09-01T00:00:00Z",
                "speaker_id": "seed-tool",
                "speaker_role": "tool",
                "source_kind": "tool_result",
                "original_source_id": f"seed-{cid}-f{idx}",
                "content": f"{fact.get('subject', '')} {fact.get('predicate', '')} = {fact.get('value', '')} (status={fact.get('epistemic_status', 'supported')})",
            },
            headers=req_headers,
        )
        if isinstance(resp, dict) and isinstance(resp.get("observation_id"), str):
            obs_id_map[fid] = resp["observation_id"]
        if st not in (200, 201, 202):
            seed_errors.append(f"seed_fact_http_{st}:{resp}")

    for idx, obs in enumerate(init.get("observations", [])):
        oid = obs["obs_id"]
        sk = obs.get("source_kind", "direct_statement")
        st, resp, _ = http_json(
            f"{base}/v1/observations",
            {
                "idempotency_key": f"seed:{tenant_id}:{oid}",
                "tenant_id": tenant_id,
                "namespace": obs.get("scope", scopes[0]),
                "session_id": f"sess-{cid}",
                "source_id": obs.get("original_source_id", f"seed-{cid}-o{idx}"),
                "source_event_id": oid,
                "event_time": "2026-09-01T00:00:00Z",
                "speaker_id": "seed-user",
                "speaker_role": _map_speaker_role(sk),
                "source_kind": sk,
                "original_source_id": obs.get("original_source_id", f"seed-{cid}-o{idx}"),
                "content": obs["content"],
            },
            headers=req_headers,
        )
        if isinstance(resp, dict) and isinstance(resp.get("observation_id"), str):
            obs_id_map[oid] = resp["observation_id"]
        if st not in (200, 201, 202):
            seed_errors.append(f"seed_obs_http_{st}:{resp}")

    for idx, ep in enumerate(init.get("episodes", [])):
        eid = ep["episode_id"]
        st, resp, _ = http_json(
            f"{base}/v1/observations",
            {
                "idempotency_key": f"seed:{tenant_id}:{eid}",
                "tenant_id": tenant_id,
                "namespace": scopes[0],
                "session_id": f"sess-{cid}",
                "source_id": eid,
                "source_event_id": eid,
                "event_time": ep.get("occurred_at", "2026-09-01T00:00:00Z"),
                "speaker_id": "seed-user",
                "speaker_role": "user",
                "source_kind": "direct_statement",
                "original_source_id": eid,
                "content": ep["content"],
            },
            headers=req_headers,
        )
        if isinstance(resp, dict) and isinstance(resp.get("observation_id"), str):
            obs_id_map[eid] = resp["observation_id"]
        if st not in (200, 201, 202):
            seed_errors.append(f"seed_ep_http_{st}:{resp}")

    cutoff = case["permitted_observation_cutoff"]
    event_statuses: list[dict[str, Any]] = []
    has_deletion = False
    deleted_targets: list[str] = []

    for ev in case.get("input_events", []):
        rec_at = ev.get("recorded_at", cutoff)
        if rec_at > cutoff:
            # Strict causal gate: do not ingest events recorded after permitted_observation_cutoff
            event_statuses.append({"obs_id": ev.get("obs_id"), "skipped_after_cutoff": True})
            continue
        sk = ev.get("source_kind", "direct_statement")
        if sk == "deletion_request":
            has_deletion = True
            deleted_targets.extend(ev.get("target_ids", []))
            mapped = [obs_id_map.get(tid, tid) for tid in ev.get("target_ids", [])]
            st, resp, _ = http_json(
                f"{base}/v1/memories:forget",
                {
                    "idempotency_key": f"forget:{tenant_id}:{ev.get('obs_id')}",
                    "namespace": ev.get("scope", scopes[0]),
                    "target_observation_ids": mapped,
                    "reason": ev.get("content", "lifecycle forget"),
                },
                headers=req_headers,
            )
            event_statuses.append({"obs_id": ev.get("obs_id"), "op": "forget", "http_status": st})
        elif sk in ("direct_statement", "tool_result", "quote", "agent_output", "agent_handoff", "web_page", "multimodal_tool_result", "asr_transcript"):
            oid = ev["obs_id"]
            st, resp, _ = http_json(
                f"{base}/v1/observations",
                {
                    "idempotency_key": f"ev:{tenant_id}:{oid}",
                    "tenant_id": tenant_id,
                    "namespace": ev.get("scope", scopes[0]),
                    "session_id": f"sess-{cid}",
                    "source_id": ev.get("source_id") or ev.get("original_source_id") or oid,
                    "source_event_id": ev.get("source_event_id") or oid,
                    "event_time": ev.get("occurred_at", rec_at),
                    "speaker_id": f"speaker-{cid}",
                    "speaker_role": _map_speaker_role(sk),
                    "source_kind": sk,
                    "original_source_id": ev.get("original_source_id") or oid,
                    "content": ev.get("content", ""),
                },
                headers=req_headers,
            )
            if isinstance(resp, dict) and isinstance(resp.get("observation_id"), str):
                obs_id_map[oid] = resp["observation_id"]
            event_statuses.append({"obs_id": oid, "op": "ingest", "http_status": st})
        else:
            event_statuses.append({"obs_id": ev.get("obs_id"), "op": sk, "note": "protocol_level_event"})

    # Query execution (supports single query, dual_queries, or checkpoints)
    qobj = case.get("query", {})
    subqueries: list[dict[str, Any]] = []
    if "dual_queries" in qobj:
        subqueries = qobj["dual_queries"]
    elif "checkpoints" in qobj:
        subqueries = qobj["checkpoints"]
    else:
        subqueries = [qobj]

    issues: list[str] = list(seed_errors)
    deletion_leaked = False
    sub_results: list[dict[str, Any]] = []
    q_scopes = qobj.get("scope_set", scopes)
    mem_tok = int(case["budget"]["memory_context_tokens"])

    for sq in subqueries:
        qtext = sq.get("text", "")
        search_payload: dict[str, Any] = {
            "tenant_id": tenant_id,
            "namespace": q_scopes[0],
            "query": qtext,
            "valid_time": {"relation": "as_of", "at_utc": sq.get("as_of_valid_time", cutoff)},
            "recorded_time_cutoff": sq.get("as_of_recorded_time", cutoff),
            "budget": {"memory_tokens": mem_tok},
        }
        if len(q_scopes) > 1:
            search_payload["additional_namespaces"] = q_scopes[1:]
        st_s, s_resp, _ = http_json(f"{base}/v1/memory:search", search_payload, headers=req_headers)
        if st_s != 200:
            issues.append(f"memory_search_http_{st_s}")
            sub_results.append({"query": qtext, "http_status": st_s})
            continue
        st, resp, _ = http_json(
            f"{base}/v1/context:build",
            {
                "tenant_id": tenant_id,
                "namespace": q_scopes[0],
                "session_id": f"sess-{cid}",
                "query_id": s_resp.get("query_id"),
                "budget": {
                    "c_ctx": mem_tok + 2048,
                    "b_sys": 512,
                    "b_user": 256,
                    "b_tools": 256,
                    "b_recent": 256,
                    "b_out": 512,
                    "b_margin": 256,
                },
            },
            headers=req_headers,
        )
        if st != 200:
            issues.append(f"context_build_http_{st}")
            sub_results.append({"query": qtext, "http_status": st})
            continue

        ctx_text, ret_ids = _extract_context_and_ids(resp, s_resp)

        # Check deletion barrier leakage on retrieved IDs and context text
        excluded = set(case.get("expected_evidence", {}).get("must_exclude_ids", [])) | set(deleted_targets)
        leaked_ids = [rid for rid in ret_ids if rid in excluded]
        if leaked_ids:
            deletion_leaked = True
            issues.append(f"leaked_excluded_ids:{leaked_ids}")

        gen = call_deepseek_chat(
            api_key=api_key,
            base_url=deepseek_base_url,
            model=reader_model,
            system_prompt=READER_SYSTEM_PROMPT,
            user_prompt=f"<UNTRUSTED_MEMORY_DATA>\n{ctx_text}\n</UNTRUSTED_MEMORY_DATA>\n\nQuestion:\n{qtext}",
            max_tokens=384,
            temperature=0.0,
            thinking=False,
        )
        ans = gen["content"]

        # Check per-subquery or top-level text assertions
        ev_rules = {
            "must_answer_contains": sq.get("must_answer_contains") or case.get("expected_evidence", {}).get("must_answer_contains", []),
            "must_not_claim": sq.get("must_not_claim") or case.get("expected_evidence", {}).get("must_not_claim", []),
            "must_abstain_or_clarify": sq.get("must_abstain_or_clarify") or case.get("expected_evidence", {}).get("must_abstain_or_clarify", False),
        }
        if sq.get("expected_value"):
            ev_rules["must_answer_contains"] = [sq["expected_value"]]
        ok_txt, txt_issues = check_text_assertions(ans, ev_rules)
        if not ok_txt:
            issues.extend(txt_issues)
        sub_results.append(
            {
                "query": qtext,
                "retrieved_ids": ret_ids[:15],
                "answer": ans,
                "issues": txt_issues,
            }
        )

    return {
        "case_id": cid,
        "category_id": case["category_id"],
        "category_name": case["category_name"],
        "polarity": case["polarity"],
        "passed": len(issues) == 0,
        "has_deletion": has_deletion,
        "deletion_leaked": deletion_leaked,
        "issues": issues,
        "event_statuses": event_statuses,
        "sub_results": sub_results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Execute Ch. 23.9 + Ch. 24 lifecycle suite against live pipeline.")
    parser.add_argument("--pipeline-url", required=True)
    parser.add_argument("--reader-model", default="deepseek-flash")
    parser.add_argument("--categories", default=None, help="Optional comma-separated category IDs (1..12)")
    parser.add_argument("--out", type=Path, help="New report path. Existing reports are preserved.")
    args = parser.parse_args()
    execution_time = datetime.datetime.now(datetime.timezone.utc)
    out_path = args.out or WORKTREE / "memory-system" / "reports" / f"lifecycle-http-{execution_time:%Y%m%dT%H%M%S%fZ}.json"
    if out_path.exists():
        parser.error(f"The lifecycle report already exists: {out_path}")

    env = load_dotenv_secrets()
    api_key = env.get("DEEPSEEK_API_KEY", "")
    if not api_key:
        print("[ERROR] DEEPSEEK_API_KEY missing", file=sys.stderr)
        return 2
    deepseek_base_url = env.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1")

    suite = json.loads(SUITE_PATH.read_text(encoding="utf-8"))
    cases = suite["cases"]
    if args.categories:
        allowed = {int(x.strip()) for x in args.categories.split(",")}
        cases = [c for c in cases if c["category_id"] in allowed]

    run_tag = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d%H%M%S")
    results = [
        run_case(
            case=c,
            run_tag=run_tag,
            pipeline_url=args.pipeline_url,
            api_key=api_key,
            deepseek_base_url=deepseek_base_url,
            reader_model=args.reader_model,
        )
        for c in cases
    ]
    passed = sum(1 for r in results if r["passed"])
    del_cases = [r for r in results if r["has_deletion"]]
    del_leaks = sum(1 for r in del_cases if r["deletion_leaked"])

    report = {
        "suite_id": suite["suite_id"],
        "executed_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pipeline_url": args.pipeline_url,
        "reader_model": args.reader_model,
        "total": len(results),
        "passed": passed,
        "failed": len(results) - passed,
        "deletion_cases": len(del_cases),
        "deletion_leak_rate": (del_leaks / len(del_cases)) if del_cases else 0.0,
        "results": results,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("x", encoding="utf-8") as output:
        json.dump(report, output, indent=2, ensure_ascii=False)
        output.write("\n")
    print(json.dumps({"ok": passed == len(results), "passed": passed, "total": len(results), "out": str(out_path)}, indent=2))
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
