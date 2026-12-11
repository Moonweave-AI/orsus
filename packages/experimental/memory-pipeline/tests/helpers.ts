/**
 * Shared test utilities for `@moonweaveai/orsus-experimental-memory-pipeline`.
 * Always binds the REAL `@moonweaveai/orsus-experimental-memory-math` kernel (`createMemoryMathAdapter`),
 * paired with a deterministic, fault-injectable {@link MemoryModelPort} for fast unit tests.
 */

import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { MemoryMathPort, MemoryModelPort, MemoryStoragePort } from '../src/ports.ts'
import type { PipelineConfig, PrincipalContext, QualifiedNamespace } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'

/** Options for injecting realistic faults into the deterministic test model port. */
export interface StubModelOptions {
  readonly dim?: number
  readonly failEmbedWithZero?: boolean
  readonly failEmbedWithNaN?: boolean
  readonly failRerank?: boolean
  readonly modelReady?: boolean
  readonly modelDegraded?: boolean
  readonly customJsonHandler?: (input: Parameters<MemoryModelPort['generateJson']>[0]) => unknown
}

/**
 * Compute a deterministic, semantically meaningful unit vector from text tokens using signed feature hashing,
 * so overlapping terms produce high cosine similarity while unrelated topics remain near-orthogonal.
 * @param text - input document or query text.
 * @param dim - output vector dimension (defaults to 1024 to match Qwen3-Embedding-0.6B space).
 * @returns L2-normalized dense vector.
 */
export function semanticTestVector(text: string, dim = 1024): number[] {
  const vec = new Array<number>(dim).fill(0)
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9_\u4e00-\u9fff]+/u)
    .filter(t => t.length > 0)
  if (tokens.length === 0) {
    vec[0] = 1
    return vec
  }
  for (const tok of tokens) {
    const hash = sha256Hex(tok)
    const idx1 = Number.parseInt(hash.slice(0, 8), 16) % dim
    const idx2 = Number.parseInt(hash.slice(8, 16), 16) % dim
    const sign1 = (Number.parseInt(hash.slice(16, 18), 16) & 1) === 0 ? 1 : -1
    const sign2 = (Number.parseInt(hash.slice(18, 20), 16) & 1) === 0 ? 1 : -1
    vec[idx1] = (vec[idx1] ?? 0) + sign1 * 1.0
    vec[idx2] = (vec[idx2] ?? 0) + sign2 * 0.5
  }
  let normSq = 0
  for (const v of vec) normSq += v * v
  const norm = Math.sqrt(normSq)
  if (norm < 1e-9) {
    vec[0] = 1
    return vec
  }
  return vec.map(v => v / norm)
}

/**
 * Create a deterministic {@link MemoryModelPort} suitable for unit and fault-injection tests.
 * Supports injecting zero/NaN vectors, reranker timeout failures, and custom JSON responses.
 * @param options - optional dimensions and fault toggles.
 * @returns deterministic {@link MemoryModelPort} plus cache purge counter.
 */
export function createStubModelPort(options: StubModelOptions = {}): MemoryModelPort & {
  readonly purgedObjectIds: string[]
} {
  const dim = options.dim ?? 1024
  const purgedObjectIds: string[] = []

  return {
    purgedObjectIds,

    async embed(input) {
      const vectors = input.texts.map((text) => {
        if (options.failEmbedWithZero === true) return new Array<number>(dim).fill(0)
        if (options.failEmbedWithNaN === true) {
          const bad = semanticTestVector(text, dim)
          bad[0] = Number.NaN
          return bad
        }
        return semanticTestVector(text, dim)
      })
      return {
        vectors,
        embedding_space_id: input.embedding_space_id,
        model_id: 'Qwen/Qwen3-Embedding-0.6B',
        model_revision: 'pinned-test-rev-001',
        tokens_used: input.texts.reduce((acc, t) => acc + Math.max(1, Math.ceil(t.length / 4)), 0),
        latency_ms: 4,
        cache_hit: false,
      }
    },

    async rerank(input) {
      if (options.failRerank === true) {
        throw new Error('reranker_timeout')
      }
      const qTokens = new Set(input.query.toLowerCase().split(/\W+/u).filter(t => t.length > 1))
      const scores = input.candidates.map((cand) => {
        const cTokens = cand.text.toLowerCase().split(/\W+/u).filter(t => t.length > 1)
        let overlap = 0
        for (const tok of cTokens) {
          if (qTokens.has(tok)) overlap += 1
        }
        const rawLogit = overlap > 0 ? 1.5 + overlap * 0.8 : -1.5
        return {
          id: cand.id,
          raw_logit: rawLogit,
          normalized_score: 1 / (1 + Math.exp(-rawLogit)),
        }
      })
      return {
        scores,
        score_type: 'raw_logit_difference',
        model_id: 'Qwen/Qwen3-Reranker-0.6B',
        model_revision: 'pinned-test-rev-001',
        tokens_used: input.candidates.length * 16,
        latency_ms: 6,
      }
    },

    async nli(input) {
      return input.pairs.map(({ premise, hypothesis }) => {
        const pLower = premise.toLowerCase()
        const hLower = hypothesis.toLowerCase()
        const negMismatch = (pLower.includes(' not ') || pLower.includes('never'))
          !== (hLower.includes(' not ') || hLower.includes('never'))
        if (negMismatch) return { entailment: 0.05, contradiction: 0.9, neutral: 0.05 }
        const hWords = hLower.split(/\W+/u).filter(w => w.length > 3)
        const hits = hWords.filter(w => pLower.includes(w)).length
        const ratio = hWords.length === 0 ? 0.5 : hits / hWords.length
        if (ratio >= 0.5) return { entailment: 0.85, contradiction: 0.05, neutral: 0.1 }
        return { entailment: 0.15, contradiction: 0.1, neutral: 0.75 }
      })
    },

    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- matches MemoryModelPort.generateJson contract.
    async generateJson<T>(input: Parameters<MemoryModelPort['generateJson']>[0]) {
      const data = options.customJsonHandler !== undefined
        ? (options.customJsonHandler(input) as T)
        : ({} as T)
      return {
        data,
        model_run: {
          run_id: `run_${sha256Hex(`${input.task_type}:${input.user}`).slice(0, 12)}`,
          task_type: input.task_type,
          model_id: 'deepseek-v4-pro',
          model_revision: 'pinned-test-rev-001',
          served_name: 'deepseek-v4-pro',
          prompt_version: input.prompt_version,
          schema_version: input.schema_version,
          input_source_ids: input.input_source_ids,
          input_hash: sha256Hex(`${input.system}\n${input.user}`),
          temperature: 0,
          max_output_tokens: input.max_output_tokens ?? 1024,
          attempt: 1,
          status: 'succeeded',
          validation_status: 'validated',
          usage: { input_tokens: 64, output_tokens: 48 },
          latency_ms: 12,
          cache_hit: false,
          created_at: new Date().toISOString(),
        },
      }
    },

    countTokens(text) {
      return Math.max(1, Math.ceil(text.length / 4))
    },

    async purgeCacheForObjects(_tenantId, objectIds) {
      purgedObjectIds.push(...objectIds)
      return objectIds.length
    },

    async checkHealth() {
      return {
        ready: options.modelReady ?? true,
        degraded: options.modelDegraded ?? false,
        detail: options.modelReady === false ? 'worker_down' : 'stub_ready',
      }
    },
  }
}

/**
 * Create an authenticated {@link PrincipalContext} for tests.
 * @param tenantId - tenant identifier.
 * @param namespaces - authorized namespaces.
 * @param roles - optional role tags (e.g. `trusted_verifier`).
 * @returns authenticated principal context.
 */
export function makePrincipal(
  tenantId = 'tenant_a',
  namespaces: readonly QualifiedNamespace[] = ['project:atlas', 'user:alice', 'session:sess_1'],
  options?: {
    readonly principalId?: string
    readonly actorType?: PrincipalContext['actor_type']
    readonly isTrustedVerifier?: boolean
    readonly writableNamespaces?: readonly QualifiedNamespace[]
    readonly deletableNamespaces?: readonly QualifiedNamespace[]
  },
): PrincipalContext {
  return {
    tenant_id: tenantId,
    principal_id: options?.principalId ?? 'principal_alice',
    actor_type: options?.actorType ?? 'user',
    allowed_namespaces: namespaces,
    writable_namespaces: options?.writableNamespaces ?? namespaces,
    deletable_namespaces: options?.deletableNamespaces ?? namespaces,
    acl_version: 1,
    ...(options?.isTrustedVerifier === true ? { is_trusted_verifier: true } : {}),
  }
}

/**
 * Create a complete {@link MemoryPipeline} backed by {@link InMemoryStorageAdapter}, real
 * {@link createMemoryMathAdapter}, and deterministic {@link createStubModelPort}.
 * @param opts - optional config overrides, clock, custom storage, or model fault options.
 * @returns pipeline and underlying adapters.
 */
export function createTestPipeline(opts: {
  readonly config?: Partial<PipelineConfig> | Readonly<Record<string, unknown>>
  readonly modelOptions?: StubModelOptions
  readonly storage?: MemoryStoragePort
  readonly now?: () => Date
} = {}): {
  readonly pipeline: MemoryPipeline
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort & { readonly purgedObjectIds: string[] }
  readonly math: MemoryMathPort
} {
  const storage = opts.storage ?? new InMemoryStorageAdapter()
  const models = createStubModelPort(opts.modelOptions)
  const math = createMemoryMathAdapter()
  const pipeline = new MemoryPipeline({
    storage,
    models,
    math,
    ...(opts.config !== undefined ? { config: opts.config } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  })
  return { pipeline, storage, models, math }
}
