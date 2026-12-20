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

    // Direct ledger untrash (whether handled by space/changed reconciliation or explicit call) restores the exact detached row.
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    await registry.untrashPage(pageId)
    await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(knowledge().table('doc_trash').get(pageId)).toBeUndefined()
    expect(readRows(domain, dbId, actor)).toHaveLength(2)
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-other')?.rowPageId).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject(expectedRow)
  })

  it('emits matching linked-page revision on updateDbRow and clears newly added optional fields on undo', async () => {
    const { domain, knowledge, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Projects', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Original' }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    const updated = ok(await domain.act('updateDbRow', {
      docId: dbId,
      rowId,
      patch: {
        title: 'Renamed',
        icon: '📌',
        cover: 'aurora',
        endDate: '2026-12-31',
        note: 'added note',
        task: 't-1',
        hue: 120,
      },
    }, actor))
    const linkedPatch = updated.patches.find(patch => patch.id === pageId)
    expect(linkedPatch?.rev).toBe(domain.get('doc', EntityId(pageId), actor)?.rev)
    expect(domain.get('doc', EntityId(pageId), actor)?.['icon']).toBe('📌')
    expect(knowledge().table('doc_meta').get(pageId)?.cover).toBe('aurora')

    ok(await domain.undo(updated.undo!.id, actor))
    const revertedRow = readRows(domain, dbId, actor).find(row => row.id === rowId)!
    expect(revertedRow.title).toBe('Original')
    expect(revertedRow.icon).toBeUndefined()
    expect(revertedRow.cover).toBeUndefined()
    expect(revertedRow.endDate).toBeUndefined()
    expect(revertedRow.note).toBeUndefined()
    expect(revertedRow.task).toBeUndefined()
    expect(revertedRow.hue).toBeUndefined()
    expect(domain.get('doc', EntityId(pageId), actor)?.['icon']).toBeUndefined()
    expect(knowledge().table('doc_meta').get(pageId)?.cover).toBeUndefined()
  })

  it('rejects duplicate explicit row ids in initial createDoc rows without creating a page and links only first legacy duplicate', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const beforePages = registry.listPages(actor.spaceId).length

    const failedCreate = await domain.act('createDoc', {
      title: 'Bad DB',
      kind: 'db',
      rows: [
        { id: 'r-init-dup', title: 'First' },
        { id: 'r-init-dup', title: 'Second' },
      ],
    }, actor)
    expect(failedCreate).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-exists', params: { rowId: 'r-init-dup' } },
    })
    expect(registry.listPages(actor.spaceId)).toHaveLength(beforePages)

    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Legacy Link DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-legacy', title: 'Row One' }, actor))
    const stored = knowledge().table('doc_db').get(dbId)!
    await knowledge().transaction((tx) => {
      tx.table('doc_db').put(dbId, {
        ...stored,
        rows: [...stored.rows, { id: 'r-legacy', title: 'Row Two', status: 'todo', owner, date: '2026-01-01', area: [], risk: 'low' }],
        rev: stored.rev + 1,
      })
    })
    const opened = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: 'r-legacy' }, actor))
    expect(readRows(domain, dbId, actor).map(row => row.rowPageId)).toEqual([opened.value.pageId, undefined])
  })

  it('deletes two opened generated-id rows atomically without mid-batch reconciliation races', async () => {
    const { domain, knowledge, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Multi DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-agent', title: 'Item Two', status: 'todo' }, agent('full')))

    const r1 = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Item One', status: 'review', risk: 'high', area: ['a'], note: 'n1', values: { k: 1 },
    }, actor)).value.id
    const r2 = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Item Two', status: 'blocked', risk: 'high', area: ['b'], note: 'n2', values: { k: 2 },
    }, actor)).value.id
    const p1 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: r1 }, actor)).value.pageId
    const p2 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: r2 }, actor)).value.pageId

    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [r1, r2] }, actor))
    // Allow queued space/changed reconciliation microtasks to drain.
    await new Promise(resolve => setImmediate(resolve))

    expect(readRows(domain, dbId, actor).map(row => row.id)).toEqual(['r-agent'])
    expect(readRows(domain, dbId, actor)[0]?.rowPageId).toBeUndefined()
    expect(knowledge().table('doc_trash').get(p1)?.detachedRow?.row.id).toBe(r1)
    expect(knowledge().table('doc_trash').get(p2)?.detachedRow?.row.id).toBe(r2)

    ok(await domain.undo(deleted.undo!.id, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === r1)).toMatchObject({ id: r1, note: 'n1', risk: 'high', area: ['a'], values: { k: 1 }, rowPageId: p1 })
    expect(readRows(domain, dbId, actor).find(row => row.id === r2)).toMatchObject({ id: r2, note: 'n2', risk: 'high', area: ['b'], values: { k: 2 }, rowPageId: p2 })
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(domain.get('doc', EntityId(p1), actor)?.['trashed']).toBeUndefined()
    expect(domain.get('doc', EntityId(p2), actor)?.['trashed']).toBeUndefined()

    // Deleting both again and restoring the second page restores exact metadata and leaves Agent row unlinked.
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [r1, r2] }, actor))
    await new Promise(resolve => setImmediate(resolve))
    ok(await domain.act('restoreDoc', { id: p2 }, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === r2)).toMatchObject({ id: r2, note: 'n2', risk: 'high', area: ['b'], values: { k: 2 }, rowPageId: p2 })
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(readRows(domain, dbId, actor).some(row => row.id === r1)).toBe(false)
  })

  it('rejects distinct-id CSV import or createDbRow targeting a detached trashed linked page', async () => {
    const { domain, knowledge, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'CSV Guard DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Protected', risk: 'high', area: ['sec'], note: 'keep snapshot', values: { score: 99 },
    }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))

    const badImport = await domain.act('importDbCsv', {
      docId: dbId,
      rows: [{ id: 'r-hijack', title: 'Hijack', rowPageId: pageId }],
    }, actor)
    expect(badImport).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-page-detached', params: { rowId: 'r-hijack', pageId } },
    })

    const badCreate = await domain.act('createDbRow', {
      docId: dbId,
      rowId: 'r-hijack-2',
      title: 'Hijack Create',
      rowPageId: pageId,
    }, actor)
    expect(badCreate).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-page-detached', params: { rowId: 'r-hijack-2', pageId } },
    })

    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({ trashed: true })
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.row.id).toBe(rowId)
    expect(readRows(domain, dbId, actor)).toHaveLength(0)

    ok(await domain.act('restoreDoc', { id: pageId }, actor))
    expect(readRows(domain, dbId, actor)).toMatchObject([{ id: rowId, risk: 'high', area: ['sec'], note: 'keep snapshot', values: { score: 99 }, rowPageId: pageId }])
  })

  it('rejects restoreDoc on explicit row id collision and preserves detached metadata on direct ledger untrash', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Collision DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', {
      docId: dbId,
      rowId: 'r-explicit',
      title: 'Original Row',
      status: 'review',
      risk: 'high',
      area: ['ops'],
      note: 'original metadata',
      values: { tier: 1 },
    }, actor))
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: 'r-explicit' }, actor)).value.pageId
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: ['r-explicit'] }, actor))
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-explicit', title: 'Agent Replacement' }, agent('full')))

    const refusedRestore = await domain.act('restoreDoc', { id: pageId }, actor)
    expect(refusedRestore).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-exists', params: { rowId: 'r-explicit' } },
    })
    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({ trashed: true })
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.row.id).toBe('r-explicit')
    expect(readRows(domain, dbId, actor)).toMatchObject([{ id: 'r-explicit', title: 'Agent Replacement' }])

    // Direct ledger untrash preserves full detached metadata under a fresh unique id and clears doc_trash.
    await registry.untrashPage(pageId)
    await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(knowledge().table('doc_trash').get(pageId)).toBeUndefined()
    const rows = readRows(domain, dbId, actor)
    expect(rows).toHaveLength(2)
    expect(rows.find(row => row.id === 'r-explicit')).toMatchObject({ id: 'r-explicit', title: 'Agent Replacement' })
    const restoredLinked = rows.find(row => row.rowPageId === pageId)!
    expect(restoredLinked.id).not.toBe('r-explicit')
    expect(restoredLinked).toMatchObject({
      title: 'Original Row',
      status: 'review',
      risk: 'high',
      area: ['ops'],
      note: 'original metadata',
      values: { tier: 1 },
      rowPageId: pageId,
    })

    // Re-running reconciliation is a no-op.
    const secondRun = await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(secondRun).toHaveLength(0)

    // Deleting the conflicting replacement lets restoreDoc restore the exact original id on a subsequent cycle.
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [restoredLinked.id] }, actor))
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: ['r-explicit'] }, actor))
    ok(await domain.act('restoreDoc', { id: pageId }, actor))
    expect(readRows(domain, dbId, actor).find(row => row.rowPageId === pageId)?.id).toBe(restoredLinked.id)
  })
})
