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
    // Row activity is listed by row id, so entries of rows with equal titles stay apart.
    expect(domain.activity({}, actor).items.filter(item => item.text.key.startsWith('doc.db-row-')).map(item => item.text.params?.['rowId']))
      .toEqual(['r-dup', 'r-dup'])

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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
        limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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

    // 1. One-shot failure on atomic trashPages in deleteDbRows rolls back doc_db and doc_trash and keeps pages active.
    vi.spyOn(registry, 'trashPages').mockRejectedValueOnce(new Error('injected trash failure'))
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
    }, actor.spaceId)
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(readRows(domain, db1, actor).find(row => row.id === 'r-human')?.rowPageId).toBe(child.page.id)

    // Moving a linked child page under DB2 must NOT auto-adopt it onto DB2 or dual-link it.
    await registry.movePage(child.page.id, db2, null, actor.id)
    await new Promise(resolve => setImmediate(resolve))
    await reconcileSpaceDatabasesFromLedger({
      space: registry, domain: knowledge(), now: () => Date.now(), rootOf: () => undefined,
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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
      limits: { maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash', unwalkedFolders: [] },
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

  it('checks the first duplicate row id before filtering by pageId when assigning a linked page', async () => {
    const { domain, knowledge, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Dup Guard DB', kind: 'db' }, actor)).value.id
    const pageB = ok<{ id: string }>(await domain.act('createDoc', { title: 'Page B' }, actor)).value.id
    const stored = knowledge().table('doc_db').get(dbId)
    await knowledge().transaction((tx) => {
      tx.table('doc_db').put(dbId, {
        pageId: dbId,
        spaceId: actor.spaceId,
        views: stored?.views ?? [],
        schema: stored?.schema ?? [],
        rows: [
          { id: 'dup', title: 'First', status: 'todo', owner, date: '2026-12-19', area: [], risk: 'low' },
          { id: 'dup', title: 'Second', status: 'todo', owner, date: '2026-12-19', area: [], risk: 'low', rowPageId: pageB },
        ],
        rev: (stored?.rev ?? 0) + 1,
      })
    })
    const assign = await domain.act('updateDbRow', { docId: dbId, rowId: 'dup', patch: { rowPageId: pageB } }, actor)
    expect(assign).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'doc.db-row-page-in-use' } })
  })

  it('guards in-flight child page creation from exact-title adoption and cleans up on doc_db abort', async () => {
    const { ctx, domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Guard DB', kind: 'db' }, actor)).value.id
    const agentRowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Spec' }, agent('full'))).value.id
    const humanRowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Draft' }, actor)).value.id

    const seenDuringCreate: (string | undefined)[] = []
    const unsub = domain.watch(() => {
      seenDuringCreate.push(readRows(domain, dbId, actor).find(row => row.id === agentRowId)?.rowPageId)
    })
    const disposeListener = ctx.on('space/changed', () => {
      seenDuringCreate.push(readRows(domain, dbId, actor).find(row => row.id === agentRowId)?.rowPageId)
    })

    // 1. createDoc child with doc_db abort deletes the newly created page and leaves the Agent row unlinked.
    const origTx = knowledge().transaction.bind(knowledge())
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('doc_db abort createDoc'))
    await expect(domain.act('createDoc', { title: 'Spec', parent: dbId }, actor)).rejects.toThrow('doc_db abort createDoc')
    expect(readRows(domain, dbId, actor).find(row => row.id === agentRowId)?.rowPageId).toBeUndefined()
    expect(registry.listPages(actor.spaceId).filter(page => page.parentId === dbId)).toHaveLength(0)

    // 2. openDbRowPage with doc_db abort deletes the newly created page.
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('doc_db abort openDbRowPage'))
    await expect(domain.act('openDbRowPage', { docId: dbId, rowId: humanRowId }, actor)).rejects.toThrow('doc_db abort openDbRowPage')
    expect(registry.listPages(actor.spaceId).filter(page => page.parentId === dbId)).toHaveLength(0)

    // 3. Implicit title edit on unlinked row with doc_db abort deletes the newly created page.
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('doc_db abort implicit'))
    await expect(domain.act('updateDbRow', { docId: dbId, rowId: humanRowId, patch: { title: 'Spec' } }, actor)).rejects.toThrow('doc_db abort implicit')
    vi.spyOn(knowledge(), 'transaction').mockImplementation(origTx)
    expect(registry.listPages(actor.spaceId).filter(page => page.parentId === dbId)).toHaveLength(0)
    expect(readRows(domain, dbId, actor).find(row => row.id === agentRowId)?.rowPageId).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === humanRowId)?.title).toBe('Draft')
    expect(seenDuringCreate.every(value => value === undefined)).toBe(true)
    disposeListener?.()
    unsub()
  })

  it('materializes projected v1 child bindings before renameDoc, deleteDoc, deleteDbRows, and updateDbRow undo', async () => {
    const { domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Legacy v1 DB', kind: 'db' }, actor)).value.id
    const child = await registry.createPage({
      spaceId: actor.spaceId, title: 'Shared', parentId: dbId, actorId: owner, requestId: 'v1-child',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'body',
    })
    // Flush any queued background reconcile before injecting the captured v1 image inside the space lock.
    await new Promise(resolve => setImmediate(resolve))
    await domain.withEntityLock(`doc_space:${actor.spaceId}`, () => knowledge().transaction((tx) => {
      tx.table('doc_db').put(dbId, {
        pageId: dbId,
        spaceId: actor.spaceId,
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
        rows: [
          { id: 'r-agent', title: 'Agent Title', status: 'todo', owner: 'agent-1', date: '2026-12-19', area: [], risk: 'low' },
          { id: 'r-legacy', title: 'Shared', status: 'todo', owner, date: '2026-12-19', area: [], risk: 'low' },
        ],
        rev: 1,
      })
    }))

    // Rename projected child to earlier Agent row title: ownership stays on r-legacy.
    ok(await domain.act('renameDoc', { id: child.page.id, title: 'Agent Title' }, actor))
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === 'r-agent')?.rowPageId).toBeUndefined()
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === 'r-legacy')?.rowPageId).toBe(child.page.id)

    // Remove stored rowPageId (with distinct title 'Shared' restored) to test unlink undo and deleteDbRows on projected v1 state.
    await new Promise(resolve => setImmediate(resolve))
    await registry.updatePage(child.page.id, { title: 'Shared' })
    await new Promise(resolve => setImmediate(resolve))
    await domain.withEntityLock(`doc_space:${actor.spaceId}`, () => knowledge().transaction((tx) => {
      const stored = tx.table('doc_db').get(dbId)!
      tx.table('doc_db').put(dbId, {
        ...stored,
        rows: stored.rows.map((row) => {
          if (row.id !== 'r-legacy') return row
          const { rowPageId: _drop, ...rest } = row
          return { ...rest, title: 'Shared' }
        }),
        rev: stored.rev + 1,
      })
    }))
    const unlinked = ok(await domain.act('updateDbRow', { docId: dbId, rowId: 'r-legacy', patch: { rowPageId: null } }, actor))
    ok(await domain.undo(unlinked.undo!.id, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-legacy')?.rowPageId).toBe(child.page.id)

    // Delete projected v1 row: child is trashed with detachedRow snapshot and undo restores both.
    await new Promise(resolve => setImmediate(resolve))
    await domain.withEntityLock(`doc_space:${actor.spaceId}`, () => knowledge().transaction((tx) => {
      const stored = tx.table('doc_db').get(dbId)!
      tx.table('doc_db').put(dbId, {
        ...stored,
        rows: stored.rows.map((row) => {
          if (row.id !== 'r-legacy') return row
          const { rowPageId: _drop, ...rest } = row
          return rest
        }),
        rev: stored.rev + 1,
      })
    }))
    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: ['r-legacy'] }, actor))
    expect(registry.getPage(child.page.id)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_trash').get(child.page.id)?.detachedRow?.row.rowPageId).toBe(child.page.id)
    ok(await domain.undo(deleted.undo!.id, actor))
    expect(registry.getPage(child.page.id)?.lifecycle).toBe('active')
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-legacy')?.rowPageId).toBe(child.page.id)

    // deleteDoc on a projected v1 child hides the row immediately.
    await new Promise(resolve => setImmediate(resolve))
    await domain.withEntityLock(`doc_space:${actor.spaceId}`, () => knowledge().transaction((tx) => {
      const stored = tx.table('doc_db').get(dbId)!
      tx.table('doc_db').put(dbId, {
        ...stored,
        rows: stored.rows.map((row) => {
          if (row.id !== 'r-legacy') return row
          const { rowPageId: _drop, ...rest } = row
          return rest
        }),
        rev: stored.rev + 1,
      })
    }))
    ok(await domain.act('deleteDoc', { id: child.page.id }, actor))
    expect(readRows(domain, dbId, actor).find(row => row.id === 'r-legacy')).toBeUndefined()
  })

  it('skips row append, patches, and fresh undo handle on createDoc requestId replay', async () => {
    const { domain, owner, human } = await mk()
    const actor = human(owner)
    const db1 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB1', kind: 'db' }, actor)).value.id
    const db2 = ok<{ id: string }>(await domain.act('createDoc', { title: 'DB2', kind: 'db' }, actor)).value.id
    const created = ok<{ id: string }>(await domain.act('createDoc', { title: 'Child', parent: db1, requestId: 'req-child-1' }, actor))
    const rowId = readRows(domain, db1, actor).find(row => row.rowPageId === created.value.id)!.id
    ok(await domain.act('updateDbRow', { docId: db1, rowId, patch: { rowPageId: null } }, actor))
    ok(await domain.act('createDbRow', { docId: db2, title: 'Child', rowPageId: created.value.id }, actor))

    const replay = ok<{ id: string }>(await domain.act('createDoc', { title: 'Child', parent: db1, requestId: 'req-child-1' }, actor))
    expect(replay.value.id).toBe(created.value.id)
    expect(replay.patches).toEqual([])
    expect(replay.undo).toBeUndefined()
    expect(readRows(domain, db1, actor).some(row => row.rowPageId === created.value.id)).toBe(false)
    expect(readRows(domain, db2, actor).some(row => row.rowPageId === created.value.id)).toBe(true)

    const dbCreated = ok<{ id: string }>(await domain.act('createDoc', { title: 'Replay DB', kind: 'db', requestId: 'req-db-1' }, actor))
    ok(await domain.act('createDbRow', { docId: dbCreated.value.id, title: 'Later work' }, actor))
    const dbReplay = ok<{ id: string }>(await domain.act('createDoc', { title: 'Replay DB', kind: 'db', requestId: 'req-db-1' }, actor))
    expect(dbReplay.value.id).toBe(dbCreated.value.id)
    expect(dbReplay.patches).toEqual([])
    expect(dbReplay.undo).toBeUndefined()
  })

  it('propagates isUndo and in-lock touched verification across batch rollback and composite batch undo', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Batch DB', kind: 'db' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Draft', icon: 'R' }, actor)).value.id

    // Batch rollback of implicit title creation removes the newly created page.
    const beforeCount = registry.listPages(actor.spaceId).length
    const failed = await domain.actBatch([
      { id: 's1', action: 'updateDbRow', input: { docId: dbId, rowId, patch: { title: 'Published' } } },
      { id: 's2', action: 'updateDbRow', input: { docId: 'missing-doc', rowId: 'missing', patch: { note: 'fail' } } },
    ], actor)
    expect(failed.ok).toBe(false)
    expect(registry.listPages(actor.spaceId)).toHaveLength(beforeCount)
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)?.title).toBe('Draft')

    // Composite batch undo of deleteDbRows restores detached row and linked page.
    const linked = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId }, actor)).value.pageId
    const batchDel = await domain.actBatch([
      { id: 'd1', action: 'deleteDbRows', input: { docId: dbId, rowIds: [rowId] } },
    ], actor)
    expect(batchDel.ok).toBe(true)
    if (!batchDel.ok) throw new Error('expected ok')
    expect(registry.getPage(linked)?.lifecycle).toBe('trashed')
    ok(await domain.undo(batchDel.id, actor))
    expect(registry.getPage(linked)?.lifecycle).toBe('active')
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === rowId)?.rowPageId).toBe(linked)

    // Composite batch undo checks touched revisions inside the lock so queued edits refuse with undo.changed-since.
    const batchEdit = await domain.actBatch([
      { id: 'e1', action: 'updateDbRow', input: { docId: dbId, rowId, patch: { note: 'batch-v2' } } },
    ], actor)
    expect(batchEdit.ok).toBe(true)
    if (!batchEdit.ok) throw new Error('expected ok')
    let release!: () => void
    let markEntered!: () => void
    const entered = new Promise<void>((resolve) => { markEntered = resolve })
    const held = domain.withEntityLock(`doc_space:${actor.spaceId}`, () => new Promise<void>((resolve) => {
      release = resolve
      markEntered()
    }))
    await entered
    const agentEdit = domain.act('updateDbRow', { docId: dbId, rowId, patch: { note: 'agent-v3' } }, agent('full'))
    const batchUndo = domain.undo(batchEdit.id, actor)
    await new Promise(resolve => setImmediate(resolve))
    release()
    await held
    const [agentRes, undoRes] = await Promise.all([agentEdit, batchUndo])
    expect(agentRes.ok).toBe(true)
    expect(undoRes).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(readRows(domain, dbId, actor).find(row => row.id === rowId)?.note).toBe('agent-v3')
  })

  it('refuses implicit page undo after comments, child pages, or body edits and rolls back on saveDocDb abort', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Collab DB', kind: 'db' }, actor)).value.id

    // 1. Comment on implicit page refuses undo.
    const rComment = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'D1' }, actor)).value.id
    const uComment = ok<{ createdLinkedPageId?: string }>(await domain.act('updateDbRow', { docId: dbId, rowId: rComment, patch: { title: 'P1' } }, actor))
    const p1 = uComment.value.createdLinkedPageId!
    await registry.addComment({
      pageId: p1,
      revisionId: registry.getPage(p1)!.headRevisionId,
      anchor: '',
      body: 'agent comment',
      authorId: owner,
    })
    expect(await domain.undo(uComment.undo!.id, actor)).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(registry.listComments(p1)).toHaveLength(1)

    // 2. Child page under implicit page refuses undo.
    const rChild = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'D2' }, actor)).value.id
    const uChild = ok<{ createdLinkedPageId?: string }>(await domain.act('updateDbRow', { docId: dbId, rowId: rChild, patch: { title: 'P2' } }, actor))
    const p2 = uChild.value.createdLinkedPageId!
    const nested = ok<{ id: string }>(await domain.act('createDoc', { title: 'Nested', parent: p2 }, agent('full'))).value.id
    expect(await domain.undo(uChild.undo!.id, actor)).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(registry.getPage(nested)?.parentId).toBe(p2)

    // 3. saveDocDb abort during implicit undo restores the deleted page and its revision so retry succeeds.
    const rAbort = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'D3' }, actor)).value.id
    const uAbort = ok<{ createdLinkedPageId?: string }>(await domain.act('updateDbRow', { docId: dbId, rowId: rAbort, patch: { title: 'P3' } }, actor))
    const p3 = uAbort.value.createdLinkedPageId!
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('saveDocDb abort on undo'))
    await expect(domain.undo(uAbort.undo!.id, actor)).rejects.toThrow()
    expect(registry.getPage(p3)?.lifecycle).toBe('active')
    expect(registry.listRevisions(p3)).toHaveLength(1)
    expect(readRows(domain, dbId, actor).find(row => row.id === rAbort)?.rowPageId).toBe(p3)
    ok(await domain.undo(uAbort.undo!.id, actor))
    expect(registry.getPage(p3)).toBeUndefined()
    expect(readRows(domain, dbId, actor).find(row => row.id === rAbort)?.rowPageId).toBeUndefined()
  })

  it('tracks detached page revision on unlink-with-title and repoint undo, and rolls back deleteDoc and purgeDoc', async () => {
    const { domain, knowledge, registry, owner, human, agent } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Detach DB', kind: 'db' }, actor)).value.id
    const pageA = ok<{ id: string }>(await domain.act('createDoc', { title: 'Page A' }, actor)).value.id
    const pageB = ok<{ id: string }>(await domain.act('createDoc', { title: 'Page B' }, actor)).value.id
    const rowId = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Page A', rowPageId: pageA }, actor)).value.id

    // Unlink with title, Agent renames detached Page A -> Human undo refuses undo.changed-since.
    const unlinked = ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { rowPageId: null, title: 'Local' } }, actor))
    ok(await domain.act('renameDoc', { id: pageA, title: 'Agent Renamed A' }, agent('full')))
    expect(await domain.undo(unlinked.undo!.id, actor)).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(registry.getPage(pageA)?.title).toBe('Agent Renamed A')

    // Plain repoint to Page B, Agent renames detached Page B after repoint back -> undo refuses.
    ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { rowPageId: pageB } }, actor))
    const repointed = ok(await domain.act('updateDbRow', { docId: dbId, rowId, patch: { rowPageId: pageA } }, actor))
    ok(await domain.act('renameDoc', { id: pageB, title: 'Agent Renamed B' }, agent('full')))
    expect(await domain.undo(repointed.undo!.id, actor)).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
    expect(registry.getPage(pageB)?.title).toBe('Agent Renamed B')

    // deleteDoc rollback on doc_trash abort restores subtree pages to active.
    const rootId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Folder' }, actor)).value.id
    const subId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Sub', parent: rootId }, actor)).value.id
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('doc_trash abort'))
    await expect(domain.act('deleteDoc', { id: rootId }, actor)).rejects.toThrow('doc_trash abort')
    expect(registry.getPage(rootId)?.lifecycle).toBe('active')
    expect(registry.getPage(subId)?.lifecycle).toBe('active')
    expect(knowledge().table('doc_trash').get(rootId)).toBeUndefined()

    // purgeDoc rollback on deletePage abort restores doc_db, doc_meta, and doc_trash intact.
    const trashDb = ok<{ id: string }>(await domain.act('createDoc', { title: 'Trash DB', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: trashDb, title: 'Stored row' }, actor))
    ok(await domain.act('setDocMeta', { id: trashDb, cover: 'amber' }, actor))
    const nameHead = async (id: string, name: string): Promise<string> => {
      const revisionId = registry.getPage(id)!.headRevisionId
      ok(await domain.act('nameDocRevision', { id, revisionId, name }, actor))
      return revisionId
    }
    const keptName = await nameHead(trashDb, 'Before cleanup')
    const otherName = await nameHead(rootId, 'Other page')
    ok(await domain.act('deleteDoc', { id: trashDb }, actor))
    vi.spyOn(registry, 'deletePage').mockRejectedValueOnce(new Error('deletePage abort'))
    await expect(domain.act('purgeDoc', { id: trashDb }, actor, { force: true })).rejects.toThrow('deletePage abort')
    expect(registry.getPage(trashDb)?.lifecycle).toBe('trashed')
    expect(knowledge().table('doc_db').get(trashDb)).toBeDefined()
    expect(knowledge().table('doc_meta').get(trashDb)?.cover).toBe('amber')
    expect(knowledge().table('doc_trash').get(trashDb)).toBeDefined()
    expect(knowledge().table('doc_revision_name').get(keptName)?.name).toBe('Before cleanup')
    ok(await domain.act('purgeDoc', { id: trashDb }, actor, { force: true }))
    expect(knowledge().table('doc_revision_name').get(keptName)).toBeUndefined()
    expect(knowledge().table('doc_revision_name').get(otherName)?.name).toBe('Other page')
    expect(registry.getPage(trashDb)).toBeUndefined()
    expect(knowledge().table('doc_db').get(trashDb)).toBeUndefined()
  })

  it('persists legacy v1 projected bindings before renameDoc and deleteDoc emit observer callbacks and rolls back on failure', async () => {
    const { ctx, domain, knowledge, registry, owner, human } = await mk()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Observer v1 DB', kind: 'db' }, actor)).value.id
    const child = await registry.createPage({
      spaceId: actor.spaceId, title: 'Shared', parentId: dbId, actorId: owner, requestId: 'v1-obs-child',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'body',
    })
    const writeLegacyV1 = async (childTitle: string) => {
      await new Promise(resolve => setImmediate(resolve))
      await registry.updatePage(child.page.id, { title: childTitle })
      await new Promise(resolve => setImmediate(resolve))
      await domain.withEntityLock(`doc_space:${actor.spaceId}`, () => knowledge().transaction((tx) => {
        tx.table('doc_db').put(dbId, {
          pageId: dbId,
          spaceId: actor.spaceId,
          views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
          schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
          rows: [
            { id: 'r-agent', title: 'Agent Title', status: 'todo', owner: 'agent-1', date: '2026-12-19', area: [], risk: 'low' },
            { id: 'r-legacy', title: childTitle, status: 'todo', owner, date: '2026-12-19', area: [], risk: 'low' },
          ],
          rev: Date.now(),
        })
      }))
    }
    const observe = (label: string) => {
      const seenOwners: (string | null)[] = []
      const seenCounts: number[] = []
      const record = () => {
        const rows = readRows(domain, dbId, actor)
        seenCounts.push(rows.length)
        const ownerRow = rows.find(row => row.rowPageId === child.page.id)
        seenOwners.push(ownerRow?.id ?? null)
      }
      const unsubWatch = domain.watch(record)
      const unsubSpace = ctx.on('space/changed', record)
      return {
        label,
        seenOwners,
        seenCounts,
        stop: () => { unsubSpace(); unsubWatch() },
      }
    }

    // 1. renameDoc to earlier Agent row title: zero transient transfer across space/changed and domain.watch.
    await writeLegacyV1('Shared')
    const obsAgent = observe('rename-agent-title')
    ok(await domain.act('renameDoc', { id: child.page.id, title: 'Agent Title' }, actor))
    obsAgent.stop()
    expect(obsAgent.seenOwners.length).toBeGreaterThan(0)
    expect(obsAgent.seenOwners.every(id => id === 'r-legacy')).toBe(true)

    // 2. renameDoc to distinct title: zero transient null ownership across space/changed and domain.watch.
    await writeLegacyV1('Shared')
    const obsDistinct = observe('rename-distinct-title')
    ok(await domain.act('renameDoc', { id: child.page.id, title: 'Distinct Title' }, actor))
    obsDistinct.stop()
    expect(obsDistinct.seenOwners.length).toBeGreaterThan(0)
    expect(obsDistinct.seenOwners.every(id => id === 'r-legacy')).toBe(true)

    // 3. Failed updatePage rolls back pre-persisted doc_db rowPageId binding.
    await writeLegacyV1('Shared')
    vi.spyOn(registry, 'updatePage').mockRejectedValueOnce(new Error('updatePage abort'))
    await expect(domain.act('renameDoc', { id: child.page.id, title: 'Never' }, actor)).rejects.toThrow('updatePage abort')
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === 'r-legacy')?.rowPageId).toBeUndefined()

    // 4. Failed trashPages rolls back pre-persisted doc_db rowPageId binding.
    await writeLegacyV1('Shared')
    vi.spyOn(registry, 'trashPages').mockRejectedValueOnce(new Error('trashPages abort'))
    await expect(domain.act('deleteDoc', { id: child.page.id }, actor)).rejects.toThrow('trashPages abort')
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === 'r-legacy')?.rowPageId).toBeUndefined()

    // 5. Pre-trash persistProjectedLinksForPages failure must release deleteGuardDepth so later reconciliation runs.
    await writeLegacyV1('Shared')
    const origTxPre = knowledge().transaction.bind(knowledge())
    vi.spyOn(knowledge(), 'transaction').mockImplementationOnce(async () => {
      throw new Error('pre-trash doc_db abort')
    })
    await expect(domain.act('deleteDoc', { id: child.page.id }, actor)).rejects.toThrow('pre-trash doc_db abort')
    vi.restoreAllMocks()
    // Trigger space/changed via renameDoc; if deleteGuardDepth leaked, reconciliation would stay permanently suppressed.
    knowledge().transaction = origTxPre
    ok(await domain.act('renameDoc', { id: child.page.id, title: 'Renamed After Abort' }, actor))
    await new Promise<void>(resolve => setTimeout(resolve, 25))
    expect(knowledge().table('doc_db').get(dbId)?.rows.some(row => row.rowPageId === child.page.id && row.title === 'Renamed After Abort')).toBe(true)

    // 6. Post-trash doc_trash abort restores prior doc_db without queued space/changed re-materializing legacy v1 binding.
    await writeLegacyV1('Shared')
    const beforeAbort = structuredClone(knowledge().table('doc_db').get(dbId)!)
    const origTx = knowledge().transaction.bind(knowledge())
    let failDocTrashOnce = true
    vi.spyOn(knowledge(), 'transaction').mockImplementationOnce(async (fn) => {
      if (failDocTrashOnce) {
        failDocTrashOnce = false
        throw new Error('doc_trash abort')
      }
      return await origTx(fn)
    })
    await expect(domain.act('deleteDoc', { id: child.page.id }, actor)).rejects.toThrow('doc_trash abort')
    await new Promise<void>(resolve => setTimeout(resolve, 25))
    expect(knowledge().table('doc_db').get(dbId)?.rev).toBe(beforeAbort.rev)
    expect(knowledge().table('doc_db').get(dbId)?.rows.find(row => row.id === 'r-legacy')?.rowPageId).toBeUndefined()

    // 6. deleteDoc on projected v1 child: visible row count stays 1 on every synchronous observer callback.
    await writeLegacyV1('Shared')
    const obsDelete = observe('delete-projected')
    ok(await domain.act('deleteDoc', { id: child.page.id }, actor))
    obsDelete.stop()
    expect(obsDelete.seenCounts.length).toBeGreaterThan(0)
    expect(obsDelete.seenCounts.every(count => count === 1)).toBe(true)
    expect(readRows(domain, dbId, actor).map(row => row.id)).toEqual(['r-agent'])
  })
})

describe('activity text of an unnamed row', () => {
  it('names a row without a title Untitled when it is added and when it is opened', async () => {
    const host = await setup()
    try {
      const { domain, owner, human } = host
      const actor = human(owner)
      const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Table', kind: 'db' }, actor)).value.id
      ok(await domain.act('createDbRow', { docId, rowId: 'r-1' }, actor))
      ok(await domain.act('createDbRow', { docId, rowId: 'r-2', title: '' }, actor))
      ok(await domain.act('openDbRowPage', { docId, rowId: 'r-2' }, actor))
      const named = domain.activity({}, actor).items
        .filter(item => item.text.params?.['rowId'] !== undefined)
        .map(item => [item.text.key, item.text.params?.['rowId'], item.text.params?.['title']])
      expect(named).toEqual(expect.arrayContaining([
        ['doc.db-row-created', 'r-1', 'Untitled'], ['doc.db-row-opened', 'r-2', 'Untitled'],
      ]))
    } finally {
      await host.cleanup()
    }
  })
})
