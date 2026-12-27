/**
 * Ledger storage in a Space database. The database is a `db` doc of the workspace domain; rows carry the entry fields
 * as custom cell values, so the owner sees and edits the ledger in the same table view as any other database.
 * @module @moonweaveai/orsus-experimental-pack-life/ledger/store
 */

import {
  EntityId, WorkspaceKindUnknown, type ActResult, type EntityPage, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { DEFAULT_DB_SCHEMA } from '@moonweaveai/orsus-experimental-workspace-knowledge'
import { z } from 'zod'
import { PackLifeError } from '../errors.ts'
import { currencyExponent } from '../money.ts'
import {
  LEDGER_KINDS, LEDGER_SOURCES, RECURRENCES, ledgerEntryId, type LedgerEntry, type LedgerEntryId,
} from './types.ts'

/** Ledger rows as read: entries plus the acknowledgement keys per entry. */
export interface StoredLedger {
  readonly entries: readonly LedgerEntry[]
  /** Finding keys the owner or a resident already handled, per entry. */
  readonly acknowledged: ReadonlyMap<LedgerEntryId, readonly string[]>
  /** Rows that are not ledger entries, such as rows a person added by hand. */
  readonly unreadable: number
}

/** Storage port of the ledger. */
export interface LedgerStore {
  /**
   * Read the ledger without creating it.
   * @param actor - reader; its Space holds the ledger.
   * @param limit - most rows to read.
   * @returns the entries, or an empty ledger when the Space has no ledger database yet.
   */
  list(actor: WorkspaceActor, limit: number): Promise<StoredLedger>
  /**
   * Add entries, creating the ledger database on first use.
   * @param actor - writer.
   * @param entries - new entries whose ids the ledger does not hold.
   * @throws PackLifeError `LEDGER_STORE_FAILED` when the Space does not apply the write.
   */
  add(actor: WorkspaceActor, entries: readonly LedgerEntry[]): Promise<void>
  /**
   * Record that a finding was handled.
   * @param actor - writer.
   * @param ref - entry the finding is about.
   * @param key - finding key.
   * @returns false when the ledger holds no such entry.
   * @throws PackLifeError `LEDGER_STORE_FAILED` when the Space does not apply the write.
   */
  acknowledge(actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean>
}

/** The workspace domain operations the Space store uses. */
export type LedgerWorkspace = Pick<WorkspaceDomainService, 'act' | 'query' | 'get'>

const ACK_LIMIT = 24

const LEDGER_COLUMNS = [
  { id: 'date', name: 'Date', type: 'date', show: true },
  { id: 'merchant', name: 'Merchant', type: 'text', show: true },
  { id: 'amount', name: 'Amount', type: 'number', show: true },
  { id: 'currency', name: 'Currency', type: 'text', show: true },
  { id: 'kind', name: 'Kind', type: 'select', show: true, options: [...LEDGER_KINDS] },
  { id: 'source', name: 'Source', type: 'select', show: false, options: [...LEDGER_SOURCES] },
  { id: 'recurrence', name: 'Cycle', type: 'select', show: true, options: [...RECURRENCES] },
  { id: 'dueDate', name: 'Due', type: 'date', show: true },
  { id: 'trialEnds', name: 'Trial ends', type: 'date', show: false },
  { id: 'paid', name: 'Paid', type: 'checkbox', show: true },
  { id: 'reference', name: 'Reference', type: 'text', show: false },
  { id: 'description', name: 'Description', type: 'text', show: false },
  { id: 'ack', name: 'Handled findings', type: 'multi', show: false },
] as const

const rowSchema = z.object({
  id: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  values: z.object({
    merchant: z.string().min(1),
    amount: z.number(),
    currency: z.string().regex(/^[A-Z]{3}$/u),
    kind: z.enum(LEDGER_KINDS),
    source: z.enum(LEDGER_SOURCES),
    paid: z.boolean(),
    description: z.string().default(''),
    recurrence: z.enum(RECURRENCES).optional(),
    dueDate: z.string().optional(),
    trialEnds: z.string().optional(),
    reference: z.string().optional(),
    ack: z.array(z.string()).default([]),
  }),
})

type CellValue = string | number | boolean | string[]

function valuesOf(entry: LedgerEntry): Record<string, CellValue> {
  const exponent = currencyExponent(entry.currency)
  return {
    merchant: entry.merchant,
    amount: entry.amountMinor / 10 ** exponent,
    currency: entry.currency,
    kind: entry.kind,
    source: entry.source,
    paid: entry.paid,
    description: entry.description,
    ...entry.recurrence === undefined ? {} : { recurrence: entry.recurrence },
    ...entry.dueDate === undefined ? {} : { dueDate: entry.dueDate },
    ...entry.trialEnds === undefined ? {} : { trialEnds: entry.trialEnds },
    ...entry.reference === undefined ? {} : { reference: entry.reference },
  }
}

function applied(result: ActResult, what: string): void {
  if (!result.ok) throw new PackLifeError(`The Space did not apply the ledger ${what} (${result.status}).`, 'LEDGER_STORE_FAILED')
}

/** Ledger store over the workspace domain. */
export class SpaceLedgerStore implements LedgerStore {
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * @param workspace - workspace domain operations.
   * @param title - title of the ledger database doc.
   */
  constructor(private readonly workspace: LedgerWorkspace, private readonly title: string) {}

  list(actor: WorkspaceActor, limit: number): Promise<StoredLedger> {
    return new Promise((resolve) => { resolve(this.read(actor, limit)) })
  }

  private read(actor: WorkspaceActor, limit: number): StoredLedger {
    const doc = this.find(actor)
    const entries: LedgerEntry[] = []
    const acknowledged = new Map<LedgerEntryId, readonly string[]>()
    let unreadable = 0
    const rows = doc === undefined ? [] : this.rowsOf(doc)
    for (const raw of rows.slice(0, limit)) {
      const parsed = rowSchema.safeParse(raw)
      if (!parsed.success) { unreadable += 1; continue }
      const { id, date, values } = parsed.data
      const exponent = currencyExponent(values.currency)
      const entryId = ledgerEntryId(id)
      entries.push({
        id: entryId, kind: values.kind, source: values.source, merchant: values.merchant, description: values.description, date,
        amountMinor: Math.round(values.amount * 10 ** exponent), currency: values.currency, paid: values.paid,
        ...values.dueDate === undefined ? {} : { dueDate: values.dueDate },
        ...values.trialEnds === undefined ? {} : { trialEnds: values.trialEnds },
        ...values.recurrence === undefined ? {} : { recurrence: values.recurrence },
        ...values.reference === undefined ? {} : { reference: values.reference },
      })
      acknowledged.set(entryId, values.ack)
    }
    return { entries, acknowledged, unreadable: unreadable + Math.max(0, rows.length - limit) }
  }

  add(actor: WorkspaceActor, entries: readonly LedgerEntry[]): Promise<void> {
    return this.serialized(async () => {
      const docId = await this.ensure(actor)
      const rows = entries.map(entry => ({
        id: entry.id, title: entry.merchant, status: entry.paid ? 'done' : 'todo', owner: actor.id, date: entry.date,
        area: [entry.kind], risk: 'low', values: valuesOf(entry),
      }))
      applied(await this.workspace.act('importDbCsv', { docId, rows }, actor), 'write')
    })
  }

  acknowledge(actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean> {
    return this.serialized(async () => {
      const doc = this.find(actor)
      const row = doc === undefined ? undefined : this.rowsOf(doc).find(candidate => candidate['id'] === ref)
      if (doc === undefined || row === undefined) return false
      const parsed = rowSchema.safeParse(row)
      const held = parsed.success ? parsed.data.values.ack : []
      const next = held.includes(key) ? held : [...held, key].slice(-ACK_LIMIT)
      applied(await this.workspace.act('updateDbRow', { docId: doc.id, rowId: ref, patch: { values: { ack: next } } }, actor), 'update')
      return true
    })
  }

  private serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run)
    // The failure reaches this call's caller through `next`; the queue only waits for it to settle.
    this.tail = next.catch((_error: unknown) => undefined)
    return next
  }

  private find(actor: WorkspaceActor): WorkspaceEntity | undefined {
    return this.docs(actor).items.find(item => item['kind'] === 'db' && item['title'] === this.title && item['trashed'] !== true)
  }

  private docs(actor: WorkspaceActor): EntityPage {
    try {
      return this.workspace.query('doc', {}, actor)
    } catch (error: unknown) {
      if (error instanceof WorkspaceKindUnknown) {
        throw new PackLifeError('The workspace knowledge plugin that owns database docs is not mounted.', 'LEDGER_STORE_FAILED', { cause: error })
      }
      throw error
    }
  }

  private rowsOf(doc: WorkspaceEntity): readonly Record<string, unknown>[] {
    const db = doc['db']
    const rows = typeof db === 'object' && db !== null && !Array.isArray(db) ? db['rows'] : undefined
    return Array.isArray(rows) ? rows.filter((row): row is Record<string, never> => typeof row === 'object' && row !== null && !Array.isArray(row)) : []
  }

  private async ensure(actor: WorkspaceActor): Promise<string> {
    const found = this.find(actor)
    if (found !== undefined) return found.id
    const created = await this.workspace.act('createDoc', { title: this.title, kind: 'db' }, actor)
    applied(created, 'database creation')
    const id = created.ok && typeof created.value === 'object' && created.value !== null && !Array.isArray(created.value) ? created.value['id'] : undefined
    if (typeof id !== 'string') throw new PackLifeError('The Space created the ledger database without returning its id.', 'LEDGER_STORE_FAILED')
    applied(await this.workspace.act('saveDbViews', { docId: id, schema: [...DEFAULT_DB_SCHEMA, ...LEDGER_COLUMNS] }, actor), 'schema')
    return EntityId(id)
  }
}
