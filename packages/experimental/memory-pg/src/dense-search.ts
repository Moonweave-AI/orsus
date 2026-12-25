/** pgvector candidate distance, bounded HNSW effort, and registered codec selection. */

import type { PoolClient } from 'pg'
import { EmbeddingSpaceError, ValidationError } from './errors.ts'
import { formatPgVectorLiteral } from './hashing.ts'
import type { EmbeddingStorageType, PgDenseSearchConfig } from './types.ts'

const MAX_VECTOR_DIMENSIONS = 16_000

function integer(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`${name} must be an integer from ${String(min)} to ${String(max)}`, { [name]: value })
  }
  return value
}

/**
 * Resolve and validate the deployment's shared dense candidate policy.
 * @param input - Optional settings; omitted fields use the repository defaults.
 * @returns Validated HNSW and rerank limits.
 */
export function resolveDenseSearchPolicy(input: PgDenseSearchConfig = {}): Required<PgDenseSearchConfig> {
  const efSearch = integer('efSearch', input.efSearch ?? 64, 1, 1_000)
  const maxScanTuples = integer('maxScanTuples', input.maxScanTuples ?? 20_000, efSearch, 1_000_000)
  const maxCandidates = integer('maxCandidates', input.maxCandidates ?? 512, 1, 4_096)
  const candidateMultiplier = integer('candidateMultiplier', input.candidateMultiplier ?? 4, 1, 32)
  const maxTopK = integer('maxTopK', input.maxTopK ?? Math.min(128, maxCandidates), 1, maxCandidates)
  return { efSearch, maxScanTuples, maxCandidates, candidateMultiplier, maxTopK }
}

/**
 * Set pgvector effort for the candidate scan inside the caller's RLS transaction.
 * @param client - Transaction-local PostgreSQL client.
 * @param policy - Validated deployment settings.
 * @param topK - Maximum number of returned hits.
 * @param efOverride - Optional per-query search effort within the deployment scan budget.
 * @returns Maximum number of candidates admitted to exact reranking.
 */
export async function configureDenseSearch(
  client: PoolClient, policy: Required<PgDenseSearchConfig>, topK: number, efOverride?: number,
): Promise<number> {
  integer('topK', topK, 1, policy.maxTopK)
  const ef = efOverride === undefined ? policy.efSearch : integer('efSearch', efOverride, 1, Math.min(1_000, policy.maxScanTuples))
  // Load the extension before assigning its transaction-local options on a new pooled connection.
  await client.query(`SELECT '[1]'::vector, set_config('hnsw.iterative_scan', 'relaxed_order', true),
    set_config('hnsw.ef_search', $1, true), set_config('hnsw.max_scan_tuples', $2, true)`,
  [String(ef), String(policy.maxScanTuples)])
  return Math.min(topK * policy.candidateMultiplier, policy.maxCandidates)
}

/**
 * Resolve a registered embedding space's codec and validate its dimensions.
 * @param client - Tenant-bound PostgreSQL client.
 * @param tenantId - Authenticated tenant.
 * @param spaceId - Embedding space identifier.
 * @param dimensions - Input vector dimensions.
 * @returns Physical storage codec, or null when the space is unregistered.
 */
export async function resolveDenseSearchSpace(
  client: PoolClient, tenantId: string, spaceId: string, dimensions: number,
): Promise<EmbeddingStorageType | null> {
  inferDenseStorageType(dimensions)
  const { rows: [space] } = await client.query<{ dimensions: number; storage_type: EmbeddingStorageType }>(
    'SELECT dimensions, storage_type FROM memory.embedding_spaces WHERE tenant_id = $1 AND embedding_space_id = $2',
    [tenantId, spaceId],
  )
  if (space === undefined) return null
  if (space.dimensions !== dimensions) {
    throw new EmbeddingSpaceError('Vector dimension does not match the registered embedding space', {
      embeddingSpaceId: spaceId, expected: space.dimensions, actual: dimensions,
    })
  }
  return space.storage_type
}

/**
 * Infer the original codec for a dimension when no explicit codec was registered.
 * @param dimensions - Physical vector dimension.
 * @returns Native or generic storage codec.
 */
export function inferDenseStorageType(dimensions: number): EmbeddingStorageType {
  if (!Number.isSafeInteger(dimensions) || dimensions < 1 || dimensions > MAX_VECTOR_DIMENSIONS) {
    throw new EmbeddingSpaceError('Embedding dimensions must be between 1 and 16000', { dimensions })
  }
  if (dimensions === 1024) return 'vector_1024'
  if (dimensions === 2048) return 'halfvec_2048'
  return 'vector_generic'
}

/**
 * Format a vector for the column that matches its embedding space's codec.
 * @param client - Tenant-bound PostgreSQL client.
 * @param tenantId - Authenticated tenant.
 * @param spaceId - Embedding space identifier.
 * @param vector - Vector to store.
 * @returns The vector literal, and that literal in exactly one of the three physical columns with null in the others.
 */
export async function resolveDenseVectorColumns(
  client: PoolClient, tenantId: string, spaceId: string, vector: readonly number[],
): Promise<{ readonly lit: string; readonly v1024: string | null; readonly hv2048: string | null; readonly vRaw: string | null }> {
  const lit = formatPgVectorLiteral(vector)
  const codec = await resolveDenseSearchSpace(client, tenantId, spaceId, vector.length) ?? inferDenseStorageType(vector.length)
  return {
    lit,
    v1024: codec === 'vector_1024' ? lit : null,
    hv2048: codec === 'halfvec_2048' ? lit : null,
    vRaw: codec === 'vector_generic' ? lit : null,
  }
}

/**
 * SQL expressions shared by the indexed candidate scan and exact bounded rerank.
 * @param codec - Registered physical storage codec.
 * @param alias - Internal SQL table alias.
 * @param dimensions - Registered query dimension.
 * @param queryParam - Internal SQL bind placeholder for the query vector.
 * @returns Indexed predicate, candidate distance, and exact cosine distance.
 */
export function denseSearchSql(
  codec: EmbeddingStorageType, alias: string, dimensions: number, queryParam: string,
): { readonly predicate: string; readonly coarseDistance: string; readonly exactDistance: string } {
  if (codec === 'vector_generic') {
    const width = dimensions <= 4096 ? 4096 : 16_000
    const column = `${alias}.vector_raw`
    const bucket = width === 4096 ? 'dimensions <= 4096' : 'dimensions > 4096'
    return {
      predicate: `${column} IS NOT NULL AND ${alias}.${bucket}`,
      coarseDistance: `binary_quantize(${column})::bit(${String(width)})
        <~> binary_quantize(${queryParam}::vector)::bit(${String(width)})`,
      exactDistance: `${column} <=> ${queryParam}::vector`,
    }
  }
  const column = `${alias}.${codec}`
  const cast = codec === 'vector_1024' ? 'vector(1024)' : 'halfvec(2048)'
  const distance = `${column} <=> ${queryParam}::${cast}`
  return { predicate: `${column} IS NOT NULL`, coarseDistance: distance, exactDistance: distance }
}
