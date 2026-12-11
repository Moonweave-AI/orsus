"""FastAPI server for the local <=3B Agent Memory System model worker."""

from __future__ import annotations

import asyncio
import platform
import sys
import time
from contextlib import asynccontextmanager
from importlib import metadata as importlib_metadata
from typing import AsyncIterator

import anyio
import fastapi
import numpy
import pydantic
import torch
import transformers
import uvicorn
from fastapi import FastAPI, HTTPException

from runtime import (
    ModelRuntimeManager,
    WorkerMemoryBudgetError,
    WorkerUnsupportedError,
    WorkerValidationError,
)
from schemas import (
    EmbedRequest,
    EmbedResponse,
    ModelActionRequest,
    MultimodalRequest,
    MultimodalResponse,
    NliRequest,
    NliResponse,
    RerankRequest,
    RerankResponse,
    TokenizeRequest,
    TokenizeResponse,
)
from worker_config import WorkerSettings, canonical_arch_target, get_memory_snapshot


def _pkg_version(name: str) -> str | None:
    try:
        return importlib_metadata.version(name)
    except importlib_metadata.PackageNotFoundError:
        return None


def create_app(settings: WorkerSettings | None = None) -> FastAPI:
    """Build the FastAPI application with bound ModelRuntimeManager."""
    cfg = settings or WorkerSettings.from_env()
    manager = ModelRuntimeManager(cfg)
    started_at = time.time()
    # Serialize all PyTorch/MPS/CUDA forward passes cleanly in async event loop so
    # concurrent HTTP clients queue deterministically without wedging Metal MPS,
    # while GET /internal/health stays non-blocking.
    inference_lock = asyncio.Lock()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if cfg.preload_models:
            async with inference_lock:
                await anyio.to_thread.run_sync(manager.preload, list(cfg.preload_models))
        yield

    app = FastAPI(
        title="Agent Memory Local Model Worker (<=3B)",
        version="0.1.0",
        lifespan=lifespan,
    )
    app.state.manager = manager
    app.state.settings = cfg
    app.state.inference_lock = inference_lock

    @app.get("/internal/health")
    async def health() -> dict[str, object]:
        loaded_ids = manager.loaded_model_ids_lockfree()
        return {
            "status": "ok",
            "uptime_seconds": round(time.time() - started_at, 2),
            "platform": sys.platform,
            "machine": platform.machine(),
            "target": canonical_arch_target(),
            "device": cfg.device,
            "inference_busy": inference_lock.locked(),
            "memory": get_memory_snapshot(),
            "memory_budget_mb": cfg.max_ram_budget_mb,
            "loaded_model_count": len(loaded_ids),
            "loaded_models": loaded_ids,
            "runtime_versions": {
                "python": platform.python_version(),
                "torch": torch.__version__,
                "transformers": transformers.__version__,
                "sentence_transformers": _pkg_version("sentence-transformers"),
                "huggingface_hub": _pkg_version("huggingface-hub"),
                "numpy": numpy.__version__,
                "fastapi": fastapi.__version__,
                "pydantic": pydantic.__version__,
            },
        }

    @app.get("/internal/models")
    async def models() -> dict[str, object]:
        async with inference_lock:
            model_list = await anyio.to_thread.run_sync(manager.list_models)
            mm_caps = await anyio.to_thread.run_sync(manager._probe_multimodal_capabilities)
        return {
            "device": cfg.device,
            "target": canonical_arch_target(),
            "memory": get_memory_snapshot(),
            "memory_budget_mb": cfg.max_ram_budget_mb,
            "models": [entry.model_dump() for entry in model_list],
            "multimodal": [cap.model_dump() for cap in mm_caps],
        }

    @app.post("/internal/embed", response_model=EmbedResponse)
    async def embed(req: EmbedRequest) -> EmbedResponse:
        try:
            async with inference_lock:
                return await anyio.to_thread.run_sync(manager.embed, req)
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except WorkerUnsupportedError as exc:
            raise HTTPException(status_code=501, detail=str(exc)) from exc

    @app.post("/internal/rerank", response_model=RerankResponse)
    async def rerank(req: RerankRequest) -> RerankResponse:
        try:
            async with inference_lock:
                return await anyio.to_thread.run_sync(manager.rerank, req)
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except WorkerUnsupportedError as exc:
            raise HTTPException(status_code=501, detail=str(exc)) from exc

    @app.post("/internal/nli", response_model=NliResponse)
    async def nli(req: NliRequest) -> NliResponse:
        try:
            async with inference_lock:
                return await anyio.to_thread.run_sync(manager.nli, req)
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except WorkerUnsupportedError as exc:
            raise HTTPException(status_code=501, detail=str(exc)) from exc

    @app.post("/internal/tokenize", response_model=TokenizeResponse)
    async def tokenize(req: TokenizeRequest) -> TokenizeResponse:
        try:
            async with inference_lock:
                return await anyio.to_thread.run_sync(manager.tokenize, req)
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post("/internal/multimodal", response_model=MultimodalResponse)
    async def multimodal(req: MultimodalRequest) -> MultimodalResponse:
        try:
            async with inference_lock:
                return await anyio.to_thread.run_sync(manager.multimodal, req)
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except WorkerUnsupportedError as exc:
            raise HTTPException(status_code=501, detail=str(exc)) from exc

    @app.post("/internal/models/preload")
    async def preload(req: ModelActionRequest) -> dict[str, object]:
        try:
            async with inference_lock:
                entries = await anyio.to_thread.run_sync(manager.preload, req.models)
            return {
                "loaded": [entry.model_dump() for entry in entries],
                "memory": get_memory_snapshot(),
            }
        except WorkerValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except WorkerMemoryBudgetError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post("/internal/models/evict")
    async def evict(req: ModelActionRequest) -> dict[str, object]:
        async with inference_lock:
            evicted = await anyio.to_thread.run_sync(manager.evict_models, req.models)
        return {"evicted": evicted, "memory": get_memory_snapshot()}

    return app


app = create_app()


def main() -> None:
    """Launch uvicorn server using environment-configured host and port."""
    cfg = WorkerSettings.from_env()
    uvicorn.run(app, host=cfg.host, port=cfg.port, log_level="info")


if __name__ == "__main__":
    main()
