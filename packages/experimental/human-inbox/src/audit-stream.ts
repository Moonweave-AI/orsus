/**
 * Record rules and storage helpers of the append-only audit stream.
 * @module @moonweaveai/dsh-experimental-human-inbox/audit-stream
 */

import type { DomainTransaction } from '@moonweaveai/dsh-storage-domain'
import { AUDIT_TAKEOVER_PHASES } from './audit-stream-types.ts'
import type { AuditStreamKind, AuditStreamQuery, AuditStreamRecord, NewAuditStreamRecord } from './audit-stream-types.ts'
import { AuditStreamInvalid, AuditStreamRewriteRefused } from './errors.ts'
import { auditKey } from './schema.ts'
import type { inboxItemDomainSpec } from './schema.ts'

/** Longest `subject`. */
const MAX_SUBJECT = 256
/** Longest `summary` and longest string `detail` value. */
const MAX_TEXT = 2000
/** Most `detail` keys and longest key. */
const MAX_DETAIL_KEYS = 32
const MAX_DETAIL_KEY = 64

/** Detail names that would hold a secret; a producer chooses another name for a non-secret fact. */
const SECRET_KEY = /secret|password|passwd|authorization|api[-_]?key|credential|token/iu
/** Credential values as they appear in headers and provider keys. */
const SECRET_VALUE = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}/u
/** Absolute POSIX, drive-letter, or UNC paths at the start of a word. */
const HOST_PATH = /(?:^|[\s"'=(])(?:\/[\w.-]+\/[\w.-]+|[A-Za-z]:[\\/]|\\\\[\w.-]+\\)/u

/** Detail fields each kind must carry as non-empty text; the type keeps this table complete for every kind. */
const REQUIRED_DETAIL: Readonly<Record<AuditStreamKind, readonly string[]>> = {
  approval: [],
  'egress-decision': [],
  'capability-install': [],
  'environment-lifecycle': [],
  'environment-takeover': ['takeoverId'],
  'environment-control': ['operation', 'requestedBy', 'reason'],
}

/**
 * Refuse a record that breaks the rules before anything is stored.
 * @param record - producer input.
 * @throws AuditStreamInvalid with the violated rule; the message never repeats a refused value.
 */
export function assertAuditRecord(record: NewAuditStreamRecord): void {
  const text = (field: string, value: string, max: number): void => {
    if (value.trim().length === 0) throw new AuditStreamInvalid(`its ${field} is blank`)
    if (value.length > max) throw new AuditStreamInvalid(`its ${field} is longer than ${max} characters`)
    if (SECRET_VALUE.test(value)) throw new AuditStreamInvalid(`its ${field} contains a credential value`)
    if (HOST_PATH.test(value)) throw new AuditStreamInvalid(`its ${field} contains a Host path`)
  }
  text('subject', record.subject, MAX_SUBJECT)
  text('summary', record.summary, MAX_TEXT)
  const detail = record.detail ?? {}
  const keys = Object.keys(detail)
  if (keys.length > MAX_DETAIL_KEYS) throw new AuditStreamInvalid(`it has more than ${MAX_DETAIL_KEYS} detail fields`)
  for (const key of keys) {
    if (key.length === 0 || key.length > MAX_DETAIL_KEY) throw new AuditStreamInvalid('a detail field name is empty or too long')
    if (SECRET_KEY.test(key)) throw new AuditStreamInvalid(`detail field '${key}' is named like a secret`)
    const value = detail[key]
    if (typeof value === 'string' && value.length > 0) text(`detail field '${key}'`, value, MAX_TEXT)
    if (typeof value === 'number' && !Number.isFinite(value)) throw new AuditStreamInvalid(`detail field '${key}' is not finite`)
  }
  for (const name of REQUIRED_DETAIL[record.kind]) {
    const value = detail[name]
    if (typeof value !== 'string' || value === '') throw new AuditStreamInvalid(`a ${record.kind} record needs detail '${name}'`)
  }
  const phase = detail['phase']
  if (record.kind === 'environment-takeover' && !AUDIT_TAKEOVER_PHASES.some(allowed => allowed === phase)) {
    throw new AuditStreamInvalid("a takeover record needs detail 'phase' of started or ended")
  }
}

/**
 * Store a record after the last one inside an open transaction.
 * @param tx - transaction of the inbox domain.
 * @param record - validated producer input.
 * @param at - epoch milliseconds to stamp.
 * @returns the stored record.
 * @throws AuditStreamRewriteRefused when the next slot is occupied.
 */
export function appendAuditRecord(
  tx: DomainTransaction<typeof inboxItemDomainSpec>,
  record: NewAuditStreamRecord,
  at: number,
): AuditStreamRecord {
  const table = tx.table('audit_stream')
  const seq = table.size + 1
  const key = auditKey(seq)
  if (table.get(key) !== undefined) throw new AuditStreamRewriteRefused(seq)
  const stored: AuditStreamRecord = {
    seq, at, kind: record.kind, actor: structuredClone(record.actor), subject: record.subject, summary: record.summary,
    detail: { ...record.detail },
  }
  table.put(key, stored)
  return stored
}

/**
 * Select records in sequence order, whatever order the storage backend iterates.
 * @param records - table entries.
 * @param query - selection.
 * @param defaultLimit - page size when the query has no `limit`.
 * @returns detached matching records.
 */
export function selectAuditRecords(
  records: Iterable<readonly [string, AuditStreamRecord]>,
  query: AuditStreamQuery,
  defaultLimit: number,
): readonly AuditStreamRecord[] {
  const limit = query.limit ?? defaultLimit
  const selected: AuditStreamRecord[] = []
  const ordered = [...records].sort(([left], [right]) => left.localeCompare(right))
  for (const [, record] of ordered) {
    if (selected.length >= limit) break
    if (query.afterSeq !== undefined && record.seq <= query.afterSeq) continue
    if (query.kind !== undefined && record.kind !== query.kind) continue
    if (query.subject !== undefined && record.subject !== query.subject) continue
    selected.push(structuredClone(record))
  }
  return selected
}
