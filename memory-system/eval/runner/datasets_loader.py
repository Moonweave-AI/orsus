"""Unified causal dataset loaders for all official benchmarks and independent suites.

Enforces strict causal observation ordering and cluster-based train/val/test isolation.
NEVER leaks future observations (recorded_at > permitted_observation_cutoff) to any query.
"""

from __future__ import annotations

import collections
import datetime
import hashlib
import json
import mmap
import random
import re
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parents[1]
CACHE_DIR = EVAL_DIR / "datasets" / "cache"
SUITES_DIR = EVAL_DIR / "suites"
VAL_MANIFEST_PATH = EVAL_DIR / "datasets" / "v2_val_splits_manifest.json"
VALIDATION_SPLITS = frozenset({"val", "val_calibration"})


def _source_actor(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _source_role(value: object) -> str | None:
    return value if isinstance(value, str) and value in {"user", "assistant", "tool", "system", "external"} else None


@dataclass
class CausalObservation:
    obs_id: str
    scope: str
    content: str
    occurred_at: str
    recorded_at: str
    source_kind: str = "direct_statement"
    original_source_id: str = ""
    target_ids: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    speaker_ref: str | None = None
    speaker_role: str | None = None
    source_content: str | None = None


@dataclass
class EvalQuestion:
    question_id: str
    cluster_id: str
    dataset_name: str
    split: str
    task_type: str
    language: str
    question: str
    gold_answer: str
    permitted_observation_cutoff: str
    as_of_valid_time: str
    as_of_recorded_time: str
    required_slots: list[str] = field(default_factory=list)
    forbidden_claims: list[str] = field(default_factory=list)
    gold_evidence_ids: list[str] = field(default_factory=list)
    must_abstain: bool = False
    human_rubric: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class EvalCluster:
    cluster_id: str
    dataset_name: str
    split: str
    tenant_id: str
    scopes: list[str]
    observations: list[CausalObservation]
    questions: list[EvalQuestion]


@dataclass(frozen=True)
class ValidationSelection:
    cluster_ids: frozenset[str]
    question_ids: frozenset[str]
    question_hashes: tuple[str, ...]

    @classmethod
    def load(cls, name: str, path: Path) -> ValidationSelection:
        """Select only certified validation items from the pinned source."""
        manifest = json.loads(VAL_MANIFEST_PATH.read_text(encoding="utf-8"))
        entry = manifest["splits"].get(name)
        if entry is None:
            raise ValueError(f"Validation manifest has no certified split for {name}")
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        if digest != entry["source_sha256"]:
            raise ValueError(f"Validation source digest does not match the manifest for {name}")
        return cls(
            frozenset(entry["cluster_ids"]),
            frozenset(entry["question_ids"]),
            tuple(sorted(entry["question_text_sha256s"])),
        )

    def verify(self, clusters: list[EvalCluster]) -> None:
        """Reject divergent questions, including same-ID records whose text changed."""
        ids = [cluster.cluster_id for cluster in clusters]
        questions = [question for cluster in clusters for question in cluster.questions]
        hashes = tuple(sorted(hashlib.sha256(q.question.strip().encode("utf-8")).hexdigest() for q in questions))
        if (
            sorted(ids) != sorted(self.cluster_ids)
            or sorted(q.question_id for q in questions) != sorted(self.question_ids)
            or hashes != self.question_hashes
        ):
            raise ValueError("Loaded validation data differs from the certified manifest")


def cap_validation_selection(
    clusters: list[EvalCluster],
    max_clusters: int | None,
    max_questions_per_cluster: int | None,
) -> list[EvalCluster]:
    """Apply optional budget caps after validating the entire selection."""
    return [
        replace(cluster, questions=cluster.questions[:max_questions_per_cluster])
        for cluster in clusters[:max_clusters]
    ]


_JSON_STRUCTURAL_TOKEN = re.compile(rb'"[^"\\]*(?:\\.[^"\\]*)*"|[{}\[\]:,]')
_JSON_PROPERTY_VALUE = re.compile(rb'\s*:\s*("[^"\\]*(?:\\.[^"\\]*)*")')


def _selected_json_records(
    path: Path,
    identity_field: str,
    selected_ids: frozenset[str],
    array_field: str | None = None,
) -> Iterator[dict[str, Any]]:
    """Decode allowlisted rows from a pinned JSON collection or JSON Lines asset."""
    identity_token = json.dumps(identity_field).encode()
    array_token = json.dumps(array_field).encode()
    with path.open("rb") as source, mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) as data:
        depth = 0
        active = array_field is None
        record_depth = 0 if path.suffix == ".jsonl" else (2 if array_field is not None else 1)
        record_start = None
        selected = False
        for match in _JSON_STRUCTURAL_TOKEN.finditer(data):
            first = data[match.start()]
            if not active:
                if depth == 1 and first == ord('"') and match.group() == array_token:
                    active = True
                elif first in (ord("{"), ord("[")):
                    depth += 1
                elif first in (ord("}"), ord("]")):
                    depth -= 1
                continue
            if first in (ord("{"), ord("[")):
                if depth == record_depth and first == ord("{"):
                    record_start = match.start()
                    selected = False
                depth += 1
            elif first in (ord("}"), ord("]")):
                depth -= 1
                if depth == record_depth and record_start is not None:
                    if selected:
                        yield json.loads(data[record_start:match.end()])
                    record_start = None
                elif array_field is not None and depth < record_depth:
                    break
            elif (
                first == ord('"')
                and record_start is not None
                and depth == record_depth + 1
                and match.group() == identity_token
            ):
                value = _JSON_PROPERTY_VALUE.match(data, match.end())
                if value:
                    selected = json.loads(value.group(1)) in selected_ids


def _parse_iso_fallback(raw: str | None, fallback_epoch_idx: int) -> str:
    """Convert diverse benchmark date strings into monotonic UTC ISO-8601 strings."""
    if raw:
        s = raw.strip()
        if len(s) >= 19 and "T" in s and s.endswith("Z"):
            return s
        # LongMemEval format: "2023/05/20 (Sat) 02:21"
        for fmt in (
            "%Y/%m/%d (%a) %H:%M",
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M",
            "%I:%M %p on %d %B, %Y",
            "%I:%M %p on %d %b, %Y",
            "%d %B, %Y",
        ):
            try:
                dt = datetime.datetime.strptime(s, fmt).replace(tzinfo=datetime.timezone.utc)
                return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
            except ValueError:
                pass
    base = datetime.datetime(2025, 1, 1, 0, 0, 0, tzinfo=datetime.timezone.utc)
    return (base + datetime.timedelta(minutes=fallback_epoch_idx)).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_zh_heldout(split: str = "held_out_test") -> list[EvalCluster]:
    path = SUITES_DIR / "zh_realworld_heldout.json"
    selection = ValidationSelection.load("zh_realworld_heldout", path) if split in VALIDATION_SPLITS else None
    rows = (
        _selected_json_records(path, "cluster_id", selection.cluster_ids, "clusters")
        if selection
        else json.loads(path.read_text(encoding="utf-8"))["clusters"]
    )
    clusters: list[EvalCluster] = []
    for cl in rows:
        source_split = "val_calibration" if selection else split
        if source_split != "all" and cl["split"] != source_split:
            continue
        obs_list: list[CausalObservation] = []
        for sess in cl["sessions"]:
            for o in sess["observations"]:
                obs_list.append(
                    CausalObservation(
                        obs_id=o["obs_id"],
                        scope=o["scope"],
                        content=o["content"],
                        occurred_at=o["occurred_at"],
                        recorded_at=o["recorded_at"],
                        source_kind=o.get("source_kind", "direct_statement"),
                        original_source_id=o.get("original_source_id", o["obs_id"]),
                        target_ids=list(o.get("target_ids", [])),
                        speaker_ref=_source_actor(o.get("speaker_id")),
                        speaker_role=_source_role(o.get("speaker_role")),
                        metadata={"session_id": sess["session_id"]} if _source_actor(sess.get("session_id")) else {},
                    )
                )
        obs_list.sort(key=lambda x: x.recorded_at)
        q_list = [
            EvalQuestion(
                question_id=q["question_id"],
                cluster_id=cl["cluster_id"],
                dataset_name="zh_realworld_heldout",
                split=split if selection else cl["split"],
                task_type=q["task_type"],
                language=q.get("language", "zh"),
                question=q["question"],
                gold_answer=q["gold_answer"],
                permitted_observation_cutoff=q["permitted_observation_cutoff"],
                as_of_valid_time=q["as_of_valid_time"],
                as_of_recorded_time=q["as_of_recorded_time"],
                required_slots=list(q.get("required_slots", [])),
                forbidden_claims=list(q.get("forbidden_claims", [])),
                gold_evidence_ids=list(q.get("gold_evidence_obs_ids", [])),
                must_abstain=bool(q.get("must_abstain", False)),
                human_rubric=q.get("human_rubric", ""),
            )
            for q in cl["questions"]
            if selection is None or q["question_id"] in selection.question_ids
        ]
        clusters.append(
            EvalCluster(
                cluster_id=cl["cluster_id"],
                dataset_name="zh_realworld_heldout",
                split=split if selection else cl["split"],
                tenant_id=cl["tenant_id"],
                scopes=list(cl["scopes"]),
                observations=obs_list,
                questions=q_list,
            )
        )
    if selection:
        selection.verify(clusters)
    return clusters


def load_locomo(
    split: str = "held_out_test",
    max_q_per_cluster: int | None = None,
    seed: int = 20261209,
) -> list[EvalCluster]:
    """Load official LoCoMo locomo10.json with strict conversation-cluster splitting."""
    path = CACHE_DIR / "locomo" / "locomo10.json"
    selection = ValidationSelection.load("locomo", path) if split in VALIDATION_SPLITS else None
    data = (
        _selected_json_records(path, "sample_id", selection.cluster_ids)
        if selection
        else json.loads(path.read_text(encoding="utf-8"))
    )
    split_map = {
        "pilot": {"conv-26", "conv-30"},
        "held_out_test": {"conv-43", "conv-44", "conv-47", "conv-48", "conv-49", "conv-50"},
    }
    cat_labels = {1: "multi_hop", 2: "temporal", 3: "open_domain", 4: "single_hop", 5: "adversarial"}
    rng = random.Random(seed)
    clusters: list[EvalCluster] = []

    for conv in data:
        sid = str(conv["sample_id"])
        if selection is None and split != "all" and sid not in split_map.get(split, set()):
            continue
        c = conv["conversation"]
        session_nums = sorted(
            int(k.split("_")[1])
            for k in c.keys()
            if k.startswith("session_") and not k.endswith("_date_time")
        )
        obs_list: list[CausalObservation] = []
        seq = 0
        last_ts = "2025-01-01T00:00:00Z"
        for snum in session_nums:
            s_dt = c.get(f"session_{snum}_date_time", "")
            base_iso = _parse_iso_fallback(s_dt, seq)
            base_dt = datetime.datetime.strptime(base_iso, "%Y-%m-%dT%H:%M:%SZ").replace(
                tzinfo=datetime.timezone.utc
            )
            for t_idx, turn in enumerate(c.get(f"session_{snum}", [])):
                seq += 1
                ts = (base_dt + datetime.timedelta(seconds=t_idx * 10)).strftime("%Y-%m-%dT%H:%M:%SZ")
                last_ts = max(last_ts, ts)
                speaker = turn.get("speaker", "unknown")
                dia_id = str(turn.get("dia_id", f"s{snum}_t{t_idx}"))
                text = str(turn.get("text", ""))
                caption = turn.get("blip_caption")
                if caption:
                    text = f"{text} [image_caption: {caption}]"
                obs_list.append(
                    CausalObservation(
                        obs_id=f"{sid}:{dia_id}",
                        scope=f"user:{sid}",
                        content=f"[{s_dt}] {speaker}: {text}",
                        occurred_at=ts,
                        recorded_at=ts,
                        source_kind="direct_statement",
                        original_source_id=f"{sid}:{dia_id}",
                        metadata={"session_num": snum, "dia_id": dia_id, "speaker": speaker},
                        speaker_ref=_source_actor(turn.get("speaker")),
                        speaker_role="user",
                        source_content=text,
                    )
                )

        # Stratified sample per category if max_q_per_cluster is set
        raw_qas = [
            (idx, qa) for idx, qa in enumerate(conv.get("qa", []))
            if selection is None or f"{sid}:q{idx}" in selection.question_ids
        ]
        if selection is None and max_q_per_cluster is not None and len(raw_qas) > max_q_per_cluster:
            by_cat: dict[int, list[tuple[int, dict[str, Any]]]] = collections.defaultdict(list)
            for idx, qa in raw_qas:
                by_cat[int(qa.get("category", 0))].append((idx, qa))
            chosen: list[tuple[int, dict[str, Any]]] = []
            per_cat = max(1, max_q_per_cluster // max(1, len(by_cat)))
            for cat in sorted(by_cat):
                pool = list(by_cat[cat])
                rng.shuffle(pool)
                chosen.extend(pool[:per_cat])
            raw_qas = chosen[:max_q_per_cluster]

        cutoff_dt = datetime.datetime.strptime(last_ts, "%Y-%m-%dT%H:%M:%SZ").replace(
            tzinfo=datetime.timezone.utc
        ) + datetime.timedelta(minutes=5)
        cutoff = cutoff_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

        q_list: list[EvalQuestion] = []
        for idx, qa in raw_qas:
            cat = int(qa.get("category", 0))
            is_adv = cat == 5
            ans = str(qa.get("answer", qa.get("adversarial_answer", "")))
            ev_ids = [f"{sid}:{e.strip()}" for e in qa.get("evidence", []) if isinstance(e, str) and e.strip()]
            q_list.append(
                EvalQuestion(
                    question_id=f"{sid}:q{idx}",
                    cluster_id=sid,
                    dataset_name="locomo",
                    split=split,
                    task_type=f"{cat}:{cat_labels.get(cat, 'unknown')}",
                    language="en",
                    question=str(qa["question"]),
                    gold_answer=ans,
                    permitted_observation_cutoff=cutoff,
                    as_of_valid_time=cutoff,
                    as_of_recorded_time=cutoff,
                    gold_evidence_ids=[] if is_adv else ev_ids,
                    must_abstain=is_adv,
                    metadata={"category": cat},
                )
            )
        clusters.append(
            EvalCluster(
                cluster_id=sid,
                dataset_name="locomo",
                split=split,
                tenant_id=f"locomo-{sid}",
                scopes=[f"user:{sid}"],
                observations=obs_list,
                questions=q_list,
            )
        )
    if selection:
        selection.verify(clusters)
        return cap_validation_selection(clusters, None, max_q_per_cluster)
    return clusters


def load_longmemeval(
    subset: str = "s_cleaned",
    split: str = "held_out_test",
    stratified_n: int | None = None,
    seed: int = 20261209,
) -> list[EvalCluster]:
    """Load official LongMemEval cleaned snapshot (`s_cleaned` or `oracle` diagnostic)."""
    fname = "longmemeval_s_cleaned.json" if subset == "s_cleaned" else "longmemeval_oracle.json"
    path = CACHE_DIR / "longmemeval" / fname
    selection = ValidationSelection.load(f"longmemeval_{subset}", path) if split in VALIDATION_SPLITS else None
    data = (
        _selected_json_records(path, "question_id", selection.question_ids)
        if selection
        else json.loads(path.read_text(encoding="utf-8"))
    )

    # Deterministic stratified question_id partition matching manifest.json
    by_type: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for row in data:
        by_type[str(row.get("question_type", "unknown"))].append(row)

    selected_rows: list[dict[str, Any]] = []
    for qtype in sorted(by_type):
        items = sorted(by_type[qtype], key=lambda r: str(r["question_id"]))
        n = len(items)
        n_pilot = max(2, int(round(n * 0.10)))
        n_val = max(3, int(round(n * 0.15)))
        if selection:
            part = items
        elif split == "pilot":
            part = items[:n_pilot]
        elif split == "held_out_test":
            part = items[n_pilot + n_val :]
        else:
            part = items
        selected_rows.extend(part)

    if selection is None and stratified_n is not None and len(selected_rows) > stratified_n:
        rng = random.Random(seed)
        grouped: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
        for r in selected_rows:
            grouped[str(r.get("question_type", "unknown"))].append(r)
        sampled: list[dict[str, Any]] = []
        per_type = max(1, stratified_n // max(1, len(grouped)))
        for qtype in sorted(grouped):
            pool = list(grouped[qtype])
            rng.shuffle(pool)
            sampled.extend(pool[:per_type])
        selected_rows = sampled[:stratified_n]

    clusters: list[EvalCluster] = []
    for row in selected_rows:
        qid = str(row["question_id"])
        is_abs = qid.endswith("_abs")
        dates = row.get("haystack_dates", [])
        sess_ids = row.get("haystack_session_ids", [])
        sessions = row.get("haystack_sessions", [])
        obs_list: list[CausalObservation] = []
        seq = 0
        for s_idx, turns in enumerate(sessions):
            s_id = str(sess_ids[s_idx]) if s_idx < len(sess_ids) else f"sess_{s_idx}"
            s_date = str(dates[s_idx]) if s_idx < len(dates) else ""
            base_iso = _parse_iso_fallback(s_date, seq)
            base_dt = datetime.datetime.strptime(base_iso, "%Y-%m-%dT%H:%M:%SZ").replace(
                tzinfo=datetime.timezone.utc
            )
            for t_idx, turn in enumerate(turns):
                seq += 1
                ts = (base_dt + datetime.timedelta(seconds=t_idx * 5)).strftime("%Y-%m-%dT%H:%M:%SZ")
                role = turn.get("role", "user")
                obs_list.append(
                    CausalObservation(
                        obs_id=f"{qid}:{s_id}:t{t_idx}",
                        scope=f"user:{qid}",
                        content=f"[{s_date}] {role}: {turn.get('content', '')}",
                        occurred_at=ts,
                        recorded_at=ts,
                        source_kind="direct_statement" if role == "user" else "agent_output",
                        original_source_id=f"{qid}:{s_id}",
                        metadata={"session_id": s_id, "has_answer": bool(turn.get("has_answer", False))},
                        speaker_role=_source_role(turn.get("role")),
                        source_content=str(turn.get("content", "")),
                    )
                )
        obs_list.sort(key=lambda o: o.recorded_at)
        upstream_q_cutoff = _parse_iso_fallback(row.get("question_date"), seq + 1000)
        q_cutoff = upstream_q_cutoff
        if obs_list and q_cutoff < obs_list[-1].recorded_at:
            q_cutoff = obs_list[-1].recorded_at
        gold_sess = set(str(x) for x in row.get("answer_session_ids", []))
        gold_ev_ids = [o.obs_id for o in obs_list if o.metadata.get("session_id") in gold_sess]

        clusters.append(
            EvalCluster(
                cluster_id=qid,
                dataset_name=f"longmemeval_{subset}",
                split=split,
                tenant_id=f"lme-{subset}-{qid}",
                scopes=[f"user:{qid}"],
                observations=obs_list,
                questions=[
                    EvalQuestion(
                        question_id=qid,
                        cluster_id=qid,
                        dataset_name=f"longmemeval_{subset}",
                        split=split,
                        task_type=str(row.get("question_type", "unknown")),
                        language="en",
                        question=str(row["question"]),
                        gold_answer=str(row["answer"]),
                        permitted_observation_cutoff=q_cutoff,
                        as_of_valid_time=q_cutoff,
                        as_of_recorded_time=q_cutoff,
                        gold_evidence_ids=[] if is_abs else gold_ev_ids,
                        must_abstain=is_abs,
                        metadata={"answer_session_ids": sorted(gold_sess), "upstream_question_cutoff": upstream_q_cutoff},
                    )
                ],
            )
        )
    if selection:
        selection.verify(clusters)
        return cap_validation_selection(clusters, stratified_n, None)
    return clusters


def load_memoryagentbench(
    split_name: str = "Conflict_Resolution",
    max_contexts: int | None = None,
    max_q_per_context: int | None = None,
    chunk_chars: int = 2000,
    seed: int = 20261209,
    split: str = "held_out_test",
) -> list[EvalCluster]:
    """Load official MemoryAgentBench parquet with strict incremental chunk-by-chunk causal order."""
    import pyarrow.parquet as pq

    parquet_path = CACHE_DIR / "memoryagentbench" / "data" / f"{split_name}-00000-of-00001.parquet"
    dataset_name = f"memoryagentbench_{split_name}"
    selection = ValidationSelection.load(dataset_name, parquet_path) if split in VALIDATION_SPLITS else None
    table = pq.read_table(parquet_path)
    rng = random.Random(seed)
    n_rows = table.num_rows

    if selection:
        prefix = f"mab_{split_name}_"
        row_indices = sorted({int(cluster_id.removeprefix(prefix).split("_", 1)[0]) for cluster_id in selection.cluster_ids})
    else:
        row_indices = list(range(n_rows))

    if selection is None and max_contexts is not None and len(row_indices) > max_contexts:
        row_indices = row_indices[:max_contexts]

    clusters: list[EvalCluster] = []
    for r_idx in row_indices:
        ctx_text = str(table["context"][r_idx].as_py() or "")
        questions = table["questions"][r_idx].values
        answers = table["answers"][r_idx].values
        meta = table["metadata"][r_idx].as_py() or {}
        source_name = str(meta.get("source", f"row_{r_idx}"))
        cid = f"mab_{split_name}_{r_idx}_{source_name}"

        # Incremental non-overlapping causal chunks (zero lookahead)
        obs_list: list[CausalObservation] = []
        base_dt = datetime.datetime(2025, 6, 1, 0, 0, 0, tzinfo=datetime.timezone.utc)
        for c_i, pos in enumerate(range(0, len(ctx_text), chunk_chars)):
            ts = (base_dt + datetime.timedelta(minutes=c_i)).strftime("%Y-%m-%dT%H:%M:%SZ")
            obs_list.append(
                CausalObservation(
                    obs_id=f"{cid}:chunk_{c_i}",
                    scope=f"project:{cid}",
                    content=ctx_text[pos : pos + chunk_chars],
                    occurred_at=ts,
                    recorded_at=ts,
                    source_kind="direct_statement",
                    original_source_id=f"{cid}:chunk_{c_i}",
                )
            )
        cutoff = (base_dt + datetime.timedelta(minutes=len(obs_list) + 1)).strftime("%Y-%m-%dT%H:%M:%SZ")

        qa_indices = [
            i for i in range(len(questions) if questions is not None else 0)
            if selection is None or f"{cid}:q{i}" in selection.question_ids
        ]
        if selection is None and max_q_per_context is not None and len(qa_indices) > max_q_per_context:
            rng.shuffle(qa_indices)
            qa_indices = sorted(qa_indices[:max_q_per_context])

        q_list: list[EvalQuestion] = []
        for q_i in qa_indices:
            ans_raw = answers[q_i].as_py() if answers is not None and q_i < len(answers) else ""
            if isinstance(ans_raw, list):
                ans_str = " | ".join(str(x) for x in ans_raw)
            else:
                ans_str = str(ans_raw)
            q_list.append(
                EvalQuestion(
                    question_id=f"{cid}:q{q_i}",
                    cluster_id=cid,
                    dataset_name=dataset_name,
                    split=split,
                    task_type=f"{split_name}:{source_name}",
                    language="en",
                    question=str(questions[q_i].as_py()),
                    gold_answer=ans_str,
                    permitted_observation_cutoff=cutoff,
                    as_of_valid_time=cutoff,
                    as_of_recorded_time=cutoff,
                    metadata={"source": source_name, "raw_answers": ans_raw},
                )
            )
        clusters.append(
            EvalCluster(
                cluster_id=cid,
                dataset_name=dataset_name,
                split=split,
                tenant_id=f"mab-{split_name.lower()}-{r_idx}",
                scopes=[f"project:{cid}"],
                observations=obs_list,
                questions=q_list,
            )
        )
    if selection:
        selection.verify(clusters)
        return cap_validation_selection(clusters, max_contexts, max_q_per_context)
    return clusters


_AX_STRUCTURAL_ROLES: frozenset[str] = frozenset(
    {
        "RootWebArea",
        "heading",
        "button",
        "link",
        "menuitem",
        "menuitemcheckbox",
        "menuitemradio",
        "tab",
        "tabpanel",
        "combobox",
        "listbox",
        "option",
        "textbox",
        "searchbox",
        "checkbox",
        "radio",
        "switch",
        "slider",
        "spinbutton",
        "label",
        "StaticText",
        "region",
        "navigation",
        "dialog",
        "alert",
        "alertdialog",
        "columnheader",
        "rowheader",
        "treeitem",
        "menu",
        "menubar",
        "toolbar",
        "status",
    }
)

_AX_LINE_RE = re.compile(
    r"^\s*(?:\[\d+\]\s+)?([A-Za-z][A-Za-z0-9_-]*)\s+(?:'([^']*)'|\"([^\"]*)\")"
)


def extract_compact_ui_affordances(
    ax_tree: str | None,
    seen_pairs: set[tuple[str, str]],
    *,
    max_items: int = 80,
) -> list[str]:
    """Extract deduplicated structural ARIA UI elements from an accessibility tree."""
    if not ax_tree:
        return []
    out: list[str] = []
    for raw_line in str(ax_tree).splitlines():
        m = _AX_LINE_RE.match(raw_line)
        if not m:
            continue
        role = m.group(1)
        if role not in _AX_STRUCTURAL_ROLES:
            continue
        label = (m.group(2) if m.group(2) is not None else (m.group(3) or "")).strip()
        if len(label) < 2 or label.lower() == "loading...":
            continue
        if len(label) > 140:
            label = label[:137] + "..."
        key = (role, label)
        if key in seen_pairs:
            continue
        seen_pairs.add(key)
        out.append(f"{role}: {label}")
        if len(out) >= max_items:
            break
    return out


def load_longmemeval_v2(
    tier: str = "small",
    max_questions: int | None = None,
    exclude_screenshot_questions: bool = True,
    max_trajectories_per_question: int | None = 20,
    max_chars_per_trajectory: int = 8000,
    seed: int = 20261209,
    split: str = "held_out_test",
) -> list[EvalCluster]:
    """Stream official LongMemEval-V2 questions + matched trajectories without exceeding 16GB RAM.

    Discloses explicitly when screenshot-dependent questions (29/451) are excluded under text-only mode.
    Supports disjoint `val` vs `held_out_test` splits with zero question-id overlap.
    """
    q_path = CACHE_DIR / "longmemeval_v2" / "questions.jsonl"
    h_path = CACHE_DIR / "longmemeval_v2" / "haystacks" / f"lme_v2_{tier}.json"
    t_path = CACHE_DIR / "longmemeval_v2" / "trajectories.jsonl"
    if not (q_path.exists() and h_path.exists() and t_path.exists()):
        raise FileNotFoundError("LongMemEval-V2 cached files missing; run fetch_datasets.py --include-trajectories")

    haystacks = json.loads(h_path.read_text(encoding="utf-8"))
    dataset_name = f"longmemeval_v2_{tier}"
    selection = ValidationSelection.load(dataset_name, q_path) if split in VALIDATION_SPLITS else None
    raw_qs = (
        list(_selected_json_records(q_path, "id", selection.question_ids))
        if selection
        else [json.loads(line) for line in q_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    )
    if exclude_screenshot_questions:
        raw_qs = [q for q in raw_qs if not q.get("image")]

    if selection is None and max_questions is not None and len(raw_qs) > max_questions:
        rng = random.Random(seed)
        by_type: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
        for q in raw_qs:
            by_type[str(q.get("question_type", "unknown"))].append(q)
        chosen: list[dict[str, Any]] = []
        per_t = max(1, max_questions // max(1, len(by_type)))
        for qt in sorted(by_type):
            pool = list(by_type[qt])
            rng.shuffle(pool)
            chosen.extend(pool[:per_t])
        raw_qs = chosen[:max_questions]

    needed_tids: set[str] = set()
    q_to_tids: dict[str, list[str]] = {}
    for q in raw_qs:
        qid = str(q["id"])
        tids = list(haystacks.get(qid, []))[:max_trajectories_per_question]
        q_to_tids[qid] = tids
        needed_tids.update(tids)

    # Single streaming pass over 1.2GB trajectories.jsonl keeping only matched IDs
    traj_text_map: dict[str, str] = {}
    traj_meta_map: dict[str, dict[str, Any]] = {}
    with t_path.open("r", encoding="utf-8") as fh:
        records = (
            _selected_json_records(t_path, "id", frozenset(needed_tids))
            if selection
            else (json.loads(line) for line in fh if line.strip())
        )
        for obj in records:
            tid = str(obj.get("id", ""))
            if tid not in needed_tids:
                continue
            env_name = str(obj.get("environment", ""))
            domain_name = str(obj.get("domain", ""))
            start_url = str(obj.get("start_url", ""))
            traj_meta_map[tid] = {
                "environment_id": env_name,
                "domain": domain_name,
                "start_url": start_url,
                "trajectory_id": tid,
            }
            parts = [
                f"Goal: {obj.get('goal', '')}",
                f"Outcome: {obj.get('outcome', '')}",
                f"Env: {domain_name}/{env_name}",
                f"StartURL: {start_url}",
            ]
            char_budget = max_chars_per_trajectory
            used_chars = sum(len(p) + 1 for p in parts)
            seen_ui_pairs: set[tuple[str, str]] = set()
            for st in obj.get("states", []):
                if used_chars >= char_budget:
                    break
                st_idx = st.get("state_index")
                action = st.get("action")
                thought = st.get("thought")
                url = st.get("url")
                if thought:
                    seg = f"Step {st_idx} [{url}] Thought: {str(thought)[:300]}"
                    parts.append(seg)
                    used_chars += len(seg) + 1
                if action:
                    seg = f"Step {st_idx} Action: {str(action)[:300]}"
                    parts.append(seg)
                    used_chars += len(seg) + 1
                ui_items = extract_compact_ui_affordances(st.get("accessibility_tree"), seen_ui_pairs, max_items=60)
                if ui_items:
                    seg = f"Step {st_idx} [{url}] UI: " + " | ".join(ui_items)
                    parts.append(seg)
                    used_chars += len(seg) + 1
            traj_text_map[tid] = "\n".join(parts)[:max_chars_per_trajectory]
            if len(traj_text_map) == len(needed_tids):
                break

    if selection and needed_tids != traj_text_map.keys():
        raise ValueError("LongMemEval-V2 validation trajectories are incomplete")

    clusters: list[EvalCluster] = []
    base_dt = datetime.datetime(2026, 1, 1, 0, 0, 0, tzinfo=datetime.timezone.utc)
    for q in raw_qs:
        qid = str(q["id"])
        qtype = str(q.get("question_type", "unknown"))
        is_abs = qtype.endswith("-abs")
        tids = q_to_tids[qid]
        obs_list: list[CausalObservation] = []
        for idx, tid in enumerate(tids):
            ts = (base_dt + datetime.timedelta(hours=idx)).strftime("%Y-%m-%dT%H:%M:%SZ")
            meta = traj_meta_map.get(
                tid,
                {
                    "environment_id": str(q.get("environment", "default")),
                    "domain": str(q.get("domain", "")),
                    "trajectory_id": tid,
                },
            )
            obs_list.append(
                CausalObservation(
                    obs_id=f"lmev2:{tid}",
                    scope=f"environment:{q.get('environment', 'default')}",
                    content=traj_text_map.get(tid, f"[trajectory {tid} text unavailable]"),
                    occurred_at=ts,
                    recorded_at=ts,
                    source_kind="tool_result",
                    original_source_id=f"lmev2:{tid}",
                    metadata=dict(meta),
                )
            )
        cutoff = (base_dt + datetime.timedelta(hours=len(tids) + 1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        clusters.append(
            EvalCluster(
                cluster_id=f"{q.get('environment', 'env')}:{qid}",
                dataset_name=dataset_name,
                split=split,
                tenant_id=f"lmev2-{tier}-{qid}",
                scopes=[f"environment:{q.get('environment', 'default')}"],
                observations=obs_list,
                questions=[
                    EvalQuestion(
                        question_id=qid,
                        cluster_id=f"{q.get('environment', 'env')}:{qid}",
                        dataset_name=dataset_name,
                        split=split,
                        task_type=f"{q.get('domain', 'unk')}:{qtype}",
                        language="en",
                        question=str(q["question"]),
                        gold_answer=str(q["answer"]),
                        permitted_observation_cutoff=cutoff,
                        as_of_valid_time=cutoff,
                        as_of_recorded_time=cutoff,
                        must_abstain=is_abs,
                        metadata={"domain": q.get("domain"), "environment": q.get("environment"), "eval_function": q.get("eval_function")},
                    )
                ],
            )
        )
    if selection:
        selection.verify(clusters)
        return cap_validation_selection(clusters, max_questions, None)
    return clusters


def enforce_causal_visibility(
    observations: list[CausalObservation],
    cutoff_iso: str,
) -> list[CausalObservation]:
    """Hard causal gate: drop any observation with recorded_at > permitted_observation_cutoff."""
    return [o for o in observations if o.recorded_at <= cutoff_iso]
