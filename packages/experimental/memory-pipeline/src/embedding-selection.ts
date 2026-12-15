/** Resolve and pin the active embedding space for one authorized memory operation. */

import type { ManagedEmbeddingSpace } from '@moonweaveai/orsus-experimental-memory-models'
import { MemoryPipelineError } from './errors.ts'
import type { CompleteMemoryStoragePort, MemoryModelPort } from './ports.ts'
import type { PipelineConfig } from './types.ts'

type Encoder = NonNullable<ReturnType<NonNullable<MemoryModelPort['documentEmbeddingEncoder']>>>
type EmbeddingInput = Parameters<MemoryModelPort['embed']>[0]

/** Selected provider identity and vector geometry for one operation. */
export interface EmbeddingSelection {
  readonly id: string
  readonly dimensions: number
  readonly managed: ManagedEmbeddingSpace | undefined
  readonly encoder: Encoder | undefined
}

/** Dependencies needed to add an operation-local embedding selection. */
export interface EmbeddingDependencies {
  readonly storage: Pick<CompleteMemoryStoragePort, 'ensureManagedEmbeddingSpace'>
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly embeddingSelection?: EmbeddingSelection | undefined
}

/**
 * Resolve the active encoder, or use the fixed deployment's explicit geometry.
 * @param models - Bound model runtime.
 * @param config - Resolved deployment settings.
 * @returns One immutable geometry and its model identity, when available.
 */
export async function selectEmbeddingSpace(models: MemoryModelPort, config: PipelineConfig): Promise<EmbeddingSelection> {
  const managed = models.resolveEmbeddingSpace === undefined
    ? models.currentEmbeddingSpace?.()
    : await models.resolveEmbeddingSpace()
  const id = managed?.id ?? config.runtime.embedding_space_id
  return {
    id,
    dimensions: managed?.dimensions ?? config.runtime.embedding_dim,
    managed,
    encoder: managed ?? models.documentEmbeddingEncoder?.(id),
  }
}

/**
 * Pin the selected space and register its geometry under the authorized tenant.
 * @param deps - Deployment dependencies.
 * @param tenantId - Tenant already authorized for this operation.
 * @returns Operation dependencies with geometry fixed through provider awaits.
 */
export async function pinEmbeddingOperation<T extends EmbeddingDependencies>(
  deps: T, tenantId: string,
): Promise<Omit<T, 'config' | 'embeddingSelection'> & {
  readonly config: PipelineConfig
  readonly embeddingSelection: EmbeddingSelection
}> {
  const { config, embeddingSelection, ...rest } = deps
  if (embeddingSelection !== undefined) return { ...rest, config, embeddingSelection }
  const selected = await selectEmbeddingSpace(deps.models, config)
  if (selected.managed !== undefined) await deps.storage.ensureManagedEmbeddingSpace?.(tenantId, selected.managed)
  return {
    ...rest, embeddingSelection: selected,
    config: {
      ...config,
      runtime: { ...config.runtime, embedding_space_id: selected.id, embedding_dim: selected.dimensions },
    },
  }
}

/**
 * Execute a batch in the pinned space and reject a changed or incomplete encoder response.
 * @param deps - Dependencies bearing the selected geometry.
 * @param input - Texts, encoding role, transport deadline and cache policy.
 * @returns Provider result for the requested embedding batch.
 */
export async function embedInSelectedSpace(
  deps: Pick<EmbeddingDependencies, 'models' | 'config' | 'embeddingSelection'>,
  input: Omit<EmbeddingInput, 'embedding_space_id'>,
): ReturnType<MemoryModelPort['embed']> {
  const selected = deps.embeddingSelection
  const id = selected?.id ?? deps.config.runtime.embedding_space_id
  const encoder = selected?.encoder
  const result = await deps.models.embed({ ...input, embedding_space_id: id })
  if (result.embedding_space_id !== id || result.vectors.length !== input.texts.length
    || (encoder !== undefined && (result.model_id !== encoder.modelId || result.model_revision !== encoder.modelRevision))) {
    throw new MemoryPipelineError({
      code: 'DEPENDENCY_UNAVAILABLE', message: 'The selected memory embedding encoder changed or returned an incomplete batch',
    })
  }
  return result
}
