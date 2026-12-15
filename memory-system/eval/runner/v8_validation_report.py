#!/usr/bin/env python3
"""Report the settled V8 public roster, separately from paired delivered-answer scores."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import statistics
from pathlib import Path
from typing import Any

from eval_runner import REPORTS_DIR, V8_RETAIN_PROJECTION_PROTOCOL, V8_SHARED_ARMS, V8_SUITE_QUESTIONS, _canonical_digest, read_retain_projection
from stats import paired_cluster_bootstrap
from summarize_validation_receipts import summarize_run
from v7_validation_report import _summarize_latency


def _json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_bytes())


def _payloads(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_bytes().splitlines() if line] if path.is_file() else []


def _artifact(path: Path) -> dict[str, Any]:
    return _json(path) if path.is_file() else {}


def _receipt_outcomes(receipts: list[dict[str, Any]]) -> tuple[dict[tuple[str | None, str], str], float, int]:
    latest: dict[int, dict[str, Any]] = {}
    attempts: dict[tuple[str | None, str], str] = {}
    estimated_usd = 0.0
    unknown_requests = 0
    for event in receipts:
        request = event["request"]
        prior = latest.get(request)
        if event["state"] == "requested":
            if prior is not None or request != len(latest) + 1:
                raise ValueError("Multiple request intents or an invalid request sequence")
        elif (
            prior is None or prior["state"] != "requested"
            or any(event.get(key) != prior.get(key) for key in ("phase", "question_id", "request_sha256"))
            or event["state"] not in {"received", "unknown_outcome"}
        ):
            raise ValueError("A sampled request receipt does not match its recorded request intent")
        latest[request] = event
    for event in latest.values():
        phase = event["phase"]
        key = (event.get("question_id"), phase)
        if key in attempts:
            raise ValueError("A metered phase was submitted more than once")
        if event["state"] != "received":
            attempts[key] = "unknown_outcome"
            unknown_requests += 1
            continue
        if event.get("http_status") != 200:
            attempts[key] = "http_failed"
            continue
        attempts[key] = "response_received"
        usage = event.get("usage") or {}
        if phase == "bridge":
            estimated_usd += sum(usage.get(name, {}).get("estimated_usd", 0.0) for name in ("construction", "retrieval", "maintenance"))
        else:
            estimated_usd += usage.get("estimated_usd", 0.0)
    return attempts, estimated_usd, unknown_requests


def _arm(root: Path, run_id: str, binding_digest: str, suite: str, condition: str) -> dict[str, Any]:
    if Path(run_id).name != run_id or run_id in {"", ".", ".."}:
        raise ValueError("A registered run identifier must be a single directory name")
    folder = (root / run_id).resolve()
    if folder.parent != root.resolve():
        raise ValueError("A registered validation directory resolves outside the report root")
    checkpoints = folder / "checkpoints"
    settings = _artifact(checkpoints / "settings.json")
    if not settings:
        return {"run_id": run_id, "settings": {}, "coverage": {"planned": V8_SUITE_QUESTIONS[suite], "unsubmitted": V8_SUITE_QUESTIONS[suite]}, "items": {}}
    conditions = [row["id"] for row in settings["conditions"]]
    grouped = settings.get("shared_snapshot_arms") is True
    if (
        settings.get("split") != "val" or settings.get("bridge_engine_version") != "v8"
        or settings.get("v8_binding_sha256") != binding_digest or settings.get("suite") != suite
        or conditions != (list(V8_SHARED_ARMS) if grouped else [condition]) or condition not in conditions
    ):
        raise ValueError("Validation result settings differ from the registered arm")
    binding_path = folder / "v8-study-binding.json"
    if not binding_path.is_file() or hashlib.sha256(binding_path.read_bytes()).hexdigest() != binding_digest:
        raise ValueError("The run does not preserve its immutable study binding")
    binding = _json(binding_path)
    if _canonical_digest(settings["v8_roster"]) != binding["suite_roster_sha256"][suite]:
        raise ValueError("The archive roster differs from the original study binding")
    items: dict[tuple[str, str], dict[str, Any]] = {}
    phases: defaultdict[str, list[float]] = defaultdict(list)
    evidence: list[float] = []
    native_grades: defaultdict[str, list[float]] = defaultdict(list)
    retrieval_model_tokens: list[int] = []
    model_usage_missing_queries = 0
    cluster_projection: Counter[str] = Counter()
    derivation_job_totals: Counter[str] = Counter()
    source_encoding_jobs: Counter[str] = Counter()
    derivation_failure_codes: Counter[str] = Counter()
    costs: list[float] = []
    unknown_requests = 0
    settled_missing_usage = 0
    queries_with_exact_spans = 0
    queries_with_summary_support = 0
    queries_with_navigation = 0
    shared_rank_queries = 0
    standalone_write_usd = 0.0
    standalone_retrieval_model_tokens = 0
    raw_views: Counter[str] = Counter()
    history_write_estimates: list[float] = []
    for cid, identity in settings["v8_roster"].items():
        cid_hash = hashlib.sha256(cid.encode()).hexdigest()
        suffix = f"{condition}__{cid_hash}"
        completed = checkpoints / f"{suffix}.json"
        partial = checkpoints / f"partial__{suffix}.json"
        result = _artifact(completed if completed.is_file() else partial)
        row_list = result.get("predictions", [])
        rows = {item["question_id"]: item for item in row_list}
        progress = _artifact(checkpoints / f"progress__{suffix}.json").get("questions", {})
        refusal = _artifact(checkpoints / f"refused__{suffix}.json")
        outputs = _artifact(checkpoints / f"bridge__{suffix}.json")
        outer_outcomes = {}
        if grouped:
            outer = _artifact(checkpoints / f"bridge_snapshot__{cid_hash}.json")
            outer_journal = _payloads(checkpoints / f"receipts__bridge_snapshot__{cid_hash}.jsonl")
            outer_outcomes, _, outer_unknown = _receipt_outcomes(outer_journal)
            if condition == V8_SHARED_ARMS[0]:
                unknown_requests += outer_unknown
            if outer:
                _verify_native_pack_receipt(outer, outer_journal)
                issued = outer["arms"][condition]
                if outputs and outputs != issued:
                    raise ValueError("The arm's cached pack differs from its shared issued response")
                outputs = issued
                standalone_write_usd += outputs["standalone_construction_usage"]["estimated_usd"]
            else:
                refusal = _artifact(checkpoints / f"refused__bridge_snapshot__{cid_hash}.json")
        construction = outputs.get("usage", {}).get("construction", {})
        if outputs and isinstance(write_estimate := construction.get("estimated_usd"), (int, float)):
            history_write_estimates.append(float(write_estimate))
        if isinstance(construction_latency := construction.get("latency_ms_total"), (int, float)):
            phases["construction_per_history"].append(construction_latency)
        cluster_receipt = read_retain_projection(outputs.get("retain_projection"), V8_RETAIN_PROJECTION_PROTOCOL)
        cluster_projection[(cluster_receipt or {}).get("status", "unreported")] += 1
        if cluster_receipt is not None:
            derivation_job_totals.update({
                name: cluster_receipt["source_coverage"][f"{name}_derivation_count"] for name in ("pending", "failed")
            })
        for scope in outputs.get("source_encoding", []):
            source_encoding_jobs.update(scope["jobs_by_status"])
        bridge = {item["question_id"]: item for item in outputs.get("questions", [])}
        journal = _payloads(checkpoints / f"receipts__{suffix}.jsonl")
        if outputs and not grouped and not settings.get("v8_external_packs_sha256"):
            _verify_native_pack_receipt(outputs, journal)
        outcomes, known_cost, unknown = _receipt_outcomes(journal)
        if any(item.get("state") == "received" and not item.get("usage") for item in journal):
            settled_missing_usage += 1
        if grouped or settings.get("v8_external_packs_sha256"):
            if not grouped and outputs and _canonical_digest(outputs) != settings["v8_external_pack_digests"][cid]:
                raise ValueError("An external issued pack does not match its preflight archive")
            usage = outputs.get("usage", {})
            known_cost += sum(usage.get(phase, {}).get("estimated_usd", 0.0) for phase in ("construction", "retrieval", "maintenance"))
        costs.append(known_cost)
        unknown_requests += unknown
        roster = identity["questions"]
        if len(rows) != len(row_list) or any(set(collection) - roster.keys() for collection in (rows, progress, bridge)):
            raise ValueError("A validation archive contains duplicate or unregistered question results")
        for qid, question_digest in roster.items():
            row = rows.get(qid) or progress.get(qid) or {}
            output = bridge.get(qid) or {}
            if row and (row["question_input_sha256"] != question_digest or row["source_identity_sha256"] != identity["source_identity_sha256"]):
                raise ValueError("A validation result does not match its registered source and query")
            item = {
                "source_identity_sha256": identity["source_identity_sha256"],
                "question_input_sha256": question_digest,
                "query_status": "context_returned" if output else (outer_outcomes if grouped else outcomes).get((None, "bridge"), "unsubmitted"),
                "answer_status": row.get("answer_payload_status", outcomes.get((qid, "generation"), "unsubmitted")),
                "judge_status": row.get("strict_judge_payload_status", outcomes.get((qid, "judge"), "unsubmitted")),
                "delivered": row.get("answer_delivered") is True,
                "grade": row.get("strict_delivered_score"),
                "retain_projection": read_retain_projection(output.get("retain_projection"), V8_RETAIN_PROJECTION_PROTOCOL),
                "returned_reader_model": row.get("reader_model_returned"),
                "returned_judge_model": row.get("strict_judge_model_returned"),
                "history_dependencies": identity.get("history_dependencies", [cid]),
                "construction_snapshot_sha256": output.get("construction_snapshot_sha256"),
                "ranked_candidates_sha256": output.get("ranked_candidates_sha256"),
                "retrieval_shared_from_condition": output.get("retrieval_shared_from_condition"),
            }
            if refusal and not output:
                item["query_status"] = "settled_refusal"
                item["refusal_reason"] = refusal["reason"]
            items[cid, qid] = item
            gold = set(identity.get("gold_evidence_ids", {}).get(qid, ()))
            if output and gold:
                exact_ids = {span["source_id"] for span in output["presented_exact_spans"]}
                evidence.append(len(gold & exact_ids) / len(gold))
            if grade := row.get("memoryagentbench_native_grade"):
                native_grades[grade["metric"]].append(grade["score"])
            if output:
                raw_view = output.get("raw_view")
                if isinstance(raw_view, dict):
                    phase = "reused" if raw_view["index_reused"] else "built"
                    raw_views[phase] += 1
                    phases[f"raw_view:{phase}"].append(raw_view["construction_latency_ms"])
                if output.get("retrieval_shared_from_condition"):
                    shared_rank_queries += 1
                if type(standalone_tokens := output.get("standalone_retrieval_model_tokens")) is int:
                    standalone_retrieval_model_tokens += standalone_tokens
                derivation_failure_codes.update(output.get("retain_derivation_failure_codes", []))
                queries_with_exact_spans += bool(output.get("presented_exact_spans"))
                queries_with_summary_support += bool(output.get("presented_support_source_ids"))
                queries_with_navigation += bool(output.get("navigation_source_ids"))
                model_tokens = output.get("retrieval_model_tokens")
                if type(model_tokens) is int:
                    retrieval_model_tokens.append(model_tokens)
                else:
                    model_usage_missing_queries += 1
                if isinstance(latency := output.get("retrieval_latency_ms"), (int, float)):
                    phase = row.get("retrieval_scope_phase", "unfinalized_reader")
                    if output.get("retrieval_shared_from_condition"):
                        phase = "compose_only_shared_ranking"
                    phases[f"retrieval:{phase}"].append(latency)
            if isinstance(latency := row.get("generation_latency_ms"), (int, float)):
                phases["generation"].append(latency)
                if isinstance(retrieval := output.get("retrieval_latency_ms"), (int, float)):
                    phase = "compose_and_generation_shared_ranking" if output.get("retrieval_shared_from_condition") else "retrieval_and_generation"
                    phases[phase].append(retrieval + latency)
    if len(items) != V8_SUITE_QUESTIONS[suite]:
        raise ValueError("The archived roster does not cover all preregistered questions")
    grades = [item["grade"] for item in items.values() if item["grade"] is not None]
    projection = Counter((item["retain_projection"] or {}).get("status", "unreported") for item in items.values())
    projection_required = condition in {"V8_orsus_full", "V8_no_source_routing", "V8_no_speaker_context"}
    strict_complete = len(grades) == len(items) and (
        not projection_required or (
            projection["complete"] == len(items) and cluster_projection["complete"] == len(settings["v8_roster"])
        )
    )
    return {
        "run_id": run_id,
        "settings": settings,
        "items": items,
        "coverage": {
            "planned": len(items), "histories": len(settings["v8_roster"]),
            "query_status": dict(Counter(item["query_status"] for item in items.values())),
            "reader_status": dict(Counter(item["answer_status"] for item in items.values())),
            "judge_status": dict(Counter(item["judge_status"] for item in items.values())),
            "answers_delivered": sum(item["delivered"] for item in items.values()),
            "queries_with_exact_source_spans": queries_with_exact_spans,
            "queries_with_rendered_summary_support": queries_with_summary_support,
            "queries_with_derived_navigation_lineage": queries_with_navigation,
            "queries_with_shared_ranking": shared_rank_queries,
            "raw_index_views": dict(raw_views),
            "strict_graded_delivered": len(grades),
            "retain_projection": dict(projection),
            "retain_projection_histories": dict(cluster_projection),
            "derivation_jobs_pending_or_failed_by_history": dict(derivation_job_totals),
            "source_encoder_jobs_by_state": dict(source_encoding_jobs),
            "queries_by_derivation_failure_code": dict(derivation_failure_codes),
            "settled_refusals": dict(Counter(item["refusal_reason"] for item in items.values() if "refusal_reason" in item)),
            "actual_reader_models": dict(Counter(item["returned_reader_model"] or "unreported" for item in items.values() if item["delivered"])),
            "actual_judge_models": dict(Counter(item["returned_judge_model"] or "unreported" for item in items.values() if item["judge_status"] != "unsubmitted")),
        },
        "strict_complete_grade_mean": statistics.fmean(grades) if strict_complete else None,
        "delivered_strict_grade_mean": statistics.fmean(grades) if grades else None,
        "exact_span_gold_source_id_coverage": {"n_labeled": len(evidence), "mean": statistics.fmean(evidence) if evidence else None},
        "native_author_metrics": {name: {"n": len(values), "mean": statistics.fmean(values)} for name, values in native_grades.items()},
        "reported_retrieval_model_tokens": {"queries": len(retrieval_model_tokens), "total": sum(retrieval_model_tokens), "unreported_queries": model_usage_missing_queries},
        "latency": {phase: _summarize_latency(values) for phase, values in phases.items()},
        "known_estimated_usd": round(sum(costs), 6),
        "history_write_cost": {
            "histories": len(history_write_estimates),
            "mean_estimated_usd": statistics.fmean(history_write_estimates) if history_write_estimates else None,
            "max_estimated_usd": max(history_write_estimates, default=None),
        },
        "shared_construction": {
            "charged_to_condition": V8_SHARED_ARMS[0],
            "estimate_if_repeated_usd": round(standalone_write_usd, 6),
            "query_side_model_tokens_if_ranking_repeated": standalone_retrieval_model_tokens,
        } if grouped else None,
        "unknown_request_outcomes": unknown_requests,
        "histories_with_unreported_settled_usage": settled_missing_usage,
    }


def _history_components(items: dict[tuple[str, str], dict[str, Any]]) -> dict[str, str]:
    groups = {cluster: cluster for cluster, _ in items}
    seen: dict[str, str] = {}

    def find(cluster: str) -> str:
        while groups[cluster] != cluster:
            cluster = groups[cluster]
        return cluster

    for (cluster, _), item in items.items():
        for dependency in item["history_dependencies"]:
            previous = seen.setdefault(dependency, cluster)
            groups[find(cluster)] = find(previous)
    return {cluster: find(cluster) for cluster in groups}


def _verify_native_pack_receipt(value: dict[str, Any], journal: list[dict[str, Any]]) -> None:
    issued = [event for event in journal if event["phase"] == "bridge" and event["state"] == "received"]
    digest = hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    if len(issued) != 1 or issued[0].get("http_status") != 200 or issued[0].get("response_sha256") != digest:
        raise ValueError("The issued pack does not match its settled bridge receipt")


def compare_delivered(candidate: dict[str, Any], control: dict[str, Any]) -> dict[str, Any]:
    """Pair exact inputs with authenticated delivered grades, retaining the planned denominator."""
    first, second = candidate["items"], control["items"]
    expected = candidate["coverage"]["planned"]
    if not first or not second:
        return {"planned": expected, "paired_strict_grades": 0, "status": "missing_arm"}
    keys = (
        "v8_binding_sha256", "v8_roster", "validation_manifest_sha256", "reader_model", "judge_model",
        "strict_judge_prompt_sha256", "reader_token_measurement", "bridge_storage_identity", "bridge_model_bindings",
    )
    if first.keys() != second.keys() or any(candidate["settings"].get(key) != control["settings"].get(key) for key in keys):
        raise ValueError("Arms disagree on the original source, question, reader, or judge settings")
    first_prompt = {_canonical_digest(prompt) for prompt in candidate["settings"].get("reader_prompt_by_condition", {}).values()}
    second_prompt = {_canonical_digest(prompt) for prompt in control["settings"].get("reader_prompt_by_condition", {}).values()}
    if first_prompt != second_prompt:
        raise ValueError("Arms used different reader prompts")
    groups = _history_components(first)
    shared_construction = candidate.get("run_id") is not None and candidate.get("run_id") == control.get("run_id")
    pairs_a: defaultdict[str, list[float]] = defaultdict(list)
    pairs_b: defaultdict[str, list[float]] = defaultdict(list)
    for key, row in sorted(first.items()):
        other = second[key]
        if row["grade"] is not None and other["grade"] is not None:
            if shared_construction and (
                not row["construction_snapshot_sha256"] or row["construction_snapshot_sha256"] != other["construction_snapshot_sha256"]
                or (other["retrieval_shared_from_condition"] == V8_SHARED_ARMS[0]
                    and row["ranked_candidates_sha256"] != other["ranked_candidates_sha256"])
            ):
                raise ValueError("A paired ablation grade lacks its verified common construction or rank")
            pairs_a[groups[key[0]]].append(row["grade"])
            pairs_b[groups[key[0]]].append(other["grade"])
    paired = sum(map(len, pairs_a.values()))
    diff = sum(sum(pairs_a[group]) - sum(pairs_b[group]) for group in pairs_a) / paired if paired else None
    return {
        "planned": expected,
        "paired_strict_grades": paired,
        "independent_history_components": len(pairs_a),
        "shared_frozen_construction": shared_construction,
        "candidate_minus_control": diff,
        "intended_grade_bounds": {
            "lower": ((diff or 0.0) * paired - (expected - paired)) / expected,
            "upper": ((diff or 0.0) * paired + (expected - paired)) / expected,
        },
        "bootstrap": paired_cluster_bootstrap(pairs_a, pairs_b, n_resamples=10_000, seed=20261209) if len(pairs_a) >= 8 else None,
        "strict_complete_both": candidate["strict_complete_grade_mean"] is not None and control["strict_complete_grade_mean"] is not None,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binding", type=Path, required=True)
    parser.add_argument("--binding-sha256", required=True)
    parser.add_argument("--run-root", type=Path, default=REPORTS_DIR)
    parser.add_argument("--bridge-receipt-dir", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    binding_bytes = args.binding.read_bytes()
    if hashlib.sha256(binding_bytes).hexdigest() != args.binding_sha256:
        parser.error("Study binding digest mismatch")
    results = {}
    transport_meters = {}
    registered_runs = json.loads(binding_bytes)["run_ids"]
    if registered_runs.keys() != V8_SUITE_QUESTIONS.keys():
        parser.error("The binding must register all six public validation suites")
    for suite, registered in registered_runs.items():
        arms = {kind: _arm(args.run_root, rid, args.binding_sha256, suite, kind) for kind, rid in registered.items()}
        if args.bridge_receipt_dir is not None:
            for arm in arms.values():
                if arm["settings"] and arm["run_id"] not in transport_meters:
                    transport_meters[arm["run_id"]] = summarize_run(arm["run_id"], args.bridge_receipt_dir, run_root=args.run_root)
        full = arms["V8_orsus_full"]
        results[suite] = {
            "arms": {condition: {key: value for key, value in result.items() if key not in ("items", "settings")} for condition, result in arms.items()},
            "paired_delivered": {condition: compare_delivered(full, control) for condition, control in arms.items() if condition != "V8_orsus_full"},
        }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump({"binding_sha256": args.binding_sha256, "suites": results, "physical_run_meters": transport_meters}, output, indent=2, sort_keys=True)
        output.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
