/**
 * Service Definition for `ctx.memory`, a resident's valid-time fact memory and episode record. Providers such as
 * `memory-sqlite` implement the abstract service; model tools and residents consume it.
 * @module @moonweaveai/dsh-experimental-memory
 */

import { Context, Service } from '@moonweaveai/cordis'
import type {
  ConsolidationReport,
  ConsolidationWindow,
  MemoryActor,
  MemoryEpisode,
  MemoryExtraction,
  MemoryExtractionReceipt,
  MemoryFact,
  MemoryItem,
  MemoryPage,
  MemoryPageRequest,
  MemoryWrite,
  RecallQuery,
} from './types.ts'
import type { FactId, ResidentId } from './ids.ts'
import { MemoryError } from './errors.ts'

export * from './ids.ts'
export type * from './types.ts'
export { MemoryError } from './errors.ts'
export type { MemoryErrorCode, MemoryErrorOptions } from './errors.ts'
export {
  TRUST_LEVELS,
  compareListedFacts,
  compareRecallItems,
  formatActor,
  isCurrentAt,
  isTrustAtLeast,
  leastTrusted,
  resolveRecallQuery,
  scoreFact,
  selectRecall,
} from './semantics.ts'

/** Facts read per page while {@link MemoryService.confirmFact} looks for its fact. */
const CONFIRM_SCAN_PAGE = 100

/**
 * Host-only verification of extraction evidence reconstructed from durable source records.
 * A positive result verifies storage, while the caller remains responsible for approving any action.
 */
export interface MemoryExtractionEvidence {
  /**
   * Verify the exact episode and atomic receipt for a previously committed extraction.
   * @param expected - original extraction reconstructed from the retained maintenance Session and job.
   * @returns whether the resident's exact extraction is durably stored. Missing, foreign, and unreceipted
   * episodes return false.
   * @throws {MemoryError} `MEMORY_EXTRACTION_INCONSISTENT` when a same-resident episode and receipt disagree
   * with the expected extraction or are malformed.
   */
  verifyCommittedExtraction(expected: MemoryExtraction): Promise<boolean>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    memory: MemoryService
    memoryExtractionEvidence: MemoryExtractionEvidence
  }
}

/**
 * Abstract resident memory service. Subclass, implement the abstract methods, and load the subclass as a plugin; it
 * registers as `ctx.memory` (one provider per context).
 *
 * Facts carry a validity interval: a fact holds from `validFrom` inclusive until `invalidAt` exclusive. Invalidating
 * a fact sets `invalidAt` and keeps the row, so history stays readable and a wrong fact is withdrawn without
 * erasure. Every fact names the Session event it came from and carries a {@link Trust} level.
 *
 * Implementations must honor these semantics:
 * - {@link recall} evaluates facts at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or
 *   `invalidAt <= asOf`. Results are ordered by descending `score`; an `untrusted` fact has its score multiplied by
 *   the provider's configured weight and carries `untrustedMarker: true`. `minTrust` removes less trusted facts.
 *   The helpers {@link resolveRecallQuery}, {@link scoreFact}, and {@link selectRecall} implement these rules.
 * - Recall and listing return only the addressed resident's facts. Facts never move between residents.
 * - {@link remember} never alters an existing statement. A write carrying `supersedes` invalidates the named fact at
 *   the new fact's `validFrom` in the same atomic step.
 * - {@link invalidate} never deletes. It rejects with a {@link MemoryError} and changes nothing when the fact is
 *   unknown, already invalidated, addressed by an agent of another resident, or `at` precedes its `validFrom`.
 * - {@link correctFact} withdraws a currently valid fact of the addressed resident, rejecting missing, foreign,
 *   and inactive facts uniformly.
 * - {@link listCurrent} lists facts that hold now in the order of {@link compareListedFacts}.
 */
export abstract class MemoryService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'memory')
  }

  /**
   * Find facts relevant to a query, as they held at one instant.
   * @param query - resident, text, optional entities, instant, limit, and minimum trust.
   * @returns at most `limit` items that hold at the resolved `asOf`, best first.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or an invalid `asOf`.
   */
  abstract recall(query: RecallQuery): Promise<readonly MemoryItem[]>

  /**
   * Store one fact.
   * @param write - the fact, its source event, and its trust level.
   * @returns the id of the stored fact.
   * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom` (`MEMORY_FACT_NOT_FOUND`,
   * `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or `MEMORY_FORBIDDEN` for another resident's fact); no
   * fact is stored.
   */
  abstract remember(write: MemoryWrite): Promise<FactId>

  /**
   * Withdraw a fact from recall at an instant, keeping its history.
   * @param id - the fact to invalidate.
   * @param at - the first instant at which the fact no longer holds; it may be in the past or the future.
   * @param reason - why the fact is withdrawn, recorded with the invalidation.
   * @param actor - who withdraws it, recorded with the invalidation.
   * @returns after the invalidation is durable.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or
   * `MEMORY_FORBIDDEN`; no fact changes.
   */
  abstract invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void>

  /**
   * Withdraw one resident's currently valid fact from recall, enforcing resident fact ownership.
   * @param resident - resident that owns the fact.
   * @param fact - fact id to invalidate.
   * @param at - first instant at which the fact no longer holds.
   * @param reason - why the fact is withdrawn, recorded with the invalidation.
   * @param actor - who withdraws it, recorded with the invalidation.
   * @returns after the invalidation is durable.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is inactive.
   */
  abstract correctFact(
    resident: ResidentId,
    fact: FactId,
    at: Date,
    reason: string,
    actor: MemoryActor,
  ): Promise<void>

  /**
   * Raise one currently valid fact to `verified` after a human confirmed it. The fact is replaced, at `at` (clamped
   * to at least the fact's `validFrom` so clock skew cannot reject an approval), by a copy with the same statement,
   * entities, and source whose trust is `verified`; the original keeps its history.
   * @param resident - resident that owns the fact.
   * @param fact - fact id to confirm.
   * @param at - requested instant at which the verified copy holds; clamped to at least the fact's `validFrom`.
   * @returns the id of the verified copy.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is not
   * current; `MEMORY_INVALID_REQUEST` when `at` is an invalid date or the fact has a scheduled end (`invalidAt` in the
   * future), which a verified copy could not keep. Nothing changes.
   */
  async confirmFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    if (Number.isNaN(at.getTime())) {
      throw new MemoryError('memory: the confirmation time is an invalid date', 'MEMORY_INVALID_REQUEST', { fact })
    }
    let after: FactId | undefined
    for (;;) {
      const page = await this.listCurrent(resident, { limit: CONFIRM_SCAN_PAGE, ...after === undefined ? {} : { after } })
      const found = page.items.find(item => item.id === fact)
      if (found !== undefined) {
        if (found.invalidAt !== undefined) {
          throw new MemoryError(
            `memory: fact ${fact} has a scheduled end, so it cannot be confirmed; let it expire or correct it`,
            'MEMORY_INVALID_REQUEST', { fact },
          )
        }
        const effectiveAt = at.getTime() < found.validFrom.getTime() ? found.validFrom : at
        return this.remember({
          resident,
          statement: found.statement,
          entities: found.entities,
          ...found.entity === undefined ? {} : { entity: found.entity },
          ...found.predicate === undefined ? {} : { predicate: found.predicate },
          validFrom: effectiveAt,
          source: found.source,
          trust: 'verified',
          supersedes: fact,
        })
      }
      if (page.next === undefined) {
        throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`, 'MEMORY_FACT_NOT_FOUND', { fact })
      }
      after = page.next
    }
  }

  /**
   * Merge duplicates, invalidate contradicted facts, decay unused facts, and refresh the self-summary of one resident.
   * @param resident - whose memory to consolidate.
   * @param window - the creation-time range of facts and episodes to examine.
   * @returns what the pass changed.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the window is empty or reversed.
   */
  abstract consolidate(resident: ResidentId, window: ConsolidationWindow): Promise<ConsolidationReport>

  /**
   * List the facts that hold now.
   * @param resident - whose facts to list.
   * @param page - page size and continuation.
   * @returns one page ordered by {@link compareListedFacts}.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit`; `MEMORY_FACT_NOT_FOUND` for an unknown
   * `after`.
   */
  abstract listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>>

  /**
   * Check one resident's fact at the provider's current time without changing memory.
   * @param resident - resident whose fact may be checked.
   * @param fact - the exact fact id.
   * @returns true when the fact belongs to the resident and holds at the sampled time; false for a missing,
   * foreign, future, or invalid fact.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support exact current-fact lookup.
   */
  hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support exact current-fact lookup for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST', { fact },
    ))
  }

  /**
   * Record the summary of a Session event range.
   * @param episode - the resident, the Session range, the summary, and the extracted commitments.
   * @returns after the episode is durable.
   */
  abstract recordEpisode(episode: MemoryEpisode): Promise<void>
  /** Whether this provider can commit atomic, replay-safe extraction bundles. */
  readonly supportsExtraction: boolean = false

  /**
   * Commit an episode and its facts together under a stable extraction key.
   * Repeating the key with the same input returns its original receipt. A different input is refused.
   * @param extraction - the validated source range, episode and facts.
   * @returns the original or newly committed receipt.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider cannot commit extractions or the key conflicts.
   */
  commitExtraction(extraction: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    return Promise.reject(new MemoryError(
      `memory: the provider cannot commit extraction "${extraction.id}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

}
