/** Encode bounded pages of canonical source atoms independently of Retain authoring. */

import { EmbeddedMemoryError, type SourceEmbeddingCursor } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from './errors.ts'
import { type EmbeddingSelection, selectEmbeddingSpace } from './embedding-selection.ts'
import type { CompleteMemoryStoragePort, MemoryModelPort } from './ports.ts'
import { validateAndNormalizeEmbedding } from './retain.ts'
import { SOURCE_DOCUMENT_VERSION, sourceDocumentText } from './source-document.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type { PipelineConfig, QualifiedNamespace } from './types.ts'
import { estimateTokensConservative } from './utils.ts'

/** Encoder and attributed document format used for one durable source generation. */
export interface SourceEmbeddingIdentity {
  readonly embedding_space_id: string
  readonly model_fingerprint: string
}

/** Durable cursor pinned to the exact encoder and attributed document format. */
export interface SourceEmbeddingResume extends SourceEmbeddingCursor, SourceEmbeddingIdentity {}

/** Authorized source work in one namespace and deletion epoch. */
export interface SourceEmbeddingWork {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly expected_scope_epoch: number
  readonly expected_acl_version: number
  readonly observation_id?: string | undefined
  readonly expected_encoder?: SourceEmbeddingIdentity | undefined
  readonly resume?: SourceEmbeddingResume | undefined
}

/** One bounded page of learned source projection work. */
export type SourceEmbeddingProgress = {
  readonly state: 'ready' | 'partial'
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly resumed: boolean
  readonly indexed: number
  readonly already_indexed: number
  readonly skipped_too_large: number
  readonly next?: SourceEmbeddingCursor | undefined
} | {
  readonly state: 'encoder_unavailable' | 'encoder_superseded'
  readonly indexed: 0
  readonly already_indexed: 0
  readonly skipped_too_large: 0
}

/**
 * Identify the source index paired with the selected encoder and document formatting.
 * @param selection - Geometry captured once for the operation.
 * @returns Exact source index identity, or undefined for a port without a pinned encoder.
 */
export function getSourceEmbeddingIdentity(selection: EmbeddingSelection): SourceEmbeddingIdentity | undefined {
  const { encoder, id } = selection
  if (encoder === undefined) return undefined
  return {
    embedding_space_id: id,
    model_fingerprint: `source-encoder:v1:${JSON.stringify([
      SOURCE_DOCUMENT_VERSION, encoder.modelId, encoder.modelRevision, encoder.documentTemplateVersion,
    ])}`,
  }
}

/**
 * Encode one keyset page of unmodified source text under a pinned model space. Failed inference
 * rejects before advancing the cursor so a durable worker can retry the same page.
 * @param deps - Storage, selected model port, deployment limits, and aggregate metrics.
 * @param input - Authorized scope, expected deletion epoch, and optional observation or resume point.
 * @returns Committed work counts and the next bounded source position.
 */
export async function runSourceEmbeddingPage(deps: {
  readonly storage: CompleteMemoryStoragePort
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
}, input: SourceEmbeddingWork): Promise<SourceEmbeddingProgress> {
  const { storage, models, config, telemetry } = deps
  const selection = await selectEmbeddingSpace(models, config)
  const identity = getSourceEmbeddingIdentity(selection)
  const { encoder, managed, dimensions } = selection
  if (encoder === undefined || identity === undefined) {
    telemetry.incrementCounter('memory_source_dense_unavailable_total', 1)
    return { state: 'encoder_unavailable', indexed: 0, already_indexed: 0, skipped_too_large: 0 }
  }
  const { embedding_space_id: spaceId, model_fingerprint: projectionFingerprint } = identity
  if (input.expected_encoder !== undefined && (input.expected_encoder.embedding_space_id !== spaceId
    || input.expected_encoder.model_fingerprint !== projectionFingerprint)) {
    return { state: 'encoder_superseded', indexed: 0, already_indexed: 0, skipped_too_large: 0 }
  }
  const assertEpoch = async () => {
    const scope = await storage.getScopeState(input.tenant_id, input.namespace)
    if (scope.acl_version !== input.expected_acl_version) {
      throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Source projection authorization changed' })
    }
    if (scope.deletion_epoch !== input.expected_scope_epoch) {
      throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'Source scope changed before its dense projection was committed' })
    }
  }
  await assertEpoch()
  if (managed !== undefined) await storage.ensureManagedEmbeddingSpace?.(input.tenant_id, managed)

  const limit = config.maintenance.max_replay_jobs_per_run
  const tokenBudget = config.maintenance.max_replay_token_budget
  const resumed = input.resume?.embedding_space_id === spaceId && input.resume.model_fingerprint === projectionFingerprint
  const rows = await storage.getSourceEmbeddingPage({
    tenant_id: input.tenant_id, namespace: input.namespace, observation_id: input.observation_id,
    after: resumed ? input.resume : undefined, embedding_space_id: spaceId, limit,
  })
  const byText = new Map<string, typeof rows[number][]>()
  let tokens = 0
  let alreadyIndexed = 0
  let oversized = 0
  let last: SourceEmbeddingCursor | undefined
  let consumed = 0
  for (const row of rows) {
    if (row.model_fingerprint === projectionFingerprint) {
      alreadyIndexed += 1
    } else {
      const text = sourceDocumentText(row)
      const shared = byText.get(text)
      if (shared !== undefined) {
        shared.push(row)
      } else {
        const size = models.countTokens?.(text) ?? estimateTokensConservative(text)
        if (size > encoder.maxInputTokens || size > tokenBudget) {
          oversized += 1
        } else {
          if (tokens + size > tokenBudget) break
          byText.set(text, [row])
          tokens += size
        }
      }
    }
    last = { passage_id: row.passage_id, start_code_point: row.start_code_point }
    consumed += 1
  }
  let indexed = 0
  if (byText.size > 0) {
    await assertEpoch()
    let result: Awaited<ReturnType<MemoryModelPort['embed']>>
    try {
      result = await models.embed({
        texts: [...byText.keys()], role: 'document', embedding_space_id: spaceId,
        deadline_ms: config.runtime.rerank_deadline_ms, bypass_cache: true,
      })
    } catch (error: unknown) {
      telemetry.incrementCounter('memory_embedding_degraded_total', 1, { stage: 'source_dense' })
      throw error
    }
    telemetry.incrementCounter('memory_source_embedding_tokens_total', result.tokens_used)
    telemetry.recordHistogram('memory_source_embedding_latency_ms', result.latency_ms)
    if (result.embedding_space_id !== spaceId || result.model_id !== encoder.modelId
      || result.model_revision !== encoder.modelRevision || result.vectors.length !== byText.size) {
      throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Source document encoder changed or returned an incomplete batch' })
    }
    const groupedSpans = [...byText.values()]
    const embeddings = result.vectors.flatMap((coordinates, index) => {
      const group = groupedSpans[index]
      if (group === undefined) {
        throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Source encoder results did not match the requested text' })
      }
      const vector = validateAndNormalizeEmbedding(coordinates, dimensions)
      return group.map(source => ({ passage_id: source.passage_id, expected_content_hash: source.content_hash, vector }))
    })
    await assertEpoch()
    try {
      indexed = await storage.upsertPassageEmbeddings({
        tenant_id: input.tenant_id, namespace: input.namespace, expected_scope_epoch: input.expected_scope_epoch,
        expected_acl_version: input.expected_acl_version, embedding_space_id: spaceId, model_fingerprint: projectionFingerprint, embeddings,
      })
    } catch (error) {
      if (error instanceof EmbeddedMemoryError && (error.code === 'FORBIDDEN' || error.code === 'SOURCE_REVOKED')) {
        const code = error.code === 'FORBIDDEN' ? 'FORBIDDEN_SCOPE' : error.code
        throw new MemoryPipelineError({ code, message: error.message, cause: error })
      }
      throw error
    }
    if (indexed !== embeddings.length) {
      throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'Source spans changed during dense indexing' })
    }
  }
  telemetry.incrementCounter('memory_source_embedding_oversized_total', oversized)
  telemetry.incrementCounter('memory_source_embeddings_committed_total', indexed)
  return {
    state: oversized === 0 ? 'ready' : 'partial', embedding_space_id: spaceId, model_fingerprint: projectionFingerprint, resumed,
    indexed, already_indexed: alreadyIndexed, skipped_too_large: oversized,
    ...(last === undefined || consumed === rows.length && rows.length < limit ? {} : { next: last }),
  }
}
