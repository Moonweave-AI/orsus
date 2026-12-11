# Orsus Cross-Platform 6-Architecture Runtime Verification & Model Operations Runbook

## 1. Architecture & Portability Model

The Orsus Agent Memory System splits model execution into two clean, HTTP-decoupled tiers so that every core TypeScript package runs identically across all 6 OS × Architecture targets (`win32`/`darwin`/`linux` × `x64`/`arm64`) with zero native Node addons:

1. **TypeScript Model Registry, Release Local Manager, Gateway & Doctor (`@moonweaveai/orsus-experimental-memory-models`)**:
   - Pure ESM (`"type": "module"`), zero third-party npm dependencies (only workspace `@moonweaveai/orsus-brand` and `@moonweaveai/orsus-util-crypto`).
   - Uses standard Web `fetch` + `AbortSignal` + Node standard library (`node:crypto`, `node:fs`, `node:os`, `node:path`, `node:process`, portable `spawn(..., { shell: false })` in `OrsusLocalModelManager`).
   - Release end-user default (`orsus_desktop_embedded_default`): zero hardcoded API keys (binds to Orsus `ctx.llm`), zero Docker, zero Python — defaults to Tier 0 zero-download lexical/BM25+subword (`0 B` disk, `0 MiB` RAM) with optional Tier 1 compact GGUF download (`Qwen3-Embedding-0.6B-Q8_0.gguf` + optional `bge-reranker-v2-m3-Q4_0.gguf`, mirror fallback, HTTP Range resume, SHA-256 verification, `< 8 GiB` RAM protection, idle eviction).
2. **Model Inference Backends (Swappable over HTTP)**:
   - **Cloud APIs (`>3B` roles in evaluation/server profiles)**: Google Gemini (`https://generativelanguage.googleapis.com/v1beta` — balanced profile `api_gemini_balanced_local_light`), DeepSeek (`https://api.deepseek.com/v1`), and OpenAI (`https://api.openai.com/v1`) over HTTPS JSON.
   - **Local `<=3B` Python Worker (`memory-system/model-worker/`)**: FastAPI/Uvicorn + PyTorch/Transformers serving real `Qwen/Qwen3-Embedding-0.6B`, `Qwen/Qwen3-Reranker-0.6B`, `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli`, `BAAI/bge-m3`, `BAAI/bge-reranker-v2-m3`, and RAM-guarded multimodal adapters, with `asyncio.Lock` MPS serialization and lock-free `/internal/health`. Auto-detects `cuda -> mps -> cpu` via `MEMORY_WORKER_DEVICE=auto`.
   - **Self-Hosted OpenAI-Compatible Engines**: `vLLM` (`vllm_cluster` profile: `/v1/chat/completions`, `/v1/embeddings`, `/score`) and `llama.cpp` (`llamacpp_cross_platform` profile: native `llama-server` binaries available across all 6 OS × Arch targets, including `win32-arm64` and `darwin-x64`).

---

## 2. Honest 6-Architecture Verification Matrix

Every cell below strictly distinguishes **live executed verification** from **lockfile/static verification** and **documented upstream PyTorch wheel boundaries**.

| Target (`os-arch`) | TS Core (`memory-models` ESM) | Local Python Worker (`uv.lock`, `torch 2.15.0`) | `llama.cpp` / Remote HTTP Fallback | Verification Status (2026-12-09) |
|---|---|---|---|---|
| **`darwin-arm64`** | **Live Executed** (Node v26.12.0, Vitest 17/17 PASS, `doctor` 7/7 PASS, built `lib/index.js`) | **Live Executed on Apple M5 MPS** (`torch 2.15.0`, `transformers 5.27.0`, `uv.lock` wheel verified; Qwen3-0.6B + mDeBERTa + BGE-M3 live) | **Live Verified Installed** (`llama-server 1.1.0 build 12774`, Darwin arm64) | **Executed live end-to-end on host** |
| **`linux-arm64`** | **Live Executed in Docker** (`node:22-alpine` Node v22.23.5, built `lib/index.js` imported & validated 4-layer schema, COMM-01 hash, backoff, profile check — PASS) | `uv.lock` verified `manylinux_aarch64` wheels for `torch 2.15.0`, `numpy`, `psutil`, `sentencepiece`, `pydantic-core` (CUDA or CPU auto-detect) | Supported natively (`llama-server` Linux ARM64 + `vLLM`) | **TS core executed live in Linux ARM64 container; Python wheels lock-verified** |
| **`linux-x64`** | Statically verified (pure ESM, zero native addons, 0 OS-specific calls) | `uv.lock` verified `manylinux_x86_64` wheels for `torch 2.15.0`, `numpy`, `psutil`, `sentencepiece`, `pydantic-core` (CUDA or CPU auto-detect) | Supported natively (`llama-server` Linux x64 + `vLLM` CUDA) | **Static + `uv.lock` wheel verified** (not executed on x64 hardware on this M5 host) |
| **`win32-x64`** | Statically verified (pure ESM, `node:path` joins, zero POSIX shell/UID assumptions) | `uv.lock` verified `win_amd64` wheels for `torch 2.15.0`, `numpy`, `psutil`, `sentencepiece`, `pydantic-core` (CUDA via `--index-url https://download.pytorch.org/whl/cu124` or CPU) | Supported natively (`llama-server.exe` Windows x64 CUDA/Vulkan/CPU) | **Static + `uv.lock` wheel verified** (not executed on Windows hardware on this M5 host) |
| **`win32-arm64`** | Statically verified (pure ESM, zero native addons; `detectHostPlatformTarget()` -> `win32-arm64`) | **Upstream boundary**: PyPI `torch 2.15.0` does not publish `win_arm64` wheels (`numpy`, `psutil`, `sentencepiece`, `pydantic-core` DO publish `win_arm64` wheels) | **Primary local path**: native Windows ARM64 `llama-server.exe` (`llamacpp_cross_platform` profile) or LAN/WSL2 `linux-arm64` Docker `memory-model-worker` via `MEMORY_MODEL_WORKER_URL` | **Static + `uv.lock` boundary audited honestly** (use native `llama-server` or WSL2/Docker worker) |
| **`darwin-x64`** | Statically verified (pure ESM, zero native addons; `detectHostPlatformTarget()` -> `darwin-x64`) | **Upstream boundary**: upstream PyTorch dropped `macosx_x86_64` PyPI wheels after 2.2.x | **Primary local path**: native Intel macOS `llama-server` (`llamacpp_cross_platform` profile) or Docker `linux-x64` `memory-model-worker` via `MEMORY_MODEL_WORKER_URL` | **Static + `uv.lock` boundary audited honestly** (use native `llama-server` or Docker worker) |

---

## 3. Platform Setup & Deployment Runbook

### 3.1 Named Profile Selection Policy (No Silent Substitutions)

- Never claim `spec_qwen_local_reference` when running substituted API models.
- Active verified profile on 16 GB single-machine hosts: **`api_deepseek_local_06b`**
  - `>3B` roles mapped explicitly: `router_llm` & `answer_llm` -> `deepseek-flash` (`thinking: { type: "disabled" }`), `writer_llm` -> `deepseek-v4-pro` (`thinking: { type: "disabled" }`, strict `json_schema`), `resolver_llm` & `judge_llm` -> `deepseek-v4-pro` (`thinking: { type: "enabled" }`).
  - `<=3B` roles run locally on `memory-model-worker`: `Qwen/Qwen3-Embedding-0.6B`, `Qwen/Qwen3-Reranker-0.6B`, `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli`.
- Hybrid cross-family API profile: **`api_gpt_deepseek_local_06b`**
  - Uses OpenAI (`gpt-4.1-mini` / `gpt-4.1`) for `writer_llm` / `answer_llm` / `judge_llm` and DeepSeek for `router_llm` / `resolver_llm`.
  - Fails loud with `AUTH_ERROR` (HTTP 401) if `OPENAI_API_KEY` is missing or expired — **never silently falls back to DeepSeek**.
- Comparison profile: **`comparison_bge_m3`** (`BAAI/bge-m3` dense + learned lexical sparse, NO query instruction, + `BAAI/bge-reranker-v2-m3`, strictly bound to its own `embedding_space_id`).
- Self-hosted clusters: **`vllm_cluster`** (GPU cluster) and **`llamacpp_cross_platform`** (portable GGUF `llama-server`).

### 3.2 Environment Variables & Secrets (Never Commit or Log Keys)

```sh
# Required for api_deepseek_local_06b
export DEEPSEEK_API_KEY="<your-deepseek-key>"

# Optional: required only for api_gpt_deepseek_local_06b
export OPENAI_API_KEY="<your-openai-key>"

# Local model worker settings
export MEMORY_MODEL_WORKER_URL="http://127.0.0.1:8765"
export MEMORY_WORKER_HOST="127.0.0.1"
export MEMORY_WORKER_PORT="8765"
export MEMORY_WORKER_DEVICE="auto"          # auto | cuda | mps | cpu
export MEMORY_WORKER_MAX_RAM_MB="10158"     # Default: min(10240, 62% of system RAM)
export MEMORY_WORKER_PRELOAD="Qwen/Qwen3-Embedding-0.6B,Qwen/Qwen3-Reranker-0.6B,MoritzLaurer/mDeBERTa-v3-base-mnli-xnli"
export HF_HUB_DISABLE_XET="1"               # Recommended for stable CDN downloads
```

### 3.3 Starting the Local `<=3B` Worker Across Platforms

**macOS Apple Silicon (`darwin-arm64`, MPS Metal acceleration):**
```sh
cd memory-system/model-worker
uv sync --python 3.12 --extra dev
HF_HUB_DISABLE_XET=1 MEMORY_WORKER_DEVICE=mps \
  MEMORY_WORKER_PRELOAD="Qwen/Qwen3-Embedding-0.6B,Qwen/Qwen3-Reranker-0.6B,MoritzLaurer/mDeBERTa-v3-base-mnli-xnli" \
  uv run python app.py
```

**Linux (`linux-x64` / `linux-arm64`, CUDA GPU or CPU):**
```sh
cd memory-system/model-worker
uv sync --python 3.12 --extra dev
# Auto-detects CUDA (bf16/fp16) if GPU present, otherwise falls back cleanly to CPU (fp32)
HF_HUB_DISABLE_XET=1 MEMORY_WORKER_DEVICE=auto uv run python app.py
```

**Windows x64 (`win32-x64`, PowerShell, CUDA or CPU):**
```powershell
cd memory-system\model-worker
uv sync --python 3.12 --extra dev
$env:HF_HUB_DISABLE_XET="1"
$env:MEMORY_WORKER_DEVICE="auto"
uv run python app.py
```

**Windows ARM64 (`win32-arm64`) & Intel macOS (`darwin-x64`) via `llama.cpp` or Docker worker:**
```sh
# Option 1: Portable llama.cpp OpenAI-compatible server (profile: llamacpp_cross_platform)
llama-server -m <path-to-gguf> --host 127.0.0.1 --port 8080 --embeddings

# Option 2: Run memory-model-worker in Docker/WSL2 and point TS gateway over loopback HTTP
export MEMORY_MODEL_WORKER_URL="http://127.0.0.1:8765"
```

### 3.4 Startup Probes & Doctor Checklist

1. **Worker liveness & memory check**:
   ```sh
   curl -sf http://127.0.0.1:8765/internal/health
   curl -sf http://127.0.0.1:8765/internal/models
   ```
   Confirm `status == "ok"`, exact resolved 40-char HuggingFace commit SHAs (never `"main"` or `RESOLVE_AND_PIN_BEFORE_DEPLOYMENT`), `mps_allocated_mb` / `process_rss_mb` within `memory_budget_mb`.
2. **Full live `doctor` diagnostic**:
   ```sh
   pnpm exec tsx memory-system/model-worker/scripts/run_doctor.ts \
     --profile api_deepseek_local_06b \
     --out memory-system/model-worker/doctor_report.json
   ```
   Exit code `0` requires **7/7 required checks passing**: `platform-target`, `local-worker-health`, `local-embedding-qwen3-06b`, `local-reranker-qwen3-06b`, `local-nli-mdeberta`, `deepseek-api-live`, `fault-injection-guards`.
3. **Contract & unit test suite**:
   ```sh
   pnpm exec vitest run packages/experimental/memory-models/tests/
   cd memory-system/model-worker && uv run pytest -s tests/test_worker_live.py
   ```

### 3.5 Memory Budget & Multimodal Guardrails (16 GB Hosts)

- Measured steady-state footprint on Apple M5 (16 GB unified memory) with all 3 core `<=3B` models loaded simultaneously (`Qwen3-Embedding-0.6B` fp16 + `Qwen3-Reranker-0.6B` fp16 + `mDeBERTa-v3-base-mnli-xnli` fp32):
  - Process RSS: ~`206–280 MiB`
  - MPS allocated: `3,358 MiB` (~`3.28 GiB`), MPS driver: `3,368–4,466 MiB`
  - Leaves `~3.4–4.8 GiB` available headroom alongside PostgreSQL 17 Docker container.
- Switching to `BAAI/bge-m3` / `BAAI/bge-reranker-v2-m3` or multimodal (`Qwen3-VL-Embedding-2B`, `Qwen3-VL-Reranker-2B`, `Whisper`, `OCR`):
  - `ModelRuntimeManager` enforces `MEMORY_WORKER_MAX_RAM_MB` via automatic LRU eviction (`gc.collect()` + `torch.mps.empty_cache()` / `torch.cuda.empty_cache()`) and explicit `POST /internal/models/evict`.
  - Multimodal adapters require `uv sync --extra multimodal`; when dependencies are absent or RAM headroom is insufficient, `POST /internal/multimodal` returns structured HTTP `501` / `503` (never fabricated vectors or text).

### 3.6 Embedding Model Upgrade & Dual-Space Migration Policy (Spec Section 9.10)

- Every embedding model + revision + dimension + pooling + paired template version produces a distinct immutable `embedding_space_id`:
  - `Qwen/Qwen3-Embedding-0.6B` (1024-dim, `last_valid_token`, `memory-query-v1`): `emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade`
  - `Qwen/Qwen3-Embedding-0.6B` (MRL 512-dim): `emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d512-last_valid_token-c5036c0f43`
  - `BAAI/bge-m3` (1024-dim, `cls_token`, `bge-m3-raw-v1`): `emb-baai-bge-m3-r5617a9f61b02-d1024-cls_token-2c9af112bd`
- `assertMatchingEmbeddingSpace()` rejects any attempt to query or write vectors across mismatched spaces — even when both are 1024-dimensional.
- Always migrate by creating a new `embedding_spaces` row, dual-writing & backfilling from authorized raw sources, running shadow-read comparison, switching alias, and propagating deletions to BOTH spaces until rollback window closes.

---

## 4. Measured Live Comparison: `Qwen3-0.6B` vs `BAAI/bge-m3` & `BAAI/bge-reranker-v2-m3` (Apple M5 MPS)

Full machine-readable measurements are stored in `memory-system/model-worker/comparison_bge_m3_report.json`.

| Model | Pinned HF Revision | Role / Protocol | Precision / Device | Warm P50 Latency | Measured MPS Footprint | Benchmark Quality (5-query zh/en/xling/negation + 2 rerank cases) |
|---|---|---|---|---:|---:|---|
| `Qwen/Qwen3-Embedding-0.6B` | `97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3` | `last_valid_token`, 1024-dim, query uses `memory-query-v1` (`paired_cos = 0.8204`) | `float16` / `mps` | `91.53 ms` (5 texts) | Shared in `3,358 MiB` 3-model live daemon | `Recall@1 = 1.00`, avg margin over irrelevant `+0.6127` |
| `BAAI/bge-m3` | `5617a9f61b028005a4858fdac845db406aefb181` | `cls_token`, 1024-dim, NO query instruction (`paired_cos = 1.0000`), dense + `bge_m3_learned_lexical` sparse (`sparse_linear.pt`) | `float16` / `mps` | `150.81 ms` (5 texts + sparse) | `1,091.25 MiB` -> `0.0 MiB` after LRU evict | `Recall@1 = 1.00`, avg margin over irrelevant `+0.4671`; top sparse tokens (`▁Atlas: 0.389`, `▁Rust: 0.354`, `SQL: 0.295`) |
| `Qwen/Qwen3-Reranker-0.6B` | `e61197ed45024b0ed8a2d74b80b4d909f1255473` | CausalLM `yes`/`no` `raw_logit_difference` (`MATH-078`) | `float16` / `mps` | `311.46 ms` (3 cands) | Shared in `3,358 MiB` 3-model live daemon | `Top-1 = 1.00`, zh logit margin `+19.09`, en logit margin `+19.33` |
| `BAAI/bge-reranker-v2-m3` | `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e` | XLM-R sequence-classification `cross_encoder_logit` | `float16` / `mps` | `22.38 ms` (3 cands) | `1,091.24 MiB` -> `0.0 MiB` after LRU evict | `Top-1 = 1.00`, zh logit margin `+10.67`, en logit margin `+15.47` |

---

## 5. Phase 3 Release Local Runtime Provisioner (`llama.cpp` `b13132`) & 3-Tier End-User Matrix

Manifest source of truth: `packages/experimental/memory-models/runtime-manifest.json` (parsed & validated by `loadRuntimeManifest()`).

### 5.1 Pinned Official `ggml-org/llama.cpp` Release `b13132` (`2026-12-09T22:07:55Z`)

| Target | Archive | Size (Bytes) | Verified SHA-256 | Notes |
|---|---|---:|---|---|
| `darwin-arm64` | `llama-b13132-bin-macos-arm64.tar.gz` | `17,266,103` | `32af61fb235f2cced4a291977c425926884e6f2dc59bdd72017fa8285cabe7db` | Live E2E verified on Apple M5 |
| `darwin-x64` | `llama-b13132-bin-macos-x64.tar.gz` | `12,840,545` | `74bfdbd08e8443ed6773c5027c9b2b9b71a5c557da68e95fffae665fa7d7cc34` | Intel macOS CPU/Metal |
| `linux-x64` | `llama-b13132-bin-ubuntu-x64.tar.gz` | `23,861,853` | `881768c96a88784bfd9e90e68855612ab3929a03c2e58c80b5492fa396588529` | Requires `GLIBC >= 2.38` + `libgomp1` |
| `linux-arm64` | `llama-b13132-bin-ubuntu-arm64.tar.gz` | `19,395,987` | `105f9a985ce132f829be58218726fa32b23a5ab438953769ae76ba25cec7bd1c` | Live E2E verified in Debian 13 (`GLIBC 2.41`) Docker |
| `win32-x64` | `llama-b13132-bin-win-cpu-x64.zip` | `25,646,806` | `a6e7c6fc3473e09dd2af53cb6a1ee5db97278afa27e8e423d88098e698819938` | Windows 10/11 `bsdtar` (`tar.exe`) atomic extract |
| `win32-arm64` | `llama-b13132-bin-win-cpu-arm64.zip` | `13,661,978` | `e85df35da88f54d442ac70f3189ed18a815c6b8f12c609590139e5003e5dfee0` | Windows ARM64 CPU |

Unsupported platform targets or Linux hosts below `GLIBC 2.38` / missing `libgomp1` surface explicit diagnostics and fall back cleanly to Tier 0 zero-download lexical/BM25+subword retrieval.

### 5.2 Live End-to-End Verification Measurements (`OrsusLocalModelManager` + `ModelGateway`)

- **`darwin-arm64` (Apple M5, 16 GiB RAM)**:
  - Runtime provisioning (`b13132` download + SHA-256 + atomic extract): `16,494 ms` (`0 ms` cached).
  - Tier 1-Eco (`Qwen3-Embedding-0.6B.Q4_K_M.gguf`, `396,475,040 B`, SHA-256 `793cb15c...`): loopback startup `11,227 ms`, RSS `731.4 MiB`, `embed()` `442 ms` (`dim=1024`, `zhRel=0.5742 > zhIrr=0.1671`, `enRel=0.5627 > enIrr=0.1816`).
  - Dual-server reranker (`bge-reranker-v2-m3-Q4_0.gguf`, `422,156,704 B`, SHA-256 `6d9e23b0...`): embedder `704.2 MiB` + reranker `605.4 MiB` RSS, `rerank()` `170 ms` (`rel=+5.3162 > irr=-10.9924`).
  - Idle eviction (`idleEvictMs=3000`) and `dispose()`: `runtimeState="stopped"`, `0` leftover `llama-server` processes.
- **`linux-arm64` (Docker Debian 13, `GLIBC 2.41`)**:
  - Runtime provisioning (`b13132` Ubuntu arm64): `5,402 ms`.
  - Tier 1-Eco (`Qwen3-Embedding-0.6B.Q4_K_M.gguf`): loopback startup `1,297 ms`, RSS `924.3 MiB`, `embed()` `104 ms` (`dim=1024`, `rel=0.6918 > irr=0.1358`).
  - Idle eviction (`idleEvictMs=2500`): `runtimeState="stopped"`, `0` leftover `llama-server` processes.
