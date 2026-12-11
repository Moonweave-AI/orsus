"""Strict Pydantic v2 request/response contracts (extra='forbid') for the local model worker."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class StrictModel(BaseModel):
    """Base schema rejecting undeclared fields per spec Section 9.5.1 [M28]."""

    model_config = ConfigDict(extra="forbid", strict=False)


class EmbedRequest(StrictModel):
    """Request contract for POST /internal/embed."""

    request_id: str = Field(min_length=1, max_length=128)
    model: str = Field(default="Qwen/Qwen3-Embedding-0.6B", min_length=1)
    role: Literal["query", "document"]
    texts: list[str] = Field(min_length=1, max_length=128)
    instruction: str | None = None
    truncate_dim: int | None = Field(default=None, ge=32, le=4096)
    max_input_tokens: int = Field(default=2048, ge=8, le=32768)
    normalize: bool = True
    return_sparse: bool = False
    min_norm: float = Field(default=1e-6, gt=0.0, lt=1.0)
    reject_overlong: bool = False


class EmbedResponse(StrictModel):
    """Response contract for POST /internal/embed."""

    request_id: str
    model_id: str
    model_revision: str
    tokenizer_revision: str
    chat_template_hash: str
    embedding_space_id: str
    pooling: Literal["last_valid_token", "cls_token"]
    role: Literal["query", "document"]
    query_template_version: str
    document_template_version: str
    dimensions: int
    raw_dimensions: int
    normalize: bool
    dtype: str
    device: str
    vectors: list[list[float]]
    raw_norms: list[float]
    token_counts: list[int]
    truncated_indices: list[int]
    sparse_type: Literal["bge_m3_learned_lexical"] | None = None
    sparse_weights: list[dict[str, float]] | None = None
    latency_ms: float


class RerankCandidate(StrictModel):
    """Single candidate passage submitted to the cross-encoder reranker."""

    id: str = Field(min_length=1, max_length=256)
    text: str = Field(min_length=1)


class RerankBudget(StrictModel):
    """Token and latency budget constraints for reranking."""

    max_pair_tokens: int = Field(default=2048, ge=64, le=32768)
    deadline_ms: int | None = Field(default=None, ge=10, le=300000)


class RerankRequest(StrictModel):
    """Request contract for POST /internal/rerank."""

    request_id: str = Field(min_length=1, max_length=128)
    role: str = Field(default="reranker_text", min_length=1)
    model: str = Field(default="Qwen/Qwen3-Reranker-0.6B", min_length=1)
    query: str = Field(min_length=1)
    instruction: str | None = None
    candidates: list[RerankCandidate] = Field(min_length=1, max_length=256)
    budget: RerankBudget = Field(default_factory=RerankBudget)
    include_sigmoid: bool = True


class RerankItem(StrictModel):
    """Single scored candidate returned by POST /internal/rerank."""

    id: str
    raw_score: float
    sigmoid_score: float | None = None
    yes_logit: float | None = None
    no_logit: float | None = None
    truncated: bool
    pair_tokens: int


class RerankResponse(StrictModel):
    """Response contract for POST /internal/rerank."""

    request_id: str
    role: str
    model_id: str
    model_revision: str
    tokenizer_revision: str
    template_hash: str
    score_type: Literal["raw_logit_difference", "cross_encoder_logit"]
    items: list[RerankItem]
    truncated_ids: list[str]
    dtype: str
    device: str
    latency_ms: float


class NliPair(StrictModel):
    """Single (premise, hypothesis) pair for NLI triage."""

    id: str = Field(min_length=1, max_length=256)
    premise: str = Field(min_length=1)
    hypothesis: str = Field(min_length=1)


class NliRequest(StrictModel):
    """Request contract for POST /internal/nli."""

    request_id: str = Field(min_length=1, max_length=128)
    model: str = Field(default="MoritzLaurer/mDeBERTa-v3-base-mnli-xnli", min_length=1)
    pairs: list[NliPair] = Field(min_length=1, max_length=128)
    max_tokens: int = Field(default=512, ge=32, le=2048)


class NliItem(StrictModel):
    """Single NLI classification result mapped via model.config.id2label."""

    id: str
    label: Literal["entailment", "contradiction", "neutral"]
    probabilities: dict[Literal["entailment", "contradiction", "neutral"], float]
    logits: dict[Literal["entailment", "contradiction", "neutral"], float]
    truncated: bool
    pair_tokens: int


class NliResponse(StrictModel):
    """Response contract for POST /internal/nli."""

    request_id: str
    model_id: str
    model_revision: str
    tokenizer_revision: str
    id2label_raw: dict[str, str]
    items: list[NliItem]
    truncated_ids: list[str]
    dtype: str
    device: str
    latency_ms: float


class TokenizeRequest(StrictModel):
    """Request contract for POST /internal/tokenize (exact MATH-079 pre-check)."""

    model: str = Field(default="Qwen/Qwen3-Embedding-0.6B", min_length=1)
    texts: list[str] = Field(min_length=1, max_length=256)
    add_special_tokens: bool = True


class TokenizeResponse(StrictModel):
    """Response contract for POST /internal/tokenize."""

    model_id: str
    model_revision: str
    tokenizer_revision: str
    token_counts: list[int]
    total_tokens: int


class MultimodalMetadata(StrictModel):
    """Structured multimodal positioning metadata per Spec Section 9.11."""

    asset_id: str = Field(min_length=1)
    frame_index: int | None = None
    t_start: float | None = None
    t_end: float | None = None
    bbox: list[float] | None = None
    coordinate_system: str | None = None
    preprocess_version: str = "mm-preprocess-v1"


class MultimodalRequest(StrictModel):
    """Request contract for POST /internal/multimodal."""

    request_id: str = Field(min_length=1, max_length=128)
    operation: Literal["probe", "vl_embed", "vl_rerank", "asr_whisper", "ocr"]
    model: str | None = None
    text: str | None = None
    media_path: str | None = None
    media_base64: str | None = None
    metadata: MultimodalMetadata | None = None
    truncate_dim: int | None = Field(default=None, ge=64, le=2048)
    candidates: list[RerankCandidate] | None = None


class MultimodalCapability(StrictModel):
    """Honest status report for a multimodal adapter."""

    adapter: str
    model_id: str
    pinned_revision: str | None
    estimated_ram_mb: int
    dependencies_available: bool
    missing_packages: list[str]
    fits_memory_budget: bool
    loaded: bool
    status: Literal["ready_loaded", "ready_lazy", "missing_optional_deps", "over_memory_budget"]


class MultimodalResponse(StrictModel):
    """Response contract for POST /internal/multimodal."""

    request_id: str
    operation: Literal["probe", "vl_embed", "vl_rerank", "asr_whisper", "ocr"]
    model_id: str | None = None
    model_revision: str | None = None
    embedding_space_id: str | None = None
    metadata: MultimodalMetadata | None = None
    capabilities: list[MultimodalCapability] | None = None
    vector: list[float] | None = None
    transcript: str | None = None
    segments: list[dict[str, object]] | None = None
    ocr_blocks: list[dict[str, object]] | None = None
    rerank_items: list[RerankItem] | None = None
    device: str
    latency_ms: float


class ModelActionRequest(StrictModel):
    """Request body for explicit preload/evict operations."""

    models: list[str] = Field(min_length=1)


class LatencyStats(StrictModel):
    """Observed endpoint latency statistics in milliseconds."""

    count: int
    avg_ms: float
    p50_ms: float
    p95_ms: float
    max_ms: float


class ModelStatusEntry(StrictModel):
    """Metadata and runtime status of one registered local model."""

    model_id: str
    role: str
    pinned_revision: str
    resolved_revision: str | None
    tokenizer_revision: str | None
    chat_template_hash: str | None
    pooling: str | None
    dimensions: int | None
    score_type: str | None
    id2label: dict[str, str] | None
    dtype: str | None
    device: str
    loaded: bool
    estimated_ram_mb: int
    load_time_ms: float | None
    embedding_space_id: str | None
    latency_stats: LatencyStats | None
