"""Development exclusion and deterministic first-pass release sampling."""

from __future__ import annotations

import collections
import hashlib
import json
import re
import unicodedata
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

from datasets_loader import CausalObservation, EvalCluster, EvalQuestion

SUITES = (
    "zh_heldout", "locomo", "longmemeval_s", "longmemeval_v2_small",
    "mab_Accurate_Retrieval", "mab_Conflict_Resolution",
)
VALIDATION_KEYS = dict(zip(SUITES, (
    "zh_realworld_heldout", "locomo", "longmemeval_s_cleaned", "longmemeval_v2_small",
    "memoryagentbench_Accurate_Retrieval", "memoryagentbench_Conflict_Resolution",
), strict=True))
SOURCE_ASSETS = {
    "zh_heldout": ("suites/zh_realworld_heldout.json",),
    "locomo": ("datasets/cache/locomo/locomo10.json",),
    "longmemeval_s": ("datasets/cache/longmemeval/longmemeval_s_cleaned.json",),
    "longmemeval_v2_small": (
        "datasets/cache/longmemeval_v2/questions.jsonl",
        "datasets/cache/longmemeval_v2/haystacks/lme_v2_small.json",
        "datasets/cache/longmemeval_v2/trajectories.jsonl",
    ),
    "mab_Accurate_Retrieval": ("datasets/cache/memoryagentbench/data/Accurate_Retrieval-00000-of-00001.parquet",),
    "mab_Conflict_Resolution": ("datasets/cache/memoryagentbench/data/Conflict_Resolution-00000-of-00001.parquet",),
}
TRACKS = {
    "zh_heldout": "independent_zh_executable_and_strict",
    "locomo": "certified_untuned_histories_all_five_categories",
    "longmemeval_s": "certified_untuned_histories_in_s_cleaned",
    "longmemeval_v2_small": "text_only_20_trajectories_8000_characters_no_screenshot_questions",
    "mab_Accurate_Retrieval": "ruler_single_hop_197k",
    "mab_Conflict_Resolution": "factconsolidation_multi_hop_6k_and_32k",
}


def canonical(value: Any) -> bytes:
    """Encode a deterministic JSON hash input."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def digest(value: Any) -> str:
    """Hash a typed identity or sealed item."""
    return hashlib.sha256(canonical(value)).hexdigest()


def _text(value: str) -> str:
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))


def _family(suite: str) -> str:
    if suite.startswith("longmemeval") and "_v2" not in suite:
        return "longmemeval"
    return "memoryagentbench" if suite.startswith("mab_") else suite


def _question_keys(suite: str, question: EvalQuestion) -> set[str]:
    return {
        digest(["question_id", _family(suite), question.question_id]),
        digest(["question_text", _text(question.question)]),
    }


def _source_keys(suite: str, cluster: EvalCluster) -> set[str]:
    family = _family(suite)
    normalized = [_text(obs.content) for obs in cluster.observations]
    keys = {
        digest(["cluster", family, cluster.cluster_id]),
        digest(["history_text", normalized]),
    }
    archived_context = hashlib.sha256()
    for observation in sorted(cluster.observations, key=lambda row: row.recorded_at):
        archived_context.update(json.dumps(observation.content, ensure_ascii=False).encode("utf-8"))
        archived_context.update(b"\n")
    keys.add(digest(["archived_context", archived_context.hexdigest()]))
    for observation, turn in zip(cluster.observations, normalized, strict=True):
        keys.add(digest(["source", family, observation.original_source_id or observation.obs_id]))
        if turn:
            keys.add(digest(["source_text", family, turn]))
        for field in ("session_id", "trajectory_id"):
            identity = observation.metadata.get(field)
            if isinstance(identity, str) and identity.strip():
                keys.add(digest([field, family, identity]))
    return keys


def build_development_index(validation: dict[str, list[EvalCluster]]) -> dict[str, list[str]]:
    """Hash fully certified validation rows across suite aliases without opening final inputs."""
    questions: set[str] = set()
    sources: set[str] = set()
    for suite, clusters in validation.items():
        for cluster in clusters:
            if cluster.split not in {"val", "val_calibration"}:
                raise ValueError("Development exclusions accept certified validation clusters only")
            sources |= _source_keys(suite, cluster)
            for question in cluster.questions:
                if question.split not in {"val", "val_calibration"}:
                    raise ValueError("Development exclusions accept certified validation questions only")
                questions |= _question_keys(suite, question)
    return {"questions": sorted(questions), "sources": sorted(sources)}


def historical_release_exclusions(
    runs: Path, development: dict[str, list[str]],
) -> tuple[dict[str, list[str]], dict[str, Any]]:
    """Index available prior release labels during the authorized final invocation only."""
    aliases = {name: suite for suite, name in VALIDATION_KEYS.items()}
    aliases.update({suite: suite for suite in SUITES})
    aliases["longmemeval_oracle"] = "longmemeval_oracle"
    questions = set(development["questions"])
    sources = set(development["sources"])
    archived_artifacts = {}
    archived_rows = 0
    unrecognized_rows = 0
    incomplete_manifests = 0
    for folder in sorted(runs.iterdir()):
        if not folder.is_dir() or folder.is_symlink():
            continue
        manifest_path, predictions_path = folder / "manifest.json", folder / "predictions.jsonl"
        if any(path.is_symlink() or not path.is_file() for path in (manifest_path, predictions_path)):
            incomplete_manifests += 1
            continue
        manifest = json.loads(manifest_path.read_bytes())
        if manifest.get("split") not in {"pilot", "val_calibration", "val", "held_out_test"}:
            continue
        audit_digest = hashlib.sha256()
        with predictions_path.open("rb") as stream:
            for line in stream:
                audit_digest.update(line)
                if not line.strip():
                    continue
                row = json.loads(line)
                suite = aliases.get(row.get("dataset_name")) or aliases.get(manifest.get("suite"))
                question_id, text, cluster = (row.get(key) for key in ("question_id", "question", "cluster_id"))
                if suite is None or not all(isinstance(value, str) and value for value in (question_id, text, cluster)):
                    unrecognized_rows += 1
                    continue
                family = _family(suite)
                questions.update({digest(["question_id", family, question_id]), digest(["question_text", _text(text)])})
                sources.add(digest(["cluster", family, cluster]))
                if isinstance(row.get("source_context_sha256"), str):
                    sources.add(digest(["archived_context", row["source_context_sha256"]]))
                archived_rows += 1
        archived_artifacts[folder.name] = audit_digest.hexdigest()
    return (
        {"questions": sorted(questions), "sources": sorted(sources)},
        {
            "prediction_artifacts": archived_artifacts,
            "recognized_prediction_rows": archived_rows,
            "unrecognized_prediction_rows": unrecognized_rows,
            "incomplete_run_folders": incomplete_manifests,
        },
    )


def _target_question(suite: str, question: EvalQuestion) -> bool:
    source = str(question.metadata.get("source", "")).lower()
    if suite == "mab_Accurate_Retrieval":
        return source == "ruler_qa1_197k"
    if suite == "mab_Conflict_Resolution":
        return source in {"factconsolidation_mh_6k", "factconsolidation_mh_32k"}
    return True


def _target_coverage(suite: str, selected: list[EvalCluster]) -> list[str]:
    if not selected:
        return ["no_eligible_disjoint_questions"]
    if suite == "mab_Conflict_Resolution":
        labels = {str(q.metadata["source"]).lower() for cl in selected for q in cl.questions}
        return sorted({"factconsolidation_mh_6k", "factconsolidation_mh_32k"} - labels)
    if suite == "locomo":
        categories = {q.task_type.partition(":")[0] for cl in selected for q in cl.questions}
        return sorted(set("12345") - categories)
    return []


def select_final_suite(
    suite: str,
    candidates: list[EvalCluster],
    development: dict[str, list[str]],
    seed: int,
    max_clusters: int | None,
    max_questions_per_cluster: int | None,
) -> dict[str, Any]:
    """Discard development-linked histories and seal the deterministic requested track."""
    blocked_questions = set(development["questions"])
    blocked_sources = set(development["sources"])
    excluded: collections.Counter[str] = collections.Counter()
    eligible = []
    seen_questions: set[str] = set()
    seen_cluster_ids: set[str] = set()
    seen_question_ids: set[str] = set()
    for cluster in sorted(candidates, key=lambda cl: digest([seed, suite, cl.cluster_id])):
        if cluster.split != "held_out_test" or any(q.split != "held_out_test" for q in cluster.questions):
            raise ValueError("Final selection needs rows labeled by the certified evaluation loader")
        cluster_question_ids = {question.question_id for question in cluster.questions}
        if (
            cluster.cluster_id in seen_cluster_ids
            or len(cluster_question_ids) != len(cluster.questions)
            or bool(cluster_question_ids & seen_question_ids)
            or len({observation.obs_id for observation in cluster.observations}) != len(cluster.observations)
        ):
            raise ValueError(f"Duplicate cluster, question or observation identity in {suite}")
        seen_cluster_ids.add(cluster.cluster_id)
        seen_question_ids.update(cluster_question_ids)
        if _source_keys(suite, cluster) & blocked_sources:
            excluded["development_source"] += len(cluster.questions)
            continue
        questions = []
        for question in sorted(cluster.questions, key=lambda q: digest([seed, suite, q.question_id])):
            if not _target_question(suite, question):
                excluded["outside_requested_track"] += 1
                continue
            keys = _question_keys(suite, question)
            if keys & blocked_questions:
                excluded["development_question"] += 1
                continue
            if keys & seen_questions:
                excluded["duplicate_final_question"] += 1
                continue
            seen_questions |= keys
            questions.append(question)
        if questions:
            eligible.append(replace(cluster, questions=questions))
    selected = [
        replace(cluster, questions=cluster.questions[:max_questions_per_cluster]) for cluster in eligible[:max_clusters]
    ]
    return {
        "track": TRACKS[suite],
        "eligible_clusters": len(eligible),
        "eligible_questions": sum(len(cl.questions) for cl in eligible),
        "excluded_questions": dict(excluded),
        "missing_target_coverage": _target_coverage(suite, selected),
        "selected": [asdict(cluster) for cluster in selected],
    }


def restore_cluster(row: dict[str, Any]) -> EvalCluster:
    """Rehydrate sealed cluster input without rescanning the source datasets."""
    return EvalCluster(**{
        **row,
        "observations": [CausalObservation(**observation) for observation in row["observations"]],
        "questions": [EvalQuestion(**question) for question in row["questions"]],
    })
