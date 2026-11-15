/**
 * Read admitted duty triggers from `ctx.duties` without a compile-time dependency on that package.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-ledger
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ExperimentLedgerFailed } from './experiments-errors.ts'

/** One admitted trigger observed in a duty ledger. */
export interface DutyActivation {
  /** Trigger event id. */
  readonly triggerId: string
  /** Duty id text from the ledger row. */
  readonly dutyId: string
  /** Epoch milliseconds when the event occurred. */
  readonly at: number
}

/** A page of admitted triggers. `truncated` or `untrusted` means the page cannot decide a winner. */
export interface DutyActivationPage {
  readonly rows: readonly DutyActivation[]
  /** The ledger returned more rows than the configured page, so some activations may be missing. */
  readonly truncated: boolean
  /** An activated or coalesced row lacked a usable id, duty, or time. */
  readonly untrusted: boolean
}

/**
 * Build the activation reader the workforce plugin passes to the trial service.
 * @param ctx - host context. `duties` is read when that service is loaded.
 * @param limit - most rows requested. The reader asks for one extra row to detect a full page.
 * @returns a reader bound to that context and limit.
 */
export function dutyActivationReader(
  ctx: Context,
  limit: number,
): (residentId: ResidentId, since: number, until: number) => Promise<DutyActivationPage> {
  return (residentId, since, until) => readDutyActivations(ctx, residentId, since, until, limit)
}

/**
 * Read admitted triggers for one resident. Dropped and deferred rows are ignored.
 * When `duties` is not loaded, the page is empty and trusted.
 * @param ctx - host context.
 * @param residentId - the resident whose ledger to read.
 * @param since - epoch milliseconds, inclusive.
 * @param until - epoch milliseconds, inclusive, matching the ledger's until bound.
 * @param limit - most rows that still count as a complete page.
 * @returns the page.
 * @throws ExperimentLedgerFailed when the ledger throws or does not return a list.
 */
export async function readDutyActivations(
  ctx: Context,
  residentId: ResidentId,
  since: number,
  until: number,
  limit: number,
): Promise<DutyActivationPage> {
  const service: unknown = ctx.get('duties')
  if (!hasLedger(service)) return { rows: [], truncated: false, untrusted: false }
  let raw: unknown
  try {
    raw = await service.ledger(residentId, { since: new Date(since), until: new Date(until), limit: limit + 1 })
  } catch (error) {
    throw new ExperimentLedgerFailed(residentId, error)
  }
  return parseDutyActivations(raw, residentId, limit)
}

/**
 * Interpret a ledger result. Rows that are not admitted triggers are skipped.
 * @param raw - the ledger return value.
 * @param residentId - the resident, named when the value is not a list.
 * @param limit - most rows that still count as a complete page.
 * @returns the page.
 * @throws ExperimentLedgerFailed when `raw` is not a list.
 */
export function parseDutyActivations(raw: unknown, residentId: ResidentId, limit: number): DutyActivationPage {
  if (!Array.isArray(raw)) throw new ExperimentLedgerFailed(residentId)
  const rows: DutyActivation[] = []
  let untrusted = false
  for (const row of raw) {
    const parsed = parseRow(row)
    if (parsed === 'skip') continue
    if (parsed === 'bad') untrusted = true
    else rows.push(parsed)
  }
  return { rows, truncated: raw.length > limit, untrusted }
}

function hasLedger(value: unknown): value is {
  ledger(residentId: ResidentId, range: { since: Date; until: Date; limit: number }): Promise<unknown>
} {
  return typeof value === 'object' && value !== null && 'ledger' in value && typeof value.ledger === 'function'
}

/** `skip` is a row that is not an admitted trigger. `bad` is an admitted trigger the trial cannot trust. */
function parseRow(row: unknown): DutyActivation | 'skip' | 'bad' {
  if (typeof row !== 'object' || row === null) return 'bad'
  const decision = readDecision(row)
  if (decision === 'other') return 'skip'
  if (decision !== 'admitted') return 'bad'
  const triggerId = readString(row, 'eventId')
  const dutyId = readString(row, 'dutyId')
  const at = readTime(row)
  if (triggerId === undefined || dutyId === undefined || at === undefined) return 'bad'
  if (triggerId.length > 200 || /[\u0000-\u001f\u007f]/.test(triggerId)) return 'bad'
  return { triggerId, dutyId, at }
}

function readDecision(row: object): 'admitted' | 'other' | 'bad' {
  const decision = field(row, 'decision')
  if (typeof decision !== 'object' || decision === null) return 'bad'
  const kind = field(decision, 'decision')
  if (kind === 'activated' || kind === 'coalesced') return 'admitted'
  if (kind === 'dropped' || kind === 'deferred') return 'other'
  return 'bad'
}

function readTime(row: object): number | undefined {
  const value = field(row, 'occurredAt')
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function readString(row: object, key: string): string | undefined {
  const value = field(row, key)
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function field(value: object, key: string): unknown {
  if (!Object.hasOwn(value, key)) return undefined
  const item: unknown = Reflect.get(value, key)
  return item
}
