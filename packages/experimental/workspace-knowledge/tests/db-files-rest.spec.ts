/**
 * Host specs for undoing row deletions in place, undoing a schema and cell change in one step, and refusing
 * file actions of people and agents in a read-only linked folder.
 */
import { readFile, writeFile as writeDisk } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId, type WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

const readDbPayload = (host: Host, dbId: string) => {
  const found = host.domain.get('doc', EntityId(dbId), host.human(host.owner)) as {
    db?: {
      schema: { id: string; name: string; type: string }[]
      rows: { id: string; title: string; date: string; values?: Record<string, unknown> }[]
    }
  } | undefined
  if (!found?.db) throw new Error(`Missing db payload for ${dbId}`)
  return found.db
}

describe('Undoing deletion of database rows restores them at their original places', () => {
  it('restores single and multiple non-contiguous deleted rows back to their exact old indices', async () => {
    const host = await fixture()
    const { domain, owner, human } = host
    const actor = human(owner)
    const created = ok<{ id: string }>(await domain.act('createDoc', { title: 'Ordered', kind: 'db' }, actor))
    const dbId = created.value.id

    const rowIds: string[] = []
    for (const title of ['A', 'B', 'C', 'D', 'E']) {
      const r = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title }, actor))
      rowIds.push(r.value.id)
    }
    expect(readDbPayload(host, dbId).rows.map(r => r.title)).toEqual(['A', 'B', 'C', 'D', 'E'])

    // Delete non-contiguous rows B (index 1) and D (index 3)
    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowIds[1]!, rowIds[3]!] }, actor))
    expect(readDbPayload(host, dbId).rows.map(r => r.title)).toEqual(['A', 'C', 'E'])

    // Undo puts B back at index 1 and D back at index 3
    ok(await domain.undo(deleted.undo!.id, actor))
    expect(readDbPayload(host, dbId).rows.map(r => r.title)).toEqual(['A', 'B', 'C', 'D', 'E'])

    // Delete first row A (index 0) and undo -> back at index 0
    const delFirst = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [rowIds[0]!] }, actor))
    expect(readDbPayload(host, dbId).rows.map(r => r.title)).toEqual(['B', 'C', 'D', 'E'])
    ok(await domain.undo(delFirst.undo!.id, actor))
    expect(readDbPayload(host, dbId).rows.map(r => r.title)).toEqual(['A', 'B', 'C', 'D', 'E'])
  })
})

describe('Single undo step for column type change including cleared cells', () => {
  it('applies schema change and rowPatches in one saveDbViews step and restores cleared cells in one undo', async () => {
    const host = await fixture()
    const { domain, owner, human } = host
    const actor = human(owner)
    const created = ok<{ id: string }>(await domain.act('createDoc', { title: 'Scores', kind: 'db' }, actor))
    const dbId = created.value.id

    const initialSchema = [
      { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
      { id: 'p-score', name: 'Score', type: 'text', show: true },
    ]
    ok(await domain.act('saveDbViews', { docId: dbId, schema: initialSchema }, actor))
    const r1 = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Row 1', values: { 'p-score': '42' } }, actor))
    const r2 = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Row 2', values: { 'p-score': 'not-a-number' } }, actor))

    const changed = ok(await domain.act('saveDbViews', {
      docId: dbId,
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
        { id: 'p-score', name: 'Score', type: 'number', show: true },
      ],
      rowPatches: [
        { rowId: r1.value.id, values: { 'p-score': 42 } },
        { rowId: r2.value.id, values: { 'p-score': null } },
      ],
    }, actor))

    const afterChange = readDbPayload(host, dbId)
    expect(afterChange.schema.find(c => c.id === 'p-score')?.type).toBe('number')
    expect(afterChange.rows.find(r => r.id === r1.value.id)?.values?.['p-score']).toBe(42)
    expect(afterChange.rows.find(r => r.id === r2.value.id)?.values?.['p-score']).toBeUndefined()

    // One undo step restores BOTH the 'text' column type AND the cleared 'not-a-number' value
    ok(await domain.undo(changed.undo!.id, actor))
    const restored = readDbPayload(host, dbId)
    expect(restored.schema.find(c => c.id === 'p-score')?.type).toBe('text')
    expect(restored.rows.find(r => r.id === r1.value.id)?.values?.['p-score']).toBe('42')
    expect(restored.rows.find(r => r.id === r2.value.id)?.values?.['p-score']).toBe('not-a-number')
  })
})

describe('Read-only linked folder enforced on Host for every device and agent workspace file actions', () => {
  it('blocks every mutating file action for both human members and agents while keeping reads and tabs active', async () => {
    const host = await fixture()
    const { domain, registry, space, owner, human, directory } = host
    const humanActor = human(owner)
    const agentActor: WorkspaceActor = host.agent('full')

    await writeDisk(join(directory, 'readme.md'), 'initial')
    ok(await domain.act('syncFiles', {}, humanActor))
    const created = ok<{ id: string }>(await domain.act('createFile', { name: 'notes.md', body: 'hello' }, humanActor))
    const folder = ok<{ id: string }>(await domain.act('createFile', { name: 'docs', folder: true }, humanActor))
    const toTrash = ok<{ id: string }>(await domain.act('createFile', { name: 'old.md', body: 'trash me' }, humanActor))
    ok(await domain.act('deleteFile', { id: toTrash.value.id }, humanActor))

    // Attach MountRecord for the Space's mounted workspace and mark it read-only on the Host
    const mount = await registry.attachMount(space.id, space.mountWorkspaceId!, 'Project', null, 'host-1')
    const updatedMount = await registry.setMountAccess(space.id, mount.id, owner, 'read')
    expect(updatedMount.access).toBe('read')

    // Reads, tabs, and sync still succeed on every device
    expect(domain.query('file', {}, humanActor).items.length).toBeGreaterThanOrEqual(3)
    expect(domain.get('file', EntityId(created.value.id), humanActor)).toMatchObject({ name: 'notes.md', body: 'hello' })
    ok(await domain.act('openTab', { fileId: created.value.id }, humanActor))
    ok(await domain.act('syncFiles', {}, humanActor))

    // Every write from both human UI (any device) and agent workspace_act is refused with file.read-only
    for (const actor of [humanActor, agentActor]) {
      expect(await domain.act('createFile', { name: 'blocked.md', body: 'no' }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('writeFile', { id: created.value.id, body: 'changed' }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('renameFile', { id: created.value.id, name: 'renamed.md' }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('moveFile', { id: created.value.id, parent: folder.value.id }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('deleteFile', { id: created.value.id }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('restoreFile', { id: toTrash.value.id }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
      expect(await domain.act('purgeFile', { id: toTrash.value.id }, actor))
        .toMatchObject({ status: 'invalid', reason: { key: 'file.read-only' } })
    }
    expect(await readFile(join(directory, 'notes.md'), 'utf8')).toBe('hello')

    // Restoring access to 'write' on the Host re-enables writes immediately
    await registry.setMountAccess(space.id, mount.id, owner, 'write')
    ok(await domain.act('writeFile', { id: created.value.id, body: 'updated' }, agentActor))
    expect(await readFile(join(directory, 'notes.md'), 'utf8')).toBe('updated')
  })
})
