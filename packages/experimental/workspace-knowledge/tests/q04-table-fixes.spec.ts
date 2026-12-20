/**
 * Regression tests for Q04 table row identity uniqueness and linked-page delete/undo/restore fidelity.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'
import { reconcileSpaceDatabasesFromLedger, type DbRowRecord } from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

const mk = async () => {
  const host = await setup()
  hosts.push(host)
  return host
}

function readRows(domain: WorkspaceDomainService, dbId: string, actor: WorkspaceActor): readonly DbRowRecord[] {
  const entity = domain.get('doc', EntityId(dbId), actor)
  const db = entity?.['db'] as { readonly rows: readonly DbRowRecord[] } | undefined
  return db?.rows ?? []
}

describe('Q04 table row identity and linked-page restore regressions', () => {
  it('rejects duplicate explicit row ids in createDbRow and importDbCsv while preserving existing rows', async () => {
    const { domain, owner, human, agent } = await mk()
    const humanActor = human(owner)
    const agentActor = agent('full')
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Tracker', kind: 'db' }, humanActor)).value.id

    const first = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      rowId: 'r-shared',
      title: 'Agent Row',
      status: 'progress',
      note: 'keep me',
    }, agentActor))
    expect(first.value.id).toBe('r-shared')

    const dupCreate = await domain.act('createDbRow', {
      docId: dbId,
      rowId: 'r-shared',
      title: 'Human Duplicate',
      status: 'todo',
    }, humanActor)
    expect(dupCreate).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-exists', params: { rowId: 'r-shared' } },
    })

    const dupImportExisting = await domain.act('importDbCsv', {
      docId: dbId,
      rows: [{ id: 'r-shared', title: 'Imported Duplicate', status: 'todo' }],
    }, humanActor)
    expect(dupImportExisting).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-exists', params: { rowId: 'r-shared' } },
    })

    const dupImportBatch = await domain.act('importDbCsv', {
      docId: dbId,
      rows: [
        { id: 'r-batch', title: 'First Batch Row', status: 'todo' },
        { id: 'r-batch', title: 'Second Batch Row', status: 'done' },
      ],
    }, humanActor)
    expect(dupImportBatch).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-exists', params: { rowId: 'r-batch' } },
    })

    const rows = readRows(domain, dbId, humanActor)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'r-shared', title: 'Agent Row', status: 'progress', note: 'keep me' })
  })

  it('updates and deletes only the first matching row if legacy storage contains duplicate ids', async () => {
    const { domain, knowledge, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Legacy DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-dup', title: 'First', status: 'todo' }, actor))

    const stored = knowledge().table('doc_db').get(dbId)!
    await knowledge().transaction((tx) => {
      tx.table('doc_db').put(dbId, {
        ...stored,
        rows: [
          ...stored.rows,
          { id: 'r-dup', title: 'Second', status: 'done', owner: owner, date: '2026-01-02', area: [], risk: 'low' },
        ],
        rev: stored.rev + 1,
      })
    })

    ok(await domain.act('updateDbRow', { docId: dbId, rowId: 'r-dup', patch: { title: 'First Updated' } }, actor))
    expect(readRows(domain, dbId, actor).map(row => row.title)).toEqual(['First Updated', 'Second'])

    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: ['r-dup'] }, actor))
    expect(readRows(domain, dbId, actor).map(row => row.title)).toEqual(['Second'])
  })

  it('undoes deleteDbRows on a linked row cleanly and restores row fields and active linked page', async () => {
    const { domain, owner, human, knowledge } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Roadmap', kind: 'db' }, actor)).value.id

    const created = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      title: 'Launch Milestone',
      status: 'review',
      risk: 'high',
      area: ['core', 'docs'],
      note: 'Detailed milestone note',
      values: { score: 42, tags: ['p1', 'launch'] },
    }, actor))
    const rowId = created.value.id
    const opened = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor))
    const pageId = opened.value.pageId

    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    const linkedPatch = deleted.patches.find(patch => patch.id === pageId)
    expect(linkedPatch?.rev).toBe(domain.get('doc', EntityId(pageId), actor)?.rev)
    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({ trashed: true })
    expect(readRows(domain, dbId, actor).some(row => row.id === rowId)).toBe(false)
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow).toMatchObject({
      dbPageId: dbId,
      row: { id: rowId, note: 'Detailed milestone note', risk: 'high', area: ['core', 'docs'] },
    })

    ok(await domain.undo(deleted.undo!.id, actor))
    expect(domain.get('doc', EntityId(pageId), actor)?.['trashed']).toBeUndefined()
    expect(knowledge().table('doc_trash').get(pageId)).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject({
      id: rowId,
      title: 'Launch Milestone',
      status: 'review',
      risk: 'high',
      area: ['core', 'docs'],
      note: 'Detailed milestone note',
      rowPageId: pageId,
      values: { score: 42, tags: ['p1', 'launch'] },
    })
  })

  it('restores the exact row id and metadata when restoreDoc restores a deleted row linked page', async () => {
    const { domain, owner, human, registry, knowledge } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Specs', kind: 'db' }, actor)).value.id
    // Unrelated unlinked row must not absorb the restored linked page id.
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-other', title: 'Auth Spec', status: 'todo' }, actor))

    const created = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      title: 'Auth Spec',
      status: 'blocked',
      risk: 'high',
      area: ['security'],
      note: 'Must preserve across trash/restore',
      values: { budget: 1200, flagged: true },
    }, actor))
    const rowId = created.value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    expect(readRows(domain, dbId, actor).map(row => row.id)).toEqual(['r-other'])

    const restored = ok(await domain.act('restoreDoc', { id: pageId }, actor))
    expect(restored.patches.some(patch => patch.id === dbId)).toBe(true)

    const expectedRow = {
      id: rowId,
      title: 'Auth Spec',
      status: 'blocked',
      risk: 'high',
      area: ['security'],
      note: 'Must preserve across trash/restore',
      rowPageId: pageId,
      values: { budget: 1200, flagged: true },
    }
    expect(readRows(domain, dbId, actor)).toHaveLength(2)
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-other')?.rowPageId).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject(expectedRow)

    // Subsequent reconciliation must stay idempotent and not create a replacement row id.
    const reconciled = await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(reconciled).toHaveLength(0)
    expect(readRows(domain, dbId, actor)).toHaveLength(2)
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject(expectedRow)

    // Direct ledger untrash followed by reconcileSpaceDatabasesFromLedger also restores the exact detached row.
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    await registry.untrashPage(pageId)
    const directReconciled = await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(directReconciled.some(patch => patch.id === dbId)).toBe(true)
    expect(knowledge().table('doc_trash').get(pageId)).toBeUndefined()
    expect(readRows(domain, dbId, actor)).toHaveLength(2)
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-other')?.rowPageId).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject(expectedRow)
  })

  it('emits matching linked-page revision on updateDbRow so undo succeeds', async () => {
    const { domain, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Projects', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Original' }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    const updated = ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { title: 'Renamed', icon: '📌' } }, actor))
    const linkedPatch = updated.patches.find(patch => patch.id === pageId)
    expect(linkedPatch?.rev).toBe(domain.get('doc', EntityId(pageId), actor)?.rev)

    ok(await domain.undo(updated.undo!.id, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)?.title).toBe('Original')
  })
})
