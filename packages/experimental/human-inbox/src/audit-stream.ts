/**
 * Record rules and storage helpers of the append-only audit stream.
 * @module @moonweaveai/cantilune-experimental-human-inbox/audit-stream
 */

import type { DomainTransaction, DomainTransactionTable } from '@moonweaveai/cantilune-storage-domain'
import { AUDIT_TAKEOVER_PHASES } from './audit-stream-types.ts'
import type { AuditDetailValue, AuditStreamKind, AuditStreamQuery, AuditStreamRecord, NewAuditStreamRecord } from './audit-stream-types.ts'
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
const SECRET_VALUE = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAKIA[0-9A-Z]{16}/gu
/** Absolute POSIX (two or more segments), drive-letter, or UNC paths at the start of a word; `path` is the path itself. */
const HOST_PATH = /(?<lead>^|[\s"'=(])(?<path>(?:\/[\w.-]+){2,}|[A-Za-z]:[\\/][^\s"')]*|\\\\[\w.-]+\\[^\s"')]*)/gu
/** Text a redacted credential value becomes. */
export const REDACTED_CREDENTIAL = '[redacted-credential]'
/** Text a redacted Host path becomes. */
export const REDACTED_PATH = '[redacted-path]'
/** Value stored under a renamed key when a detail key is named like a secret and the record is redacted. */
const REDACTED_VALUE = '[redacted]'

/** Rules an audit record is checked or redacted against. */
export interface AuditRecordRules {
  /** Absolute paths that name locations inside an environment (for example `/workspace`); paths under them are not Host paths. */
  readonly environmentPathRoots: readonly string[]
}

/** Whether `path` is a POSIX path under one of the environment roots, without parent traversal. */
function isEnvironmentPath(path: string, rules: AuditRecordRules): boolean {
  if (!path.startsWith('/') || path.split('/').includes('..')) return false
  return rules.environmentPathRoots.some(root => path === root || path.startsWith(`${root}/`))
}

/** Whether `value` holds a Host path: an absolute path that is not under an environment root. */
function hasHostPath(value: string, rules: AuditRecordRules): boolean {
  let found = false
  value.replace(HOST_PATH, (whole, _lead: string, path: string) => {
    if (!isEnvironmentPath(path, rules)) found = true
    return whole
  })
  return found
}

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
 * @param rules - environment path roots that are not Host paths.
 * @throws AuditStreamInvalid with the violated rule; the message never repeats a refused value.
 */
export function assertAuditRecord(record: NewAuditStreamRecord, rules: AuditRecordRules): void {
  const text = (field: string, value: string, max: number): void => {
    if (value.trim().length === 0) throw new AuditStreamInvalid(`its ${field} is blank`)
    if (value.length > max) throw new AuditStreamInvalid(`its ${field} is longer than ${max} characters`)
    if (new RegExp(SECRET_VALUE).test(value)) throw new AuditStreamInvalid(`its ${field} contains a credential value`)
    if (hasHostPath(value, rules)) throw new AuditStreamInvalid(`its ${field} contains a Host path`)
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

/** Replace credential values and Host paths in `value`, then cut it to `max` characters. */
function redactText(value: string, max: number, rules: AuditRecordRules): string {
  const hidden = value
    .replace(SECRET_VALUE, REDACTED_CREDENTIAL)
    .replace(HOST_PATH, (whole, lead: string, path: string) => (
      isEnvironmentPath(path, rules) ? whole : `${lead}${REDACTED_PATH}`
    ))
  return hidden.length > max ? `${hidden.slice(0, max - 1)}…` : hidden
}

/**
 * Hide what a record of the Host's own producers must not store, so the decision it reports is kept: credential
 * values and Host paths become placeholders, over-long text is cut, secret-named detail values and non-finite numbers
 * are replaced. A caller-supplied record keeps {@link assertAuditRecord}'s refusal instead.
 * @param record - producer input.
 * @param rules - environment path roots that are not Host paths.
 * @returns a record that passes {@link assertAuditRecord} unless its identity fields are blank or its detail shape is invalid.
 */
export function redactAuditRecord(record: NewAuditStreamRecord, rules: AuditRecordRules): NewAuditStreamRecord {
  const detail: Record<string, AuditDetailValue> = {}
  let hidden = 0
  for (const [key, value] of Object.entries(record.detail ?? {})) {
    if (SECRET_KEY.test(key)) detail[`redacted-field-${hidden += 1}`] = REDACTED_VALUE
    else if (typeof value === 'string') detail[key] = redactText(value, MAX_TEXT, rules)
    else detail[key] = typeof value === 'number' && !Number.isFinite(value) ? null : value
  }
  return {
    ...record,
    subject: redactText(record.subject, MAX_SUBJECT, rules),
    summary: redactText(record.summary, MAX_TEXT, rules),
    detail,
  }
}

/**
 * Position after the newest stored record. Retention may have removed older records, so the table size cannot give it.
 * @param table - the stream table.
 * @returns the next sequence number; a newest record whose own `seq` disagrees with its key refuses the append.
 * @throws AuditStreamRewriteRefused when the newest record's `seq` disagrees with its key.
 */
function nextAuditSeq(table: DomainTransactionTable<string, AuditStreamRecord>): number {
  let newest: [string, AuditStreamRecord] | undefined
  for (const entry of table.entries()) if (newest === undefined || entry[0] > newest[0]) newest = entry
  if (newest === undefined) return 1
  const position = Number(newest[0])
  if (newest[1].seq !== position) throw new AuditStreamRewriteRefused(position)
  return position + 1
}

/**
 * Remove records stored before a cut-off, always keeping the newest so the sequence continues.
 * @param tx - transaction of the inbox domain.
 * @param before - epoch milliseconds; records stored earlier are removed.
 * @returns how many records were removed.
 */
export function pruneAuditRecords(tx: DomainTransaction<typeof inboxItemDomainSpec>, before: number): number {
  const table = tx.table('audit_stream')
  const ordered = [...table.entries()].sort(([left], [right]) => left.localeCompare(right))
  ordered.pop()
  let removed = 0
  for (const [key, record] of ordered) {
    if (record.at < before) {
      table.delete(key)
      removed += 1
    }
  }
  return removed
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
  const seq = nextAuditSeq(table)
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
