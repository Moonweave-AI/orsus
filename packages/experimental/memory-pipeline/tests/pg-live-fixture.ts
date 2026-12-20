/** Shared PostgreSQL embedding-space fixture helpers for live integration tests. */

import { PINNED_LOCAL_MODEL_REVISIONS } from '@moonweaveai/orsus-experimental-memory-models'
import type { PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import type { QualifiedNamespace } from '../src/types.ts'

/** Pinned embedding space identifier for Qwen3-Embedding-0.6B (1024-dim). */
export const EMBEDDING_SPACE_ID = 'emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade'

/** Pinned Hugging Face revision SHA for Qwen3-Embedding-0.6B. */
export const QWEN_EMBED_REV = PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B']
  ?? '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3'

/**
 * Register the pinned Qwen3-Embedding-0.6B `vector_1024` active embedding space for a test tenant.
 * @param engine - Isolated PostgreSQL memory engine.
 * @param tenantId - Tenant identifier owning the space grant.
 * @param namespace - Authorized namespace scope for registration.
 * @returns Promise resolving after the embedding space record is persisted.
 */
export function registerFixtureEmbeddingSpace(
  engine: PgMemoryEngine,
  tenantId: string,
  namespace: QualifiedNamespace,
): Promise<unknown> {
  return engine.search.registerEmbeddingSpace(
    { tenantId, scopeSet: [namespace] },
    {
      embeddingSpaceId: EMBEDDING_SPACE_ID,
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: QWEN_EMBED_REV,
      tokenizerRevision: QWEN_EMBED_REV,
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'none',
      maxInputTokens: 8192,
      outputDtype: 'float16',
      distanceMetric: 'cosine',
      status: 'active',
    },
  )
}
