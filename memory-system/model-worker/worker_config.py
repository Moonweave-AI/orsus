"""Configuration, pinned model revisions, device detection, and memory budgets."""

from __future__ import annotations

import hashlib
import json
import os
import platform
import sys
from dataclasses import dataclass
from typing import Literal

import psutil
import torch

DeviceKind = Literal["cuda", "mps", "cpu"]

QWEN3_EMBEDDING_MODEL_ID = "Qwen/Qwen3-Embedding-0.6B"
QWEN3_RERANKER_MODEL_ID = "Qwen/Qwen3-Reranker-0.6B"
MDEBERTA_NLI_MODEL_ID = "MoritzLaurer/mDeBERTa-v3-base-mnli-xnli"
BGE_M3_MODEL_ID = "BAAI/bge-m3"
BGE_RERANKER_V2_M3_MODEL_ID = "BAAI/bge-reranker-v2-m3"
QWEN3_VL_EMBEDDING_MODEL_ID = "Qwen/Qwen3-VL-Embedding-2B"
QWEN3_VL_RERANKER_MODEL_ID = "Qwen/Qwen3-VL-Reranker-2B"

# Exact commit SHAs resolved from HuggingFace Hub API on 2026-12-09.
PINNED_MODEL_REVISIONS: dict[str, str] = {
    QWEN3_EMBEDDING_MODEL_ID: "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3",
    QWEN3_RERANKER_MODEL_ID: "e61197ed45024b0ed8a2d74b80b4d909f1255473",
    MDEBERTA_NLI_MODEL_ID: "8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c",
    BGE_M3_MODEL_ID: "5617a9f61b028005a4858fdac845db406aefb181",
    BGE_RERANKER_V2_M3_MODEL_ID: "953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e",
    QWEN3_VL_EMBEDDING_MODEL_ID: "9f2f7e710d6d81056aa5c0a4f04764fec6bb7bda",
    QWEN3_VL_RERANKER_MODEL_ID: "4bd860ac4f15ad1897a214615cccc700f8f71818",
}

# Estimated resident memory footprint (MB) in active precision for budget guard.
ESTIMATED_MODEL_RAM_MB: dict[str, int] = {
    QWEN3_EMBEDDING_MODEL_ID: 1350,
    QWEN3_RERANKER_MODEL_ID: 1350,
    MDEBERTA_NLI_MODEL_ID: 1200,
    BGE_M3_MODEL_ID: 1300,
    BGE_RERANKER_V2_M3_MODEL_ID: 1300,
    QWEN3_VL_EMBEDDING_MODEL_ID: 4600,
    QWEN3_VL_RERANKER_MODEL_ID: 4600,
}

QWEN3_EMBEDDING_QUERY_INSTRUCTION = (
    "Retrieve prior user interactions and verified facts that provide evidence for the current request."
)
QWEN3_EMBEDDING_QUERY_TEMPLATE_VERSION = "memory-query-v1"
QWEN3_EMBEDDING_DOC_TEMPLATE_VERSION = "memory-document-v1"
BGE_M3_QUERY_TEMPLATE_VERSION = "bge-m3-raw-v1"
BGE_M3_DOC_TEMPLATE_VERSION = "bge-m3-raw-v1"

QWEN3_RERANKER_DEFAULT_INSTRUCTION = (
    "Given a memory retrieval query, retrieve relevant passages that provide evidence for the query"
)
QWEN3_RERANKER_PREFIX = (
    '<|im_start|>system\n'
    'Judge whether the Document meets the requirements based on the Query and the Instruct provided. '
    'Note that the answer can only be "yes" or "no".<|im_end|>\n'
    '<|im_start|>user\n'
)
QWEN3_RERANKER_SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def canonical_arch_target() -> str:
    """Return canonical OS-arch identifier across the 6 supported targets."""
    raw_platform = sys.platform.lower()
    if raw_platform.startswith("darwin"):
        os_name = "darwin"
    elif raw_platform.startswith("linux"):
        os_name = "linux"
    elif raw_platform.startswith("win") or raw_platform in ("cygwin", "msys"):
        os_name = "win32"
    else:
        os_name = raw_platform

    raw_machine = platform.machine().lower()
    if raw_machine in ("arm64", "aarch64"):
        arch = "arm64"
    elif raw_machine in ("x86_64", "amd64", "x64"):
        arch = "x64"
    else:
        arch = raw_machine
    return f"{os_name}-{arch}"


def detect_device(requested: str | None = None) -> DeviceKind:
    """Detect best available torch device across CUDA, Apple MPS, and CPU."""
    choice = (requested or os.environ.get("MEMORY_WORKER_DEVICE", "auto")).strip().lower()
    if choice == "cuda":
        if not torch.cuda.is_available():
            raise RuntimeError("MEMORY_WORKER_DEVICE=cuda requested, but CUDA is unavailable")
        return "cuda"
    if choice == "mps":
        if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
            raise RuntimeError("MEMORY_WORKER_DEVICE=mps requested, but MPS is unavailable")
        return "mps"
    if choice == "cpu":
        return "cpu"
    if choice != "auto":
        raise ValueError(f"Unsupported device setting: {choice!r}")

    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def select_dtype(device: DeviceKind, *, force_fp32: bool = False) -> torch.dtype:
    """Select numerically safe dtype for the target accelerator."""
    if force_fp32 or device == "cpu":
        return torch.float32
    if device == "cuda":
        return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    # Apple Silicon MPS supports fp16/bf16; fp16 has broad Metal kernel coverage.
    env_mps_dtype = os.environ.get("MEMORY_WORKER_MPS_DTYPE", "float16").strip().lower()
    if env_mps_dtype == "bfloat16":
        return torch.bfloat16
    if env_mps_dtype == "float32":
        return torch.float32
    return torch.float16


def compute_template_hash(payload: dict[str, object]) -> str:
    """Compute stable SHA-256 hex digest of template and tokenizer protocol fields."""
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def build_embedding_space_id(
    *,
    model_id: str,
    model_revision: str,
    dimensions: int,
    pooling: str,
    query_template_version: str,
    document_template_version: str,
) -> str:
    """Build deterministic, collision-resistant embedding_space_id binding model, rev, dim, pooling, and templates."""
    short_model = model_id.lower().replace("/", "-").replace("_", "-")
    rev_prefix = model_revision[:12]
    binding = compute_template_hash(
        {
            "model_id": model_id,
            "model_revision": model_revision,
            "dimensions": dimensions,
            "pooling": pooling,
            "query_template_version": query_template_version,
            "document_template_version": document_template_version,
        }
    )[:10]
    return f"emb-{short_model}-r{rev_prefix}-d{dimensions}-{pooling}-{binding}"


def get_memory_snapshot() -> dict[str, float | None]:
    """Read current process RSS, system RAM, and accelerator allocated memory in MiB."""
    proc = psutil.Process(os.getpid())
    rss_mb = proc.memory_info().rss / (1024.0 * 1024.0)
    vm = psutil.virtual_memory()
    system_total_mb = vm.total / (1024.0 * 1024.0)
    system_available_mb = vm.available / (1024.0 * 1024.0)

    mps_allocated_mb: float | None = None
    mps_driver_mb: float | None = None
    cuda_allocated_mb: float | None = None

    if hasattr(torch, "mps") and hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        try:
            mps_allocated_mb = torch.mps.current_allocated_memory() / (1024.0 * 1024.0)
            mps_driver_mb = torch.mps.driver_allocated_memory() / (1024.0 * 1024.0)
        except Exception:
            mps_allocated_mb = None
            mps_driver_mb = None
    if torch.cuda.is_available():
        try:
            cuda_allocated_mb = torch.cuda.memory_allocated() / (1024.0 * 1024.0)
        except Exception:
            cuda_allocated_mb = None

    return {
        "process_rss_mb": round(rss_mb, 2),
        "system_total_mb": round(system_total_mb, 2),
        "system_available_mb": round(system_available_mb, 2),
        "mps_allocated_mb": round(mps_allocated_mb, 2) if mps_allocated_mb is not None else None,
        "mps_driver_mb": round(mps_driver_mb, 2) if mps_driver_mb is not None else None,
        "cuda_allocated_mb": round(cuda_allocated_mb, 2) if cuda_allocated_mb is not None else None,
    }


@dataclass(frozen=True)
class WorkerSettings:
    """Runtime settings for the local <=3B model worker."""

    host: str
    port: int
    device: DeviceKind
    max_ram_budget_mb: float
    default_batch_size: int
    preload_models: tuple[str, ...]

    @classmethod
    def from_env(cls) -> WorkerSettings:
        """Construct worker settings from environment variables with safe 16GB defaults."""
        vm_total_mb = psutil.virtual_memory().total / (1024.0 * 1024.0)
        default_budget = min(10240.0, round(vm_total_mb * 0.62, 1))
        raw_budget = os.environ.get("MEMORY_WORKER_MAX_RAM_MB")
        max_ram_budget_mb = float(raw_budget) if raw_budget else default_budget

        preload_raw = os.environ.get("MEMORY_WORKER_PRELOAD", "").strip()
        preload = tuple(item.strip() for item in preload_raw.split(",") if item.strip())

        return cls(
            host=os.environ.get("MEMORY_WORKER_HOST", "127.0.0.1"),
            port=int(os.environ.get("MEMORY_WORKER_PORT", "8765")),
            device=detect_device(),
            max_ram_budget_mb=max_ram_budget_mb,
            default_batch_size=int(os.environ.get("MEMORY_WORKER_BATCH_SIZE", "8")),
            preload_models=preload,
        )
