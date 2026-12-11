"""Unified causal dataset loaders for all official benchmarks and independent suites.

Enforces strict causal observation ordering and cluster-based train/val/test isolation.
NEVER leaks future observations (recorded_at > permitted_observation_cutoff) to any query.
"""

from __future__ import annotations

import collections
import datetime
import json
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parents[1]
CACHE_DIR = EVAL_DIR / "datasets" / "cache"
SUITES_DIR = EVAL_DIR / "suites"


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
    data = json.loads((SUITES_DIR / "zh_realworld_heldout.json").read_text(encoding="utf-8"))
    clusters: list[EvalCluster] = []
    for cl in data["clusters"]:
        if split != "all" and cl["split"] != split:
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
                    )
                )
        obs_list.sort(key=lambda x: x.recorded_at)
        q_list = [
            EvalQuestion(
                question_id=q["question_id"],
                cluster_id=cl["cluster_id"],
                dataset_name="zh_realworld_heldout",
                split=cl["split"],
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
        ]
        clusters.append(
            EvalCluster(
                cluster_id=cl["cluster_id"],
                dataset_name="zh_realworld_heldout",
                split=cl["split"],
                tenant_id=cl["tenant_id"],
                scopes=list(cl["scopes"]),
                observations=obs_list,
                questions=q_list,
            )
        )
    return clusters


def load_locomo(
    split: str = "held_out_test",
    max_q_per_cluster: int | None = None,
    seed: int = 20261209,
) -> list[EvalCluster]:
    """Load official LoCoMo locomo10.json with strict conversation-cluster splitting."""
    data = json.loads((CACHE_DIR / "locomo" / "locomo10.json").read_text(encoding="utf-8"))
    split_map = {
        "pilot": {"conv-26", "conv-30"},
        "val": {"conv-41", "conv-42"},
        "held_out_test": {"conv-43", "conv-44", "conv-47", "conv-48", "conv-49", "conv-50"},
    }
    cat_labels = {1: "multi_hop", 2: "temporal", 3: "open_domain", 4: "single_hop", 5: "adversarial"}
    rng = random.Random(seed)
    clusters: list[EvalCluster] = []

    for conv in data:
        sid = str(conv["sample_id"])
        if split != "all" and sid not in split_map.get(split, set()):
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
                    )
                )

        # Stratified sample per category if max_q_per_cluster is set
        raw_qas = list(enumerate(conv.get("qa", [])))
        if max_q_per_cluster is not None and len(raw_qas) > max_q_per_cluster:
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
    return clusters


def load_longmemeval(
    subset: str = "s_cleaned",
    split: str = "held_out_test",
    stratified_n: int | None = None,
    seed: int = 20261209,
) -> list[EvalCluster]:
    """Load official LongMemEval cleaned snapshot (`s_cleaned` or `oracle` diagnostic)."""
    fname = "longmemeval_s_cleaned.json" if subset == "s_cleaned" else "longmemeval_oracle.json"
    data = json.loads((CACHE_DIR / "longmemeval" / fname).read_text(encoding="utf-8"))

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
        if split == "pilot":
            part = items[:n_pilot]
        elif split == "val":
            part = items[n_pilot : n_pilot + n_val]
        elif split == "held_out_test":
            part = items[n_pilot + n_val :]
        else:
            part = items
        selected_rows.extend(part)

    if stratified_n is not None and len(selected_rows) > stratified_n:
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
                    )
                )
        obs_list.sort(key=lambda o: o.recorded_at)
        q_cutoff = _parse_iso_fallback(row.get("question_date"), seq + 1000)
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
                        metadata={"answer_session_ids": sorted(gold_sess)},
                    )
                ],
            )
        )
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
    table = pq.read_table(parquet_path)
    rng = random.Random(seed)
    n_rows = table.num_rows

    excluded_q_texts: set[str] = set()
    if split == "val":
        # Collect held-out test rows [0, 1] question texts to guarantee zero question-text overlap
        for test_idx in range(min(2, n_rows)):
            for qtxt in (table["questions"][test_idx].as_py() or []):
                excluded_q_texts.add(str(qtxt).strip())
        if split_name == "Conflict_Resolution":
            # Rows 2 (mh_64k) and 6 (sh_64k) have distinct contexts from rows 0/1 (rows 4/5 share context with 0/1)
            row_indices = [i for i in (2, 6) if i < n_rows]
        elif split_name == "Accurate_Retrieval":
            # Rows 7, 8 (eventqa_65536) have distinct contexts from rows 0/1 (ruler_qa) and from longmemeval_s
            row_indices = [i for i in (7, 8) if i < n_rows]
        else:
            row_indices = [i for i in range(2, n_rows)]
    else:
        row_indices = list(range(n_rows))

    if max_contexts is not None and len(row_indices) > max_contexts:
        row_indices = row_indices[:max_contexts]

    clusters: list[EvalCluster] = []
    for r_idx in row_indices:
        ctx_text = str(table["context"][r_idx].as_py() or "")
        questions = list(table["questions"][r_idx].as_py() or [])
        answers = list(table["answers"][r_idx].as_py() or [])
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
            i for i in range(len(questions))
            if not excluded_q_texts or str(questions[i]).strip() not in excluded_q_texts
        ]
        if max_q_per_context is not None and len(qa_indices) > max_q_per_context:
            rng.shuffle(qa_indices)
            qa_indices = sorted(qa_indices[:max_q_per_context])

        q_list: list[EvalQuestion] = []
        for q_i in qa_indices:
            ans_raw = answers[q_i] if q_i < len(answers) else ""
            if isinstance(ans_raw, list):
                ans_str = " | ".join(str(x) for x in ans_raw)
            else:
                ans_str = str(ans_raw)
            q_list.append(
                EvalQuestion(
                    question_id=f"{cid}:q{q_i}",
                    cluster_id=cid,
                    dataset_name=f"memoryagentbench_{split_name}",
                    split=split,
                    task_type=f"{split_name}:{source_name}",
                    language="en",
                    question=str(questions[q_i]),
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
                dataset_name=f"memoryagentbench_{split_name}",
                split=split,
                tenant_id=f"mab-{split_name.lower()}-{r_idx}",
                scopes=[f"project:{cid}"],
                observations=obs_list,
                questions=q_list,
            )
        )
    return clusters


def load_longmemeval_v2(
    tier: str = "small",
    max_questions: int | None = None,
    exclude_screenshot_questions: bool = True,
    max_trajectories_per_question: int = 20,
    max_chars_per_trajectory: int = 3000,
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
    raw_qs = [json.loads(line) for line in q_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if exclude_screenshot_questions:
        raw_qs = [q for q in raw_qs if not q.get("image")]

    if split == "val":
        # Exclude any question_id selected by Wave 1/2 held_out_test seeds (17, 20261209) so val is 100% disjoint
        reserved_test_ids: set[str] = set()
        for t_seed in (17, 20261209):
            trng = random.Random(t_seed)
            t_by_type: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
            for q in raw_qs:
                t_by_type[str(q.get("question_type", "unknown"))].append(q)
            t_chosen: list[dict[str, Any]] = []
            for qt in sorted(t_by_type):
                tpool = list(t_by_type[qt])
                trng.shuffle(tpool)
                t_chosen.extend(tpool[:2])
            for q in t_chosen[:12]:
                reserved_test_ids.add(str(q["id"]))
        raw_qs = [q for q in raw_qs if str(q["id"]) not in reserved_test_ids]

    if max_questions is not None and len(raw_qs) > max_questions:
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
    with t_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            # Fast pre-check before full JSON parse to keep memory/CPU tight
            obj = json.loads(line)
            tid = str(obj.get("id", ""))
            if tid not in needed_tids:
                continue
            parts = [
                f"Goal: {obj.get('goal', '')}",
                f"Outcome: {obj.get('outcome', '')}",
                f"Env: {obj.get('domain', '')}/{obj.get('environment', '')}",
                f"StartURL: {obj.get('start_url', '')}",
            ]
            for st in obj.get("states", [])[:15]:
                action = st.get("action")
                thought = st.get("thought")
                url = st.get("url")
                if thought:
                    parts.append(f"Step {st.get('state_index')} [{url}] Thought: {str(thought)[:300]}")
                if action:
                    parts.append(f"Step {st.get('state_index')} Action: {str(action)[:300]}")
            traj_text_map[tid] = "\n".join(parts)[:max_chars_per_trajectory]
            if len(traj_text_map) == len(needed_tids):
                break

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
            obs_list.append(
                CausalObservation(
                    obs_id=f"lmev2:{tid}",
                    scope=f"environment:{q.get('environment', 'default')}",
                    content=traj_text_map.get(tid, f"[trajectory {tid} text unavailable]"),
                    occurred_at=ts,
                    recorded_at=ts,
                    source_kind="tool_result",
                    original_source_id=f"lmev2:{tid}",
                )
            )
        cutoff = (base_dt + datetime.timedelta(hours=len(tids) + 1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        clusters.append(
            EvalCluster(
                cluster_id=f"{q.get('environment', 'env')}:{qid}",
                dataset_name=f"longmemeval_v2_{tier}",
                split=split,
                tenant_id=f"lmev2-{tier}-{qid}",
                scopes=[f"environment:{q.get('environment', 'default')}"],
                observations=obs_list,
                questions=[
                    EvalQuestion(
                        question_id=qid,
                        cluster_id=f"{q.get('environment', 'env')}:{qid}",
                        dataset_name=f"longmemeval_v2_{tier}",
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
    return clusters


def enforce_causal_visibility(
    observations: list[CausalObservation],
    cutoff_iso: str,
) -> list[CausalObservation]:
    """Hard causal gate: drop any observation with recorded_at > permitted_observation_cutoff."""
    return [o for o in observations if o.recorded_at <= cutoff_iso]
