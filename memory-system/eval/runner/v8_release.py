#!/usr/bin/env python3
"""Freeze and execute the single authorized V8 held-out release."""

from __future__ import annotations

import argparse
import collections
import hashlib
import math
from pathlib import Path
import statistics
from typing import Any

import eval_runner as runner
from conditions import ALL_CONDITIONS, V7_OPENAI_READER_MODEL
from stats import mrr, paired_cluster_bootstrap
from v7_release import TARGETS, WRITE_LIMIT_USD, _code_manifest, _design_checks, _exclusive_json, _file_hash, _loopback, _python_identity, _read, _source_manifest
from v7_release_selection import SOURCE_ASSETS, SUITES, _source_keys, _text, build_development_index, digest, historical_release_exclusions, restore_cluster, select_final_suite
from v7_validation_report import _history_group
from v8_validation_report import _arm, compare_delivered

SCHEMA = "orsus_v8_frozen.v1"
ARMS = ("V8_orsus_full", "V8_raw_rag")
BACKENDS = ("embedded", "pg")
SHARED_ARMS = runner.V8_SHARED_ARMS
LOGICAL_ARMS = (*SHARED_ARMS, ARMS[1])
MODEL = V7_OPENAI_READER_MODEL
CONTEXT_LIMIT = 1_047_576
MAX_OUTPUT = 512
MAX_WRITER_OUTPUT = 8_192
BRIDGE_RATE_RESERVATION = runner.estimate_usd(MODEL, CONTEXT_LIMIT, MAX_WRITER_OUTPUT)
DIRECT_RESERVATION = runner.estimate_usd(MODEL, CONTEXT_LIMIT, MAX_OUTPUT)
DATASET_MANIFEST = runner.EVAL_DIR / "datasets" / "manifest.json"
CAPS = {
    "zh_heldout": (8, 20, 20), "locomo": (6, 5, 30), "longmemeval_s": (18, 1, 18),
    "longmemeval_v2_small": (18, 1, 18), "mab_Accurate_Retrieval": (2, 100, 200),
    "mab_Conflict_Resolution": (2, 100, 200),
}
TRACKS = {
    "zh_heldout": ("zh_heldout", None, 0.95, "local strict, gold-source rank and abstention"),
    "locomo": ("locomo", None, 0.85, "local strict, all five categories; author token F1 differs"),
    "longmemeval_s": ("longmemeval_s", None, 0.90, "local strict; author binary judge and 500-item denominator differ"),
    "longmemeval_v2_small": ("longmemeval_v2_small", None, 0.70, "local text-only; official multimodal accuracy/LAFS unavailable"),
    "mab_accurate_ruler_197k": ("mab_Accurate_Retrieval", "ruler_qa1_197k", 0.92, "author normalized alias substring EM"),
    "mab_conflict_mh_6k": ("mab_Conflict_Resolution", "factconsolidation_mh_6k", 0.70, "author normalized alias substring EM"),
    "mab_conflict_mh_32k": ("mab_Conflict_Resolution", "factconsolidation_mh_32k", 0.70, "author normalized alias substring EM"),
}


def _metadata_limits(dataset_manifest: dict[str, Any]) -> tuple[dict[str, dict[str, int]], dict[str, str]]:
    benches = dataset_manifest["benchmarks"]
    limits = {suite: {"clusters": cl, "per_cluster": per, "questions": q} for suite, (cl, per, q) in CAPS.items()}
    limits["locomo"]["clusters"] = min(limits["locomo"]["clusters"], len(benches["locomo"]["stats"]["split_protocol"]["held_out_test_clusters"]))
    lme = benches["longmemeval"]["stats"]["split_protocol"]["held_out_test_count"]
    limits["longmemeval_s"]["clusters"] = min(limits["longmemeval_s"]["clusters"], lme)
    v2 = benches["longmemeval_v2"]["stats"]
    limits["longmemeval_v2_small"]["clusters"] = min(limits["longmemeval_v2_small"]["clusters"], v2["total_questions"] - v2["questions_with_screenshot"])
    mab = benches["memoryagentbench"]["stats"]["splits"]
    notes = {}
    accurate = mab["Accurate_Retrieval"]["sources"].get("ruler_qa1_197K", 0)
    if accurate < CAPS["mab_Accurate_Retrieval"][0]:
        notes["mab_Accurate_Retrieval"] = f"registered manifest lists {accurate} of two requested 197K RULER histories"
    limits["mab_Accurate_Retrieval"]["clusters"] = min(accurate, limits["mab_Accurate_Retrieval"]["clusters"])
    conflict = sum(mab["Conflict_Resolution"]["sources"].get(key, 0) > 0 for key in ("factconsolidation_mh_6k", "factconsolidation_mh_32k"))
    limits["mab_Conflict_Resolution"]["clusters"] = min(conflict, limits["mab_Conflict_Resolution"]["clusters"])
    if conflict < 2:
        notes["mab_Conflict_Resolution"] = f"registered manifest lists {conflict} of two requested Conflict Resolution tracks"
    for suite, limit in limits.items():
        limit["questions"] = min(limit["questions"], limit["clusters"] * limit["per_cluster"])
    return limits, notes


def _archive_proof(archive: Path) -> dict[str, str]:
    inventory = archive / "files.sha256"
    declared: dict[str, str] = {}
    for line in inventory.read_text(encoding="utf-8").splitlines():
        sha, relative = line.split("  ", 1)
        path = archive / relative
        if relative in declared or not path.resolve().is_relative_to(archive.resolve()) or path.is_symlink() or _file_hash(path) != sha:
            raise ValueError("Validation archive inventory did not authenticate a unique artifact")
        declared[relative] = sha
    actual = {str(path.relative_to(archive)) for path in archive.rglob("*") if path.is_file() and path != inventory}
    if actual != declared.keys():
        raise ValueError("Validation archive has unsealed or missing files")
    return {"inventory": _file_hash(inventory), "closure": declared["closure.json"], "binding": declared["v8-study-binding.json"]}


def _advancement(archive: Path, identity: dict[str, str]) -> dict[str, Any]:
    closure = _read(archive / "closure.json")
    binding = _read(archive / "v8-study-binding.json")
    if (
        closure["campaign_status"] != "complete" or closure["binding_sha256"] != identity["binding"]
        or closure["logical_arm_suite_rows"] != 42 or closure["interrupted_arm_ids"] or closure["unclaimed_arm_ids"]
        or closure["missing_bridge_journals"] or binding["evaluator_sha256"] != runner.v8_evaluator_digest()
        or binding["validation_manifest_sha256"] != _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH)
    ):
        raise ValueError("Validation settlement is incomplete or does not pin the active evaluator")
    actual = {}
    net_delta = 0.0
    for suite, target in TARGETS.items():
        full, raw = (
            _arm(archive / "runs", binding["run_ids"][suite][condition], identity["binding"], suite, condition)
            for condition in ARMS
        )
        pair = compare_delivered(full, raw)
        full_score = full.get("strict_complete_grade_mean")
        costs = full.get("history_write_cost", {})
        if (
            full_score is None or full_score < target or pair["paired_strict_grades"] != runner.V8_SUITE_QUESTIONS[suite]
            or not pair["strict_complete_both"] or full["unknown_request_outcomes"] or raw["unknown_request_outcomes"]
            or costs.get("histories") != full["coverage"]["histories"] or costs["mean_estimated_usd"] > WRITE_LIMIT_USD
        ):
            raise ValueError(f"V8 public validation advancement failed for {suite}")
        net_delta += pair["candidate_minus_control"] * pair["paired_strict_grades"]
        actual[suite] = {
            "strict_grade": full_score, "paired_raw": pair,
            "observed_cost": {
                condition: {"history_write": arm["history_write_cost"], "all_known_usd": arm["known_estimated_usd"]}
                for condition, arm in zip(ARMS, (full, raw), strict=True)
            },
        }
        for condition in SHARED_ARMS[1:]:
            control = _arm(archive / "runs", binding["run_ids"][suite][condition], identity["binding"], suite, condition)
            actual[suite]["observed_cost"][condition] = {
                "history_write": control["history_write_cost"], "all_known_usd": control["known_estimated_usd"],
            }
    if net_delta <= 0:
        raise ValueError("The matched public cohort did not improve on the Raw control")
    return actual


def _extra_source_keys(suite: str, cluster: runner.EvalCluster) -> set[str]:
    text = [_text(obs.source_content if obs.source_content is not None else obs.content) for obs in cluster.observations]
    return _source_keys(suite, cluster) | {digest(["v8_literal_history", text])} | {
        digest(["v8_literal_excerpt", chunk]) for chunk in text if len(chunk.split()) >= 20
    }


def _pinned_path(value: str) -> Path:
    path = Path(value).resolve(strict=True)
    if not path.is_relative_to(runner.WORKTREE.resolve()):
        raise ValueError("Release evidence must live in the current worktree")
    return path


def _planning_cost(advancement: dict[str, Any], limits: dict[str, dict[str, int]]) -> dict[str, float]:
    estimates = {}
    for suite, sizes in limits.items():
        cost = 0.0
        for condition, arm in advancement[suite]["observed_cost"].items():
            write = arm["history_write"]
            mean = write["mean_estimated_usd"] or 0.0
            read_per_question = max(0.0, arm["all_known_usd"] - mean * write["histories"]) / runner.V8_SUITE_QUESTIONS[suite]
            multiplier = len(BACKENDS) if condition in ARMS else 1
            cost += multiplier * (sizes["clusters"] * mean + sizes["questions"] * read_per_question)
        estimates[suite] = round(cost, 6)
    return estimates


def freeze_plan(draft_path: Path, output: Path) -> None:
    """Bind the candidate and target tracks before any final source payload is opened."""
    draft = _read(draft_path)
    archive = _pinned_path(draft["validation_archive"])
    evidence = _archive_proof(archive)
    advancement = _advancement(archive, evidence)
    binding = _read(archive / "v8-study-binding.json")
    if binding["storage_backend"] not in BACKENDS:
        raise ValueError("The primary public study did not bind a recognized storage backend")
    bridge_urls = {backend: _loopback(draft["bridge_urls"][backend]) for backend in BACKENDS}
    if len(set(bridge_urls.values())) != len(BACKENDS):
        raise ValueError("Frozen embedded and PG require separate designated endpoints")
    pg_instance = draft["pg_instance"]
    if (pg_instance.get("host") != "127.0.0.1" or type(pg_instance.get("port")) is not int or not 1 <= pg_instance["port"] <= 65535
        or not isinstance(pg_instance.get("database"), str) or not pg_instance["database"]):
        raise ValueError("The frozen parity proposal must designate the isolated PG17 target")
    adapter = _pinned_path(draft["controls_adapter_path"])
    registration = _pinned_path(draft["preregistration_path"])
    registered = _read(registration)
    if (
        registered["schema"] != "orsus.v8-heldout-registration.v1" or registered["bridge_urls"] != bridge_urls
        or registered["pg_instance"] != pg_instance or registered["same_state_primary_controls"] != list(SHARED_ARMS[1:])
        or registered["primary_conditions"] != list(ARMS)
    ):
        raise ValueError("The frozen proposal disagrees with its pre-registered parity and control track")
    design = _pinned_path(draft["design_check_report"])
    _design_checks(design)
    if _read(design).get("engine_artifact_sha256") != binding["engine_artifact_sha256"]:
        raise ValueError("Engineering evidence tested a different engine artifact")
    manifest = _read(DATASET_MANIFEST)
    val_manifest = _read(runner.datasets_loader.VAL_MANIFEST_PATH)
    limits, unavailable = _metadata_limits(manifest)
    history_limit = draft["full_history_budget_usd"]
    if type(history_limit) not in (int, float) or not math.isfinite(history_limit) or history_limit < BRIDGE_RATE_RESERVATION:
        raise ValueError("The Full history limit must cover one maximum-context reserved writer call")
    questions = sum(item["questions"] for item in limits.values())
    histories = sum(item["clusters"] for item in limits.values())
    total_logical_arms = len(BACKENDS) * len(ARMS) + len(SHARED_ARMS) - 1
    provider_upper = math.ceil((len(BACKENDS) * histories * history_limit + questions * total_logical_arms * 2 * DIRECT_RESERVATION) * 100) / 100
    approved = draft["approved_ceiling_usd"]
    if type(approved) not in (int, float) or not math.isfinite(approved) or approved < max(history_limit, DIRECT_RESERVATION):
        raise ValueError("The cumulative allowance must admit one registered history and one direct request individually")
    validation = {suite: runner.load_suite_clusters(suite, "val", None, binding["seed"]) for suite in SUITES}
    for suite, clusters in validation.items():
        if runner._canonical_digest(runner.v8_cluster_roster(runner.v8_causal_questions(clusters))) != binding["suite_roster_sha256"][suite]:
            raise ValueError("Development exclusions do not match the bound validation roster")
    exclusion = build_development_index(validation)
    exclusion["sources"] = sorted(set(exclusion["sources"]) | {
        key for suite, clusters in validation.items() for cluster in clusters for key in _extra_source_keys(suite, cluster)
    })
    freeze = {
        "schema": SCHEMA, "validation_archive": str(archive), "validation_evidence": evidence,
        "advancement": advancement, "validation_binding": binding, "design_check_report": str(design), "design_sha256": _file_hash(design),
        "code": _code_manifest(), "python_runtime": _python_identity(), "sources": _source_manifest(val_manifest),
        "dataset_manifest_sha256": _file_hash(DATASET_MANIFEST), "validation_manifest_sha256": _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH),
        "selection_bounds": limits, "metadata_coverage_notes": unavailable, "development_exclusion": exclusion,
        "seed": binding["seed"], "bridge_urls": bridge_urls, "arms": list(ARMS),
        "primary_backend": binding["storage_backend"], "shared_controls": list(SHARED_ARMS[1:]),
        "pg_instance": pg_instance, "controls_adapter_path": str(adapter), "controls_adapter_sha256": _file_hash(adapter),
        "preregistration_path": str(registration), "preregistration_sha256": _file_hash(registration),
        "tracks": TRACKS, "model": MODEL, "full_history_budget_usd": history_limit,
        "direct_request_reservation_usd": DIRECT_RESERVATION, "total_reserved_ceiling_usd": min(approved, provider_upper),
        "provider_context_limit_bound_usd": provider_upper, "intended_cost_from_validation_usd_by_suite": _planning_cost(advancement, limits),
        "question_upper_bound_per_arm": questions, "history_upper_bound_per_arm": histories,
    }
    _exclusive_json(output, freeze)


def _verify_freeze(plan: dict[str, Any], expected_pin: str) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    if plan["schema"] != SCHEMA or plan["arms"] != list(ARMS) or plan["model"] != MODEL or digest(plan["tracks"]) != digest(TRACKS):
        raise ValueError("The release is outside the V8 frozen protocol")
    if _code_manifest() != plan["code"] or _python_identity() != plan["python_runtime"]:
        raise ValueError("The frozen evaluator, engine source, built artifact or runtime changed")
    archive = _pinned_path(plan["validation_archive"])
    binding = _read(archive / "v8-study-binding.json")
    if (
        _archive_proof(archive) != plan["validation_evidence"]
        or digest(_advancement(archive, plan["validation_evidence"])) != digest(plan["advancement"])
        or binding != plan["validation_binding"] or plan["seed"] != binding["seed"]
    ):
        raise ValueError("Frozen advancement evidence changed")
    if _file_hash(_pinned_path(plan["design_check_report"])) != plan["design_sha256"]:
        raise ValueError("Engineering attestation changed")
    _design_checks(Path(plan["design_check_report"]))
    expected_limits, unavailable = _metadata_limits(_read(DATASET_MANIFEST))
    if (
        _file_hash(DATASET_MANIFEST) != plan["dataset_manifest_sha256"]
        or _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH) != plan["validation_manifest_sha256"]
        or _source_manifest(_read(runner.datasets_loader.VAL_MANIFEST_PATH)) != plan["sources"]
        or expected_limits != plan["selection_bounds"] or unavailable != plan["metadata_coverage_notes"]
    ):
        raise ValueError("Dataset manifest metadata changed")
    if _file_hash(_pinned_path(plan["controls_adapter_path"])) != plan["controls_adapter_sha256"] or plan["primary_backend"] != binding["storage_backend"]:
        raise ValueError("The immutable final-only controls or primary backend changed")
    if _file_hash(_pinned_path(plan["preregistration_path"])) != plan["preregistration_sha256"]:
        raise ValueError("The frozen held-out registration changed")
    expected = {
        "engine_version": "v8", "pipeline_version": binding["pipeline_version"],
        "engine_artifact_sha256": binding["engine_artifact_sha256"],
        "model_bindings": binding["bridge_model_bindings"], "provider": "openai", "model_http_max_retries": 0,
        "retain_projection_protocol": runner.V8_RETAIN_PROJECTION_PROTOCOL, "reader_tokenizer": binding["context_pack_token_measurement"],
        "release_plan_sha256": expected_pin,
    }
    active = {}
    unavailable_backends = {}
    for backend in BACKENDS:
        url = _loopback(plan["bridge_urls"][backend])
        try:
            status, health, _ = runner.http_json(url + "/health", method="GET", max_retries=1, timeout_sec=10)
        except (RuntimeError, OSError):
            unavailable_backends[backend] = "designated bridge unreachable"
            continue
        if status != 200 or health.get("storage_backend") != backend or any(health.get(key) != value for key, value in expected.items()):
            unavailable_backends[backend] = "bridge did not attest the frozen candidate, engine or model identity"
            continue
        controls = health.get("frozen_controls_adapter_sha256") == plan["controls_adapter_sha256"]
        if backend == "pg":
            storage = health.get("storage_identity") or {}
            role = storage.get("appRole") or {}
            if (not controls or health.get("pg_instance") != plan["pg_instance"] or not storage.get("ready")
                or not str(storage.get("serverVersion", "")).startswith("17.")
                or role.get("isSuperuser") is not False or role.get("canBypassRls") is not False):
                unavailable_backends[backend] = "designated isolated PG17 or its application RLS role could not be authenticated"
                continue
        active[backend] = {"url": url, "controls": controls, "storage_identity": health["storage_identity"]}
    if not active:
        raise ValueError("Neither designated frozen backend is ready; the release has not been claimed")
    return active, unavailable_backends


def _seal_once(plan: dict[str, Any], directory: Path, pin: str) -> dict[str, Any]:
    exclusions, audit = historical_release_exclusions(runner.REPORTS_DIR, plan["development_exclusion"])
    sources = set(exclusions["sources"])
    result = {}
    for suite in SUITES:
        if plan["selection_bounds"][suite]["clusters"] == 0:
            result[suite] = {"status": "requested_track_unavailable", "reason": plan["metadata_coverage_notes"][suite], "selected": []}
            continue
        missing = []
        for path in SOURCE_ASSETS[suite]:
            source = runner.EVAL_DIR / path
            if not source.is_file():
                missing.append(path)
            elif _file_hash(source) != plan["sources"][path]:
                raise ValueError("A certified final source diverged from the frozen public manifest")
        if missing:
            result[suite] = {"status": "source_unavailable", "required_assets_missing": missing, "selected": []}
            continue
        candidates = runner.v8_causal_questions(runner.load_suite_clusters(suite, "held_out_test", None, plan["seed"]))
        eligible = [cluster for cluster in candidates if not (_extra_source_keys(suite, cluster) & sources)]
        cap = plan["selection_bounds"][suite]
        selection = select_final_suite(suite, eligible, exclusions, plan["seed"], cap["clusters"], None)
        remaining = cap["questions"]
        source_linked = len(candidates) - len(eligible)
        for cluster in selection["selected"]:
            questions = cluster["questions"]
            if suite == "locomo":
                first_by_category = {}
                for question in questions:
                    first_by_category.setdefault(question["task_type"].partition(":")[0], question)
                questions = list(first_by_category.values())
            cluster["questions"] = questions[:min(remaining, cap["per_cluster"])]
            remaining -= len(cluster["questions"])
        selection["selected"] = [cluster for cluster in selection["selected"] if cluster["questions"]]
        selection["selected_question_count"] = cap["questions"] - remaining
        selection["additional_development_linked_histories"] = source_linked
        selection["status"] = "selected_subset" if selection["selected"] else "no_untuned_histories"
        if suite in plan["metadata_coverage_notes"]:
            selection["reason"] = plan["metadata_coverage_notes"][suite]
        result[suite] = selection
    sealed = {"plan_sha256": pin, "suites": result, "historical_exclusion_audit": audit}
    _exclusive_json(directory / "sealed-inputs.json", {**sealed, "selection_sha256": digest(sealed)})
    return sealed


class ReleaseMeter:
    """Account once for each intended or settled request, without retaining provider bodies."""

    def __init__(self, directory: Path, plan: dict[str, Any]) -> None:
        self.directory = directory
        self.plan = plan
        self.sequence = 0
        self.accounted_usd = 0.0
        self.condition = ""
        self.cluster_key = ""
        self.unknown = False

    def dispatch(self, url, payload, request):
        phase = runner.REQUEST_PHASE.get()
        if phase not in {"bridge", "generation", "judge"} or self.unknown:
            raise RuntimeError("The frozen release cannot dispatch an unregistered or ambiguous request")
        body = payload or {}
        reservation = (self.plan["full_history_budget_usd"] if self.condition == ARMS[0] else 0.0) if phase == "bridge" else DIRECT_RESERVATION
        if self.accounted_usd + reservation > self.plan["total_reserved_ceiling_usd"]:
            raise RuntimeError("Frozen release reservation limit reached")
        self.sequence += 1
        key = f"{self.sequence:07d}"
        intent = {
            "phase": phase, "condition": self.condition, "cluster_key": self.cluster_key,
            "question_id": runner.REQUEST_QUESTION_ID.get(), "request_sha256": digest([url, body]),
            "reservation_usd": reservation,
        }
        if phase == "bridge":
            intent["bridge_receipt_sha256"] = hashlib.sha256(body["tenant_id"].encode()).hexdigest()
        _exclusive_json(self.directory / f"{key}.intent.json", intent)
        self.accounted_usd += reservation
        try:
            status, response, latency = request()
        except Exception as error:
            self.unknown = True
            _exclusive_json(self.directory / f"{key}.receipt.json", {
                "status": "unknown_outcome", "accounted_usd": reservation, "request_sha256": intent["request_sha256"],
            })
            raise RuntimeError("Final request outcome unknown; no more requests are permitted") from error
        charge: float | None = None
        refused = False
        if status == 200 and phase == "bridge":
            budget = response.get("frozen_history_budget") or {}
            shown = budget.get("accounted_usd")
            if type(shown) in (int, float) and math.isfinite(shown) and 0 <= shown <= reservation and budget.get("outcome_unknown") is False:
                charge = shown
            refused = budget.get("admission_refused") is True
        elif status == 200 and body.get("model") == MODEL:
            usage = response.get("usage") or {}
            prompt, completion = usage.get("prompt_tokens"), usage.get("completion_tokens")
            if type(prompt) is int and type(completion) is int and 0 <= prompt <= CONTEXT_LIMIT and 0 <= completion <= MAX_OUTPUT:
                charge = runner.estimate_usd(MODEL, prompt, completion)
        if charge is not None:
            self.accounted_usd += charge - reservation
        else:
            self.unknown = True
        _exclusive_json(self.directory / f"{key}.receipt.json", {
            "status": "received" if charge is not None else "unknown_charge",
            "http_status": status, "latency_ms": latency, "accounted_usd": charge if charge is not None else reservation,
            "response_sha256": digest(response) if status == 200 else None, "request_sha256": intent["request_sha256"],
            **({"failure": runner.safe_http_failure(phase, status, response)} if status != 200 else {}),
        })
        if charge is None or refused:
            raise RuntimeError("A final request has an ambiguous charge or a budget refusal")
        return status, response, latency


def _grades(rows: list[dict[str, Any]], planned: int, condition: str) -> dict[str, Any]:
    graded = [row for row in rows if row.get("strict_delivered_score") is not None]
    values = [row["strict_delivered_score"] for row in graded]
    projection = runner.summarize_retain_projection(rows, runner.V8_RETAIN_PROJECTION_PROTOCOL)
    strict = len(graded) == planned and (
        condition == ARMS[1] or (
            not projection["partial_clusters"]
            and not runner.retain_projection_receipts_missing(runner.V8_RETAIN_PROJECTION_PROTOCOL, projection)
        )
    )
    return {
        "planned": planned, "archived_rows": len(rows), "strict_graded": len(values),
        "answers_delivered": sum(row.get("answer_delivered") is True for row in rows),
        "strict_delivered_mean": statistics.fmean(values) if values else None,
        "strict_complete_mean": statistics.fmean(values) if values and strict else None,
        "retain_projection": projection,
    }


def _track_results(suites: dict[str, Any], scores: dict[str, Any]) -> dict[str, Any]:
    output = {}
    for key, (suite, stratum, threshold, metric) in TRACKS.items():
        selection = suites[suite]
        def matches(task_type: str) -> bool:
            return stratum is None or task_type.partition(":")[2].lower() == stratum
        intended = [q for c in selection["selected"] for q in c["questions"] if matches(q["task_type"])]
        by_arm = {}
        grade_by_arm: dict[str, dict[tuple[str, str], float]] = {}
        pair_groups = {}
        for condition in ARMS:
            rows = [row for row in scores[suite][condition] if matches(row["task_type"])]
            description = _grades(rows, len(intended), condition)
            categories = collections.Counter(row["task_type"] for row in rows if row.get("strict_delivered_score") is not None)
            description["scored_categories"] = dict(categories)
            if suite == "zh_heldout":
                nonabstentions = [row for row in rows if row.get("answer_delivered") and not row["must_abstain"]]
                description["false_abstention_rate"] = statistics.fmean(row["abstained_detected"] for row in nonabstentions) if nonabstentions else None
                description["gold_lineage_mrr"] = mrr([(row["gold_evidence_ids"], row["retrieved_evidence_ids"]) for row in rows])
            if stratum is not None:
                native = [row["memoryagentbench_native_grade"]["score"] for row in rows if row.get("answer_delivered") and row.get("memoryagentbench_native_grade")]
                description["native_metric_mean"] = statistics.fmean(native) if native else None
                description["native_metric_coverage"] = len(native)
            by_arm[condition] = description
            grade_by_arm[condition] = {(row["cluster_id"], row["question_id"]): row["strict_delivered_score"] for row in rows if row.get("strict_delivered_score") is not None}
            if condition == ARMS[0]:
                pair_groups = {
                    (row["cluster_id"], row["question_id"]): _history_group(suite, row) if suite != "longmemeval_v2_small" else "unresolved_trajectory_overlap"
                    for row in rows
                }
        full, raw = (grade_by_arm[arm] for arm in ARMS)
        pairs = sorted(full.keys() & raw.keys())
        delta = statistics.fmean(full[item] - raw[item] for item in pairs) if pairs else None
        intended_histories = sum(any(matches(q["task_type"]) for q in cluster["questions"]) for cluster in selection["selected"])
        required_histories = 2 if key == "mab_accurate_ruler_197k" else None
        eligible = bool(intended and len(pairs) == len(intended) and not selection.get("missing_target_coverage")
                        and by_arm[ARMS[0]]["strict_complete_mean"] is not None
                        and (required_histories is None or intended_histories == required_histories))
        clusters_full: dict[str, list[float]] = collections.defaultdict(list)
        clusters_raw: dict[str, list[float]] = collections.defaultdict(list)
        for item in pairs:
            clusters_full[pair_groups[item]].append(full[item])
            clusters_raw[pair_groups[item]].append(raw[item])
        native = by_arm[ARMS[0]].get("native_metric_mean")
        score = by_arm[ARMS[0]]["strict_complete_mean"] if stratum is None else native
        target_met = None
        if eligible and score is not None and (stratum is None or by_arm[ARMS[0]].get("native_metric_coverage") == len(intended)):
            target_met = score >= threshold
            if suite == "zh_heldout":
                target_met = target_met and by_arm[ARMS[0]]["gold_lineage_mrr"] == 1.0 and by_arm[ARMS[0]]["false_abstention_rate"] == 0
        output[key] = {
            "threshold": threshold, "metric_identity": metric, "planned_questions": len(intended),
            "selected_histories": intended_histories,
            **({
                "dossier_intended_histories": required_histories,
                "dossier_intended_questions_at_slice_cap": CAPS[suite][2],
                "dossier_missing_histories": max(0, required_histories - intended_histories),
                "dossier_missing_question_slots": max(0, CAPS[suite][2] - len(intended)),
            } if required_histories is not None else {}),
            "local_target_eligible": eligible, "published_leaderboard_comparable": False,
            "track_availability": selection["status"], "reason": selection.get("reason"), "arms": by_arm,
            "paired_delivered": len(pairs), "paired_full_minus_raw": delta,
            "paired_cluster_bootstrap": paired_cluster_bootstrap(clusters_full, clusters_raw, n_resamples=10_000, seed=20261209) if len(clusters_full) >= 8 else None,
            "target_met": target_met,
        }
    return output


def _paired_study(first: list[dict[str, Any]], second: list[dict[str, Any]], planned: int, suite: str, *, shared_snapshot: bool = False) -> dict[str, Any]:
    def graded(rows):
        return {(row["cluster_id"], row["question_id"]): row for row in rows if row.get("strict_delivered_score") is not None}
    left, right = graded(first), graded(second)
    effect_left: dict[str, list[float]] = collections.defaultdict(list)
    effect_right: dict[str, list[float]] = collections.defaultdict(list)
    differences = []
    for key in sorted(left.keys() & right.keys()):
        a, b = left[key], right[key]
        if a["source_identity_sha256"] != b["source_identity_sha256"] or a["question_input_sha256"] != b["question_input_sha256"]:
            raise ValueError("Final comparisons did not use the same sealed source/question inputs")
        if shared_snapshot and (not a.get("construction_snapshot_sha256") or a["construction_snapshot_sha256"] != b.get("construction_snapshot_sha256")):
            raise ValueError("The final control did not share frozen Full construction")
        group = _history_group(suite, a) if suite != "longmemeval_v2_small" else "unresolved_trajectory_overlap"
        effect_left[group].append(a["strict_delivered_score"])
        effect_right[group].append(b["strict_delivered_score"])
        differences.append(a["strict_delivered_score"] - b["strict_delivered_score"])
    return {
        "planned": planned, "paired": len(differences), "missing_pairs": planned - len(differences),
        "first_minus_second": statistics.fmean(differences) if differences else None,
        "history_components": len(effect_left),
        "bootstrap": paired_cluster_bootstrap(effect_left, effect_right, n_resamples=10_000, seed=20261209) if len(effect_left) >= 8 else None,
    }


def run_release(freeze_path: Path, expected_pin: str) -> Path:
    """Claim the one final launch before decoding final inputs and preserve any interruption."""
    if _file_hash(freeze_path) != expected_pin:
        raise ValueError("The supplied release digest does not match the freeze")
    plan = _read(freeze_path)
    active, unavailable = _verify_freeze(plan, expected_pin)
    key = runner.load_dotenv_secrets().get("OPENAI_API_KEY")
    if not key:
        raise ValueError("The frozen reader and judge require OpenAI credentials")
    directory = runner.REPORTS_DIR.parent / f"frozen-v8-{plan['validation_evidence']['binding']}"
    directory.mkdir(mode=0o700)
    _exclusive_json(directory / "launch-intent.json", {
        "plan_sha256": expected_pin, "validation_binding_sha256": plan["validation_evidence"]["binding"],
        "estimated_reservation_ceiling_usd": plan["total_reserved_ceiling_usd"],
    })
    (directory / "requests").mkdir(mode=0o700)
    meter = ReleaseMeter(directory / "requests", plan)
    scores = {backend: {suite: {arm: [] for arm in LOGICAL_ARMS} for suite in SUITES} for backend in BACKENDS}
    sealed = None
    completed_histories = []
    status = "interrupted"
    primary = plan["primary_backend"]
    has_shared = bool(active.get(primary, {}).get("controls"))

    def headers(condition):
        limit = plan["full_history_budget_usd"] if condition == ARMS[0] else 0
        return {"x-orsus-eval-release": expected_pin, "x-orsus-v8-bridge-limit-usd": f"{limit:.12f}"}

    def issued_group(suite, cluster):
        meter.condition = ARMS[0]
        meter.cluster_key = digest([suite, primary, "shared", cluster.cluster_id])
        bridge = active[primary]["url"]
        payload = {
            "tenant_id": f"final-v8-{expected_pin[:12]}-{meter.cluster_key}",
            "scopes": list(cluster.scopes),
            "observations": [runner._bridge_observation(o, source_identity=True) for o in cluster.observations],
            "questions": [{
                "question_id": q.question_id, "question": q.question,
                "permitted_observation_cutoff": q.permitted_observation_cutoff,
                "as_of_valid_time": q.as_of_valid_time, "as_of_recorded_time": q.as_of_recorded_time,
            } for q in cluster.questions],
            "arms": [{"arm_id": arm, "overrides": runner._bridge_overrides(ALL_CONDITIONS[arm], "openai", MODEL)} for arm in SHARED_ARMS],
        }
        http_status, response, _ = runner.http_json(
            bridge + "/eval/run_consolidated_arms", payload, headers=headers(ARMS[0]), timeout_sec=7200.0, max_retries=1,
        )
        if http_status != 200 or response.get("shared_snapshot") is not True:
            raise RuntimeError("The final grouped bridge did not issue a shared causal construction")
        _exclusive_json(directory / f"{meter.cluster_key}.group-pack.json", response)
        runner._verify_grouped_snapshot(response["arms"], cluster)
        return response["arms"]

    def read_arm(suite, backend, condition, cluster, issued=None):
        meter.condition = condition
        meter.cluster_key = digest([suite, backend, condition, cluster.cluster_id])
        prefix = directory / meter.cluster_key
        last_completed = 0

        def checkpoint_predictions(rows, buckets):
            nonlocal last_completed
            _exclusive_json(prefix.with_suffix(f".row-{len(rows):04d}.json"), rows[-1])
            scores[backend][suite][condition].extend(rows[last_completed:])
            last_completed = len(rows)

        def checkpoint_progress(qid, receipt):
            _exclusive_json(prefix.with_suffix(f".answer-{digest(qid)}.json"), receipt)

        _, buckets = runner.run_condition_on_cluster(
            run_id=f"frozen-v8-{expected_pin[:16]}", condition=ALL_CONDITIONS[condition], cluster=cluster,
            pipeline_url=None, bridge_url=active[backend]["url"], provider="openai", api_key=key,
            deepseek_base_url="", reader_model=MODEL, judge_model=MODEL, use_judge=True, reader_prompt_version="v5",
            pipeline_headers=headers(condition), precomputed_bridge_outputs=issued,
            checkpoint_bridge_outputs=lambda response: _exclusive_json(prefix.with_suffix(".pack.json"), response),
            checkpoint_question_progress=checkpoint_progress, checkpoint_predictions=checkpoint_predictions,
            execution_nonce=meter.cluster_key[:12], retain_projection_protocol=runner.V8_RETAIN_PROJECTION_PROTOCOL,
        )
        _exclusive_json(prefix.with_suffix(".completed.json"), {"buckets": buckets, "question_count": last_completed})
        completed_histories.append({"backend": backend, "condition": condition, "history_key": meter.cluster_key})

    token = runner.FROZEN_TRANSPORT.set(meter.dispatch)
    try:
        sealed = _seal_once(plan, directory, expected_pin)
        for suite, selection in sealed["suites"].items():
            for packed in selection["selected"]:
                cluster = restore_cluster(packed)
                group = issued_group(suite, cluster) if has_shared else {}
                for backend in (primary, *(value for value in BACKENDS if value != primary)):
                    if backend not in active:
                        continue
                    for condition in ARMS:
                        read_arm(suite, backend, condition, cluster, group.get(condition) if backend == primary else None)
                if has_shared:
                    for condition in SHARED_ARMS[1:]:
                        read_arm(suite, primary, condition, cluster, group[condition])
        status = "settled"
    finally:
        runner.FROZEN_TRANSPORT.reset(token)
        parity, controls = {}, {}
        if sealed is not None:
            for suite, selection in sealed["suites"].items():
                count = sum(len(cluster["questions"]) for cluster in selection["selected"])
                parity[suite] = {
                    arm: {**_paired_study(scores["pg"][suite][arm], scores["embedded"][suite][arm], count, suite),
                          "unavailable_backends": unavailable}
                    for arm in ARMS
                }
                controls[suite] = {
                    arm: {**_paired_study(scores[primary][suite][ARMS[0]], scores[primary][suite][arm], count, suite, shared_snapshot=True),
                          "status": "attempted" if has_shared else "frozen shared-construction adapter unavailable"}
                    for arm in SHARED_ARMS[1:]
                }
        _exclusive_json(directory / "summary.json", {
            "schema": SCHEMA, "status": status, "plan_sha256": expected_pin,
            "selection_sha256": digest(sealed) if sealed is not None else None,
            "completed_history_arms": completed_histories, "accounted_usd": meter.accounted_usd,
            "ambiguous_request_or_charge": meter.unknown, "reserved_ceiling_usd": plan["total_reserved_ceiling_usd"],
            "primary_backend": primary, "unavailable_backends": unavailable,
            "tracks_by_backend": {backend: _track_results(sealed["suites"], scores[backend]) for backend in BACKENDS} if sealed is not None else None,
            "postgres_minus_embedded": parity, "same_state_full_minus_controls": controls,
            "baseline": "Independent matched hybrid Raw; no published leaderboard equivalence",
        })
    return directory / "summary.json"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    freeze = commands.add_parser("freeze")
    freeze.add_argument("--draft", type=Path, required=True)
    freeze.add_argument("--output", type=Path, required=True)
    run = commands.add_parser("run")
    run.add_argument("--freeze", type=Path, required=True)
    run.add_argument("--expected-plan-sha256", required=True)
    args = parser.parse_args()
    if args.command == "freeze":
        freeze_plan(args.draft, args.output)
    else:
        print(run_release(args.freeze, args.expected_plan_sha256))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
