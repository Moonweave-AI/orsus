/**
 * Admission of one vector into a registered embedding space, shared by the SQLite embedding tables.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/vector-admission
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ResolvedEmbeddedMemorySpec } from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import { encodeVectorFloat32Blob, sha256Hex, validateAndNormVector } from './lexical.ts'
import { colNumber, queryOneRow } from './row-parsers.ts'
import type { QualifiedNamespace } from './types.ts'

/**
 * Refuse a vector whose dimension differs from the one registered for its space.
 * @param db - open database.
 * @param tenantId - tenant that registered the space.
 * @param embeddingSpaceId - embedding space of the vector.
 * @param actualDim - dimension of the vector.
 * @throws {EmbeddedMemoryError} `EMBEDDING_SPACE_ERROR` on a mismatch; an unregistered space accepts any dimension.
 */
export function assertRegisteredSpaceDimension(
  db: DatabaseSync,
  tenantId: string,
  embeddingSpaceId: string,
  actualDim: number,
): void {
  const spaceRow = queryOneRow(
    db,
    'SELECT dimensions FROM embedding_spaces WHERE tenant_id = ? AND embedding_space_id = ?',
    tenantId,
    embeddingSpaceId,
  )
  if (spaceRow !== undefined) {
    const expectedDim = colNumber(spaceRow['dimensions'], -1)
    if (expectedDim !== actualDim) {
      throw new EmbeddedMemoryError(
        'EMBEDDING_SPACE_ERROR',
        `Embedding dimension mismatch for space "${embeddingSpaceId}": expected ${String(expectedDim)}, got ${String(actualDim)}`,
        { embeddingSpaceId, expectedDim, actualDim },
      )
    }
  }
}

/**
 * Validate a vector, check it against the dimension registered for its space, and encode it for storage.
 * @param db - open database inside the caller's transaction.
 * @param spec - resolved storage configuration.
 * @param tenantId - tenant that registered the space.
 * @param embeddingSpaceId - embedding space of the vector.
 * @param vector - vector to store.
 * @returns the L2 norm and the Float32 blob.
 * @throws {EmbeddedMemoryError} `EMBEDDING_SPACE_ERROR` when the dimension differs from the registered one.
 */
export function admitSpaceVector(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  tenantId: string,
  embeddingSpaceId: string,
  vector: readonly number[],
): { readonly norm: number; readonly blob: Uint8Array } {
  const norm = validateAndNormVector(vector, embeddingSpaceId, spec.vectorGuard)
  assertRegisteredSpaceDimension(db, tenantId, embeddingSpaceId, vector.length)
  return { norm, blob: encodeVectorFloat32Blob(vector) }
}

/** One vector produced by a known embedding model, ready to be stored for a record. */
export interface ModelVectorWrite {
  readonly tenantId: string
  readonly namespace: QualifiedNamespace
  readonly embeddingSpaceId: string
  readonly modelFingerprint: string
  readonly vector: readonly number[]
  readonly nowIso: string
}

/**
 * {@link admitSpaceVector} plus the digest that identifies the space, model and vector.
 * @param db - open database inside the caller's transaction.
 * @param spec - resolved storage configuration.
 * @param write - vector and its owner scope.
 * @returns the L2 norm, the Float32 blob and the SHA-256 digest.
 * @throws {EmbeddedMemoryError} `EMBEDDING_SPACE_ERROR` when the dimension differs from the registered one.
 */
export function admitModelVector(
  db: DatabaseSync,
  spec: ResolvedEmbeddedMemorySpec,
  write: ModelVectorWrite,
): { readonly norm: number; readonly blob: Uint8Array; readonly digest: string } {
  const admitted = admitSpaceVector(db, spec, write.tenantId, write.embeddingSpaceId, write.vector)
  return { ...admitted, digest: sha256Hex(`${write.embeddingSpaceId}:${write.modelFingerprint}:${write.vector.join(',')}`) }
}
