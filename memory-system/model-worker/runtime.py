"""Real local <=3B PyTorch/Transformers model runtime with LRU RAM budget guard."""

from __future__ import annotations

import gc
import importlib.util
import json
import math
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import numpy as np
import torch
import torch.nn.functional as F
from huggingface_hub import snapshot_download
from transformers import (
    AutoModel,
    AutoModelForCausalLM,
    AutoModelForSequenceClassification,
    AutoTokenizer,
)

from schemas import (
    EmbedRequest,
    EmbedResponse,
    LatencyStats,
    ModelStatusEntry,
    MultimodalCapability,
    MultimodalRequest,
    MultimodalResponse,
    NliItem,
    NliRequest,
    NliResponse,
    RerankItem,
    RerankRequest,
    RerankResponse,
    TokenizeRequest,
    TokenizeResponse,
)
from worker_config import (
    BGE_M3_DOC_TEMPLATE_VERSION,
    BGE_M3_MODEL_ID,
    BGE_M3_QUERY_TEMPLATE_VERSION,
    BGE_RERANKER_V2_M3_MODEL_ID,
    ESTIMATED_MODEL_RAM_MB,
    MDEBERTA_NLI_MODEL_ID,
    PINNED_MODEL_REVISIONS,
    QWEN3_EMBEDDING_DOC_TEMPLATE_VERSION,
    QWEN3_EMBEDDING_MODEL_ID,
    QWEN3_EMBEDDING_QUERY_INSTRUCTION,
    QWEN3_EMBEDDING_QUERY_TEMPLATE_VERSION,
    QWEN3_RERANKER_DEFAULT_INSTRUCTION,
    QWEN3_RERANKER_MODEL_ID,
    QWEN3_RERANKER_PREFIX,
    QWEN3_RERANKER_SUFFIX,
    QWEN3_VL_EMBEDDING_MODEL_ID,
    QWEN3_VL_RERANKER_MODEL_ID,
    WorkerSettings,
    build_embedding_space_id,
    compute_template_hash,
    get_memory_snapshot,
    select_dtype,
)


class WorkerValidationError(ValueError):
    """Input or numerical invariant failure mapped to HTTP 422."""


class WorkerMemoryBudgetError(RuntimeError):
    """Insufficient RAM headroom for loading a model, mapped to HTTP 503."""


class WorkerUnsupportedError(NotImplementedError):
    """Optional dependency not installed or unsupported model, mapped to HTTP 501."""


def _clear_accelerator_cache() -> None:
    gc.collect()
    if hasattr(torch, "mps") and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        try:
            torch.mps.empty_cache()
        except Exception:
            pass
    if torch.cuda.is_available():
        try:
            torch.cuda.empty_cache()
        except Exception:
            pass


def _resolve_snapshot_revision(snapshot_path: Path, fallback_revision: str) -> str:
    """Extract exact 40-char commit SHA from HuggingFace local snapshot path."""
    candidate = snapshot_path.name
    if len(candidate) == 40 and all(ch in "0123456789abcdef" for ch in candidate.lower()):
        return candidate
    return fallback_revision


def _load_pretrained_with_dtype(loader: Any, path_or_id: str, dtype: torch.dtype, **kwargs: Any) -> Any:
    """Support both transformers v5 `dtype=` and v4 `torch_dtype=` cleanly."""
    try:
        return loader.from_pretrained(path_or_id, dtype=dtype, **kwargs)
    except TypeError:
        return loader.from_pretrained(path_or_id, torch_dtype=dtype, **kwargs)


def _last_token_pool(last_hidden_states: torch.Tensor, attention_mask: torch.Tensor) -> torch.Tensor:
    """Official Qwen3-Embedding last-valid-token pooling per model card [M01]."""
    left_padding = bool((attention_mask[:, -1].sum() == attention_mask.shape[0]).item())
    if left_padding:
        return last_hidden_states[:, -1]
    sequence_lengths = attention_mask.sum(dim=1) - 1
    batch_size = last_hidden_states.shape[0]
    return last_hidden_states[torch.arange(batch_size, device=last_hidden_states.device), sequence_lengths]


def _compute_latency_stats(samples: deque[float]) -> LatencyStats | None:
    if not samples:
        return None
    arr = np.asarray(samples, dtype=np.float64)
    return LatencyStats(
        count=int(arr.size),
        avg_ms=round(float(np.mean(arr)), 2),
        p50_ms=round(float(np.percentile(arr, 50)), 2),
        p95_ms=round(float(np.percentile(arr, 95)), 2),
        max_ms=round(float(np.max(arr)), 2),
    )


@dataclass
class LoadedModelEntry:
    """Container holding a live loaded model, tokenizer, and verified metadata."""

    model_id: str
    role: str
    resolved_revision: str
    tokenizer_revision: str
    chat_template_hash: str
    pooling: str | None
    dimensions: int | None
    score_type: str | None
    id2label: dict[str, str] | None
    dtype_str: str
    device: str
    load_time_ms: float
    embedding_space_id: str | None
    model: Any
    tokenizer: Any
    extra: dict[str, Any] = field(default_factory=dict)
    last_used_monotonic: float = field(default_factory=time.monotonic)


REGISTERED_TEXT_MODELS: dict[str, str] = {
    QWEN3_EMBEDDING_MODEL_ID: "embedding_text",
    BGE_M3_MODEL_ID: "embedding_text_comparison",
    QWEN3_RERANKER_MODEL_ID: "reranker_text",
    BGE_RERANKER_V2_M3_MODEL_ID: "reranker_text_comparison",
    MDEBERTA_NLI_MODEL_ID: "nli_triage",
}


class ModelRuntimeManager:
    """Thread-safe manager for local <=3B embedding, reranker, NLI, and multimodal models."""

    def __init__(self, settings: WorkerSettings) -> None:
        self.settings = settings
        self._lock = threading.RLock()
        self._loaded: dict[str, LoadedModelEntry] = {}
        self._latencies: dict[str, deque[float]] = {}
        self._inference_calls = 0

    def _post_inference_housekeeping(self) -> None:
        """Synchronize Metal MPS and periodically release intermediate cached buffers to prevent 16GB wedges."""
        self._inference_calls += 1
        if self.settings.device == "mps" and hasattr(torch, "mps"):
            try:
                torch.mps.synchronize()
                if self._inference_calls % 8 == 0:
                    torch.mps.empty_cache()
                else:
                    driver_mb = torch.mps.driver_allocated_memory() / (1024.0 * 1024.0)
                    if driver_mb > max(5120.0, self.settings.max_ram_budget_mb * 0.55):
                        torch.mps.empty_cache()
            except Exception:
                pass
        elif self.settings.device == "cuda" and torch.cuda.is_available():
            if self._inference_calls % 16 == 0:
                torch.cuda.empty_cache()

    def loaded_model_ids_lockfree(self) -> list[str]:
        """Return currently loaded model IDs without acquiring the inference lock (keeps /internal/health instant)."""
        return list(self._loaded.keys())

    def _record_latency(self, model_id: str, latency_ms: float) -> None:
        buf = self._latencies.setdefault(model_id, deque(maxlen=500))
        buf.append(latency_ms)

    def _ensure_memory_headroom(self, target_model_id: str) -> None:
        """Evict least-recently-used loaded models if estimated footprint would breach RAM budget."""
        needed_mb = float(ESTIMATED_MODEL_RAM_MB.get(target_model_id, 1500))
        budget_mb = self.settings.max_ram_budget_mb
        snap = get_memory_snapshot()
        rss_mb = float(snap["process_rss_mb"] or 0.0)
        avail_mb = float(snap["system_available_mb"] or 0.0)

        while (rss_mb + needed_mb > budget_mb or avail_mb < needed_mb * 0.8) and self._loaded:
            # Evict LRU model that is not the target.
            victim_id = min(
                (mid for mid in self._loaded if mid != target_model_id),
                key=lambda mid: self._loaded[mid].last_used_monotonic,
                default=None,
            )
            if victim_id is None:
                break
            self._evict_unlocked(victim_id)
            snap = get_memory_snapshot()
            rss_mb = float(snap["process_rss_mb"] or 0.0)
            avail_mb = float(snap["system_available_mb"] or 0.0)

        if rss_mb + needed_mb > budget_mb * 1.15:
            raise WorkerMemoryBudgetError(
                f"Loading {target_model_id} (~{needed_mb:.0f} MiB) exceeds worker RAM budget "
                f"({rss_mb:.0f} MiB RSS / {budget_mb:.0f} MiB budget)"
            )

    def _evict_unlocked(self, model_id: str) -> bool:
        entry = self._loaded.pop(model_id, None)
        if entry is None:
            return False
        entry.model = None
        entry.tokenizer = None
        entry.extra.clear()
        _clear_accelerator_cache()
        return True

    def evict_models(self, model_ids: list[str]) -> list[str]:
        """Explicitly unload specified models and reclaim device memory."""
        evicted: list[str] = []
        with self._lock:
            for model_id in model_ids:
                if self._evict_unlocked(model_id):
                    evicted.append(model_id)
        return evicted

    def _load_model_unlocked(self, model_id: str) -> LoadedModelEntry:
        if model_id in self._loaded:
            entry = self._loaded[model_id]
            entry.last_used_monotonic = time.monotonic()
            return entry

        if model_id not in REGISTERED_TEXT_MODELS:
            raise WorkerValidationError(
                f"Unsupported local model {model_id!r}. Supported models: {sorted(REGISTERED_TEXT_MODELS)}"
            )

        self._ensure_memory_headroom(model_id)
        pinned_rev = PINNED_MODEL_REVISIONS[model_id]
        t0 = time.perf_counter()

        ignore_patterns = [
            "onnx/*",
            "*.onnx",
            "*.onnx_data",
            "flax_model.msgpack",
            "tf_model.h5",
            "rust_model.ot",
        ]
        # Skip duplicate pytorch_model.bin on repos that ship safetensors; BGE-M3 requires pytorch_model.bin.
        if model_id != BGE_M3_MODEL_ID:
            ignore_patterns.append("pytorch_model.bin")
        else:
            ignore_patterns.append("colbert_linear.pt")

        snapshot_dir = Path(
            snapshot_download(
                repo_id=model_id,
                revision=pinned_rev,
                ignore_patterns=ignore_patterns,
            )
        )
        resolved_rev = _resolve_snapshot_revision(snapshot_dir, pinned_rev)
        device = self.settings.device

        if model_id == QWEN3_EMBEDDING_MODEL_ID:
            entry = self._load_qwen3_embedding(snapshot_dir, resolved_rev, device, t0)
        elif model_id == BGE_M3_MODEL_ID:
            entry = self._load_bge_m3(snapshot_dir, resolved_rev, device, t0)
        elif model_id == QWEN3_RERANKER_MODEL_ID:
            entry = self._load_qwen3_reranker(snapshot_dir, resolved_rev, device, t0)
        elif model_id == BGE_RERANKER_V2_M3_MODEL_ID:
            entry = self._load_bge_reranker(snapshot_dir, resolved_rev, device, t0)
        elif model_id == MDEBERTA_NLI_MODEL_ID:
            entry = self._load_mdeberta_nli(snapshot_dir, resolved_rev, device, t0)
        else:
            raise WorkerValidationError(f"No loader implemented for {model_id!r}")

        self._loaded[model_id] = entry
        return entry

    def _load_qwen3_embedding(
        self, snapshot_dir: Path, resolved_rev: str, device: str, t0: float
    ) -> LoadedModelEntry:
        # Verify official 1_Pooling/config.json specifies last-token pooling per [M01].
        pooling_cfg_path = snapshot_dir / "1_Pooling" / "config.json"
        if not pooling_cfg_path.exists():
            raise RuntimeError(f"Missing 1_Pooling/config.json in {snapshot_dir}")
        pooling_cfg = json.loads(pooling_cfg_path.read_text(encoding="utf-8"))
        if not pooling_cfg.get("pooling_mode_lasttoken", False):
            raise RuntimeError(
                f"Qwen3-Embedding checkpoint {resolved_rev} does not declare pooling_mode_lasttoken=true"
            )

        dtype = select_dtype(self.settings.device, force_fp32=False)
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot_dir), padding_side="left")
        model = _load_pretrained_with_dtype(AutoModel, str(snapshot_dir), dtype=dtype)
        model.to(device)
        model.eval()

        raw_dim = int(getattr(model.config, "hidden_size", 1024))
        template_hash = compute_template_hash(
            {
                "model_id": QWEN3_EMBEDDING_MODEL_ID,
                "pooling": "last_valid_token",
                "padding_side": tokenizer.padding_side,
                "eos_token": tokenizer.eos_token,
                "query_instruction": QWEN3_EMBEDDING_QUERY_INSTRUCTION,
                "query_template_version": QWEN3_EMBEDDING_QUERY_TEMPLATE_VERSION,
                "document_template_version": QWEN3_EMBEDDING_DOC_TEMPLATE_VERSION,
                "chat_template": getattr(tokenizer, "chat_template", None),
            }
        )
        space_id = build_embedding_space_id(
            model_id=QWEN3_EMBEDDING_MODEL_ID,
            model_revision=resolved_rev,
            dimensions=raw_dim,
            pooling="last_valid_token",
            query_template_version=QWEN3_EMBEDDING_QUERY_TEMPLATE_VERSION,
            document_template_version=QWEN3_EMBEDDING_DOC_TEMPLATE_VERSION,
        )
        return LoadedModelEntry(
            model_id=QWEN3_EMBEDDING_MODEL_ID,
            role="embedding_text",
            resolved_revision=resolved_rev,
            tokenizer_revision=resolved_rev,
            chat_template_hash=template_hash,
            pooling="last_valid_token",
            dimensions=raw_dim,
            score_type=None,
            id2label=None,
            dtype_str=str(dtype).replace("torch.", ""),
            device=device,
            load_time_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            embedding_space_id=space_id,
            model=model,
            tokenizer=tokenizer,
        )

    def _load_bge_m3(
        self, snapshot_dir: Path, resolved_rev: str, device: str, t0: float
    ) -> LoadedModelEntry:
        dtype = select_dtype(self.settings.device, force_fp32=False)
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot_dir))
        model = _load_pretrained_with_dtype(AutoModel, str(snapshot_dir), dtype=dtype)
        model.to(device)
        model.eval()

        raw_dim = int(getattr(model.config, "hidden_size", 1024))
        sparse_linear: torch.nn.Linear | None = None
        sparse_path = snapshot_dir / "sparse_linear.pt"
        if sparse_path.exists():
            state = torch.load(str(sparse_path), map_location="cpu", weights_only=True)
            linear = torch.nn.Linear(raw_dim, 1)
            linear.load_state_dict(state)
            linear.to(device=device, dtype=torch.float32)
            linear.eval()
            sparse_linear = linear

        template_hash = compute_template_hash(
            {
                "model_id": BGE_M3_MODEL_ID,
                "pooling": "cls_token",
                "query_instruction": None,
                "query_template_version": BGE_M3_QUERY_TEMPLATE_VERSION,
                "document_template_version": BGE_M3_DOC_TEMPLATE_VERSION,
                "has_sparse_linear": sparse_linear is not None,
            }
        )
        space_id = build_embedding_space_id(
            model_id=BGE_M3_MODEL_ID,
            model_revision=resolved_rev,
            dimensions=raw_dim,
            pooling="cls_token",
            query_template_version=BGE_M3_QUERY_TEMPLATE_VERSION,
            document_template_version=BGE_M3_DOC_TEMPLATE_VERSION,
        )
        return LoadedModelEntry(
            model_id=BGE_M3_MODEL_ID,
            role="embedding_text_comparison",
            resolved_revision=resolved_rev,
            tokenizer_revision=resolved_rev,
            chat_template_hash=template_hash,
            pooling="cls_token",
            dimensions=raw_dim,
            score_type=None,
            id2label=None,
            dtype_str=str(dtype).replace("torch.", ""),
            device=device,
            load_time_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            embedding_space_id=space_id,
            model=model,
            tokenizer=tokenizer,
            extra={"sparse_linear": sparse_linear},
        )

    def _load_qwen3_reranker(
        self, snapshot_dir: Path, resolved_rev: str, device: str, t0: float
    ) -> LoadedModelEntry:
        dtype = select_dtype(self.settings.device, force_fp32=False)
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot_dir), padding_side="left")
        if tokenizer.pad_token_id is None:
            tokenizer.pad_token = tokenizer.eos_token
        model = _load_pretrained_with_dtype(AutoModelForCausalLM, str(snapshot_dir), dtype=dtype)
        model.to(device)
        model.eval()

        token_true_id = tokenizer.convert_tokens_to_ids("yes")
        token_false_id = tokenizer.convert_tokens_to_ids("no")
        if not isinstance(token_true_id, int) or not isinstance(token_false_id, int) or token_true_id < 0 or token_false_id < 0:
            raise RuntimeError("Failed to resolve 'yes'/'no' token IDs for Qwen3-Reranker-0.6B")

        prefix_tokens = tokenizer.encode(QWEN3_RERANKER_PREFIX, add_special_tokens=False)
        suffix_tokens = tokenizer.encode(QWEN3_RERANKER_SUFFIX, add_special_tokens=False)
        template_hash = compute_template_hash(
            {
                "model_id": QWEN3_RERANKER_MODEL_ID,
                "prefix": QWEN3_RERANKER_PREFIX,
                "suffix": QWEN3_RERANKER_SUFFIX,
                "default_instruction": QWEN3_RERANKER_DEFAULT_INSTRUCTION,
                "token_true_id": token_true_id,
                "token_false_id": token_false_id,
                "chat_template": getattr(tokenizer, "chat_template", None),
            }
        )
        return LoadedModelEntry(
            model_id=QWEN3_RERANKER_MODEL_ID,
            role="reranker_text",
            resolved_revision=resolved_rev,
            tokenizer_revision=resolved_rev,
            chat_template_hash=template_hash,
            pooling=None,
            dimensions=None,
            score_type="raw_logit_difference",
            id2label=None,
            dtype_str=str(dtype).replace("torch.", ""),
            device=device,
            load_time_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            embedding_space_id=None,
            model=model,
            tokenizer=tokenizer,
            extra={
                "token_true_id": token_true_id,
                "token_false_id": token_false_id,
                "prefix_tokens": prefix_tokens,
                "suffix_tokens": suffix_tokens,
            },
        )

    def _load_bge_reranker(
        self, snapshot_dir: Path, resolved_rev: str, device: str, t0: float
    ) -> LoadedModelEntry:
        dtype = select_dtype(self.settings.device, force_fp32=False)
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot_dir))
        model = _load_pretrained_with_dtype(
            AutoModelForSequenceClassification, str(snapshot_dir), dtype=dtype
        )
        model.to(device)
        model.eval()

        template_hash = compute_template_hash(
            {
                "model_id": BGE_RERANKER_V2_M3_MODEL_ID,
                "architecture": getattr(model.config, "architectures", []),
                "score_type": "cross_encoder_logit",
            }
        )
        return LoadedModelEntry(
            model_id=BGE_RERANKER_V2_M3_MODEL_ID,
            role="reranker_text_comparison",
            resolved_revision=resolved_rev,
            tokenizer_revision=resolved_rev,
            chat_template_hash=template_hash,
            pooling=None,
            dimensions=None,
            score_type="cross_encoder_logit",
            id2label=None,
            dtype_str=str(dtype).replace("torch.", ""),
            device=device,
            load_time_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            embedding_space_id=None,
            model=model,
            tokenizer=tokenizer,
        )

    def _load_mdeberta_nli(
        self, snapshot_dir: Path, resolved_rev: str, device: str, t0: float
    ) -> LoadedModelEntry:
        # Force float32 for DeBERTa-v3 disentangled attention numerical safety on MPS/CPU/CUDA.
        dtype = torch.float32
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot_dir))
        model = _load_pretrained_with_dtype(
            AutoModelForSequenceClassification, str(snapshot_dir), dtype=dtype
        )
        model.to(device)
        model.eval()

        raw_id2label = getattr(model.config, "id2label", None)
        if not isinstance(raw_id2label, dict) or not raw_id2label:
            raise RuntimeError(f"Model {MDEBERTA_NLI_MODEL_ID} missing model.config.id2label")

        id2label_str = {str(k): str(v) for k, v in raw_id2label.items()}
        normalized_map: dict[int, Literal["entailment", "contradiction", "neutral"]] = {}
        for k, v in raw_id2label.items():
            idx = int(k)
            lbl = str(v).strip().lower()
            if lbl in ("entailment", "contradiction", "neutral"):
                normalized_map[idx] = lbl  # type: ignore[assignment]

        required = {"entailment", "contradiction", "neutral"}
        if set(normalized_map.values()) != required:
            raise RuntimeError(
                f"Dynamic id2label for {MDEBERTA_NLI_MODEL_ID} missing required labels: {id2label_str}"
            )

        template_hash = compute_template_hash(
            {
                "model_id": MDEBERTA_NLI_MODEL_ID,
                "id2label": id2label_str,
            }
        )
        return LoadedModelEntry(
            model_id=MDEBERTA_NLI_MODEL_ID,
            role="nli_triage",
            resolved_revision=resolved_rev,
            tokenizer_revision=resolved_rev,
            chat_template_hash=template_hash,
            pooling=None,
            dimensions=None,
            score_type="nli_probabilities",
            id2label=id2label_str,
            dtype_str=str(dtype).replace("torch.", ""),
            device=device,
            load_time_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            embedding_space_id=None,
            model=model,
            tokenizer=tokenizer,
            extra={"normalized_id2label": normalized_map},
        )

    def preload(self, model_ids: list[str]) -> list[ModelStatusEntry]:
        """Preload one or more local models into memory."""
        with self._lock:
            for model_id in model_ids:
                self._load_model_unlocked(model_id)
            return [entry for entry in self.list_models() if entry.model_id in set(model_ids)]

    def embed(self, req: EmbedRequest) -> EmbedResponse:
        """Compute real normalized dense embeddings (and optional BGE-M3 sparse lexical weights)."""
        if req.model not in (QWEN3_EMBEDDING_MODEL_ID, BGE_M3_MODEL_ID):
            raise WorkerValidationError(
                f"Model {req.model!r} is not a text embedding model. "
                f"Allowed: {[QWEN3_EMBEDDING_MODEL_ID, BGE_M3_MODEL_ID]}"
            )
        for idx, text in enumerate(req.texts):
            if not text or not text.strip():
                raise WorkerValidationError(f"Empty or whitespace-only text at index {idx} is forbidden")

        t0 = time.perf_counter()
        with self._lock:
            entry = self._load_model_unlocked(req.model)
            tokenizer = entry.tokenizer
            model = entry.model
            device = entry.device
            raw_dim = int(entry.dimensions or 1024)

            if req.truncate_dim is not None and req.truncate_dim > raw_dim:
                raise WorkerValidationError(
                    f"truncate_dim={req.truncate_dim} exceeds model raw dimension {raw_dim}"
                )

            if req.model == QWEN3_EMBEDDING_MODEL_ID:
                if req.return_sparse:
                    raise WorkerValidationError(
                        "return_sparse=True is only supported for BAAI/bge-m3 learned lexical weights"
                    )
                query_tpl_ver = QWEN3_EMBEDDING_QUERY_TEMPLATE_VERSION
                doc_tpl_ver = QWEN3_EMBEDDING_DOC_TEMPLATE_VERSION
                instruction = req.instruction or QWEN3_EMBEDDING_QUERY_INSTRUCTION
                if req.role == "query":
                    prepared_texts = [f"Instruct: {instruction}\nQuery: {text}" for text in req.texts]
                else:
                    # Document side NEVER receives query instruction per [M01] & Spec 9.3.1.
                    prepared_texts = list(req.texts)
                pooling: Literal["last_valid_token", "cls_token"] = "last_valid_token"
            else:
                # BAAI/bge-m3 uses NO query instruction per [M06].
                query_tpl_ver = BGE_M3_QUERY_TEMPLATE_VERSION
                doc_tpl_ver = BGE_M3_DOC_TEMPLATE_VERSION
                prepared_texts = list(req.texts)
                pooling = "cls_token"

            # Exact token counting before truncation so overlong inputs are NEVER hidden.
            untruncated = tokenizer(
                prepared_texts,
                padding=False,
                truncation=False,
                add_special_tokens=True,
            )
            token_counts = [len(ids) for ids in untruncated["input_ids"]]
            truncated_indices = [i for i, n in enumerate(token_counts) if n > req.max_input_tokens]
            if req.reject_overlong and truncated_indices:
                raise WorkerValidationError(
                    f"Inputs at indices {truncated_indices} exceed max_input_tokens={req.max_input_tokens}; "
                    "chunk with parent_id before indexing per Spec 9.3.2"
                )

            all_vectors: list[list[float]] = []
            all_raw_norms: list[float] = []
            all_sparse: list[dict[str, float]] | None = [] if req.return_sparse else None
            batch_size = max(1, self.settings.default_batch_size)
            special_ids = set(tokenizer.all_special_ids)

            with torch.inference_mode():
                for start in range(0, len(prepared_texts), batch_size):
                    chunk = prepared_texts[start : start + batch_size]
                    encoded = tokenizer(
                        chunk,
                        padding=True,
                        truncation=True,
                        max_length=req.max_input_tokens,
                        return_tensors="pt",
                    )
                    encoded_dev = {k: v.to(device) for k, v in encoded.items()}
                    outputs = model(**encoded_dev)
                    hidden = outputs.last_hidden_state

                    if pooling == "last_valid_token":
                        pooled = _last_token_pool(hidden, encoded_dev["attention_mask"]).float()
                    else:
                        pooled = hidden[:, 0].float()

                    if not bool(torch.isfinite(pooled).all().item()):
                        raise WorkerValidationError("Model produced non-finite embedding values")

                    raw_norms = torch.linalg.vector_norm(pooled, ord=2, dim=1)
                    if not bool(torch.isfinite(raw_norms).all().item()):
                        raise WorkerValidationError("Non-finite embedding norm detected")

                    for local_idx, norm_val in enumerate(raw_norms.tolist()):
                        if norm_val < req.min_norm:
                            raise WorkerValidationError(
                                f"Embedding raw norm {norm_val:.3e} < min_norm {req.min_norm:.3e} "
                                f"at index {start + local_idx}; refusing near-zero vector"
                            )
                        all_raw_norms.append(float(norm_val))

                    if req.normalize:
                        vectors_t = F.normalize(pooled, p=2, dim=1)
                    else:
                        vectors_t = pooled

                    if req.truncate_dim is not None and req.truncate_dim < raw_dim:
                        sliced = vectors_t[:, : req.truncate_dim]
                        sliced_norms = torch.linalg.vector_norm(sliced, ord=2, dim=1)
                        for local_idx, s_norm in enumerate(sliced_norms.tolist()):
                            if not math.isfinite(s_norm) or s_norm < req.min_norm:
                                raise WorkerValidationError(
                                    f"MRL truncated vector norm {s_norm:.3e} invalid at index {start + local_idx}"
                                )
                        vectors_t = F.normalize(sliced, p=2, dim=1) if req.normalize else sliced

                    if req.normalize:
                        final_norms = torch.linalg.vector_norm(vectors_t, ord=2, dim=1)
                        if not bool(torch.allclose(final_norms, torch.ones_like(final_norms), atol=1e-3)):
                            raise WorkerValidationError("Post-normalization unit-norm check failed")

                    if not bool(torch.isfinite(vectors_t).all().item()):
                        raise WorkerValidationError("Post-processing produced non-finite embedding values")

                    all_vectors.extend(vectors_t.cpu().numpy().astype(np.float32).tolist())

                    if all_sparse is not None:
                        sparse_linear = entry.extra.get("sparse_linear")
                        if sparse_linear is None:
                            raise WorkerUnsupportedError(
                                "BGE-M3 sparse_linear.pt weights not found in checkpoint"
                            )
                        weights_t = torch.relu(sparse_linear(hidden.float())).squeeze(-1).cpu()
                        input_ids_cpu = encoded["input_ids"].cpu()
                        attn_cpu = encoded["attention_mask"].cpu()
                        for row_idx in range(input_ids_cpu.shape[0]):
                            token_weights: dict[str, float] = {}
                            ids_row = input_ids_cpu[row_idx].tolist()
                            mask_row = attn_cpu[row_idx].tolist()
                            w_row = weights_t[row_idx].tolist()
                            for tid, m, w in zip(ids_row, mask_row, w_row):
                                if m == 0 or tid in special_ids or w <= 0.0:
                                    continue
                                tok = tokenizer.convert_ids_to_tokens(tid)
                                if not tok:
                                    continue
                                prev = token_weights.get(tok, 0.0)
                                if w > prev:
                                    token_weights[tok] = round(float(w), 6)
                            all_sparse.append(token_weights)

            effective_dim = req.truncate_dim or raw_dim
            space_id = build_embedding_space_id(
                model_id=entry.model_id,
                model_revision=entry.resolved_revision,
                dimensions=effective_dim,
                pooling=pooling,
                query_template_version=query_tpl_ver,
                document_template_version=doc_tpl_ver,
            )
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self._record_latency(entry.model_id, latency_ms)
            self._post_inference_housekeeping()

            return EmbedResponse(
                request_id=req.request_id,
                model_id=entry.model_id,
                model_revision=entry.resolved_revision,
                tokenizer_revision=entry.tokenizer_revision,
                chat_template_hash=entry.chat_template_hash,
                embedding_space_id=space_id,
                pooling=pooling,
                role=req.role,
                query_template_version=query_tpl_ver,
                document_template_version=doc_tpl_ver,
                dimensions=effective_dim,
                raw_dimensions=raw_dim,
                normalize=req.normalize,
                dtype=entry.dtype_str,
                device=entry.device,
                vectors=all_vectors,
                raw_norms=all_raw_norms,
                token_counts=token_counts,
                truncated_indices=truncated_indices,
                sparse_type="bge_m3_learned_lexical" if all_sparse is not None else None,
                sparse_weights=all_sparse,
                latency_ms=latency_ms,
            )

    def rerank(self, req: RerankRequest) -> RerankResponse:
        """Compute true cross-encoder relevance scores with deterministic (-score, id) ordering."""
        if req.model not in (QWEN3_RERANKER_MODEL_ID, BGE_RERANKER_V2_M3_MODEL_ID):
            raise WorkerValidationError(
                f"Model {req.model!r} is not a reranker model. "
                f"Allowed: {[QWEN3_RERANKER_MODEL_ID, BGE_RERANKER_V2_M3_MODEL_ID]}"
            )
        if not req.query.strip():
            raise WorkerValidationError("Rerank query must not be empty or whitespace")

        t0 = time.perf_counter()
        with self._lock:
            entry = self._load_model_unlocked(req.model)
            if req.model == QWEN3_RERANKER_MODEL_ID:
                items, truncated_ids = self._rerank_qwen3(entry, req)
                score_type: Literal["raw_logit_difference", "cross_encoder_logit"] = "raw_logit_difference"
            else:
                items, truncated_ids = self._rerank_bge(entry, req)
                score_type = "cross_encoder_logit"

            # Deterministic tie-break by candidate ID per Spec 9.4.1.
            items.sort(key=lambda item: (-item.raw_score, item.id))
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self._record_latency(entry.model_id, latency_ms)
            self._post_inference_housekeeping()

            return RerankResponse(
                request_id=req.request_id,
                role=req.role,
                model_id=entry.model_id,
                model_revision=entry.resolved_revision,
                tokenizer_revision=entry.tokenizer_revision,
                template_hash=entry.chat_template_hash,
                score_type=score_type,
                items=items,
                truncated_ids=truncated_ids,
                dtype=entry.dtype_str,
                device=entry.device,
                latency_ms=latency_ms,
            )

    def _rerank_qwen3(
        self, entry: LoadedModelEntry, req: RerankRequest
    ) -> tuple[list[RerankItem], list[str]]:
        tokenizer = entry.tokenizer
        model = entry.model
        device = entry.device
        prefix_tokens: list[int] = entry.extra["prefix_tokens"]
        suffix_tokens: list[int] = entry.extra["suffix_tokens"]
        token_true_id: int = entry.extra["token_true_id"]
        token_false_id: int = entry.extra["token_false_id"]

        instruction = req.instruction or QWEN3_RERANKER_DEFAULT_INSTRUCTION
        max_pair_tokens = req.budget.max_pair_tokens
        max_body_tokens = max(16, max_pair_tokens - len(prefix_tokens) - len(suffix_tokens))

        formatted_pairs = [
            f"<Instruct>: {instruction}\n<Query>: {req.query}\n<Document>: {cand.text}"
            for cand in req.candidates
        ]

        # Measure full un-truncated token length for honest truncated_ids reporting.
        raw_encoded = tokenizer(
            formatted_pairs,
            padding=False,
            truncation=False,
            add_special_tokens=False,
        )

        prepared_input_ids: list[list[int]] = []
        pair_token_counts: list[int] = []
        truncated_flags: list[bool] = []
        truncated_ids: list[str] = []

        for cand, body_ids in zip(req.candidates, raw_encoded["input_ids"]):
            full_len = len(prefix_tokens) + len(body_ids) + len(suffix_tokens)
            pair_token_counts.append(full_len)
            is_trunc = len(body_ids) > max_body_tokens
            truncated_flags.append(is_trunc)
            if is_trunc:
                truncated_ids.append(cand.id)
                body_ids = body_ids[:max_body_tokens]
            prepared_input_ids.append(prefix_tokens + body_ids + suffix_tokens)

        items: list[RerankItem] = []
        batch_size = max(1, min(self.settings.default_batch_size, 8))

        with torch.inference_mode():
            for start in range(0, len(prepared_input_ids), batch_size):
                batch_ids = prepared_input_ids[start : start + batch_size]
                padded = tokenizer.pad(
                    {"input_ids": batch_ids},
                    padding=True,
                    return_tensors="pt",
                )
                padded_dev = {k: v.to(device) for k, v in padded.items()}
                logits = model(**padded_dev).logits[:, -1, :].float()
                yes_logits = logits[:, token_true_id]
                no_logits = logits[:, token_false_id]
                diffs = yes_logits - no_logits
                sigmoids = torch.sigmoid(diffs)

                if not bool(torch.isfinite(diffs).all().item()):
                    raise WorkerValidationError("Qwen3-Reranker produced non-finite logit differences")

                for offset, (y_val, n_val, diff_val, sig_val) in enumerate(
                    zip(yes_logits.tolist(), no_logits.tolist(), diffs.tolist(), sigmoids.tolist())
                ):
                    idx = start + offset
                    cand = req.candidates[idx]
                    items.append(
                        RerankItem(
                            id=cand.id,
                            raw_score=float(diff_val),
                            sigmoid_score=float(sig_val) if req.include_sigmoid else None,
                            yes_logit=float(y_val),
                            no_logit=float(n_val),
                            truncated=truncated_flags[idx],
                            pair_tokens=pair_token_counts[idx],
                        )
                    )

        return items, truncated_ids

    def _rerank_bge(
        self, entry: LoadedModelEntry, req: RerankRequest
    ) -> tuple[list[RerankItem], list[str]]:
        tokenizer = entry.tokenizer
        model = entry.model
        device = entry.device
        max_pair_tokens = req.budget.max_pair_tokens

        queries = [req.query for _ in req.candidates]
        docs = [cand.text for cand in req.candidates]
        raw_encoded = tokenizer(queries, docs, padding=False, truncation=False)
        pair_token_counts = [len(ids) for ids in raw_encoded["input_ids"]]
        truncated_flags = [n > max_pair_tokens for n in pair_token_counts]
        truncated_ids = [cand.id for cand, is_t in zip(req.candidates, truncated_flags) if is_t]

        items: list[RerankItem] = []
        batch_size = max(1, min(self.settings.default_batch_size, 8))
        with torch.inference_mode():
            for start in range(0, len(req.candidates), batch_size):
                encoded = tokenizer(
                    queries[start : start + batch_size],
                    docs[start : start + batch_size],
                    padding=True,
                    truncation=True,
                    max_length=max_pair_tokens,
                    return_tensors="pt",
                )
                encoded_dev = {k: v.to(device) for k, v in encoded.items()}
                logits = model(**encoded_dev).logits.squeeze(-1).float()
                if logits.ndim == 0:
                    logits = logits.unsqueeze(0)
                if not bool(torch.isfinite(logits).all().item()):
                    raise WorkerValidationError("bge-reranker-v2-m3 produced non-finite logits")
                sigmoids = torch.sigmoid(logits)
                for offset, (raw_val, sig_val) in enumerate(zip(logits.tolist(), sigmoids.tolist())):
                    idx = start + offset
                    cand = req.candidates[idx]
                    items.append(
                        RerankItem(
                            id=cand.id,
                            raw_score=float(raw_val),
                            sigmoid_score=float(sig_val) if req.include_sigmoid else None,
                            yes_logit=None,
                            no_logit=None,
                            truncated=truncated_flags[idx],
                            pair_tokens=pair_token_counts[idx],
                        )
                    )
        return items, truncated_ids

    def nli(self, req: NliRequest) -> NliResponse:
        """Run multilingual NLI triage using dynamic model.config.id2label (never hardcoded order)."""
        if req.model != MDEBERTA_NLI_MODEL_ID:
            raise WorkerValidationError(
                f"Model {req.model!r} is not a supported NLI model. Allowed: {[MDEBERTA_NLI_MODEL_ID]}"
            )
        t0 = time.perf_counter()
        with self._lock:
            entry = self._load_model_unlocked(req.model)
            tokenizer = entry.tokenizer
            model = entry.model
            device = entry.device
            norm_id2label: dict[int, Literal["entailment", "contradiction", "neutral"]] = entry.extra[
                "normalized_id2label"
            ]

            premises = [pair.premise for pair in req.pairs]
            hypotheses = [pair.hypothesis for pair in req.pairs]
            raw_encoded = tokenizer(premises, hypotheses, padding=False, truncation=False)
            pair_token_counts = [len(ids) for ids in raw_encoded["input_ids"]]
            truncated_flags = [n > req.max_tokens for n in pair_token_counts]
            truncated_ids = [pair.id for pair, is_t in zip(req.pairs, truncated_flags) if is_t]

            items: list[NliItem] = []
            batch_size = max(1, min(self.settings.default_batch_size, 16))
            with torch.inference_mode():
                for start in range(0, len(req.pairs), batch_size):
                    encoded = tokenizer(
                        premises[start : start + batch_size],
                        hypotheses[start : start + batch_size],
                        padding=True,
                        truncation=True,
                        max_length=req.max_tokens,
                        return_tensors="pt",
                    )
                    encoded_dev = {k: v.to(device) for k, v in encoded.items()}
                    logits = model(**encoded_dev).logits.float()
                    if not bool(torch.isfinite(logits).all().item()):
                        raise WorkerValidationError("NLI model produced non-finite logits")
                    probs = torch.softmax(logits, dim=-1)

                    for offset in range(logits.shape[0]):
                        idx = start + offset
                        pair = req.pairs[idx]
                        row_logits = logits[offset].tolist()
                        row_probs = probs[offset].tolist()

                        mapped_probs: dict[Literal["entailment", "contradiction", "neutral"], float] = {}
                        mapped_logits: dict[Literal["entailment", "contradiction", "neutral"], float] = {}
                        for class_idx, label_name in norm_id2label.items():
                            mapped_probs[label_name] = float(row_probs[class_idx])
                            mapped_logits[label_name] = float(row_logits[class_idx])

                        best_label = max(mapped_probs.items(), key=lambda kv: kv[1])[0]
                        items.append(
                            NliItem(
                                id=pair.id,
                                label=best_label,
                                probabilities=mapped_probs,
                                logits=mapped_logits,
                                truncated=truncated_flags[idx],
                                pair_tokens=pair_token_counts[idx],
                            )
                        )

            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            self._record_latency(entry.model_id, latency_ms)
            self._post_inference_housekeeping()

            return NliResponse(
                request_id=req.request_id,
                model_id=entry.model_id,
                model_revision=entry.resolved_revision,
                tokenizer_revision=entry.tokenizer_revision,
                id2label_raw=entry.id2label or {},
                items=items,
                truncated_ids=truncated_ids,
                dtype=entry.dtype_str,
                device=entry.device,
                latency_ms=latency_ms,
            )

    def tokenize(self, req: TokenizeRequest) -> TokenizeResponse:
        """Exact tokenizer count using the loaded HuggingFace tokenizer for MATH-079 pre-checks."""
        with self._lock:
            entry = self._load_model_unlocked(req.model)
            encoded = entry.tokenizer(
                req.texts,
                padding=False,
                truncation=False,
                add_special_tokens=req.add_special_tokens,
            )
            counts = [len(ids) for ids in encoded["input_ids"]]
            return TokenizeResponse(
                model_id=entry.model_id,
                model_revision=entry.resolved_revision,
                tokenizer_revision=entry.tokenizer_revision,
                token_counts=counts,
                total_tokens=sum(counts),
            )

    def _probe_multimodal_capabilities(self) -> list[MultimodalCapability]:
        snap = get_memory_snapshot()
        avail_mb = float(snap["system_available_mb"] or 0.0)
        budget_mb = self.settings.max_ram_budget_mb

        specs = [
            ("vl_embed", QWEN3_VL_EMBEDDING_MODEL_ID, PINNED_MODEL_REVISIONS[QWEN3_VL_EMBEDDING_MODEL_ID], 4600, ["qwen_vl_utils", "PIL"]),
            ("vl_rerank", QWEN3_VL_RERANKER_MODEL_ID, PINNED_MODEL_REVISIONS[QWEN3_VL_RERANKER_MODEL_ID], 4600, ["qwen_vl_utils", "PIL"]),
            ("asr_whisper", "openai/whisper-large-v3-turbo", None, 2200, ["faster_whisper"]),
            ("ocr", "PaddleOCR/PP-OCRv5", None, 900, ["rapidocr_onnxruntime"]),
        ]

        results: list[MultimodalCapability] = []
        for adapter, model_id, rev, est_mb, pkgs in specs:
            missing = [pkg for pkg in pkgs if importlib.util.find_spec(pkg) is None]
            deps_ok = len(missing) == 0
            fits = est_mb <= budget_mb and est_mb <= avail_mb * 1.1
            loaded = model_id in self._loaded
            if loaded:
                status: Literal["ready_loaded", "ready_lazy", "missing_optional_deps", "over_memory_budget"] = "ready_loaded"
            elif not deps_ok:
                status = "missing_optional_deps"
            elif not fits:
                status = "over_memory_budget"
            else:
                status = "ready_lazy"

            results.append(
                MultimodalCapability(
                    adapter=adapter,
                    model_id=model_id,
                    pinned_revision=rev,
                    estimated_ram_mb=est_mb,
                    dependencies_available=deps_ok,
                    missing_packages=missing,
                    fits_memory_budget=fits,
                    loaded=loaded,
                    status=status,
                )
            )
        return results

    def multimodal(self, req: MultimodalRequest) -> MultimodalResponse:
        """Multimodal probe and guarded on-demand adapters (never returning fabricated vectors/text)."""
        t0 = time.perf_counter()
        if req.operation == "probe":
            caps = self._probe_multimodal_capabilities()
            return MultimodalResponse(
                request_id=req.request_id,
                operation="probe",
                capabilities=caps,
                metadata=req.metadata,
                device=self.settings.device,
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        caps = {cap.adapter: cap for cap in self._probe_multimodal_capabilities()}
        cap = caps[req.operation]
        if not cap.dependencies_available:
            raise WorkerUnsupportedError(
                f"Multimodal adapter '{req.operation}' ({cap.model_id}) requires optional packages "
                f"{cap.missing_packages}. Install via `uv sync --extra multimodal`."
            )
        if not cap.fits_memory_budget:
            raise WorkerMemoryBudgetError(
                f"Multimodal adapter '{req.operation}' ({cap.model_id}, ~{cap.estimated_ram_mb} MiB) "
                f"exceeds available RAM budget ({self.settings.max_ram_budget_mb:.0f} MiB)."
            )

        # Real guarded execution paths when optional multimodal packages are installed.
        if req.operation == "asr_whisper":
            if not req.media_path:
                raise WorkerValidationError("asr_whisper requires media_path pointing to an audio file")
            media_file = Path(req.media_path)
            if not media_file.exists():
                raise WorkerValidationError(f"Audio file not found: {req.media_path}")
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]

            model_name = req.model or "large-v3-turbo"
            whisper = WhisperModel(model_name, device="cpu", compute_type="int8")
            segments_iter, info = whisper.transcribe(str(media_file))
            segments = [
                {"t_start": float(seg.start), "t_end": float(seg.end), "text": seg.text.strip()}
                for seg in segments_iter
            ]
            transcript = " ".join(s["text"] for s in segments if s["text"])
            return MultimodalResponse(
                request_id=req.request_id,
                operation="asr_whisper",
                model_id=model_name,
                model_revision=getattr(info, "language", None),
                metadata=req.metadata,
                transcript=transcript,
                segments=segments,
                device="cpu",
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        if req.operation == "ocr":
            if not req.media_path:
                raise WorkerValidationError("ocr requires media_path pointing to an image file")
            media_file = Path(req.media_path)
            if not media_file.exists():
                raise WorkerValidationError(f"Image file not found: {req.media_path}")
            from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]

            engine = RapidOCR()
            result, _ = engine(str(media_file))
            blocks = [
                {"bbox": item[0], "text": str(item[1]), "ocr_confidence": float(item[2])}
                for item in (result or [])
            ]
            return MultimodalResponse(
                request_id=req.request_id,
                operation="ocr",
                model_id=req.model or "PaddleOCR/PP-OCRv5",
                metadata=req.metadata,
                ocr_blocks=blocks,
                device="cpu",
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        # Qwen3-VL-Embedding-2B / Qwen3-VL-Reranker-2B require separate VL space per Spec 9.11.
        raise WorkerUnsupportedError(
            f"On-demand multimodal execution for '{req.operation}' ({cap.model_id}) is guarded; "
            "verify host RAM headroom >= 8 GiB free and install `uv sync --extra multimodal` before enabling."
        )

    def list_models(self) -> list[ModelStatusEntry]:
        """Return metadata, resolved revisions, and latency stats for all registered models."""
        with self._lock:
            entries: list[ModelStatusEntry] = []
            for model_id, role in REGISTERED_TEXT_MODELS.items():
                loaded_entry = self._loaded.get(model_id)
                entries.append(
                    ModelStatusEntry(
                        model_id=model_id,
                        role=role,
                        pinned_revision=PINNED_MODEL_REVISIONS[model_id],
                        resolved_revision=loaded_entry.resolved_revision if loaded_entry else None,
                        tokenizer_revision=loaded_entry.tokenizer_revision if loaded_entry else None,
                        chat_template_hash=loaded_entry.chat_template_hash if loaded_entry else None,
                        pooling=loaded_entry.pooling if loaded_entry else None,
                        dimensions=loaded_entry.dimensions if loaded_entry else None,
                        score_type=loaded_entry.score_type if loaded_entry else None,
                        id2label=loaded_entry.id2label if loaded_entry else None,
                        dtype=loaded_entry.dtype_str if loaded_entry else None,
                        device=loaded_entry.device if loaded_entry else self.settings.device,
                        loaded=loaded_entry is not None,
                        estimated_ram_mb=ESTIMATED_MODEL_RAM_MB.get(model_id, 1500),
                        load_time_ms=loaded_entry.load_time_ms if loaded_entry else None,
                        embedding_space_id=loaded_entry.embedding_space_id if loaded_entry else None,
                        latency_stats=_compute_latency_stats(self._latencies.get(model_id, deque())),
                    )
                )
            return entries
