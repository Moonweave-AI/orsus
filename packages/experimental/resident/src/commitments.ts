/** Storage operations for the resident commitment ledger. */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { commitmentRecordSchema, type commitmentDomainSpec } from './commitments-schema.ts'
import {
  CommitmentId, type CommitmentCandidateRef, type CommitmentRecord, type CommitmentSpec,
} from './commitments-types.ts'
import { CommitmentPromotionConflict, ResidentInputInvalid } from './errors.ts'
import type { MemberRef, ResidentId } from './types.ts'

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
        if (!isDeepStrictEqual(existing, { ...record, id, state: existing.state,
          ...(existing.owner === undefined ? {} : { owner: existing.owner }) })) {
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
   * Enumerate all open obligations, including deadlines beyond the agenda window.
   * @param residentId - current responsible resident.
   * @returns detached records with original fields for ownership CAS.
   */
  open(residentId: ResidentId): readonly CommitmentRecord[] {
    return structuredClone([...this.domain.table('commitments').entries()].map(([, item]) => item)
      .filter(item => item.state === 'open' && (item.owner === undefined ? item.residentId === residentId
        : item.owner.kind === 'agent' && item.owner.resident === residentId)))
  }

  /**
   * Transfer an exact open obligation and commit its durable replay receipt atomically.
   * @param key - operation identity retained by the offboarding journal.
   * @param expected - original record; any concurrent change rejects without a write.
   * @param owner - successor; the original evidence and counterparty are retained.
   * @throws ResidentInputInvalid on stale inventory or a mismatched replay.
   */
  async handoff(key: string, expected: CommitmentRecord, owner: MemberRef): Promise<void> {
    await this.domain.transaction((tx) => {
      const receipts = tx.table('handoff_receipts')
      const previous = receipts.get(key)
      const request = { expected, owner }
      if (previous !== undefined) {
        if (!isDeepStrictEqual(previous, request)) {
          throw new ResidentInputInvalid([{ path: 'handoff', message: 'the replay differs from the original handoff' }])
        }
        return
      }
      const current = tx.table('commitments').get(expected.id)
      if (current?.state !== 'open' || !isDeepStrictEqual(current, expected)) {
        throw new ResidentInputInvalid([{ path: 'handoff', message: 'commitment ownership changed' }])
      }
      tx.table('commitments').put(expected.id, { ...current, owner })
      receipts.put(key, request)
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
      .filter(record => (record.owner === undefined ? record.residentId === residentId
        : record.owner.kind === 'agent' && record.owner.resident === residentId) && record.state === 'open' && record.due <= cutoff)
      .sort((a, b) => a.due - b.due || Number(a.id > b.id) - Number(a.id < b.id))
  }
}
