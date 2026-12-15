#!/usr/bin/env python3
"""Freeze and run the V7 release evaluation with durable request receipts."""

from __future__ import annotations

import argparse
import collections
from contextlib import contextmanager
import fcntl
import hashlib
import importlib.metadata
import json
import math
import os
import platform
import re
import signal
import socket
import statistics
import subprocess
import tempfile
import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Callable, Iterator
from urllib.error import URLError
from urllib.parse import urlsplit

import eval_runner as runner
from conditions import ALL_CONDITIONS, V7_OPENAI_READER_MODEL, V7_RELEASE_CONDITIONS, reader_tokenizer_settings
from stats import (
    mrr, paired_cluster_bootstrap, stratify_records, summarize_comparison_protocol,
    summarize_history_write_cost, summarize_presented_source_lineage,
)
from v7_release_selection import (
    SOURCE_ASSETS, SUITES, VALIDATION_KEYS, build_development_index, canonical, digest,
    historical_release_exclusions, restore_cluster, select_final_suite,
)
from v7_validation_report import _history_group, build_report

SCHEMA = "orsus_v7_release.v1"
TARGETS = dict(zip(SUITES, (0.95, 0.85, 0.90, 0.70, 0.92, 0.70), strict=True))
VALIDATION_QUESTION_COUNTS = dict(zip(SUITES, (4, 20, 12, 6, 20, 20), strict=True))
WRITE_LIMIT_USD = 0.25
DESIGN_CHECKS = {
    "build_artifacts", "build_check", "spec_coverage", "lint", "hardcoding", "lifecycle",
    "storage_mutations", "postgres_soak", "desktop_release", "secret_scan",
}
BACKENDS = ("pg", "embedded")
_MODELS = ("memory", "memory-pipeline", "memory-pg", "memory-embedded", "memory-models", "memory-math")
_CORE_NAME = "V7_orsus_full"
_JUDGES = runner.COMPARISON_PROTOCOLS


def _condition_settings(reader: str) -> dict[str, Any]:
    settings = {}
    for condition in V7_RELEASE_CONDITIONS:
        entry = asdict(condition)
        tokenizer, _ = reader_tokenizer_settings(condition.condition_id, "openai", reader)
        if tokenizer is not None:
            entry["pipeline_overrides"]["reader_tokenizer"] = tokenizer
        settings[condition.condition_id] = entry
    return settings


def _release_conditions() -> dict[str, list[str]]:
    return {
        backend: [_CORE_NAME] if backend == "embedded" else [condition.condition_id for condition in V7_RELEASE_CONDITIONS]
        for backend in BACKENDS
    }


def _read(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_bytes())
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path.name}")
    return value


def _file_hash(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _exclusive_json(path: Path, value: Any) -> None:
    """Publish a complete private artifact and leave any existing version intact."""
    content = canonical(value) + b"\n"
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".v7-", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
            os.link(temporary, path)
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            temporary.unlink(missing_ok=True)


def _worktree_path(relative: str) -> Path:
    path = (runner.WORKTREE / relative).resolve()
    if not path.is_relative_to(runner.WORKTREE.resolve()):
        raise ValueError("Release artifact path escapes the worktree")
    return path


def _code_manifest() -> dict[str, str]:
    """Hash V7 entrypoints, installed model inputs, graph code, and workspace runtime dependencies."""
    root = runner.WORKTREE.resolve()
    pipeline = root / "packages" / "experimental" / "memory-pipeline"
    tokenizer = pipeline / "node_modules" / "gpt-tokenizer"
    graph = pipeline / "node_modules" / "mnemonist"
    traversal_candidates = (
        graph.resolve() / "node_modules" / "obliterator",
        graph.resolve().parent / "obliterator",
    )
    traversal = next((path for path in traversal_candidates if (path / "package.json").is_file()), None)
    if traversal is None:
        raise ValueError("The installed mnemonist has no reachable obliterator dependency")
    for package, version in ((tokenizer, "4.1.2"), (graph, "0.40.8"), (traversal, "2.0.5")):
        if not package.resolve().is_relative_to(root) or _read(package / "package.json").get("version") != version:
            raise ValueError(f"The worktree must resolve {package.name}@{version}")
    if not (tokenizer / "esm" / "encoding" / "o200k_base.js").is_file():
        raise ValueError("The installed o200k_base encoder is incomplete")
    if not (graph / "vp-tree.js").is_file():
        raise ValueError("The installed vantage-point tree is incomplete")
    paths = {
        root / "package.json", root / "pnpm-lock.yaml", root / "pnpm-workspace.yaml",
        *root.glob("tsconfig*.json"),
        root / "memory-system/eval/tsconfig.artifacts.json",
        root / "memory-system/eval/suites/ch23_9_lifecycle_suite.json",
        root / "memory-system/infra/init/01-extensions-and-roles.sql",
        root / "apps/desktop/scripts/memory-release-smoke.mjs",
        *runner.RUNNER_DIR.glob("*.py"),
        *runner.RUNNER_DIR.glob("*.ts"),
        *root.glob("memory-system/model-worker/*.py"),
        root / "memory-system/model-worker/uv.lock",
        root / "memory-system/model-worker/pyproject.toml",
        root / "packages/experimental/memory-models/runtime-manifest.json",
        tokenizer / "package.json",
        graph / "package.json",
        traversal / "package.json",
    }
    for tree in ("esm", "cjs", "data"):
        paths.update(p for p in (tokenizer / tree).rglob("*") if p.is_file() and not p.name.endswith(".map"))
    for package in (graph, traversal):
        for directory, subdirs, files in os.walk(package):
            subdirs[:] = [name for name in subdirs if name != "node_modules"]
            paths.update(Path(directory) / name for name in files if name.endswith((".js", ".cjs", ".mjs", ".json")))

    packages = [root / "packages" / "experimental" / name for name in _MODELS]
    visited: set[Path] = set()
    while packages:
        package = packages.pop()
        if package in visited:
            continue
        visited.add(package)
        package_manifest = package / "package.json"
        contents = _read(package_manifest)
        main = contents.get("main")
        if isinstance(main, str) and not (package / main).is_file():
            raise ValueError(f"Build artifacts are missing for {package.name}")
        paths.add(package_manifest)
        for tree in ("src", "lib", "dist", "build", "prebuilds"):
            paths.update(p for p in (package / tree).rglob("*") if p.is_file() and not p.name.endswith(".map"))
        required = contents.get("dependencies", {})
        dependencies = {**contents.get("peerDependencies", {}), **contents.get("optionalDependencies", {}), **required}
        for name, requirement in dependencies.items():
            links = (
                package / "node_modules" / name,
                root / "node_modules" / name,
                root / "node_modules" / ".pnpm" / "node_modules" / name,
            )
            destination = next((link.resolve() for link in links if (link / "package.json").is_file()), None)
            if destination is None:
                if name in required and requirement.startswith("workspace:"):
                    raise ValueError(f"Missing installed workspace dependency {name} for {package.name}")
                continue
            if destination.is_relative_to(root) and destination.relative_to(root).parts[0] in {"packages", "native", "vendor"}:
                packages.append(destination)
    return {str(path.relative_to(root)): _file_hash(path) for path in sorted(paths)}


def _source_manifest(validation: dict[str, Any]) -> dict[str, str]:
    dataset_manifest = _read(runner.EVAL_DIR / "datasets" / "manifest.json")
    available = {
        "datasets/cache/" + asset["rel_path"]: asset["sha256"]
        for benchmark in dataset_manifest["benchmarks"].values()
        for asset in benchmark["files"]
        if asset["status"] == "cached_and_verified"
    }
    available[SOURCE_ASSETS["zh_heldout"][0]] = validation["splits"]["zh_realworld_heldout"]["source_sha256"]
    return {relative: available[relative] for paths in SOURCE_ASSETS.values() for relative in paths}


def _python_identity() -> dict[str, Any]:
    return {
        "python": platform.python_version(),
        "platform": platform.platform(),
        "pyarrow": importlib.metadata.version("pyarrow"),
    }


def _loopback(url: str) -> str:
    parsed = urlsplit(url)
    if (
        parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or parsed.port is None
        or parsed.username is not None or parsed.path not in ("", "/") or parsed.query or parsed.fragment
    ):
        raise ValueError("Frozen bridges and model worker must use explicit loopback HTTP roots")
    return url.rstrip("/")


def _health(url: str, backend: str) -> tuple[dict[str, Any], str | None]:
    status, result, _ = runner.http_json(_loopback(url) + "/health", method="GET", max_retries=1)
    if status != 200 or result.get("storage_backend") != backend or result.get("engine_version") != "v7":
        raise ValueError(f"The {backend} bridge cannot confirm the V7 engine")
    fields = (
        "provider", "profile", "storage_backend", "engine_version", "pipeline_version", "model_roles", "model_bindings",
        "node_version", "embedding_space_id", "reader_tokenizer", "engine_artifact_sha256", "storage_identity", "fold_policy",
    )
    graph_defaults = runner.read_bridge_graph_defaults(result.get("graph_defaults"))
    if graph_defaults is None:
        raise ValueError(f"The {backend} bridge cannot confirm the bounded V7 learned graph defaults")
    settings = {**{field: result[field] for field in fields}, "graph_defaults": graph_defaults}
    if protocol := runner.read_retain_projection_protocol(result.get("retain_projection_protocol")):
        settings["retain_projection_protocol"] = protocol
    return settings, result.get("release_plan_sha256")


def _worker_health(url: str) -> dict[str, Any]:
    status, report, _ = runner.http_json(_loopback(url) + "/internal/health", method="GET", max_retries=1)
    if status != 200 or report.get("status") != "ok":
        raise ValueError("The local model worker cannot confirm its runtime")
    return {key: report[key] for key in ("platform", "machine", "target", "device", "memory_budget_mb", "runtime_versions")}


def _positive(value: Any, name: str) -> float:
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a finite positive number")
    return float(value)


def _design_checks(path: Path) -> dict[str, Any]:
    attestation = _read(path)
    checks = attestation.get("checks", {})
    if not DESIGN_CHECKS <= checks.keys():
        raise ValueError("The release check report does not attest all dossier checks")
    for label in DESIGN_CHECKS:
        check = checks[label]
        if check.get("passed") is not True or _file_hash(_worktree_path(check["artifact_path"])) != check["sha256"]:
            raise ValueError(f"Release check is failed or changed: {label}")
    return checks


def _validate_advancement(run_ids: list[str], val_manifest: dict[str, Any], draft: dict[str, Any]) -> dict[str, Any]:
    required_protocol = runner.read_retain_projection_protocol(draft.get("retain_projection_protocol"))
    report = build_report(runner.REPORTS_DIR, run_ids)
    expected_manifest = _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH)
    evidence = {}
    for suite in SUITES:
        arm = report["suites"][suite]["arms"].get(_CORE_NAME)
        if arm is None:
            raise ValueError(f"No completed V7 full validation result: {suite}")
        manifest = _read(runner.REPORTS_DIR / arm["source_run_id"] / "manifest.json")
        expected_count = val_manifest["splits"][VALIDATION_KEYS[suite]]["val_question_count"]
        protocol = runner.read_retain_projection_protocol(manifest.get("bridge_retain_projection_protocol"))
        if required_protocol is not None and protocol != required_protocol:
            raise ValueError(f"The V7 Full validation does not pin the requested Retain projection protocol: {suite}")
        if arm["retain_projection"]["partial_clusters"]:
            raise ValueError(f"The V7 Full validation has a partial Retain projection: {suite}")
        if runner.retain_projection_receipts_missing(protocol, arm["retain_projection"]):
            raise ValueError(f"The V7 full validation is missing Retain projection receipts: {suite}")
        if (
            manifest.get("validation_manifest_sha256") != expected_manifest
            or expected_count != VALIDATION_QUESTION_COUNTS[suite]
            or arm["questions"] != expected_count
            or arm["bridge_engine_version"] != "v7"
            or arm["reader_model"] != draft["reader_model"]
            or arm["judge_model"] != draft["judge_model"]
            or arm["condition_overrides"] != _condition_settings(draft["reader_model"])[_CORE_NAME]["pipeline_overrides"]
            or arm["strict_score_bases"].get("token_f1_without_verdict", 0)
            or arm["reader_models_returned"] != [draft["reader_model"]]
            or arm["strict_judge_models_returned"] != [draft["judge_model"]]
            or not arm["reader_text_budget"]["verified_encoded_text"]
            or not manifest.get("bridge_pipeline_version") or not manifest.get("bridge_model_bindings") or not manifest.get("bridge_artifact_sha256")
            or runner.read_bridge_graph_defaults(manifest.get("bridge_graph_defaults")) is None
        ):
            raise ValueError(f"The V7 validation evidence has incompatible settings or incomplete scoring: {suite}")
        paired_raw = report["suites"][suite]["paired"].get("V7_raw_rag")
        raw_arm = report["suites"][suite]["arms"].get("V7_raw_rag")
        if (
            paired_raw is None or raw_arm is None or paired_raw.get("status") != "paired_validation"
            or paired_raw.get("reader_text_budget_matched") is not True
            or paired_raw.get("question_count") != expected_count
            or paired_raw.get("questions_with_matching_source_context_digest") != expected_count
            or raw_arm["writer_model_calls"] != 0 or raw_arm["writer_call_cluster_count"] != raw_arm["runner_clusters"]
        ):
            raise ValueError(f"No complete matched raw-RAG validation control for {suite}")
        raw_manifest = _read(runner.REPORTS_DIR / raw_arm["source_run_id"] / "manifest.json")
        if runner.read_retain_projection_protocol(raw_manifest.get("bridge_retain_projection_protocol")) != protocol:
            raise ValueError(f"Raw-RAG validation pinned a different Retain projection protocol: {suite}")
        if any(raw_manifest.get(field) != manifest[field] for field in (
            "bridge_artifact_sha256", "bridge_pipeline_version", "bridge_model_bindings", "bridge_graph_defaults",
        )):
            raise ValueError(f"Raw-RAG validation used a different bridge runtime for {suite}")
        write_cost = arm["history_write_cost"]
        if not write_cost or not write_cost["history_count"]:
            raise ValueError(f"No measured V7 source-history construction costs for {suite}")
        write_usd = write_cost["mean_usd"]
        if arm["strict_score"] < TARGETS[suite] or write_usd > WRITE_LIMIT_USD:
            raise ValueError(f"The V7 validation criteria are unmet for {suite}")
        evidence[suite] = {
            "run_id": arm["source_run_id"], "questions": arm["questions"],
            "strict_score": arm["strict_score"], "history_write_cost": write_cost,
            "reader_prompt": manifest["reader_prompt_by_condition"][_CORE_NAME],
            "strict_judge_prompt_sha256": manifest["strict_judge_prompt_sha256"],
            "reader_tokenizer_measurement": manifest["reader_token_measurement"],
            "backend": arm["bridge_storage_backend"], "model_roles": arm["engine_model_roles"],
            "model_bindings": manifest["bridge_model_bindings"],
            "bridge_artifact_sha256": manifest["bridge_artifact_sha256"],
            "bridge_graph_defaults": manifest["bridge_graph_defaults"],
            "bridge_pipeline_version": manifest["bridge_pipeline_version"],
            **({"bridge_retain_projection_protocol": protocol} if protocol else {}),
            "prediction_artifact_sha256": arm["source_predictions_sha256"],
            "raw_run_id": raw_arm["source_run_id"],
            "raw_prediction_artifact_sha256": raw_arm["source_predictions_sha256"],
            "paired_raw_reader_budget_matched": True,
        }
    return evidence


def freeze_plan(draft_path: Path, output: Path) -> None:
    """Pin validated settings and published source digests without selecting any final rows."""
    if output.exists():
        raise FileExistsError("The release plan already exists")
    draft = _read(draft_path)
    if draft.get("provider") != "openai":
        raise ValueError("The current V7 release judge and reader use the pinned OpenAI API")
    if draft.get("reader_model") != V7_OPENAI_READER_MODEL:
        raise ValueError("The V7 release requires the reader with the exact frozen token counter")
    if draft.get("reader_model") not in runner.MODEL_PRICING_USD_PER_1M or draft.get("judge_model") not in runner.MODEL_PRICING_USD_PER_1M:
        raise ValueError("Supply reader and judge IDs with metering rates")
    if any(
        not re_model_snapshot(draft[key]) for key in ("reader_model", "judge_model")
    ):
        raise ValueError("Release reader and judge require dated model snapshots")
    if type(draft.get("seed")) is not int or set(draft["bridge_urls"]) != set(BACKENDS):
        raise ValueError("Supply a frozen seed and both storage backends")
    ports = draft["release_bridge_ports"]
    if set(ports) != set(BACKENDS) or len(set(ports.values())) != len(BACKENDS) or any(
        type(port) is not int or not 1024 <= port <= 65535 for port in ports.values()
    ):
        raise ValueError("Supply distinct release ports for PostgreSQL and embedded")
    if set(draft["selection_caps"]) != set(SUITES):
        raise ValueError("Supply caps for each frozen suite")
    for suite, caps in draft["selection_caps"].items():
        if set(caps) != {"clusters", "questions_per_cluster"} or any(
            value is not None and (type(value) is not int or value < 1) for value in caps.values()
        ):
            raise ValueError(f"Invalid frozen selection caps for {suite}")
    for suite, names in draft.get("comparison_protocols", {}).items():
        if suite not in SUITES or len(set(names)) != len(names) or any(_JUDGES[name].suite != suite for name in names):
            raise ValueError(f"Invalid comparison protocols for {suite}")
    budget = {
        name: _positive(draft["budget_usd"][name], name)
        for name in ("total_estimate_limit", "bridge_reservation", "model_reservation")
    }
    if max(budget["bridge_reservation"], budget["model_reservation"]) > budget["total_estimate_limit"]:
        raise ValueError("A request reservation exceeds the total evaluation budget")
    val_manifest = _read(runner.datasets_loader.VAL_MANIFEST_PATH)
    advancement = _validate_advancement(draft["validation_runs"], val_manifest, draft)
    code = _code_manifest()
    design_path = _worktree_path(draft["design_check_report"])
    design = _design_checks(design_path)
    bridges = {}
    for backend, url in draft["bridge_urls"].items():
        settings, _ = _health(url, backend)
        if settings["provider"] != draft["provider"]:
            raise ValueError(f"Unexpected provider for {backend}")
        bridges[backend] = {
            "validation_url": _loopback(url),
            "url": f"http://127.0.0.1:{ports[backend]}",
            "settings": settings,
        }
    projection_protocols = {bridge["settings"].get("retain_projection_protocol") for bridge in bridges.values()}
    if len(projection_protocols) != 1:
        raise ValueError("Backend parity requires the same Retain projection protocol")
    projection_protocol = next(iter(projection_protocols))
    required_protocol = runner.read_retain_projection_protocol(draft.get("retain_projection_protocol"))
    if required_protocol is not None and projection_protocol != required_protocol:
        raise ValueError("The release bridges cannot confirm the requested Retain projection protocol")
    role_bindings = {digest(bridge["settings"]["model_bindings"]) for bridge in bridges.values()}
    if len(role_bindings) != 1:
        raise ValueError("Backend parity requires identical model bindings")
    if bridges["pg"]["settings"]["graph_defaults"] != bridges["embedded"]["settings"]["graph_defaults"]:
        raise ValueError("Backend parity requires identical learned graph defaults")
    worker_url = _loopback(draft["model_worker_url"])
    for bridge in bridges.values():
        for binding in bridge["settings"]["model_bindings"].values():
            if binding["backend"] == "local_worker" and binding["endpoint"] != worker_url:
                raise ValueError("The bridge and freeze use different local model worker endpoints")
    reader_prompts = {
        condition.condition_id: {"version": version, "sha256": hashlib.sha256(prompt.encode()).hexdigest()}
        for condition in V7_RELEASE_CONDITIONS
        for prompt, version in [runner._reader_for_condition(draft["provider"], condition, "v5")]
    }
    strict_prompt_sha256 = hashlib.sha256(runner.JUDGE_SYSTEM_PROMPT.encode()).hexdigest()
    if any(
        evidence["reader_prompt"] != reader_prompts[_CORE_NAME]
        or evidence["strict_judge_prompt_sha256"] != strict_prompt_sha256
        or evidence["model_roles"] != bridges[evidence["backend"]]["settings"]["model_roles"]
        or evidence["model_bindings"] != bridges[evidence["backend"]]["settings"]["model_bindings"]
        or evidence["bridge_artifact_sha256"] != bridges[evidence["backend"]]["settings"]["engine_artifact_sha256"]
        or evidence["bridge_pipeline_version"] != bridges[evidence["backend"]]["settings"]["pipeline_version"]
        or evidence.get("bridge_retain_projection_protocol") != projection_protocol
        or evidence["bridge_graph_defaults"] != bridges[evidence["backend"]]["settings"]["graph_defaults"]
        or evidence["reader_tokenizer_measurement"] != bridges[evidence["backend"]]["settings"]["reader_tokenizer"]
        for evidence in advancement.values()
    ):
        raise ValueError("Validation evidence used different release roles or prompts")
    # The certified validation loader is the only text material opened during freeze.
    exclusion = build_development_index({
        suite: runner.load_suite_clusters(suite, "val", None, draft["seed"]) for suite in SUITES
    })
    freeze = {
        "schema": SCHEMA, "code": code, "python_runtime": _python_identity(),
        "dataset_manifest_sha256": _file_hash(runner.EVAL_DIR / "datasets" / "manifest.json"),
        "validation_manifest_sha256": _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH),
        "sources": _source_manifest(val_manifest), "development_exclusion": exclusion,
        "validation_advancement": advancement, "design_checks": design,
        "design_check_report": {"path": draft["design_check_report"], "sha256": _file_hash(design_path)},
        "seed": draft["seed"], "selection_caps": draft["selection_caps"], "conditions": _release_conditions(),
        "condition_settings": _condition_settings(draft["reader_model"]),
        "reader_model": draft["reader_model"], "judge_model": draft["judge_model"],
        "reader_prompts": reader_prompts, "strict_judge_prompt_sha256": strict_prompt_sha256,
        "provider": draft["provider"], "bridges": bridges, "budget_usd": budget,
        **({"retain_projection_protocol": projection_protocol} if projection_protocol else {}),
        "model_worker": {"url": worker_url, "settings": _worker_health(worker_url)},
        "comparison_protocols": draft.get("comparison_protocols", {}),
        "targets": TARGETS, "write_limit_usd_per_cluster": WRITE_LIMIT_USD,
    }
    _exclusive_json(output, freeze)


def re_model_snapshot(model: str) -> bool:
    """A frozen OpenAI model ID carries an ISO date suffix."""
    return re.search(r"-20\d{2}-\d{2}-\d{2}$", model) is not None


class RequestJournal:
    """Reserve durable intent before each request and replay only completed receipts."""

    def __init__(self, directory: Path, budget: dict[str, float]):
        self.directory = directory
        self.budget = budget
        self.prefix = ""
        self.sequence = 0
        self.total_estimate = self._read_charges()

    def start_cluster(self, key: str) -> None:
        self.prefix = key
        self.sequence = 0

    def charges(self) -> float:
        return self.total_estimate

    def _read_charges(self) -> float:
        total = 0.0
        for intent in self.directory.glob("*.intent.json"):
            result = intent.with_name(intent.name.removesuffix(".intent.json") + ".result.json")
            total += _read(result)["estimate_usd"] if result.is_file() else _read(intent)["reservation_usd"]
        return total

    def dispatch(
        self,
        url: str,
        payload: dict[str, Any] | None,
        request: Callable[[], tuple[int, dict[str, Any], float]],
    ) -> tuple[int, dict[str, Any], float]:
        self.sequence += 1
        key = self.prefix + f"-{self.sequence:05}"
        intent = self.directory / f"{key}.intent.json"
        result = self.directory / f"{key}.result.json"
        payload_sha256 = digest([url, payload])
        if intent.is_file():
            if _read(intent)["payload_sha256"] != payload_sha256:
                raise ValueError("Frozen request identity changed on resume")
            if not result.is_file():
                raise RuntimeError(f"Outcome unknown for frozen request {key}. This request cannot be sent again.")
            receipt = _read(result)
            if receipt["estimate_usd"] > _read(intent)["reservation_usd"]:
                raise RuntimeError("Reported request cost exceeded its reservation; remaining calls stopped")
            return receipt["status"], receipt["response"], receipt["latency_ms"]
        bridge = url.endswith("/eval/run_cluster")
        limit = self.budget["bridge_reservation" if bridge else "model_reservation"]
        if self.charges() + limit > self.budget["total_estimate_limit"]:
            raise ValueError("The request would exceed the frozen evaluation budget")
        _exclusive_json(intent, {"payload_sha256": payload_sha256, "reservation_usd": limit})
        self.total_estimate += limit
        status, response, elapsed = request()
        # Failed responses may include provider bodies and a charge without usage.
        estimate = self._estimate(bridge, payload or {}, response, limit) if status == 200 else limit
        _exclusive_json(result, {
            "status": status, "response": response if status == 200 else {},
            "latency_ms": elapsed, "estimate_usd": estimate,
        })
        self.total_estimate += estimate - limit
        if estimate > limit:
            raise RuntimeError("Reported request cost exceeded its reservation; remaining calls stopped")
        return status, response if status == 200 else {}, elapsed

    @staticmethod
    def _estimate(bridge: bool, payload: dict[str, Any], response: dict[str, Any], limit: float) -> float:
        if bridge:
            buckets = response.get("usage")
            if not isinstance(buckets, dict):
                return limit
            return sum(float(buckets.get(key, {}).get("estimated_usd", 0.0)) for key in (
                "construction", "retrieval", "maintenance",
            ))
        usage = response.get("usage")
        model = payload.get("model")
        if isinstance(usage, dict) and model in runner.MODEL_PRICING_USD_PER_1M:
            return runner.estimate_usd(model, int(usage["prompt_tokens"]), int(usage["completion_tokens"]))
        return limit


def _verify_release(path: Path, freeze: dict[str, Any], pin: str) -> None:
    if freeze.get("schema") != SCHEMA or freeze["targets"] != TARGETS or freeze["write_limit_usd_per_cluster"] != WRITE_LIMIT_USD:
        raise ValueError("The frozen V7 release schema or evaluation rules differ")
    if freeze["code"] != _code_manifest() or freeze["python_runtime"] != _python_identity():
        raise ValueError("Code artifacts or Python runtime changed since release freeze")
    if freeze["validation_manifest_sha256"] != _file_hash(runner.datasets_loader.VAL_MANIFEST_PATH):
        raise ValueError("The validation manifest changed since release freeze")
    if freeze["dataset_manifest_sha256"] != _file_hash(runner.EVAL_DIR / "datasets" / "manifest.json"):
        raise ValueError("The published dataset manifest changed since release freeze")
    val_manifest = _read(runner.datasets_loader.VAL_MANIFEST_PATH)
    if freeze["sources"] != _source_manifest(val_manifest):
        raise ValueError("The sealed source list differs from the published checksums")
    recorded_runs = sorted({
        name for entry in freeze["validation_advancement"].values() for name in (entry["run_id"], entry["raw_run_id"])
    })
    if _validate_advancement(recorded_runs, val_manifest, freeze) != freeze["validation_advancement"]:
        raise ValueError("The sealed validation evidence changed")
    if freeze["condition_settings"] != _condition_settings(freeze["reader_model"]) or freeze["conditions"] != _release_conditions():
        raise ValueError("The selected release arm overrides changed")
    expected_development = build_development_index({
        suite: runner.load_suite_clusters(suite, "val", None, freeze["seed"]) for suite in SUITES
    })
    if expected_development != freeze["development_exclusion"]:
        raise ValueError("The development exclusion index changed since freeze")
    design_path = _worktree_path(freeze["design_check_report"]["path"])
    if _file_hash(design_path) != freeze["design_check_report"]["sha256"] or _design_checks(design_path) != freeze["design_checks"]:
        raise ValueError("The release check evidence changed since freeze")
    worker = freeze["model_worker"]
    if _worker_health(worker["url"]) != worker["settings"]:
        raise ValueError("The local model worker differs from the frozen runtime")
    if _file_hash(path) != pin:
        raise ValueError("The freeze file changed during verification")


@contextmanager
def _release_bridges(freeze_path: Path, freeze: dict[str, Any], pin: str, directory: Path) -> Iterator[None]:
    """Reuse a matching release process or launch an isolated bridge on its frozen port."""
    owned: list[subprocess.Popen] = []
    try:
        for backend, bridge in freeze["bridges"].items():
            url = bridge["url"]
            port = urlsplit(_loopback(url)).port
            assert port is not None
            with socket.socket() as probe:
                probe.settimeout(1)
                occupied = probe.connect_ex(("127.0.0.1", port)) == 0
            if not occupied:
                with tempfile.NamedTemporaryFile(prefix=f"{backend}-bridge-", suffix=".log", dir=directory, delete=False) as log:
                    process = subprocess.Popen(
                        [
                            "pnpm", "exec", "tsx", str(runner.RUNNER_DIR / "live_eval_server.ts"),
                            "--port", str(port), "--provider", freeze["provider"], "--storage", backend,
                            "--release-plan", str(freeze_path.resolve()),
                        ],
                        cwd=runner.WORKTREE, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                        start_new_session=True,
                    )
                    owned.append(process)
                    deadline = time.monotonic() + 120
                    while time.monotonic() < deadline:
                        if process.poll() is not None:
                            raise RuntimeError(f"The {backend} release bridge failed to start. See {Path(log.name).name}.")
                        try:
                            _health(url, backend)
                            break
                        except (URLError, TimeoutError):
                            time.sleep(0.25)
                    else:
                        raise TimeoutError(f"The {backend} release bridge did not become ready")
            current, asserted_plan = _health(url, backend)
            if current != bridge["settings"] or asserted_plan != pin:
                raise ValueError(f"The {backend} port belongs to a process without the frozen runtime identity")
        yield
    finally:
        for process in owned:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    continue
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=5)


def _seal_inputs(freeze: dict[str, Any], destination: Path, pin: str) -> dict[str, Any]:
    if destination.is_file():
        sealed = _read(destination)
        if sealed["plan_sha256"] != pin or digest(sealed["selection"]) != sealed["selection_sha256"]:
            raise ValueError("Frozen selected input checkpoint changed")
        return sealed
    try:
        _exclusive_json(destination.with_name("selection-started.json"), {"plan_sha256": pin})
    except FileExistsError as error:
        raise RuntimeError("Final selection started without a sealed result; it cannot be selected again for this release") from error
    exclusions, historical_audit = historical_release_exclusions(runner.REPORTS_DIR, freeze["development_exclusion"])
    missing_assets = collections.defaultdict(list)
    for suite, assets in SOURCE_ASSETS.items():
        for relative in assets:
            path = runner.EVAL_DIR / relative
            if not path.is_file():
                missing_assets[suite].append(relative)
            elif _file_hash(path) != freeze["sources"][relative]:
                raise ValueError(f"Certified source digest changed: {relative}")
    selections = {}
    for suite in SUITES:
        if missing_assets[suite]:
            selections[suite] = {
                "status": "source_unavailable", "missing_assets": missing_assets[suite], "selected": [],
            }
            continue
        caps = freeze["selection_caps"][suite]
        candidates = runner.load_suite_clusters(suite, "held_out_test", None, freeze["seed"])
        selections[suite] = select_final_suite(
            suite, candidates, exclusions, freeze["seed"], caps["clusters"], caps["questions_per_cluster"],
        )
    selection = {"suites": selections, "historical_label_audit": historical_audit}
    sealed = {"plan_sha256": pin, "selection_sha256": digest(selection), "selection": selection}
    _exclusive_json(destination, sealed)
    return sealed


def _measure(
    rows: list[dict[str, Any]], phase_buckets: dict[str, Any], compare: list[str], retain_protocol: str | None = None,
    *, requires_projection: bool = False,
) -> dict[str, Any]:
    projection = runner.summarize_retain_projection(rows, retain_protocol)
    missing = requires_projection and runner.retain_projection_receipts_missing(retain_protocol, projection)
    scored = [
        row["primary_score"] for row in rows
        if row["primary_score_basis"] != "token_f1_without_verdict"
        and (runner.read_retain_projection(row.get("retain_projection"), retain_protocol)
             or {"status": "missing" if requires_projection and retain_protocol else "complete"})["status"] == "complete"
    ]
    writer_counts = {
        row["cluster_id"]: row["cluster_writer_model_calls"] for row in rows
        if type(row.get("cluster_writer_model_calls")) is int
    }
    return {
        "questions": len(rows), "strict_scored": len(scored),
        "retain_projection": projection,
        "strict_score": (
            statistics.mean(scored) if scored and len(scored) == len(rows) and not projection["partial_clusters"] and not missing else None
        ),
        "task_coverage": stratify_records(rows, "task_type"),
        "score_bases": dict(collections.Counter(row["primary_score_basis"] for row in rows)),
        "question_latencies": [
            {"scope_phase": row.get("retrieval_scope_phase"), "retrieval_ms": row.get("retrieval_latency_ms"),
             "generation_ms": row.get("generation_latency_ms"), "pack_tokens": row.get("context_pack_tokens")}
            for row in rows
        ],
        "lineage": summarize_presented_source_lineage(rows), "claim_faithfulness": None,
        "ranked_reciprocal_rank": mrr([(row["gold_evidence_ids"], row["retrieved_evidence_ids"]) for row in rows]),
        "native_metrics": _native_metrics(rows), "cost_and_latency": runner.summarize_buckets(phase_buckets),
        "bridge_reported_degradations": dict(collections.Counter(
            channel for row in rows for channel in (row.get("degraded_channels") or ())
        )),
        "writer_calls": {
            "known_clusters": len(writer_counts),
            "total": sum(writer_counts.values()) if writer_counts else None,
        },
        "reader_models_returned": sorted({row["reader_model_returned"] for row in rows}),
        "judge_models_returned": sorted({row["strict_judge_model_returned"] for row in rows if row["strict_judge_model_returned"]}),
        "comparison_protocols": {
            name: summarize_comparison_protocol(rows, name, _JUDGES[name].categories, _JUDGES[name].excluded_categories)
            for name in compare
        },
    }


def _native_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    native: dict[str, list[float]] = collections.defaultdict(list)
    for row in rows:
        if grade := row.get("memoryagentbench_native_grade"):
            native[grade["metric"]].append(grade["score"])
    return {name: {"n": len(scores), "score": statistics.mean(scores)} for name, scores in native.items()}


def _pair_rows(
    suite: str, candidate: list[dict[str, Any]], control: list[dict[str, Any]],
    *, retain_protocol: str | None = None, control_uses_retain: bool = False,
) -> dict[str, Any]:
    """Estimate paired deltas for the same sealed question and history groups."""
    def key(row: dict[str, Any]) -> tuple[str, str]:
        return row["cluster_id"], row["question_id"]

    actual = {key(row): row for row in candidate}
    baseline = {key(row): row for row in control}
    if actual.keys() != baseline.keys() or len(actual) != len(candidate) or len(baseline) != len(control):
        raise ValueError("Paired release arms differ from the sealed selection")
    candidate_projection = runner.summarize_retain_projection(candidate, retain_protocol)
    control_projection = runner.summarize_retain_projection(control, retain_protocol)
    if candidate_projection["partial_clusters"] or control_projection["partial_clusters"]:
        return {
            "status": "partial_retain_projection",
            "reason": candidate_projection.get("reason") or control_projection.get("reason"),
            "question_count": len(actual),
            "candidate": candidate_projection,
            "control": control_projection,
        }
    if runner.retain_projection_receipts_missing(retain_protocol, candidate_projection) or (
        control_uses_retain and runner.retain_projection_receipts_missing(retain_protocol, control_projection)
    ):
        return {
            "status": "missing_retain_projection",
            "question_count": len(actual),
            "candidate": candidate_projection,
            "control": control_projection,
        }
    groups: dict[str, list[tuple[float, float]]] = collections.defaultdict(list)
    for identity in sorted(actual):
        left, right = actual[identity], baseline[identity]
        if left["primary_score_basis"] != right["primary_score_basis"] or left["primary_score_basis"] == "token_f1_without_verdict":
            return {"status": "strict_scoring_incomplete"}
        groups[_history_group(suite, left)].append((left["primary_score"], right["primary_score"]))
    point_delta = statistics.mean(left - right for values in groups.values() for left, right in values)
    interval = None
    if len(groups) >= 8:
        left = {group: [pair[0] for pair in values] for group, values in groups.items()}
        right = {group: [pair[1] for pair in values] for group, values in groups.items()}
        interval = paired_cluster_bootstrap(left, right)["ci_95"]
    return {
        "question_count": len(actual),
        "resolved_history_groups": len(groups),
        "delta_pp": 100 * point_delta,
        "paired_history_bootstrap_ci95_pp": [100 * bound for bound in interval] if interval is not None else None,
    }


def _run_arms(freeze: dict[str, Any], sealed: dict[str, Any], destination: Path, pin: str) -> dict[str, Any]:
    env = runner.load_dotenv_secrets()
    api_key = env.get("OPENAI_API_KEY")
    if not api_key:
        raise ValueError("OPENAI_API_KEY is required for the frozen reader and judge")
    journal_dir = destination / "requests"
    journal_dir.mkdir(mode=0o700, exist_ok=True)
    journal = RequestJournal(journal_dir, freeze["budget_usd"])
    for intent in journal_dir.glob("*.intent.json"):
        result = intent.with_name(intent.name.removesuffix(".intent.json") + ".result.json")
        if not result.is_file():
            raise RuntimeError(f"Outcome unknown for frozen request {intent.stem}; the release cannot resume safely.")
    comparison_keys = {
        name: env.get(f"{_JUDGES[name].provider.upper()}_API_KEY")
        for names in freeze["comparison_protocols"].values() for name in names
    }
    if not all(comparison_keys.values()):
        raise ValueError("Credentials are required for all frozen comparison protocols")
    results = {}
    for suite, selection in sealed["selection"]["suites"].items():
        clusters = [restore_cluster(row) for row in selection["selected"]]
        suite_result = {key: value for key, value in selection.items() if key != "selected"}
        results[suite] = suite_result
        if not clusters or selection.get("missing_target_coverage"):
            suite_result.setdefault("status", "requested_track_unavailable")
            continue
        suite_result.update(status="executed", arms={})
        rows_by_arm: dict[tuple[str, str], list[dict[str, Any]]] = {}
        comparison_names = freeze["comparison_protocols"].get(suite, [])
        suite_judge_keys = {name: comparison_keys[name] for name in comparison_names}
        for backend in BACKENDS:
            suite_result["arms"][backend] = {}
            for condition_id in freeze["conditions"][backend]:
                buckets = runner.make_empty_cost_buckets()
                construction_by_history: dict[str, float] = collections.defaultdict(float)
                predictions = []
                for cluster in clusters:
                    job_id = digest([suite, backend, condition_id, cluster.cluster_id])
                    output = destination / f"cluster-{job_id}.json"
                    if output.is_file():
                        checkpoint = _read(output)
                        rows, steps = checkpoint["predictions"], checkpoint["buckets"]
                    else:
                        journal.start_cluster(job_id)
                        token = runner.FROZEN_TRANSPORT.set(journal.dispatch)
                        try:
                            rows, steps = runner.run_condition_on_cluster(
                                run_id=f"frozen-v7-{pin[:12]}", condition=ALL_CONDITIONS[condition_id],
                                cluster=cluster, pipeline_url=None, bridge_url=freeze["bridges"][backend]["url"],
                                provider=freeze["provider"], api_key=api_key, deepseek_base_url="",
                                reader_model=freeze["reader_model"], judge_model=freeze["judge_model"],
                                use_judge=True, reader_prompt_version="v5", comparison_judge_keys=suite_judge_keys,
                                pipeline_headers={"x-orsus-eval-release": pin},
                                execution_nonce=job_id[:16],
                                retain_projection_protocol=freeze.get("retain_projection_protocol"),
                            )
                        finally:
                            runner.FROZEN_TRANSPORT.reset(token)
                        _exclusive_json(output, {"predictions": rows, "buckets": steps})
                    predictions.extend(rows)
                    if rows:
                        construction_by_history[rows[0]["source_context_sha256"]] += steps["construction"]["estimated_usd"]
                    for phase, values in steps.items():
                        runner.record_bucket(buckets, phase, **{
                            key: values[key] for key in (
                                "prompt_tokens", "completion_tokens", "thoughts_tokens", "estimated_usd", "model_calls", "cache_hits",
                            )
                        })
                        buckets[phase]["latency_ms_list"].extend(values["latency_ms_list"])
                if any(
                    row["reader_model_returned"] != freeze["reader_model"]
                    or row["strict_judge_model_returned"] != freeze["judge_model"]
                    or row.get("context_pack_token_measurement") != freeze["bridges"][backend]["settings"]["reader_tokenizer"]
                    or type(row.get("context_pack_tokens")) is not int
                    or not 0 <= row["context_pack_tokens"] <= freeze["condition_settings"][condition_id]["pipeline_overrides"]["context_pack_budget_tokens"]
                    for row in predictions
                ):
                    raise ValueError("A frozen arm returned a different reader, judge, tokenizer or context budget")
                summary = _measure(
                    predictions, buckets, comparison_names, freeze.get("retain_projection_protocol"),
                    requires_projection=condition_id == _CORE_NAME,
                )
                if (
                    condition_id == _CORE_NAME
                    and not summary["retain_projection"]["partial_clusters"]
                    and runner.retain_projection_receipts_missing(
                        freeze["bridges"][backend]["settings"].get("retain_projection_protocol"),
                        summary["retain_projection"],
                    )
                ):
                    summary["strict_score"] = None
                    summary["retain_projection"].setdefault("reason", "missing_retain_projection")
                if condition_id == "V7_raw_rag" and summary["writer_calls"] != {"known_clusters": len(clusters), "total": 0}:
                    raise ValueError("The raw retrieval control did not certify zero writer calls")
                summary["reader_text_budget"] = {
                    "limit": freeze["condition_settings"][condition_id]["pipeline_overrides"]["context_pack_budget_tokens"],
                    "measurement": freeze["bridges"][backend]["settings"]["reader_tokenizer"],
                    "verified_encoded_text": True,
                }
                summary["history_write_cost"] = summarize_history_write_cost(construction_by_history, WRITE_LIMIT_USD)
                summary["target_met"] = (
                    summary["strict_score"] is not None and summary["strict_score"] >= TARGETS[suite]
                    and summary["history_write_cost"]["mean_usd"] <= WRITE_LIMIT_USD
                )
                suite_result["arms"][backend][condition_id] = summary
                rows_by_arm[(backend, condition_id)] = predictions
        anchor = rows_by_arm[("pg", _CORE_NAME)]
        reference_budget = suite_result["arms"]["pg"][_CORE_NAME]["reader_text_budget"]
        suite_result["paired"] = {
            f"pg_full_vs_{backend}:{condition_id}": {
                **_pair_rows(
                    suite, anchor, rows,
                    retain_protocol=freeze.get("retain_projection_protocol"),
                    control_uses_retain=condition_id == _CORE_NAME,
                ),
                "reader_text_budget_matched": (
                    reference_budget == suite_result["arms"][backend][condition_id]["reader_text_budget"]
                ),
            }
            for (backend, condition_id), rows in rows_by_arm.items()
            if (backend, condition_id) != ("pg", _CORE_NAME)
        }
    return {"suites": results, "estimated_charges_and_reservations_usd": journal.charges()}


def run_release(path: Path) -> Path:
    """Execute one sealed invocation and resume only from its existing request receipts."""
    pin = _file_hash(path)
    freeze = _read(path)
    _verify_release(path, freeze, pin)
    directory = runner.REPORTS_DIR.parent / f"frozen-v7-{pin}"
    directory.mkdir(mode=0o700, exist_ok=True)
    with (directory / "invocation.lock").open("ab") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        summary = directory / "summary.json"
        if summary.is_file():
            return summary
        with _release_bridges(path, freeze, pin, directory):
            sealed = _seal_inputs(freeze, directory / "sealed-inputs.json", pin)
            report = _run_arms(freeze, sealed, directory, pin)
        _exclusive_json(summary, {
            **report, "schema": SCHEMA, "plan_sha256": pin, "selection_sha256": sealed["selection_sha256"],
            "anti_contamination_scope": "Disjoint from certified development fingerprints and recognized prior run labels.",
            "historical_label_audit": sealed["selection"]["historical_label_audit"],
            "cold_warm_latency": None, "external_rank": None,
        })
        return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    freeze = commands.add_parser("freeze")
    freeze.add_argument("--draft", type=Path, required=True)
    freeze.add_argument("--out", type=Path, required=True)
    run = commands.add_parser("run")
    run.add_argument("--freeze", type=Path, required=True)
    start = commands.add_parser("start", help="Freeze and begin the single release invocation when all prerequisites pass")
    start.add_argument("--draft", type=Path, required=True)
    start.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action in ("freeze", "start"):
            freeze_plan(args.draft, args.out)
            print(run_release(args.out) if args.action == "start" else args.out)
        else:
            print(run_release(args.freeze))
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        parser.error(str(error))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
