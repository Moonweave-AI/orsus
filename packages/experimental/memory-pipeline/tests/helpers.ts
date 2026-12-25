/**
 * Shared test utilities for `@moonweaveai/orsus-experimental-memory-pipeline`.
 * Always binds the REAL `@moonweaveai/orsus-experimental-memory-math` kernel (`createMemoryMathAdapter`),
 * paired with a deterministic, fault-injectable {@link MemoryModelPort} for fast unit tests.
 */

import { onTestFinished } from 'vitest'
import type { CompleteMemoryStoragePort, MemoryMathPort, MemoryModelPort } from '../src/ports.ts'
import type { MemoryPipeline as MemoryPipelineType } from '../src/pipeline.ts'
import type { PipelineConfig, PrincipalContext, QualifiedNamespace } from '../src/types.ts'

const isLib = process.env.ORSUS_EXAMPLE_MODE === 'lib'
const { createMemoryMathAdapter } = await import(
  isLib ? '../lib/types/adapters/math-adapter.js' : '../src/adapters/math-adapter.ts',
) as typeof import('../src/adapters/math-adapter.ts')
const { InMemoryStorageAdapter } = await import(
  isLib ? '../lib/types/adapters/in-memory-storage.js' : '../src/adapters/in-memory-storage.ts',
) as typeof import('../src/adapters/in-memory-storage.ts')
const { MemoryPipeline } = await import(
  isLib ? '../lib/types/pipeline.js' : '../src/pipeline.ts',
) as typeof import('../src/pipeline.ts')
const { sha256Hex } = await import(
  isLib ? '../lib/types/utils.js' : '../src/utils.ts',
) as typeof import('../src/utils.ts')
const { readOpenConflicts } = await import(
  isLib ? '../lib/types/conflicts.js' : '../src/conflicts.ts',
) as typeof import('../src/conflicts.ts')
const { proposeStructuredFacts } = await import(
  isLib ? '../lib/types/retain.js' : '../src/retain.ts',
) as typeof import('../src/retain.ts')

/** Options for injecting realistic faults into the deterministic test model port. */
export interface StubModelOptions {
  readonly dim?: number
  readonly failEmbedWithZero?: boolean
  readonly failEmbedWithNaN?: boolean
  readonly failRerank?: boolean
  readonly modelReady?: boolean
  readonly modelDegraded?: boolean
  readonly customJsonHandler?: (input: Parameters<MemoryModelPort['generateJson']>[0]) => unknown
  readonly createModelRunId?: () => string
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
 * Read compact resolver references from a framed test request.
 * @param input - resolver model request.
 * @returns candidate references and target descriptions.
 */
export function readReconcileFixture(input: Parameters<MemoryModelPort['generateJson']>[0]) {
  const data: unknown = JSON.parse(input.user.slice(input.user.indexOf('{'), input.user.lastIndexOf('}') + 1))
  const candidates = typeof data === 'object' && data !== null && 'candidates' in data && Array.isArray(data.candidates)
    ? data.candidates.flatMap((row: unknown) => typeof row === 'object' && row !== null
        && 'candidate_index' in row && typeof row.candidate_index === 'number'
        && 'target_refs' in row && Array.isArray(row.target_refs)
      ? [{ index: row.candidate_index, refs: row.target_refs.filter((ref: unknown): ref is number => typeof ref === 'number') }]
      : [])
    : []
  const targets = typeof data === 'object' && data !== null && 'targets' in data && Array.isArray(data.targets)
    ? data.targets.flatMap((row: unknown) => typeof row === 'object' && row !== null
        && 'ref' in row && typeof row.ref === 'number'
        && 'statement' in row && typeof row.statement === 'string'
      ? [{ ref: row.ref, statement: row.statement }]
      : [])
    : []
  return { candidates, targets }
}

/**
 * Return independent fixture writes and defer transitions without a scripted resolution.
 * @param input - resolver model request.
 * @returns Fixture decisions for the offered candidates.
 */
export function addReconcileFixture(input: Parameters<MemoryModelPort['generateJson']>[0]) {
  return {
    decisions: Object.fromEntries(modelFixtureRows(input, 'candidates').map((candidate) => {
      const index = String(candidate['candidate_index'])
      return [index, { op: candidate['predecessor'] === undefined ? 'ADD' : 'UNRESOLVED' }]
    })),
  }
}

/**
 * Read an entity array from a framed model request in deterministic fixtures.
 * @param input - model request.
 * @param section - array key in its JSON payload.
 * @returns JSON objects in the requested array.
 */
export function modelFixtureRows(input: Parameters<MemoryModelPort['generateJson']>[0], section: string): readonly Record<string, unknown>[] {
  const start = input.user.indexOf('{')
  const end = input.user.lastIndexOf('}')
  if (start === -1 || end <= start) return []
  const payload: unknown = JSON.parse(input.user.slice(start, end + 1))
  if (!isFixtureRecord(payload)) return []
  const rows = payload[section]
  return Array.isArray(rows) ? rows.filter(isFixtureRecord) : []
}

function isFixtureRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read the exact span handles visible in a Writer request. */
export function writerFixtureTurns(
  input: Parameters<MemoryModelPort['generateJson']>[0],
  section: 'observations' | 'prior_turns' = 'observations',
): readonly {
  spans: readonly { ref: number; text: string }[]
  content: string
  speakerId: string | undefined
  eventTime: string | null
  receivedAt: string
}[] {
  return modelFixtureRows(input, section).map((row) => {
    const { spans, speaker_id: speakerId, event_time: eventTime, received_at: receivedAt } = row
    if ('ref' in row || (speakerId !== undefined && typeof speakerId !== 'string') || typeof receivedAt !== 'string'
      || (eventTime !== null && typeof eventTime !== 'string') || !Array.isArray(spans)) {
      throw new Error('Expected Writer turn metadata without a source reference')
    }
    const segments = Array.from<unknown>(spans).map((span) => {
      if (!isFixtureRecord(span) || typeof span['ref'] !== 'number' || !Number.isSafeInteger(span['ref'])
        || typeof span['text'] !== 'string') {
        throw new Error('Expected a Writer span with an integer reference')
      }
      return { ref: span['ref'], text: span['text'] }
    })
    return { spans: segments, content: segments.map(span => span.text).join(''), speakerId, eventTime, receivedAt }
  })
}

interface WriterFixtureClaim {
  readonly anchor: number
  readonly predicate: string
  readonly value?: string | null
  readonly subject?: { readonly kind: 'speaker'; readonly ref?: number | null } | { readonly kind: 'entity'; readonly name: string }
  readonly kind?: 'state' | 'relationship' | 'occurrence' | 'retraction'
  readonly time?: { readonly kind: 'at_source' | 'unknown' }
    | { readonly kind: 'explicit'; readonly from: string; readonly until?: string | null }
  readonly support?: readonly number[]
  readonly memory_kind?: 'fact' | 'preference' | 'experience' | 'constraint'
  readonly polarity?: 'positive' | 'negative' | 'neutral'
  readonly epistemic_kind?: 'reported_fact' | 'observed_fact' | 'inference' | 'opinion' | 'plan' | 'prediction' | 'declared_policy'
  readonly qualifiers?: readonly { readonly name: string; readonly value: string }[]
  readonly transition?: {
    readonly kind: 'corrects' | 'supersedes'
    readonly previous_value: string
    readonly witness: number
    readonly previous_at?: string
    readonly successor?: number
    readonly replaces_claim_index?: number
  }
  readonly exclusive_at?: number
  readonly mandatory_constraint?: boolean
}

/** Author an anchored fixture claim, defaulting to the anchor speaker and source time. */
export function writerFixtureClaim(claim: WriterFixtureClaim): WriterFixtureClaim {
  return {
    subject: { kind: 'speaker' },
    kind: 'state',
    time: { kind: 'at_source' },
    memory_kind: 'fact',
    polarity: 'positive',
    epistemic_kind: 'reported_fact',
    ...claim,
  }
}

/** Return Writer fixture intents and explicit blockers with no inferred source labels. */
export function writerFixtureResponse(
  claims: readonly WriterFixtureClaim[] = [],
  blocked: readonly {
    readonly anchor: number
    readonly reason: 'unsupported' | 'unknown_time' | 'unknown_predecessor' | 'ambiguous_claim'
  }[] = [],
) {
  return { claims, blocked }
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

    async generateJson(input) {
      const response = options.customJsonHandler?.(input)
      let data: unknown
      if (response !== undefined && !(input.task_type === 'reconcile_facts' && typeof response === 'object' && response !== null && Object.keys(response).length === 0)) {
        data = response
      } else if (input.task_type === 'reconcile_facts') {
        data = addReconcileFixture(input)
      } else if (input.task_type === 'retain_window') {
        data = writerFixtureResponse()
      } else if (input.task_type === 'extract_window') {
        data = { episodes: [], assertions: [] }
      } else if (input.task_type === 'reconcile_state') {
        const candidates = modelFixtureRows(input, 'candidates')
        data = {
          decisions: candidates.map(c => ({
            assertion_index: typeof c['assertion_index'] === 'number' ? c['assertion_index'] : 0,
            op: 'ADD',
            target_fact_ids: [],
            refined_statement: null,
            effective_at: null,
          })),
        }
      } else if (input.task_type === 'synthesize_community') {
        const items = modelFixtureRows(input, 'items')
        data = {
          summary_text: items.length > 0 ? `Synthesized summary of ${String(items.length)} items.` : '',
          valid_from: null,
          valid_to: null,
          cited_item_indices: items.map((_, i) => i),
        }
      } else if (input.task_type === 'resolve_query_time') {
        data = { mode: 'longitudinal', start_utc: null, end_utc: null }
      } else if (input.task_type === 'assess_evidence_gap') {
        data = { sufficient: true, gap_queries: [] }
      } else {
        data = {}
      }
      return {
        data,
        model_run: {
          run_id: options.createModelRunId?.() ?? `run_${sha256Hex(`${input.task_type}:${input.user}:${input.input_source_ids.join(',')}`).slice(0, 12)}`,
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
 * @param options - principal id, actor type and role tags (e.g. `trusted_verifier`).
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
  readonly storage?: CompleteMemoryStoragePort
  readonly now?: () => Date
  readonly localOwnerSpeaker?: () => string | undefined
} = {}): {
  readonly pipeline: MemoryPipelineType
  readonly storage: CompleteMemoryStoragePort
  readonly models: MemoryModelPort & { readonly purgedObjectIds: string[] }
  readonly math: MemoryMathPort
} {
  const storage = opts.storage ?? new InMemoryStorageAdapter()
  if (opts.storage === undefined && storage instanceof InMemoryStorageAdapter) {
    onTestFinished(() => { storage.close() })
  }
  const models = createStubModelPort(opts.modelOptions)
  const math = createMemoryMathAdapter()
  const pipeline = new MemoryPipeline({
    storage,
    models,
    math,
    ...(opts.config !== undefined ? { config: opts.config } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.localOwnerSpeaker !== undefined ? { localOwnerSpeaker: opts.localOwnerSpeaker } : {}),
  })
  return { pipeline, storage, models, math }
}

/** Decide every open conflict for its second statement, as a person does in review. */
export async function keepSecondStatements(
  storage: CompleteMemoryStoragePort, pipeline: MemoryPipelineType, principal: PrincipalContext,
  tenant: string, namespace: QualifiedNamespace,
): Promise<number> {
  const open = await readOpenConflicts(storage, tenant, [namespace], new Date())
  for (const { first, second } of open) {
    if (second === undefined) throw new Error('A conflict without a second statement')
    // The decision is recorded after the withdrawn revision, whatever clock the test pipeline runs on.
    const { models, config, telemetry } = pipeline
    await proposeStructuredFacts({
      storage, models, config, telemetry, now: () => new Date(Date.parse(first.recorded_from) + 1),
    }, principal, {
      namespace,
      actions: [{
        kind: 'invalidate', target_fact_id: first.fact_id, relation_to_prior: 'contradicts', lost_to: second.statement,
        proposition: {
          subject_id: first.subject_id, predicate: first.predicate, value: first.value, statement: first.statement,
          polarity: first.polarity, modality: first.modality, qualifiers: first.qualifiers, category: first.category,
          cardinality: first.cardinality, epistemic_kind: first.epistemic_kind,
        },
        valid_from: second.valid_from, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
        source_refs: first.source_refs, reason_code: 'correction', brief_justification: 'Reviewed', uncertainty: 'low',
      }],
    })
  }
  return open.length
}
