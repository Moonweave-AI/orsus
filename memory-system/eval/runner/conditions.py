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


ALL_CONDITIONS: dict[str, ConditionConfig] = {
    c.condition_id: c for c in [*BASELINE_LADDER, *ABLATION_14_ROWS, *V3_UNIFIED_CONDITIONS]
}
