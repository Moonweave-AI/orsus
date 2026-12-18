# 本地 <=3B 模型工作进程（`memory-system/model-worker`）

[English](README.md) | 中文

基于 Python 3.12、`uv`、FastAPI 和 Uvicorn 的工作进程，在 `win32`/`darwin`/`linux` 与 `x64`/`arm64` 组合上运行真实的本地 `<=3B` PyTorch + Transformers 模型（按 `cuda` -> `mps` -> `cpu` 顺序自动选择设备，并为 16 GB 主机提供 LRU 内存预算保护）。

## 端点

- `GET /internal/health` — 运行时版本、OS/Arch 目标、设备、进程 RSS / MPS / CUDA 内存，以及已加载的模型。
- `GET /internal/models` — 固定的与实际解析的 HuggingFace 提交版本、`tokenizer_revision`、`chat_template_hash`、`pooling`、`dimensions`、`score_type`、`id2label`、延迟统计，以及多模态能力探测结果。
- `POST /internal/embed` — 真实的 `Qwen/Qwen3-Embedding-0.6B`（1024 维；按 `[M01]` 使用官方 `last_valid_token` 池化；查询带指令、文档保持原文；L2 归一化；MRL `truncate_dim` 后重新归一化；拒绝非有限值和接近零的范数）与 `BAAI/bge-m3`（CLS 池化；按 `[M06]` 不加查询指令；可选的学习型词汇稀疏权重，显式标记为 `bge_m3_learned_lexical`）。
- `POST /internal/rerank` — 真正的交叉编码器 `Qwen/Qwen3-Reranker-0.6B`（按 `[M04]` / `MATH-078` 取 `yes`/`no` 词元的 `raw_logit_difference` `l_yes - l_no` 再经 sigmoid；精确的 `truncated_ids`；确定性的 `(-raw_score, id)` 平局决胜）与 `BAAI/bge-reranker-v2-m3`。
- `POST /internal/nli` — 真实的 `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli`，动态读取 `model.config.id2label`。
- `POST /internal/tokenize` — 供 `MATH-079` 预检使用的精确 HuggingFace 分词器计数。
- `POST /internal/multimodal` — 如实的能力探测，以及受内存保护、按需加载的 `Qwen/Qwen3-VL-Embedding-2B`、`Qwen/Qwen3-VL-Reranker-2B`、Whisper 语音识别和 OCR 适配器。

## 快速开始

```sh
cd memory-system/model-worker
uv sync --python 3.12 --extra dev
uv run python app.py
```
