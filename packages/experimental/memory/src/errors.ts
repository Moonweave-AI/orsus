/** Typed failures that memory providers raise and consumers route on. */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { FactId } from './ids.ts'

/**
 * Stable machine-routable memory failure taxonomy.
 *
 * - `MEMORY_INVALID_REQUEST`: the provider cannot accept an input or does not support the requested operation. Nothing changed.
 * - `MEMORY_EXTRACTION_INCONSISTENT`: a stored episode and receipt could not be verified against the original extraction.
 * - `MEMORY_INVALID_INTERVAL`: an invalidation instant precedes the fact's `validFrom`. Nothing changed.
 * - `MEMORY_FACT_NOT_FOUND`: the fact id is unknown to the provider. Nothing changed.
 * - `MEMORY_FACT_ALREADY_INVALID`: the fact already has an `invalidAt`; the first invalidation is kept.
 * - `MEMORY_FORBIDDEN`: the actor may not change the fact, for example an agent addressing another resident's fact.
 * - `MEMORY_PROCEDURE_NOT_FOUND`: the procedure id is unknown to the provider or belongs to another resident. Nothing changed.
 */
export type MemoryErrorCode =
  | 'MEMORY_INVALID_REQUEST'
  | 'MEMORY_EXTRACTION_INCONSISTENT'
  | 'MEMORY_INVALID_INTERVAL'
  | 'MEMORY_FACT_NOT_FOUND'
  | 'MEMORY_FACT_ALREADY_INVALID'
  | 'MEMORY_FORBIDDEN'
  | 'MEMORY_PROCEDURE_NOT_FOUND'

/** Detail beyond the standard error options. */
export interface MemoryErrorOptions extends ErrorOptions {
  /** The fact the failure concerns, when one is addressed. */
  readonly fact?: FactId
}

/** Typed memory failure whose `code` is one closed taxonomy member; every code leaves stored facts unchanged. */
export class MemoryError extends HarnessError {
  declare readonly code: MemoryErrorCode
  /** The fact the failure concerns, when one is addressed. */
  readonly fact: FactId | undefined

  /**
   * @param message - readable summary naming the rejected value.
   * @param code - taxonomy member to route on.
   * @param options - cause and addressed fact.
   */
  constructor(message: string, code: MemoryErrorCode, options?: MemoryErrorOptions) {
    super(message, code, options)
    this.fact = options?.fact
  }
}
