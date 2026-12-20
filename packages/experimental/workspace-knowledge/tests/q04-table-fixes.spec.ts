/**
 * Regression tests for Q04 table row identity uniqueness and linked-page delete/undo/restore fidelity.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'
import { assertRowPageAssignable } from '../src/db.ts'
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

  it('serializes concurrent deleteDbRows and deleteDoc without losing the detachedRow snapshot', async () => {
    const { domain, knowledge, owner, human, agent } = await mk()
    const humanActor = human(owner)
    const agentActor = agent('full')
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Race DB', kind: 'db' }, humanActor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      title: 'Shared Race Row',
      risk: 'high',
      area: ['infra'],
      note: 'preserve me across race',
      values: { score: 77 },
    }, humanActor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, humanActor)).value.pageId

    const [delRow, delPage] = await Promise.all([
      domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, humanActor),
      domain.act('deleteDoc', { id: pageId }, agentActor),
    ])
    expect(delRow.ok).toBe(true)
    expect(delPage.ok || (!delPage.ok && delPage.reason.key === 'doc.already-trashed')).toBe(true)
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.row).toMatchObject({
      id: rowId,
      risk: 'high',
      area: ['infra'],
      note: 'preserve me across race',
      values: { score: 77 },
    })

    ok(await domain.act('restoreDoc', { id: pageId }, humanActor))
    expect(readRows(domain, dbId, humanActor)).toMatchObject([{
      id: rowId,
      risk: 'high',
      area: ['infra'],
      note: 'preserve me across race',
      values: { score: 77 },
      rowPageId: pageId,
    }])
  })

  it('enforces single rowPageId ownership across updates, creates, and other databases including detached pages', async () => {
    const { domain, owner, human, agent } = await mk()
    const actor = human(owner)
    const agentActor = agent('full')
    const db1 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB 1', kind: 'db' }, actor)).value.id
    const rA = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: db1, rowId: 'r-a', title: 'Row A', risk: 'high', note: 'orig-a', values: { v: 1 },
    }, actor)).value.id
    const rB = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: db1, rowId: 'r-b', title: 'Row B', note: 'orig-b',
    }, actor)).value.id
    const pageA = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: db1, rowId: rA }, actor)).value.pageId

    // Active page cannot be shared with another row in the same DB or another DB's initial rows.
    const dupSameDb = await domain.act('updateDbRow', { docId: db1, rowId: rB, patch: { rowPageId: pageA } }, actor)
    expect(dupSameDb).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.db-row-page-in-use', params: { pageId: pageA } } })

    const dupOtherDb = await domain.act('createDoc', {
      title: 'DB 2', kind: 'db', rows: [{ id: 'r-c', title: 'Alias', rowPageId: pageA }],
    }, actor)
    expect(dupOtherDb).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.db-row-page-in-use', params: { pageId: pageA } } })

    // Deleting row A reserves pageA against createDbRow (even with same id r-a), updateDbRow repoint, and other DB createDoc.
    ok(await domain.act('deleteDbRows', { docId: db1, rowIds: [rA] }, actor))
    const repoint = await domain.act('updateDbRow', { docId: db1, rowId: rB, patch: { rowPageId: pageA } }, agentActor)
    expect(repoint).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.db-row-page-detached', params: { rowId: rB, pageId: pageA } } })

    const recreateWithPage = await domain.act('createDbRow', { docId: db1, rowId: 'r-a', title: 'Repl', rowPageId: pageA }, agentActor)
    expect(recreateWithPage).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-page-detached', params: { rowId: 'r-a', pageId: pageA } },
    })

    const crossDbDetached = await domain.act('createDoc', {
      title: 'DB 3', kind: 'db', rows: [{ id: 'r-x', title: 'Cross', rowPageId: pageA }],
    }, agentActor)
    expect(crossDbDetached).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: { key: 'doc.db-row-page-detached', params: { rowId: 'r-x', pageId: pageA } },
    })

    // Original restore still recovers row A intact.
    ok(await domain.act('restoreDoc', { id: pageA }, actor))
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-a')).toMatchObject({
      id: 'r-a', risk: 'high', note: 'orig-a', values: { v: 1 }, rowPageId: pageA,
    })
  })

  it('blocks claiming an active page whose detachedRow snapshot is still pending reconciliation', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const agentActor = agent('full')
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Pending DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Orig Active', risk: 'high', note: 'pending-note', values: { tier: 2 },
    }, actor)).value.id
    const otherId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, rowId: 'r-other', title: 'Orig Active',
    }, agentActor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    const savedTrash = knowledge().table('doc_trash').get(pageId)!
    // Simulate direct ledger untrash while detached snapshot is still present before reconciliation runs.
    await domain.withEntityLock(`doc_space:${actor.spaceId}`, async () => {
      await registry.untrashPage(pageId)
      expect(readRows(domain, dbId, actor).find(row => row.id === otherId)?.rowPageId).toBeUndefined()
      expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.row.id).toBe(rowId)
    })
    // Direct guard check on an active page holding a detachedRow snapshot rejects deterministically.
    expect(() => {
      assertRowPageAssignable({
        space: registry,
        domain: knowledge(),
        now: () => Date.now(),
        rootOf: () => undefined,
        limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
      }, actor.spaceId, dbId, { id: otherId, rowPageId: pageId })
    }).toThrow()
    // Re-insert snapshot if the queued observer already reconciled, then verify actions never let otherId claim pageId.
    if (knowledge().table('doc_trash').get(pageId) === undefined) {
      await knowledge().transaction((tx) => { tx.table('doc_trash').put(pageId, savedTrash) })
      const storedDb = knowledge().table('doc_db').get(dbId)!
      await knowledge().transaction((tx) => {
        tx.table('doc_db').put(dbId, { ...storedDb, rows: storedDb.rows.filter(r => r.rowPageId !== pageId), rev: storedDb.rev + 1 })
      })
    }
    const updPending = await domain.act('updateDbRow', { docId: dbId, rowId: otherId, patch: { rowPageId: pageId } }, agentActor)
    expect(updPending.ok).toBe(false)
    if (!updPending.ok) expect(['doc.db-row-page-detached', 'doc.db-row-page-in-use']).toContain(updPending.reason.key)
    const csvPending = await domain.act('importDbCsv', { docId: dbId, rows: [{ id: rowId, title: 'Orig Active', rowPageId: pageId }] }, agentActor)
    expect(csvPending.ok).toBe(false)
    if (!csvPending.ok) expect(['doc.db-row-page-detached', 'doc.db-row-exists']).toContain(csvPending.reason.key)

    // Running reconciliation restores the exact original row and clears the snapshot.
    await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(knowledge().table('doc_trash').get(pageId)).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject({
      id: rowId, risk: 'high', note: 'pending-note', values: { tier: 2 }, rowPageId: pageId,
    })
    expect(readRows(domain, dbId, actor).find(row => row.id === otherId)?.rowPageId).toBeUndefined()
  })

  it('keeps explicitly unlinked child pages unlinked across reads and reconciliation', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Unlink DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: dbId, rowId: 'r-agent', title: 'Unrelated' }, agent('full')))
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Opened' }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { rowPageId: null } }, actor))
    await new Promise(resolve => setImmediate(resolve))
    await reconcileSpaceDatabasesFromLedger({
      space: registry,
      domain: knowledge(),
      now: () => Date.now(),
      rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)

    const rows = readRows(domain, dbId, actor)
    expect(rows.find(row => row.id === 'r-agent')).toMatchObject({ id: 'r-agent', title: 'Unrelated' })
    expect(rows.find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(rows.find(row => row.id === rowId)?.rowPageId).toBeUndefined()
    expect(rows.some(row => row.rowPageId === pageId)).toBe(false)
    expect(knowledge().table('doc_db').get(dbId)?.unlinkedPageIds).toContain(pageId)
  })

  it('restores linked page icon and cover when undoing an updateDbRow that also introduced rowPageId', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Attach DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Unlinked Row' }, actor)).value.id
    const pageId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Separate Page' }, actor)).value.id
    const pagesBefore = registry.listPages(actor.spaceId).length

    const updated = ok(await domain.act('updateDbRow', {
      docId: dbId,
      rowId,
      patch: { rowPageId: pageId, icon: 'F', cover: 'blue', endDate: '2026-12-31', note: 'n', task: 't-9', hue: 200 },
    }, actor))
    expect(domain.get('doc', EntityId(pageId), actor)?.['icon']).toBe('F')
    expect(knowledge().table('doc_meta').get(pageId)?.cover).toBe('blue')

    ok(await domain.undo(updated.undo!.id, actor))
    const rowAfter = readRows(domain, dbId, actor).find(row => row.id === rowId)!
    expect(rowAfter.rowPageId).toBeUndefined()
    expect(rowAfter.icon).toBeUndefined()
    expect(rowAfter.cover).toBeUndefined()
    expect(rowAfter.endDate).toBeUndefined()
    expect(rowAfter.note).toBeUndefined()
    expect(rowAfter.task).toBeUndefined()
    expect(rowAfter.hue).toBeUndefined()
    expect(domain.get('doc', EntityId(pageId), actor)?.['icon']).toBeUndefined()
    expect(domain.get('doc', EntityId(pageId), actor)?.['title']).toBe('Separate Page')
    expect(knowledge().table('doc_meta').get(pageId)?.cover).toBeUndefined()
    expect(registry.listPages(actor.spaceId)).toHaveLength(pagesBefore)
  })

  it('rolls back cleanly on one-shot failures during importDbCsv undo, deleteDbRows trash, and restoreDoc cleanup', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Atomic DB', kind: 'db' }, actor)).value.id
    const r1 = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Row 1', risk: 'high', note: 'n1', values: { k: 1 },
    }, actor)).value.id
    const r2 = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Row 2', risk: 'high', note: 'n2', values: { k: 2 },
    }, actor)).value.id
    const p1 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: r1 }, actor)).value.pageId
    const p2 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: r2 }, actor)).value.pageId

    // 1. One-shot failure on second trashPage in deleteDbRows rolls back first trashPage, doc_db, and doc_trash.
    const origTrash = registry.trashPage.bind(registry)
    let trashCalls = 0
    vi.spyOn(registry, 'trashPage').mockImplementation(async (id) => {
      trashCalls += 1
      if (trashCalls === 2) throw new Error('injected trash failure')
      return origTrash(id)
    })
    await expect(domain.act('deleteDbRows', { docId: dbId, rowIds: [r1, r2] }, actor)).rejects.toThrow('injected trash failure')
    vi.restoreAllMocks()
    expect(registry.getPage(p1)?.lifecycle).toBe('active')
    expect(registry.getPage(p2)?.lifecycle).toBe('active')
    expect(knowledge().table('doc_trash').get(p1)).toBeUndefined()
    expect(knowledge().table('doc_trash').get(p2)).toBeUndefined()
    expect(readRows(domain, dbId, actor).map(row => row.id)).toEqual([r1, r2])

    // 2. One-shot doc_db write failure during deleteDbRows undo leaves both pages trashed and both snapshots intact.
    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [r1, r2] }, actor))
    const origTx = knowledge().transaction.bind(knowledge())
    let failDocDb = true
    vi.spyOn(knowledge(), 'transaction').mockImplementation(async (fn) => {
      if (failDocDb) {
        failDocDb = false
        throw new Error('injected doc_db failure')
      }
      return origTx(fn)
    })
    await expect(domain.undo(deleted.undo!.id, actor)).rejects.toThrow()
    expect(registry.getPage(p1)?.lifecycle).toBe('trashed')
    expect(registry.getPage(p2)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_trash').get(p1)?.detachedRow?.row.id).toBe(r1)
    expect(knowledge().table('doc_trash').get(p2)?.detachedRow?.row.id).toBe(r2)
    expect(readRows(domain, dbId, actor)).toHaveLength(0)

    // 3. One-shot failure on restoreDoc atomic doc_db + doc_trash commit leaves page trashed, row absent, and snapshot intact.
    let failRestore = true
    vi.spyOn(knowledge(), 'transaction').mockImplementation(async (fn) => {
      if (failRestore) {
        failRestore = false
        throw new Error('injected restore cleanup failure')
      }
      return origTx(fn)
    })
    await expect(domain.act('restoreDoc', { id: p1 }, actor)).rejects.toThrow()
    expect(registry.getPage(p1)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_trash').get(p1)?.detachedRow?.row.id).toBe(r1)
    expect(readRows(domain, dbId, actor)).toHaveLength(0)
    vi.restoreAllMocks()

    // Retrying restoreDoc succeeds cleanly with zero stale snapshot.
    ok(await domain.act('restoreDoc', { id: p1 }, actor))
    expect(knowledge().table('doc_trash').get(p1)).toBeUndefined()
    expect(readRows(domain, dbId, actor)).toMatchObject([{ id: r1, risk: 'high', note: 'n1', values: { k: 1 }, rowPageId: p1 }])
  })

  it('rejects ordinary same-id CSV import against a detached page while keeping undo restore working', async () => {
    const { domain, knowledge, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'CSV Auth DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, rowId: 'r-orig', title: 'High Risk', risk: 'high', area: ['sec'], note: 'keep', values: { score: 9 },
    }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId
    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))

    // Ordinary Agent import using the EXACT same row ID and page ID must still be refused.
    const ordinaryImport = await domain.act('importDbCsv', {
      docId: dbId,
      rows: [{ id: 'r-orig', title: 'Tampered', risk: 'low', area: [], rowPageId: pageId }],
    }, agent('full'))
    expect(ordinaryImport).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.db-row-page-detached' } })
    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({ trashed: true })
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.row).toMatchObject({ id: 'r-orig', risk: 'high', area: ['sec'], values: { score: 9 } })

    // Internal undo succeeds and restores the exact original row and active page.
    ok(await domain.undo(deleted.undo!.id, actor))
    expect(domain.get('doc', EntityId(pageId), actor)?.['trashed']).toBeUndefined()
    expect(readRows(domain, dbId, actor)).toMatchObject([{ id: 'r-orig', risk: 'high', area: ['sec'], note: 'keep', values: { score: 9 }, rowPageId: pageId }])
  })

  it('keeps pre-trashed pages trashed when undoing deleteDbRows', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'PreTrash DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Row', risk: 'high', note: 'keep row', values: { k: 3 },
    }, actor)).value.id
    const pageId = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId

    // Agent deletes the page first (with its own trash attribution).
    ok(await domain.act('deleteDoc', { id: pageId }, agent('full')))
    const agentTrashBy = knowledge().table('doc_trash').get(pageId)?.by
    // Human deletes the already-hidden row, then undoes ONLY the row deletion.
    const rowDeleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowId] }, actor))
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow?.trashedByRowDelete).toBe(false)

    ok(await domain.undo(rowDeleted.undo!.id, actor))
    expect(registry.getPage(pageId)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_trash').get(pageId)?.by).toBe(agentTrashBy)
    expect(knowledge().table('doc_trash').get(pageId)?.detachedRow).toBeUndefined()
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === rowId)).toMatchObject({
      id: rowId, risk: 'high', note: 'keep row', values: { k: 3 }, rowPageId: pageId,
    })
  })

  it('replays createDoc idempotently without rejecting own initial rows or erasing later rows', async () => {
    const { domain, owner, human } = await mk()
    const actor = human(owner)
    const pageId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Init Page' }, actor)).value.id
    const first = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Replay DB',
      kind: 'db',
      requestId: 'req-replay-1',
      rows: [{ id: 'r-init', title: 'Initial', rowPageId: pageId }],
    }, actor))
    ok(await domain.act('createDbRow', { docId: first.value.id, rowId: 'r-later', title: 'Later' }, actor))

    const replay = ok<{ id: string }>(await domain.act('createDoc', {
      title: 'Replay DB',
      kind: 'db',
      requestId: 'req-replay-1',
      rows: [{ id: 'r-init', title: 'Initial', rowPageId: pageId }],
    }, actor))
    expect(replay.value.id).toBe(first.value.id)
    expect(readRows(domain, first.value.id, actor).map(row => row.id)).toEqual(['r-init', 'r-later'])
  })

  it('enforces exact-title orphan matching, blocks cross-DB child stealing, and persists unlink on projected v1 children', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const db1 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB1', kind: 'db' }, actor)).value.id
    const db2 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB2', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: db1, rowId: 'r-agent', title: 'Unrelated Agent' }, agent('full')))
    ok(await domain.act('createDbRow', { docId: db1, rowId: 'r-human', title: 'Exact Match' }, actor))

    // Directly created child 'Exact Match' matches only the exact-title row, never the earlier unrelated Agent row.
    const child = await registry.createPage({
      spaceId: actor.spaceId, title: 'Exact Match', parentId: db1, actorId: actor.id, requestId: 'exact-child-1',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'body\n',
    })
    await new Promise(resolve => setImmediate(resolve))
    await reconcileSpaceDatabasesFromLedger({
      space: registry, domain: knowledge(), now: () => Date.now(), rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-human')?.rowPageId).toBe(child.page.id)

    // Moving a linked child page under DB2 must NOT auto-adopt it onto DB2 or dual-link it.
    await registry.movePage(child.page.id, db2, undefined, actor.id)
    await new Promise(resolve => setImmediate(resolve))
    await reconcileSpaceDatabasesFromLedger({
      space: registry, domain: knowledge(), now: () => Date.now(), rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-human')?.rowPageId).toBe(child.page.id)
    expect(readRows(domain, db2, actor).some(row => row.rowPageId === child.page.id)).toBe(false)

    // Projected v1 child without stored rowPageId records explicit null unlink durably.
    const v1RowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: db2, title: 'V1 Child' }, actor)).value.id
    const v1Child = await registry.createPage({
      spaceId: actor.spaceId, title: 'V1 Child', parentId: db2, actorId: actor.id, requestId: 'v1-child',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'v1\n',
    })
    // Before reconciliation persists rowPageId, readDocDb projects v1Child onto v1RowId; unlinking must persist marker.
    ok(await domain.act('updateDbRow', { docId: db2, rowId: v1RowId, patch: { rowPageId: null } }, actor))
    expect(knowledge().table('doc_db').get(db2)?.unlinkedPageIds).toContain(v1Child.page.id)
    await reconcileSpaceDatabasesFromLedger({
      space: registry, domain: knowledge(), now: () => Date.now(), rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(readRows(domain, db2, actor).some(row => row.rowPageId === v1Child.page.id)).toBe(false)
  })

  it('reconciles root-level pending detached rows, clears superseded snapshots, and handles purged DB claims/restores', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const db1 = ok<{ id: string }>(await domain.act('createDoc', { title: 'Root DB', kind: 'db' }, actor)).value.id
    const rootPage = ok<{ id: string }>(await domain.act('createDoc', { title: 'Root Note' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: db1, title: 'Linked Root', risk: 'high', note: 'root-meta', values: { x: 5 }, rowPageId: rootPage,
    }, actor)).value.id
    ok(await domain.act('deleteDbRows', { docId: db1, rowIds: [rowId] }, actor))

    // Direct untrash of a root-level detached page restores the exact row into DB1 and clears doc_trash.
    await registry.untrashPage(rootPage)
    await new Promise(resolve => setImmediate(resolve))
    await reconcileSpaceDatabasesFromLedger({
      space: registry, domain: knowledge(), now: () => Date.now(), rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.dsh-trash' },
    }, actor.spaceId)
    expect(knowledge().table('doc_trash').get(rootPage)).toBeUndefined()
    expect(readRows(domain, db1, actor).find(row => row.id === rowId)).toMatchObject({
      id: rowId, risk: 'high', note: 'root-meta', values: { x: 5 }, rowPageId: rootPage,
    })

    // Purging DB1 frees rootPage for DB2, while an independently trashed child of purged DB1 refuses restoreDoc.
    const childRowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: db1, title: 'Orphaned Child', note: 'child-meta' }, actor)).value.id
    const childPage = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: db1, rowId: childRowId }, actor)).value.pageId
    ok(await domain.act('deleteDbRows', { docId: db1, rowIds: [childRowId] }, actor))
    ok(await domain.act('deleteDoc', { id: db1 }, actor))
    ok(await domain.act('purgeDoc', { id: db1 }, actor, { force: true }))
    expect(knowledge().table('doc_db').get(db1)).toBeUndefined()

    const db2 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB2', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: db2, rowId: 'r-adopt-free', title: 'Adopted Free', rowPageId: rootPage }, actor))
    const purgedRestore = await domain.act('restoreDoc', { id: childPage }, actor)
    expect(purgedRestore).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.not-found' } })
    expect(registry.getPage(childPage)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_trash').get(childPage)?.detachedRow?.row.id).toBe(childRowId)
  })

  it('restores independent prior page metadata before unlinking and removes implicitly created pages on undo', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Meta Undo DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Row', icon: 'R', cover: 'red' }, actor)).value.id
    const pageId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Independent Page' }, actor)).value.id
    await registry.updatePage(pageId, { icon: 'P' })
    ok(await domain.act('setDocMeta', { id: pageId, cover: 'green' }, actor))

    const attached = ok(await domain.act('updateDbRow', {
      docId: dbId, rowId, patch: { rowPageId: pageId, icon: 'F', cover: 'blue' },
    }, actor))
    ok(await domain.undo(attached.undo!.id, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)).toMatchObject({ id: rowId, icon: 'R', cover: 'red' })
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)?.rowPageId).toBeUndefined()
    expect(registry.getPage(pageId)?.icon).toBe('P')
    expect(knowledge().table('doc_meta').get(pageId)?.cover).toBe('green')

    // Implicit nonempty title edit on an unlinked row deletes its newly created page on undo.
    const unlinkedId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Draft Row' }, actor)).value.id
    const beforeCount = registry.listPages(actor.spaceId).length
    const renamed = ok(await domain.act('updateDbRow', { docId: dbId, rowId: unlinkedId, patch: { title: 'Published Row' } }, actor))
    expect(registry.listPages(actor.spaceId)).toHaveLength(beforeCount + 1)
    ok(await domain.undo(renamed.undo!.id, actor))
    expect(registry.listPages(actor.spaceId)).toHaveLength(beforeCount)
    expect(readRows(domain, dbId, actor).find(row => row.id === unlinkedId)?.title).toBe('Draft Row')
  })

  it('verifies undo touched revisions inside the entity lock so queued edits are never overwritten', async () => {
    const { domain, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Lock Undo DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Item', note: 'v1' }, actor)).value.id
    const edit1 = ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { note: 'v2' } }, actor))

    let release!: () => void
    let markEntered!: () => void
    const entered = new Promise<void>((resolve) => { markEntered = resolve })
    const held = domain.withEntityLock(`doc_space:${actor.spaceId}`, () => new Promise<void>((resolve) => {
      release = resolve
      markEntered()
    }))
    await entered
    const agentEdit = domain.act('updateDbRow', { docId: dbId, rowId, patch: { note: 'agent-v3' } }, agent('full'))
    const undoAttempt = domain.undo(edit1.undo!.id, actor)
    await new Promise(resolve => setImmediate(resolve))
    release()
    await held
    const [agentRes, undoRes] = await Promise.all([agentEdit, undoAttempt])
    expect(agentRes.ok).toBe(true)
    expect(undoRes).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)?.note).toBe('agent-v3')
  })
})
