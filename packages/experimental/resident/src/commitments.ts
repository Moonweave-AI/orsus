/** Storage operations for the resident commitment ledger. */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { commitmentRecordSchema, type commitmentDomainSpec } from './commitments-schema.ts'
import {
  CommitmentId, type CommitmentCandidateRef, type CommitmentRecord, type CommitmentSpec,
} from './commitments-types.ts'
import { CommitmentPromotionConflict, ResidentInputInvalid } from './errors.ts'
import type { ResidentId } from './types.ts'

const AGENDA_WINDOW_MS = 24 * 60 * 60 * 1_000

/** Internal ledger for writes whose member, source, and authority the caller has verified. */
export class CommitmentLedger {
  /** @param domain - the opened `commitment` domain, closed by the caller. */
  constructor(private readonly domain: Domain<typeof commitmentDomainSpec>) {}

  /**
   * Record an authorized obligation. For promotions, retries with the same candidate and
   * obligation return the first record. A different obligation under the same candidate is refused.
   * @param spec - obligation with a verified member and Session evidence.
   * @param candidate - exact extraction and ordinal when consuming an authorized candidate.
   * @returns the committed record.
   * @throws ResidentInputInvalid when a record or candidate key cannot be stored.
   * @throws CommitmentPromotionConflict when the candidate already produced a different obligation.
   */
  async record(spec: CommitmentSpec, candidate?: CommitmentCandidateRef): Promise<CommitmentRecord> {
    const parsed = commitmentRecordSchema.safeParse({ ...spec, id: CommitmentId(randomUUID()), state: 'open' })
    if (!parsed.success) {
      throw new ResidentInputInvalid(parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })))
    }
    const record = parsed.data
    if (candidate === undefined) {
      await this.domain.table('commitments').put(record.id, record)
      return record
    }
    if (!Number.isSafeInteger(candidate.ordinal) || candidate.ordinal < 0 || candidate.extraction.length === 0) {
      throw new ResidentInputInvalid([{ path: 'candidate', message: 'an extraction id and a zero-based ordinal are required' }])
    }
    const key = Buffer.from(JSON.stringify([candidate.extraction, candidate.ordinal])).toString('base64url')
    return await this.domain.transaction((tx) => {
      const promotions = tx.table('promotions')
      const commitments = tx.table('commitments')
      const id = promotions.get(key)
      if (id !== undefined) {
        const existing = commitments.get(id)
        if (existing === undefined) {
          throw new Error(`Commitment promotion '${key}' refers to missing commitment '${id}'.`)
        }
        if (!isDeepStrictEqual(existing, { ...record, id, state: existing.state })) {
          throw new CommitmentPromotionConflict(candidate)
        }
        return existing
      }
      commitments.put(record.id, record)
      promotions.put(key, record.id)
      return record
    })
  }

  /**
   * Read open obligations due through the next 24 hours, including overdue obligations.
   * @param residentId - resident whose obligations are visible.
   * @param asOf - sampled agenda time in epoch milliseconds.
   * @returns obligations sorted by due time, then id.
   */
  due(residentId: ResidentId, asOf: number): readonly CommitmentRecord[] {
    const cutoff = asOf + AGENDA_WINDOW_MS
    return [...this.domain.table('commitments').entries()]
      .map(([, record]) => record)
      .filter(record => record.residentId === residentId && record.state === 'open' && record.due <= cutoff)
      .sort((a, b) => a.due - b.due || Number(a.id > b.id) - Number(a.id < b.id))
  }
}
