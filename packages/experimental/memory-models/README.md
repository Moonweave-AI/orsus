---
description: "Cross-platform model registry, real HTTP/local adapters (OpenAI, DeepSeek, Gemini, vLLM, llama.cpp), Release Tier 0/1 local model manager, 4-layer validator, metered ledger, and live doctor for the Orsus Agent Memory System."
kind: "package"
---

# `@moonweaveai/orsus-experimental-memory-models`

## Summary

Pure-ESM TypeScript model runtime, Release local-model lifecycle manager, and gateway for the Orsus Agent Memory System, portable across all 6 OS x Arch targets (`win32`/`darwin`/`linux` x `x64`/`arm64`) with zero native addons. Separates verbatim specification baselines from active `>3B` API substitutions through explicit named profiles while keeping default Orsus user installs zero-API, zero-Docker, and zero-Python.

## Named Profiles

| Profile | Description |
|---|---|
| `orsus_desktop_embedded_default` | Release-ready default Orsus desktop/web profile: zero hardcoded API keys (uses Orsus `ctx.llm`), zero Docker/Python; Tier 0 zero-download lexical/BM25+subword default with optional Tier 1 compact local GGUF pack. |
| `api_gemini_balanced_local_light` | Active balanced live-test profile: Gemini Flash (`gemini-3.5-flash-lite` router/answer, `gemini-3.5-flash` `thinkingBudget=0` writer, `gemini-3.5-flash` thinking resolver, distinct `gemini-3.8-flash` judge) + local `Qwen3-Embedding-0.6B`, fast `BAAI/bge-reranker-v2-m3` (~22ms p50), and `mDeBERTa-v3` NLI. |
| `spec_qwen_local_reference` | Verbatim Spec 9.1 / 9.12 reference (`Qwen3-4B` / `Qwen3.5-9B` / `Qwen3.6-27B` + local `0.6B` embedding & reranker). |
| `api_deepseek_local_06b` | DeepSeek API (`deepseek-flash`, `deepseek-v4-pro`) + local `<=3B` worker profile. |
| `api_gpt_deepseek_local_06b` | Hybrid OpenAI GPT + DeepSeek profile separating model families across writer/resolver and answer/judge (fails loud on invalid/expired keys; zero silent fallback). |
| `comparison_bge_m3` | Comparison baseline (`BAAI/bge-m3` with CLS pooling and optional learned lexical sparse + `BAAI/bge-reranker-v2-m3`) in an isolated `embedding_space_id`. |
| `vllm_cluster` | Self-hosted vLLM `/v1/chat/completions`, `/v1/embeddings`, and `/score` adapters using `response_format` JSON Schema and `chat_template_kwargs`. |
| `llamacpp_cross_platform` | Cross-platform self-hosted `llama-server` OpenAI-compatible HTTP profile. |

## Core Contracts

- **Data-driven 6-arch runtime manifest (`runtime-manifest.json`, `runtime-manifest.ts`)**: Pins official `ggml-org/llama.cpp` release `b13132` binary archives with verified URLs, sizes, and SHA-256 digests across `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, and `win32-arm64` (unsupported targets report explicit `unsupportedReason` and degrade to Tier 0), plus pinned GGUF weights and hardware thresholds.
- **Release local model manager (`local-manager.ts`)**: `OrsusLocalModelManager` resolves all thresholds via `resolveLocalModelManagerConfig()`, adapts across Tier 0 (`0 B`, `< 8 GiB` RAM / low-disk protected), Tier 1-Eco (`Qwen3-Embedding-0.6B.Q4_K_M.gguf`, `378 MiB`), and Tier 1-Balanced (`Qwen3-Embedding-0.6B-Q8_0.gguf` + fast `bge-reranker-v2-m3-Q4_0.gguf`), provisions `llama-server` with HTTP Range auto-resume, streaming SHA-256, tar-slip validation, and atomic extraction (or pre-bundled resources), and manages loopback embedder/reranker child processes with process-group teardown, idle eviction, and bounded crash restart backoff.
- **Adapters & gateway (`adapters.ts`, `gateway.ts`)**: Real HTTP adapters for Google Gemini (`v1beta` `generateContent` with `responseSchema`, `thinkingConfig`, `x-goog-api-key`, `usageMetadata`, and `batchEmbedContents` for `gemini-embedding-2`), DeepSeek, OpenAI, vLLM, `llama.cpp` (`/v1/embeddings` + `/v1/rerank`), and `LocalWorkerAdapter`, with configurable `defaultRerankerModel` and `createRetrievalPort()` for `memory-pipeline`.
- **4-layer output validator (`validator.ts`)**: Syntax -> JSON Schema -> Business constraints -> Source evidence verification, with bounded max-1 syntax/schema repair (never repairing evidence failures) and deterministic escalation (`router_llm -> writer_llm -> resolver_llm -> defer`).
- **Pre-call token budget (`MATH-079`) & cache (`COMM-01` + `MATH-085`)** (`budget_and_cache.ts`): Trims low-relevance optional prior facts while protecting sole counter-evidence, binds SHA-256 cache keys to revisions/policy/ACL epoch/snapshot version, purges entries by deleted source IDs, and flags `cacheHit: true` in `ModelRunLedger`.
- **Strict embedding space isolation (`model_registry.ts`)**: `assertMatchingEmbeddingSpace` refuses mixing vectors across different models, commit revisions, dimensions, pooling strategies, or paired query/document prompt templates.
- **Live doctor (`doctor.ts`)**: `runDoctor()` and `runDoctorCli()` verify local worker health, embedding invariants, cross-encoder logit direction, dynamic NLI `id2label`, live API endpoints, and fault-injection guards, emitting a machine-readable JSON report.
