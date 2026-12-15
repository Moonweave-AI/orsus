"""Canonical Baseline Ladder (B0..B9) and 14-Row Ch. 23.8 Ablation Matrix definitions.

Every condition maps explicitly to reproducible pipeline feature flags, retrieval settings,
and budget parameters — zero implicit or hidden defaults.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ConditionConfig:
    condition_id: str
    family: str  # "baseline_ladder" | "ablation_ch23_8"
    description: str
    mode: str  # "stateless" | "long_context" | "memory_pipeline"
    pipeline_overrides: dict[str, Any] = field(default_factory=dict)
    ablation_row: int | None = None
    ablation_arm: str | None = None  # "control" | "treatment" | "variant"


BASE_EVIDENCE_BALANCED: dict[str, Any] = {
    "profile": "evidence_balanced",
    "use_working_state": True,
    "use_episodes": True,
    "use_facts": True,
    "segmentation_mode": "llm_semantic",
    "consolidation_mode": "predict_calibrate",
    "retrieval_channels": "hybrid",
    "rrf_k": 60,
    "reranker_enabled": True,
    "fsrs_mode": "off",  # record_experimental_state=true, affect_production_ranking=false
    "fsrs_surprise_boost": False,
    "feedback_mode": "task_utility",
    "bitemporal_enabled": True,
    "graph_ppr_enabled": False,
    "raw_evidence_expansion": True,
    "background_replay_enabled": False,
    "routing_mode": "escalation_router_writer_resolver",
    "controller_mode": "deterministic_rules",
    "memory_context_tokens": 4096,
    "retrieval_rounds_max": 3,
    "observation_log_context_tokens": 0,
}


def _with(**overrides: Any) -> dict[str, Any]:
    cfg = dict(BASE_EVIDENCE_BALANCED)
    cfg.update(overrides)
    return cfg


BASELINE_LADDER: list[ConditionConfig] = [
    ConditionConfig(
        condition_id="B0_no_long_term_memory",
        family="baseline_ladder",
        description="Stateless answer model with current question only.",
        mode="stateless",
        pipeline_overrides={"memory_context_tokens": 0},
    ),
    ConditionConfig(
        condition_id="B1_working_state_only",
        family="baseline_ladder",
        description="Current session working_state only (no episode or fact retrieval).",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            use_episodes=False,
            use_facts=False,
            reranker_enabled=False,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B2_event_rag",
        family="baseline_ladder",
        description="Episodic RAG only (hybrid episodes, no facts, no reranker).",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            use_episodes=True,
            use_facts=False,
            consolidation_mode="disabled",
            reranker_enabled=False,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B3_fact_rag",
        family="baseline_ladder",
        description="Fact-only RAG (current facts only, no episodes, no reranker).",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            use_episodes=False,
            use_facts=True,
            consolidation_mode="direct_extract",
            bitemporal_enabled=False,
            reranker_enabled=False,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B4_dual_memory_rag",
        family="baseline_ladder",
        description="Dual memory (episodes + facts) hybrid RRF k=60 without reranker.",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            consolidation_mode="direct_extract",
            reranker_enabled=False,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B5_dual_rag_reranker",
        family="baseline_ladder",
        description="Dual memory + Cross-Encoder reranker (direct extract).",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            consolidation_mode="direct_extract",
            reranker_enabled=True,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B6_predict_calibrate",
        family="baseline_ladder",
        description="Dual memory + reranker + Predict-Calibrate consolidation.",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            consolidation_mode="predict_calibrate",
            reranker_enabled=True,
            raw_evidence_expansion=False,
        ),
    ),
    ConditionConfig(
        condition_id="B7_historical_raw_recall",
        family="baseline_ladder",
        description="B6 + bitemporal history queries + MemR3 raw evidence expansion.",
        mode="memory_pipeline",
        pipeline_overrides=_with(
            consolidation_mode="predict_calibrate",
            bitemporal_enabled=True,
            raw_evidence_expansion=True,
        ),
    ),
    ConditionConfig(
        condition_id="B8_long_context_baseline",
        family="baseline_ladder",
        description="Honest full legal context window baseline (up to 65,536 tokens, explicit overflow tracking).",
        mode="long_context",
        pipeline_overrides={"long_context_max_tokens": 65536},
    ),
    ConditionConfig(
        condition_id="B9_evidence_balanced_full",
        family="baseline_ladder",
        description="Primary candidate: full 8-stage evidence_balanced system with FSRS record-only and read barrier.",
        mode="memory_pipeline",
        pipeline_overrides=_with(),
    ),
]


ABLATION_14_ROWS: list[ConditionConfig] = [
    # Row 1: Time rule vs LLM segmentation
    ConditionConfig("ABL01_time_rule_seg", "ablation_ch23_8", "Row 1 control: time-rule segmentation", "memory_pipeline", _with(segmentation_mode="time_rule"), 1, "control"),
    ConditionConfig("ABL01_llm_seg", "ablation_ch23_8", "Row 1 treatment: LLM semantic segmentation", "memory_pipeline", _with(segmentation_mode="llm_semantic"), 1, "treatment"),
    # Row 2: Direct extract vs Predict-Calibrate (compute-matched)
    ConditionConfig("ABL02_direct_extract", "ablation_ch23_8", "Row 2 control: direct extraction (compute-matched)", "memory_pipeline", _with(consolidation_mode="direct_extract", match_compute_budget=True), 2, "control"),
    ConditionConfig("ABL02_predict_calibrate", "ablation_ch23_8", "Row 2 treatment: Predict-Calibrate (compute-matched)", "memory_pipeline", _with(consolidation_mode="predict_calibrate", match_compute_budget=True), 2, "treatment"),
    # Row 3: Surprise boost off vs on
    ConditionConfig("ABL03_surprise_off", "ablation_ch23_8", "Row 3 control: FSRS surprise boost OFF", "memory_pipeline", _with(fsrs_mode="floor", fsrs_surprise_boost=False), 3, "control"),
    ConditionConfig("ABL03_surprise_on", "ablation_ch23_8", "Row 3 treatment: FSRS surprise boost ON (S0*(1+0.5*s))", "memory_pipeline", _with(fsrs_mode="floor", fsrs_surprise_boost=True), 3, "treatment"),
    # Row 4: RRF k=30 vs k=60
    ConditionConfig("ABL04_rrf_k30", "ablation_ch23_8", "Row 4 control: RRF k=30 (plastmem_pinned)", "memory_pipeline", _with(rrf_k=30), 4, "control"),
    ConditionConfig("ABL04_rrf_k60", "ablation_ch23_8", "Row 4 treatment: RRF k=60 (handwritten_baseline)", "memory_pipeline", _with(rrf_k=60), 4, "treatment"),
    # Row 5: BM25 vs Dense vs Hybrid
    ConditionConfig("ABL05_bm25_only", "ablation_ch23_8", "Row 5 variant: BM25 lexical only", "memory_pipeline", _with(retrieval_channels="bm25_only"), 5, "control"),
    ConditionConfig("ABL05_dense_only", "ablation_ch23_8", "Row 5 variant: Dense vector only", "memory_pipeline", _with(retrieval_channels="dense_only"), 5, "variant"),
    ConditionConfig("ABL05_hybrid", "ablation_ch23_8", "Row 5 treatment: Hybrid BM25+Dense RRF", "memory_pipeline", _with(retrieval_channels="hybrid"), 5, "treatment"),
    # Row 6: Reranker off vs on
    ConditionConfig("ABL06_reranker_off", "ablation_ch23_8", "Row 6 control: Cross-Encoder reranker OFF", "memory_pipeline", _with(reranker_enabled=False), 6, "control"),
    ConditionConfig("ABL06_reranker_on", "ablation_ch23_8", "Row 6 treatment: Cross-Encoder reranker ON", "memory_pipeline", _with(reranker_enabled=True), 6, "treatment"),
    # Row 7: FSRS off vs raw vs floor
    ConditionConfig("ABL07_fsrs_off", "ablation_ch23_8", "Row 7 control: FSRS ranking gate OFF", "memory_pipeline", _with(fsrs_mode="off"), 7, "control"),
    ConditionConfig("ABL07_fsrs_raw", "ablation_ch23_8", "Row 7 variant: FSRS raw multiplication s*R", "memory_pipeline", _with(fsrs_mode="raw"), 7, "variant"),
    ConditionConfig("ABL07_fsrs_floor", "ablation_ch23_8", "Row 7 treatment: FSRS floor gate eps=0.4 gamma=0.25", "memory_pipeline", _with(fsrs_mode="floor", fsrs_epsilon=0.4, fsrs_gamma=0.25), 7, "treatment"),
    # Row 8: Relevance feedback vs Task utility feedback
    ConditionConfig("ABL08_relevance_feedback", "ablation_ch23_8", "Row 8 control: relevance click feedback", "memory_pipeline", _with(feedback_mode="relevance_only"), 8, "control"),
    ConditionConfig("ABL08_utility_feedback", "ablation_ch23_8", "Row 8 treatment: task-utility EMA feedback", "memory_pipeline", _with(feedback_mode="task_utility"), 8, "treatment"),
    # Row 9: Current-view only vs Full Bitemporal
    ConditionConfig("ABL09_current_view_only", "ablation_ch23_8", "Row 9 control: current fact view only", "memory_pipeline", _with(bitemporal_enabled=False), 9, "control"),
    ConditionConfig("ABL09_bitemporal", "ablation_ch23_8", "Row 9 treatment: full valid_time + recorded_time bitemporal", "memory_pipeline", _with(bitemporal_enabled=True), 9, "treatment"),
    # Row 10: Graph PPR off vs on
    ConditionConfig("ABL10_graph_ppr_off", "ablation_ch23_8", "Row 10 control: Authorized Subgraph PPR OFF", "memory_pipeline", _with(graph_ppr_enabled=False), 10, "control"),
    ConditionConfig("ABL10_graph_ppr_on", "ablation_ch23_8", "Row 10 treatment: Authorized Subgraph PPR ON", "memory_pipeline", _with(graph_ppr_enabled=True), 10, "treatment"),
    # Row 11: Background replay off vs on
    ConditionConfig("ABL11_replay_off", "ablation_ch23_8", "Row 11 control: background maintenance replay OFF", "memory_pipeline", _with(background_replay_enabled=False), 11, "control"),
    ConditionConfig("ABL11_replay_on", "ablation_ch23_8", "Row 11 treatment: background maintenance replay ON", "memory_pipeline", _with(background_replay_enabled=True), 11, "treatment"),
    # Row 12: Small router only vs Escalation routing
    ConditionConfig("ABL12_small_only", "ablation_ch23_8", "Row 12 control: small router model only", "memory_pipeline", _with(routing_mode="small_router_only"), 12, "control"),
    ConditionConfig("ABL12_escalation", "ablation_ch23_8", "Row 12 treatment: router->writer->resolver escalation", "memory_pipeline", _with(routing_mode="escalation_router_writer_resolver"), 12, "treatment"),
    # Row 13: Single long context vs Full memory
    ConditionConfig("ABL13_long_context", "ablation_ch23_8", "Row 13 control: single long-context window", "long_context", {"long_context_max_tokens": 65536}, 13, "control"),
    ConditionConfig("ABL13_full_memory", "ablation_ch23_8", "Row 13 treatment: full evidence_balanced memory", "memory_pipeline", _with(), 13, "treatment"),
    # Row 14: Deterministic rule controller vs Learned contextual bandit controller
    ConditionConfig("ABL14_rule_controller", "ablation_ch23_8", "Row 14 control: deterministic rule controller", "memory_pipeline", _with(controller_mode="deterministic_rules"), 14, "control"),
    ConditionConfig("ABL14_learned_controller", "ablation_ch23_8", "Row 14 treatment: contextual bandit controller (logged mu_i>0)", "memory_pipeline", _with(controller_mode="learned_contextual_bandit"), 14, "treatment"),
]

# ---------------------------------------------------------------------------
# Orsus Memory v3: Unified LLM-Native 4-Primitive Engine & Component Ablations
# ---------------------------------------------------------------------------
BASE_V3_UNIFIED: dict[str, Any] = {
    "engine_version": "v3_unified",
    "window_target_tokens": 600,
    "max_window_tokens": 1200,
    "passage_target_tokens": 600,
    "passage_max_tokens": 1200,
    "observation_log_context_tokens": 0,
    "reflect_enabled": True,
    "max_recall_rounds": 3,
    "max_context_tokens": 6000,
    "edge_invalidation": True,
    "active_only": True,
    "reranker_enabled": True,
}


def _v3(**overrides: Any) -> dict[str, Any]:
    cfg = dict(BASE_V3_UNIFIED)
    cfg.update(overrides)
    return cfg


V3_UNIFIED_CONDITIONS: list[ConditionConfig] = [
    ConditionConfig(
        condition_id="V3_orsus_full",
        family="v3_unified",
        description="Unified LLM-native Orsus Memory v3 (Retain MemCells + LLM Reconciliation + Reflect Mental Models + 4-Way Recall + Un-Gated MemR3 + Rank-Preserving Compose).",
        mode="memory_pipeline",
        pipeline_overrides=_v3(),
    ),
    ConditionConfig(
        condition_id="V3_no_reflect",
        family="v3_unified",
        description="Orsus Memory v3 ablation: disable Reflect / Mental Models.",
        mode="memory_pipeline",
        pipeline_overrides=_v3(reflect_enabled=False),
        ablation_row=1,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V3_no_memr3_multiround",
        family="v3_unified",
        description="Orsus Memory v3 ablation: single-round Recall (max_recall_rounds=1, no MemR3 reflective loop).",
        mode="memory_pipeline",
        pipeline_overrides=_v3(max_recall_rounds=1),
        ablation_row=2,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V3_no_edge_invalidation",
        family="v3_unified",
        description="Orsus Memory v3 ablation: disable Graphiti edge invalidation and active_only filtering.",
        mode="memory_pipeline",
        pipeline_overrides=_v3(edge_invalidation=False, active_only=False),
        ablation_row=3,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V3_no_reranker",
        family="v3_unified",
        description="Orsus Memory v3 ablation: disable cross-encoder reranking (RRF fusion only).",
        mode="memory_pipeline",
        pipeline_overrides=_v3(reranker_enabled=False),
        ablation_row=4,
        ablation_arm="control",
    ),
]


# ---------------------------------------------------------------------------
# Orsus Memory v4: SOTA Structural Upgrade & 5 Focused Component Ablations
# ---------------------------------------------------------------------------
BASE_V4_SOTA: dict[str, Any] = {
    "engine_version": "v4_sota",
    "observation_log_enabled": False,
    "window_target_tokens": 800,
    "max_window_tokens": 1500,
    "passage_target_tokens": 800,
    "passage_max_tokens": 1500,
    "observation_log_context_tokens": 0,
    "reflect_enabled": True,
    "max_recall_rounds": 3,
    "max_context_tokens": 6000,
    "edge_invalidation": True,
    "active_only": True,
    "reranker_enabled": True,
    "temporal_timeline_enabled": True,
    "memscenes_enabled": True,
    "superseded_shield_enabled": True,
    "adjacent_expansion_enabled": True,
    "env_extractor_enabled": True,
}


def _v4(**overrides: Any) -> dict[str, Any]:
    cfg = dict(BASE_V4_SOTA)
    cfg.update(overrides)
    return cfg


V4_SOTA_CONDITIONS: list[ConditionConfig] = [
    ConditionConfig(
        condition_id="V4_orsus_full",
        family="v4_sota",
        description="Orsus Memory v4 SOTA (Temporal Range + Observation Timeline + Serial Retain/Reconcile + Superseded Shield + Quote-the-Span Verifier + Adjacent MemCell Expansion + MemScenes + Schema-Driven Environment Extractor).",
        mode="memory_pipeline",
        pipeline_overrides=_v4(),
    ),
    ConditionConfig(
        condition_id="V4_no_temporal_timeline",
        family="v4_sota",
        description="Orsus Memory v4 ablation: disable temporal-range query channel and compact dated observation timeline.",
        mode="memory_pipeline",
        pipeline_overrides=_v4(temporal_timeline_enabled=False),
        ablation_row=1,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V4_no_memscenes",
        family="v4_sota",
        description="Orsus Memory v4 ablation: disable EverMemOS topic MemScenes vector clustering.",
        mode="memory_pipeline",
        pipeline_overrides=_v4(memscenes_enabled=False),
        ablation_row=2,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V4_no_superseded_shield",
        family="v4_sota",
        description="Orsus Memory v4 ablation: disable superseded-MemCell pollution shield.",
        mode="memory_pipeline",
        pipeline_overrides=_v4(superseded_shield_enabled=False),
        ablation_row=3,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V4_no_adjacent_expand",
        family="v4_sota",
        description="Orsus Memory v4 ablation: disable adjacent MemCell expansion in MemR3 recall.",
        mode="memory_pipeline",
        pipeline_overrides=_v4(adjacent_expansion_enabled=False),
        ablation_row=4,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V4_no_env_extractor",
        family="v4_sota",
        description="Orsus Memory v4 ablation: disable schema-driven environment/tool affordance extractor.",
        mode="memory_pipeline",
        pipeline_overrides=_v4(env_extractor_enabled=False),
        ablation_row=5,
        ablation_arm="control",
    ),
]


# ---------------------------------------------------------------------------
# Orsus Memory v5: Observer/Reflector observation log + active-graph PPR + batched windows
# ---------------------------------------------------------------------------
BASE_V5: dict[str, Any] = {
    **BASE_V4_SOTA,
    "engine_version": "v5_observation_log_ppr",
    "window_target_tokens": 6000,
    "max_window_tokens": 12000,
    "passage_target_tokens": 6000,
    "passage_max_tokens": 12000,
    "observation_log_context_tokens": 0,
    "observation_log_enabled": True,
    "graph_expansion_enabled": True,
}


def _v5(**overrides: Any) -> dict[str, Any]:
    cfg = dict(BASE_V5)
    cfg.update(overrides)
    return cfg


V5_CONDITIONS: list[ConditionConfig] = [
    ConditionConfig(
        condition_id="V5_orsus_full",
        family="v5_observation_log_ppr",
        description="Orsus Memory v5: batched 6k/12k-token windows, raw-turn Observer log folded into scope_timeline by the Reflector, and Personalized PageRank over the active entity-fact-passage graph.",
        mode="memory_pipeline",
        pipeline_overrides=_v5(),
    ),
    ConditionConfig(
        condition_id="V5_no_observation_log",
        family="v5_observation_log_ppr",
        description="Orsus Memory v5 ablation: drop observation-log segments and scope_timeline (time-range channel kept).",
        mode="memory_pipeline",
        pipeline_overrides=_v5(observation_log_enabled=False),
        ablation_row=1,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V5_no_ppr",
        family="v5_observation_log_ppr",
        description="Orsus Memory v5 ablation: disable Personalized PageRank graph recall.",
        mode="memory_pipeline",
        pipeline_overrides=_v5(graph_expansion_enabled=False),
        ablation_row=2,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V5_micro_windows",
        family="v5_observation_log_ppr",
        description="Orsus Memory v5 ablation: v4 800/1500-token windows (write-path cost comparison).",
        mode="memory_pipeline",
        pipeline_overrides=_v5(
            window_target_tokens=800,
            max_window_tokens=1500,
            passage_target_tokens=800,
            passage_max_tokens=1500,
        ),
        ablation_row=3,
        ablation_arm="control",
    ),
]


# ---------------------------------------------------------------------------
# Orsus Memory v6: passage MemCells decoupled from LLM batches + observation log in context
# ---------------------------------------------------------------------------
BASE_V6: dict[str, Any] = {
    **BASE_V5,
    "engine_version": "v6",
    "synthesis_enabled": True,
    "observer_prior_log_max_tokens": 2048,
    "observer_coreference_turns": 2,
    "observation_log_max_tokens": 40000,
    "ppr_mode": "passage_entity",
    "ppr_synonymy_max_neighbors": 100,
    "ppr_passage_weight": 0.05,
    "evidence_gap_state_enabled": True,
    "passage_target_tokens": 768,
    "passage_max_tokens": 1024,
    "observation_log_context_tokens": 32000,
    "max_context_tokens": 16000,
}


def _v6(**overrides: Any) -> dict[str, Any]:
    cfg = dict(BASE_V6)
    cfg.update(overrides)
    return cfg


V6_CONDITIONS: list[ConditionConfig] = [
    ConditionConfig(
        condition_id="V6_orsus_full",
        family="v6_passages_log_context",
        description="Orsus Memory v6: 6k/12k-token LLM batches stored as 768/1024-token passage MemCells, the whole observation log in context when it fits 32k tokens, and 16k tokens of retrieved items.",
        mode="memory_pipeline",
        pipeline_overrides=_v6(),
    ),
    ConditionConfig(
        condition_id="V6_no_passages",
        family="v6_passages_log_context",
        description="Orsus Memory v6 ablation: one MemCell per 6k/12k-token LLM batch (v5 evidence unit).",
        mode="memory_pipeline",
        pipeline_overrides=_v6(passage_target_tokens=6000, passage_max_tokens=12000),
        ablation_row=1,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_no_log_in_context",
        family="v6_passages_log_context",
        description="Orsus Memory v6 ablation: retrieve observation-log segments instead of placing the whole log in context.",
        mode="memory_pipeline",
        pipeline_overrides=_v6(observation_log_context_tokens=0),
        ablation_row=2,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_small_context",
        family="v6_passages_log_context",
        description="Orsus Memory v6 ablation: 6k-token retrieved-item budget (v5 budget).",
        mode="memory_pipeline",
        pipeline_overrides=_v6(max_context_tokens=6000),
        ablation_row=3,
        ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_reader_v4", family="v6_passages_log_context",
        description="Use the v4 answer instructions with the same memory engine and pack.",
        mode="memory_pipeline", pipeline_overrides=_v6(reader_prompt_version="v4"),
        ablation_row=4, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_no_observer_context", family="v6_passages_log_context",
        description="Observe each batch without prior log segments or preceding turns.",
        mode="memory_pipeline", pipeline_overrides=_v6(observer_prior_log_max_tokens=0, observer_coreference_turns=0),
        ablation_row=5, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_rank_seeded_graph", family="v6_passages_log_context",
        description="Use rank-seeded graph retrieval in place of dense triple and passage seeds.",
        mode="memory_pipeline", pipeline_overrides=_v6(ppr_mode="rank_seeded"),
        ablation_row=6, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_stateless_verifier", family="v6_passages_log_context",
        description="Verify the current ranking independently in each round.",
        mode="memory_pipeline", pipeline_overrides=_v6(evidence_gap_state_enabled=False),
        ablation_row=7, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_no_synthesis", family="v6_passages_log_context",
        description="Extract individual statements without the cross-fragment synthesis instructions.",
        mode="memory_pipeline", pipeline_overrides=_v6(synthesis_enabled=False),
        ablation_row=8, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_no_synonym_edges", family="v6_passages_log_context",
        description="Disable entity synonym edges while keeping triple and passage seeds.",
        mode="memory_pipeline", pipeline_overrides=_v6(ppr_synonymy_max_neighbors=0),
        ablation_row=9, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_no_passage_seeds", family="v6_passages_log_context",
        description="Assign zero restart mass to passages while retaining passage graph nodes.",
        mode="memory_pipeline", pipeline_overrides=_v6(ppr_passage_weight=0),
        ablation_row=10, ablation_arm="control",
    ),
    ConditionConfig(
        condition_id="V6_immediate_fold", family="v6_passages_log_context",
        description="Fold timeline segments immediately instead of waiting for the raw log budget.",
        mode="memory_pipeline", pipeline_overrides=_v6(observation_log_max_tokens=0),
        ablation_row=11, ablation_arm="control",
    ),
]


V7_OPENAI_READER_MODEL = "gpt-4.1-mini-2025-04-14"


def reader_tokenizer_settings(condition_id: str, provider: str, reader_model: str) -> tuple[str | None, str | None]:
    """Return the configured encoding and count identity for a pinned reader."""
    if condition_id.startswith(("V7_", "V8_", "V9_")) and provider == "openai" and reader_model == V7_OPENAI_READER_MODEL:
        return "o200k_base", "gpt-tokenizer@4.1.2:o200k_base"
    return None, None


BASE_V7: dict[str, Any] = {
    **{key: value for key, value in BASE_V6.items() if key not in {"ppr_mode", "ppr_synonymy_max_neighbors"}},
    "engine_version": "v7",
    "context_pack_budget_tokens": BASE_V6["max_context_tokens"] + BASE_V6["observation_log_context_tokens"],
}

V7_RELEASE_CONDITIONS = [
    ConditionConfig(name, "v7", description, "memory_pipeline", {**BASE_V7, **overrides})
    for name, description, overrides in (
        ("V7_orsus_full", "Orsus Memory v7.", {}),
        ("V7_raw_rag", "Search raw passages with the same reader and total context limit.", {"consolidation_mode": "disabled"}),
        ("V7_no_session_scenes", "Disable session scenes.", {"memscenes_enabled": False}),
        ("V7_no_ppr", "Disable graph propagation.", {"graph_expansion_enabled": False}),
        ("V7_no_log_in_context", "Retrieve log segments instead of including the full log.", {"observation_log_context_tokens": 0}),
        ("V7_no_synthesis", "Disable cross-fragment write synthesis.", {"synthesis_enabled": False}),
    )
]


V7_OPT_IN_CONDITIONS = [
    ConditionConfig(name, "v7", description, "memory_pipeline", {**BASE_V7, **overrides})
    for name, description, overrides in (
        (
            "V7_no_passages",
            "Use the retain batch bounds for retrievable passages.",
            {"passage_target_tokens": BASE_V7["window_target_tokens"], "passage_max_tokens": BASE_V7["max_window_tokens"]},
        ),
        (
            "V7_no_observer_context",
            "Observe each batch without previous log segments or preceding turns.",
            {"observer_prior_log_max_tokens": 0, "observer_coreference_turns": 0},
        ),
        ("V7_stateless_verifier", "Verify each round without carrying its previous evidence and gaps.", {"evidence_gap_state_enabled": False}),
        ("V7_reader_v4", "Use the v4 reader system prompt with the same evidence pack.", {"reader_prompt_version": "v4"}),
        ("V7_small_context", "Limit the retrieved evidence budget to 6,000 tokens, leaving the timeline allowance intact.", {"max_context_tokens": 6000}),
        ("V7_single_fact_seed", "Use one dense fact match when seeding graph entities.", {"ppr_fact_seed_count": 1}),
        ("V7_no_passage_seeds", "Keep passage nodes and assign all restart mass to entities.", {"ppr_passage_weight": 0}),
        ("V7_no_synonym_edges", "Remove learned entity-neighbor edges from the recall graph.", {"ppr_synonymy_max_neighbors": 0}),
        ("V7_immediate_fold", "Fold timelines without waiting for the raw log budget.", {"observation_log_max_tokens": 0}),
    )
]

V7_CONDITIONS = [*V7_RELEASE_CONDITIONS, *V7_OPT_IN_CONDITIONS]


V8_READER_CONTEXT_TOKENS = 48_000
BASE_V8: dict[str, Any] = {
    "engine_version": "v8",
    "max_context_tokens": V8_READER_CONTEXT_TOKENS,
    "context_pack_budget_tokens": V8_READER_CONTEXT_TOKENS,
    "max_retrieval_model_tokens": 48_000,
}

V8_CONDITIONS = [
    ConditionConfig(name, "v8", description, "memory_pipeline", {**BASE_V8, **overrides})
    for name, description, overrides in (
        ("V8_orsus_full", "Source-first memory with authored facts and graph retrieval.", {}),
        ("V8_raw_rag", "Hybrid retrieval over raw source passages with the same reader.", {"consolidation_mode": "disabled"}),
        ("V8_source_only", "Use the native source index without semantic construction or routing.", {"source_only": True}),
        ("V8_no_source_routing", "Keep semantic construction and retrieve independently of derived routing.", {"navigate_sources": False}),
        ("V8_no_speaker_context", "Render exact source spans without speaker labels.", {"include_source_speaker": False}),
        ("V8_no_graph", "Source-first memory with graph expansion disabled.", {"graph_expansion_enabled": False}),
        ("V8_no_rerank", "Source-first memory with reranking disabled.", {"reranker_enabled": False}),
        ("V8_resurface_qwen", "Pinned Resurface retrieval with a matched Qwen embedding adapter.", {}),
        ("V8_mnemotree_qwen", "Pinned Mnemotree retrieval with a matched Qwen embedding adapter.", {}),
    )
]
V8_EXTERNAL_CONDITIONS = frozenset({"V8_resurface_qwen", "V8_mnemotree_qwen"})

V9_READER_CONTEXT_TOKENS = 48_000
BASE_V9: dict[str, Any] = {
    "engine_version": "v9",
    "max_context_tokens": V9_READER_CONTEXT_TOKENS,
    "context_pack_budget_tokens": V9_READER_CONTEXT_TOKENS,
    "max_retrieval_model_tokens": 48_000,
}

V9_CONDITIONS = [
    ConditionConfig(name, "v9", description, "memory_pipeline", {**BASE_V9, **overrides})
    for name, description, overrides in (
        ("V9_orsus_full", "Unified CLS V9 memory (UAX #29 L0, parallel extract, causal reconcile, Softmax PPR, gap loop, CELF packing).", {}),
        ("V9_orsus_4k", "Unified CLS V9 memory under strict 4,096-token reader budget.", {"max_context_tokens": 4096, "context_pack_budget_tokens": 4096}),
        ("V9_raw_rag", "Hybrid retrieval over raw source passages with the same reader under V9 bridge.", {"consolidation_mode": "disabled"}),
        ("V9_source_only", "Native UAX #29 L0 source index without semantic construction.", {"source_only": True}),
        ("V9_no_gap_loop", "Unified CLS V9 with evidence-gap reflection disabled (single pass).", {"max_gap_rounds": 1}),
        ("V9_no_graph", "Unified CLS V9 with entity-incidence Softmax PPR disabled.", {"graph_expansion_enabled": False}),
        ("V9_no_rerank", "Unified CLS V9 with cross-encoder reranking disabled.", {"reranker_enabled": False}),
    )
]


ALL_CONDITIONS: dict[str, ConditionConfig] = {
    c.condition_id: c
    for c in [
        *BASELINE_LADDER,
        *ABLATION_14_ROWS,
        *V3_UNIFIED_CONDITIONS,
        *V4_SOTA_CONDITIONS,
        *V5_CONDITIONS,
        *V6_CONDITIONS,
        *V7_CONDITIONS,
        *V8_CONDITIONS,
        *V9_CONDITIONS,
    ]
}
