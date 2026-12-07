/** A workspace domain double that keeps database docs and serves the actions the ledger store calls. */

import {
  ActivityId, ApprovalItemId, EntityId, WorkspaceKindUnknown, type ActResult, type EntityPage, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/cantilune-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { LedgerWorkspace } from '../src/ledger/store.ts'

type Json = { [key: string]: JsonValue }
interface FakeDoc { id: string; title: string; kind: string; trashed?: boolean; rows: Json[]; schema: JsonValue[]; db?: JsonValue }

function recordOf(value: unknown): Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

/** The string at a key of an action input, or an empty string. */
function text(fields: Record<string, JsonValue>, key: string): string {
  const value = fields[key]
  return typeof value === 'string' ? value : ''
}

/** Workspace double with a call log and failure switches. */
export class FakeWorkspace {
  readonly docs = new Map<string, FakeDoc>()
  readonly calls: { name: string; input: unknown; actor: WorkspaceActor }[] = []
  /** Make every action of this name fail with this status. */
  readonly refuse = new Map<string, 'refused' | 'pending' | 'forbidden'>()
  /** Make `query` throw as when no owner registered the kind. */
  unmounted = false
  /** Make `query` fail with an unrelated error. */
  broken = false
  /** Make `createDoc` return a value without an id. */
  idless = false
  /** Make `createDoc` return no value at all. */
  valueless = false
  private next = 1

  /** The operations the ledger store takes. */
  readonly port: LedgerWorkspace = {
    act: (name, input, actor) => Promise.resolve(this.act(name, input, actor)),
    query: (_kind, _filter, _actor): EntityPage => {
      if (this.unmounted) throw new WorkspaceKindUnknown('doc')
      if (this.broken) throw new Error('storage failed')
      return { items: [...this.docs.values()].map(doc => this.entity(doc)), nextCursor: null }
    },
    get: (_kind, id): WorkspaceEntity | undefined => {
      const doc = this.docs.get(id)
      return doc === undefined ? undefined : this.entity(doc)
    },
  }

  /** Add a doc without going through an action. */
  seed(title: string, kind = 'db', rows: Json[] = []): FakeDoc {
    const doc: FakeDoc = { id: `doc-${String(this.next++)}`, title, kind, rows, schema: [] }
    this.docs.set(doc.id, doc)
    return doc
  }

  private entity(doc: FakeDoc): WorkspaceEntity {
    return {
      id: EntityId(doc.id), rev: 1, title: doc.title, kind: doc.kind, ...doc.trashed === true ? { trashed: true } : {},
      db: doc.db ?? { views: [], schema: doc.schema, rows: doc.rows },
    }
  }

  private act(name: string, input: unknown, actor: WorkspaceActor): ActResult {
    this.calls.push({ name, input, actor })
    const status = this.refuse.get(name)
    if (status === 'pending') return { ok: false, status, reason: { key: 'test.refused' }, itemId: ApprovalItemId('item-1') }
    if (status !== undefined) return { ok: false, status, reason: { key: 'test.refused' } }
    const fields = recordOf(input)
    const done = (value: JsonValue): ActResult => ({ ok: true, value, id: ActivityId('activity-1'), patches: [] })
    if (name === 'createDoc') return done(this.valueless ? null : this.idless ? {} : { id: this.seed(text(fields, 'title'), text(fields, 'kind')).id })
    const doc = this.docs.get(text(fields, 'docId'))
    if (doc === undefined) return { ok: false, status: 'invalid', reason: { key: 'doc.not-found' } }
    if (name === 'saveDbViews') doc.schema = Array.isArray(fields['schema']) ? fields['schema'] : []
    if (name === 'importDbCsv' && Array.isArray(fields['rows'])) doc.rows.push(...fields['rows'].map(recordOf))
    if (name === 'updateDbRow') {
      const row = doc.rows.find(candidate => candidate['id'] === fields['rowId'])
      if (row !== undefined) row['values'] = { ...recordOf(row['values']), ...recordOf(recordOf(fields['patch'])['values']) }
    }
    return done(null)
  }
}
