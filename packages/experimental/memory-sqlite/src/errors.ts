/**
 * Typed failures of the SQLite memory provider that are not part of the shared `MemoryError` taxonomy.
 * @module @moonweaveai/cantilune-experimental-memory-sqlite/src/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { FactId } from '@moonweaveai/cantilune-experimental-memory'

/**
 * Stable machine-routable failure taxonomy of the provider's own storage and configuration.
 *
 * - `MEMORY_SQLITE_SCHEMA_NEWER`: the file was written by a newer build. Nothing was changed; open it with that
 *   build.
 * - `MEMORY_SQLITE_SCHEMA_UNRECOGNIZED`: the file holds tables this provider did not create, or its `meta` row is
 *   missing. Nothing was changed.
 * - `MEMORY_SQLITE_MIGRATIONS_INVALID`: a migration list is not the contiguous sequence 1, 2, 3, and so on. Nothing
 *   was changed.
 * - `MEMORY_SQLITE_CONFIG`: a configuration value was rejected while the plugin loaded. Nothing was opened.
 * - `MEMORY_SQLITE_EMBEDDER_MISSING`: `embedding` names a model route but no `MemoryEmbedder` was supplied. Nothing
 *   was opened.
 * - `MEMORY_SQLITE_EMBEDDING_INVALID`: the embedder returned a missing vector, one of the wrong dimension, or one
 *   that is not finite and non-zero. The write or recall that asked for it changed nothing.
 * - `MEMORY_SQLITE_SUPERSEDES_UNRELATED`: a write names a `supersedes` fact that shares no entity with it. Neither
 *   fact was changed or stored; `fact` names the fact that was not superseded.
 */
export type MemorySqliteErrorCode =
  | 'MEMORY_SQLITE_SCHEMA_NEWER'
  | 'MEMORY_SQLITE_SCHEMA_UNRECOGNIZED'
  | 'MEMORY_SQLITE_MIGRATIONS_INVALID'
  | 'MEMORY_SQLITE_SUMMARY_INVALID'
  | 'MEMORY_SQLITE_CONFIG'
  | 'MEMORY_SQLITE_EMBEDDER_MISSING'
  | 'MEMORY_SQLITE_EMBEDDING_INVALID'
  | 'MEMORY_SQLITE_SUPERSEDES_UNRELATED'

/** Detail beyond the standard error options. */
export interface MemorySqliteErrorOptions extends ErrorOptions {
  /** The memory file the failure concerns, when one was being opened. */
  readonly path?: string
  /** The stored fact the failure concerns, when one is addressed. */
  readonly fact?: FactId
}

/** Typed provider failure whose `code` is one closed {@link MemorySqliteErrorCode} member. */
export class MemorySqliteError extends HarnessError {
  declare readonly code: MemorySqliteErrorCode
  /** The memory file the failure concerns, when one was being opened. */
  readonly path: string | undefined
  /** The stored fact the failure concerns, when one is addressed. */
  readonly fact: FactId | undefined

  /**
   * @param message - readable summary naming the value or version involved.
   * @param code - taxonomy member to route on.
   * @param options - cause chain, the file concerned, and the addressed fact.
   */
  constructor(message: string, code: MemorySqliteErrorCode, options?: MemorySqliteErrorOptions) {
    super(message, code, options)
    this.path = options?.path
    this.fact = options?.fact
  }
}
