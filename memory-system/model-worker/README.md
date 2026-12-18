# Local <=3B Model Worker (`memory-system/model-worker`)

English | [中文](README.zh.md)

Python 3.12 `uv` FastAPI/Uvicorn worker serving real local `<=3B` PyTorch + Transformers models across `win32`/`darwin`/`linux` x `x64`/`arm64` (auto-detecting `cuda` -> `mps` -> `cpu`, with an LRU RAM budget guard for 16 GB hosts).

## Endpoints

- `GET /internal/health` — runtime versions, OS/Arch target, device, process RSS / MPS / CUDA memory, loaded models.
- `GET /internal/models` — pinned vs resolved HuggingFace commit revisions, `tokenizer_revision`, `chat_template_hash`, `pooling`, `dimensions`, `score_type`, `id2label`, latency statistics, and multimodal capability probes.
- `POST /internal/embed` — real `Qwen/Qwen3-Embedding-0.6B` (1024-dim, official `last_valid_token` pooling per `[M01]`, paired query instruction vs raw document, L2 norm, MRL `truncate_dim` + re-norm, finite & near-zero-norm rejection) and `BAAI/bge-m3` (CLS pooling, no query instruction per `[M06]`, optional learned lexical sparse weights explicitly tagged `bge_m3_learned_lexical`).
- `POST /internal/rerank` — true cross-encoder `Qwen/Qwen3-Reranker-0.6B` (`yes`/`no` token `raw_logit_difference` `l_yes - l_no` + sigmoid per `[M04]` / `MATH-078`, exact `truncated_ids`, deterministic `(-raw_score, id)` tie-break) and `BAAI/bge-reranker-v2-m3`.
- `POST /internal/nli` — real `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli` reading `model.config.id2label` dynamically.
- `POST /internal/tokenize` — exact HuggingFace tokenizer counts for `MATH-079` pre-checks.
- `POST /internal/multimodal` — honest capability probe and RAM-guarded on-demand adapters for `Qwen/Qwen3-VL-Embedding-2B`, `Qwen/Qwen3-VL-Reranker-2B`, Whisper ASR, and OCR.

## Quickstart

```sh
cd memory-system/model-worker
uv sync --python 3.12 --extra dev
uv run python app.py
```
