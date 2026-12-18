---
description: "Cross-platform model registry, real HTTP/local adapters (OpenAI, DeepSeek, Gemini, vLLM, llama.cpp), Release Tier 0/1 local model manager, 4-layer validator, metered ledger, and live doctor for the Orsus Agent Memory System."
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-memory-models`

English | [中文](README.zh.md)

## Summary

Pure-ESM TypeScript model runtime, Release local-model lifecycle manager, and gateway for the Orsus Agent Memory System, portable across all 6 OS x Arch targets (`win32`/`darwin`/`linux` x `x64`/`arm64`) with zero native addons. Separates verbatim specification baselines from active `>3B` API substitutions through explicit named profiles while keeping default Orsus user installs zero-API, zero-Docker, and zero-Python.

## Table of Contents

- [Named Profiles](#named-profiles)
- [Core Contracts](#core-contracts)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="named-profiles"></a>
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

<a id="core-contracts"></a>
## Core Contracts

- **Data-driven 6-arch runtime manifest (`runtime-manifest.json`, `runtime-manifest.ts`)**: Pins official `ggml-org/llama.cpp` release `b13132` binary archives with verified URLs, sizes, and SHA-256 digests across `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, and `win32-arm64` (unsupported targets report explicit `unsupportedReason` and degrade to Tier 0), plus pinned GGUF weights and hardware thresholds.
- **Release local model manager (`local-manager.ts`)**: `OrsusLocalModelManager` resolves all thresholds via `resolveLocalModelManagerConfig()`, exposes `Off` / `Eco` / `Balanced` pack descriptors (`getModelPackDescriptors`, `selectQualityTier`, `verifyTierAssets`, `removeTierPack`) across Tier 0 (`0 B`, `< 8 GiB` RAM / low-disk protected), Tier 1-Eco (`Qwen3-Embedding-0.6B.Q4_K_M.gguf`, `378 MiB`), and Tier 1-Balanced (`Qwen3-Embedding-0.6B-Q8_0.gguf` + fast `bge-reranker-v2-m3-Q4_0.gguf`), provisions `llama-server` with HTTP Range auto-resume, streaming SHA-256, tar-slip validation, and atomic extraction (or pre-bundled resources), coordinates non-blocking cancellable background reindexing (`triggerBackgroundReindex`, `cancelBackgroundReindex`) when switching embedding spaces, degrades cleanly offline, and manages loopback embedder/reranker child processes with process-group teardown, idle eviction, and bounded crash restart backoff.
- **Adapters & gateway (`adapters.ts`, `gateway.ts`)**: Real HTTP adapters for Google Gemini (`v1beta` `generateContent` with `responseSchema`, `thinkingConfig`, `x-goog-api-key`, `usageMetadata`, and `batchEmbedContents` for `gemini-embedding-2`), DeepSeek, OpenAI, vLLM, `llama.cpp` (`/v1/embeddings` + `/v1/rerank`), and `LocalWorkerAdapter`, with configurable `defaultRerankerModel` and `createRetrievalPort()` for `memory-pipeline`.
- **4-layer output validator (`validator.ts`)**: Syntax -> JSON Schema -> Business constraints -> Source evidence verification, with bounded max-1 syntax/schema repair (never repairing evidence failures) and deterministic escalation (`router_llm -> writer_llm -> resolver_llm -> defer`).
- **Pre-call token budget (`MATH-079`) & cache (`COMM-01` + `MATH-085`)** (`budget_and_cache.ts`) counts mandatory prompt content and reserves output before admitting optional prior text. The gateway sends and hashes only the retained prompt, including its prior framing. Pipeline calls may use the smaller configured role reserve if the mandatory input cannot fit their requested ceiling. Direct gateway calls keep their explicit reserve unless they opt in. Cache identity includes the effective reserve along with model revisions, policy, ACL epoch, and snapshot version. Deleting a source purges dependent cache entries.
- **Strict embedding space isolation (`model_registry.ts`)**: `assertMatchingEmbeddingSpace` refuses mixing vectors across different models, commit revisions, dimensions, pooling strategies, or paired query/document prompt templates. Each managed GGUF asset has its own space derived from its repository, revision, file identity, pooling, dimensions, and encoding instructions. Use the manager's active space when querying stored embeddings rather than the external worker profile's space.
- **Live doctor (`doctor.ts`)**: `runDoctor()` and `runDoctorCli()` verify local worker health, embedding invariants, cross-encoder logit direction, dynamic NLI `id2label`, live API endpoints, and fault-injection guards, emitting a machine-readable JSON report.

OpenAI bindings with Structured Outputs enabled use a closed response schema, with every field present on the wire. The gateway uses null to represent omitted optional fields, restores their canonical representation, and checks the caller’s schema again before returning the result. Open objects with explicitly allowed arbitrary properties are unsupported. Nested `anyOf` alternatives are checked locally and projected into OpenAI and Gemini response schemas. OpenAI requires a plain root object and closes each alternative object. If no alternative matches, validation reports the union path and the closest branch’s field violations. The metering ledger records finish reasons and schema paths per completion attempt without storing output text or values. The HTTP deadline covers the response body. Local expiration returns `TIMEOUT` and caller cancellation returns `CANCELLED`. Transport failures expose only redacted timing, request-size estimates, role, and dispatch state as diagnostics. The gateway retries an explicit generation rate limit within that deadline and stops when the provider’s outcome is unknown.

Structured output is validated JSON exposed as `unknown`. Check `FourLayerValidationResult.valid` before decoding `parsed`. Decode `StructuredGenerationResult.data` with the task’s existing parser or narrow the fields you consume. The gateway and pipeline model port validate responses without inferring a TypeScript result from the supplied schema.

Activating an installed pack verifies each local asset before contacting a download mirror. Tier 0 retrieval skips model inventory scans. A status refresh can reuse one inventory for both the pack list and runtime diagnostics.

<a id="model-experience"></a>
## Model Experience

### Provider requests

#### What the model sees

For `generateStructured` calls, adapters send caller-provided messages and response schemas in the selected provider’s request format. The [memory pipeline](../memory-pipeline/README.md#model-experience) owns the memory task instructions and evidence passed to those adapters.

#### Token effect

The gateway applies a caller-supplied budget before execution. Hosted providers that report usage supply the recorded token counts.

#### KV Cache effect

Result caching is keyed by the request’s revision and policy inputs. Provider KV reuse depends on the selected provider and request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The local tier requires a supported platform, sufficient memory and disk, and a validated runtime and model pack. The manager selects Tier 0 when those prerequisites cannot be met.
- A query must use the same embedding space as its indexed vectors. Changing the model revision or encoding instructions requires a separate index for that space. The managed retrieval port identifies both query and document results by the same repository, GGUF file, and revision used to identify that space.

<a id="dev-note"></a>
### Dev Note

Use the [gateway](src/gateway.ts) to run a model task and the [local manager](src/local-manager.ts) to discover the active local embedding space.
