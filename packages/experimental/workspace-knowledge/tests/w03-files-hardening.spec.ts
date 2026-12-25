/**
 * W03 hardening tests for `workspace-knowledge` files: Unicode NFC/NFD collision checks,
 * control-byte and 255-byte UTF-8 filename guards, atomic writes with conflict keep/replace,
 * optimistic concurrency (`expectedRev`), symlink protection, rename reference preservation,
 * `moveFile` cycle/collision re-checks, and zero empty files created on refused create.
 */

import { lstat, readFile, readdir, rename, symlink, writeFile as writeDisk } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function fixture(): Promise<Host> {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('W03 files hardening', () => {
  it('rejects Unicode NFC/NFD collisions, control chars, and >255-byte UTF-8 names without creating empty files', async () => {
    const host = await fixture()
    const actor = host.human(host.owner)
    const nfc = 'caf\u00e9.md'
    const nfd = 'cafe\u0301.md'

    const created = ok<{ id: string }>(await host.domain.act('createFile', { name: nfc, body: 'original' }, actor))
    expect(await host.domain.act('createFile', { name: nfd, body: 'dup' }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.exists' } })
    expect(await readFile(join(host.directory, nfc), 'utf8')).toBe('original')

    const other = ok<{ id: string }>(await host.domain.act('createFile', { name: 'other.md', body: 'x' }, actor))
    expect(await host.domain.act('renameFile', { id: other.value.id, name: nfd }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.exists' } })

    const overlong = `${'a'.repeat(253)}.md`
    expect(Buffer.byteLength(overlong, 'utf8')).toBeGreaterThan(255)
    for (const badName of ['bad\x07name.txt', 'bad\nname.txt', overlong, '../escape.txt']) {
      expect(await host.domain.act('createFile', { name: badName, body: 'never' }, actor))
        .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.bad-name' } })
    }
    expect(await host.domain.act('createFile', { name: 'too-big.md', body: 'z'.repeat(50_000) }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.too-large' } })

    const entries = (await readdir(host.directory)).filter(name => name !== '.orsus-trash').toSorted()
    expect(entries).toEqual([nfc, 'other.md'].toSorted())
    expect(created.value.id).toBeTruthy()

    // DEF-W03-01: valid 240-byte filename succeeds on both create and atomic update without ENAMETOOLONG.
    const longValid = `${'b'.repeat(237)}.md`
    expect(Buffer.byteLength(longValid, 'utf8')).toBe(240)
    const longCreated = ok<{ id: string }>(await host.domain.act('createFile', { name: longValid, body: 'v1' }, actor))
    ok(await host.domain.act('writeFile', { id: longCreated.value.id, body: 'v2' }, actor))
    expect(await readFile(join(host.directory, longValid), 'utf8')).toBe('v2')
    expect((await readdir(host.directory)).filter(name => name.startsWith('.tmp-'))).toEqual([])
  })

  it('supports conflict keep/replace, optimistic expectedRev concurrency, undo, and atomic temp cleanup', async () => {
    const host = await fixture()
    const actor = host.human(host.owner)
    const created = ok<{ id: string }>(await host.domain.act('createFile', { name: 'notes.md', body: 'v1' }, actor))
    const id = EntityId(created.value.id)

    // Keep (upsert: false) refuses overwrite and preserves original bytes.
    expect(await host.domain.act('createFile', { name: 'notes.md', body: 'v2', upsert: false }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.exists' } })
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v1')

    // Replace (upsert: true) updates bytes atomically and supports undo back to v1.
    const replaced = ok<{ id: string }>(await host.domain.act('createFile', { name: 'notes.md', body: 'v2', upsert: true }, actor))
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v2')
    const replacedUndo = replaced.undo
    if (replacedUndo === undefined) throw new Error('Expected undo token for upsert')
    ok(await host.domain.undo(replacedUndo.id, actor))
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v1')

    // Optimistic concurrency via expectedRev refuses stale writes without clobbering bytes.
    const current = host.domain.get('file', id, actor)
    if (current === undefined) throw new Error('Expected notes.md row')
    const staleRev = current.rev
    const updated = ok(await host.domain.act('writeFile', { id, body: 'v3', expectedRev: staleRev }, actor))
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v3')
    expect(await host.domain.act('writeFile', { id, body: 'stale-overwrite', expectedRev: staleRev }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.version-conflict' } })
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v3')
    const updatedUndo = updated.undo
    if (updatedUndo === undefined) throw new Error('Expected undo token for writeFile')
    ok(await host.domain.undo(updatedUndo.id, actor))
    expect(await readFile(join(host.directory, 'notes.md'), 'utf8')).toBe('v1')

    // Zero leftover temporary files remain in the mounted directory.
    const tmpFiles = (await readdir(host.directory)).filter(name => name.includes('.tmp-'))
    expect(tmpFiles).toEqual([])
  })

  it('guards swapped symlinks, refuses move into itself, and preserves doc file references across rename and undo', async () => {
    const host = await fixture()
    const actor = host.human(host.owner)
    const dir = ok<{ id: string }>(await host.domain.act('createFile', { name: 'folder', folder: true }, actor))
    const child = ok<{ id: string }>(await host.domain.act('createFile', { name: 'sub', folder: true, parent: dir.value.id }, actor))
    expect(await host.domain.act('moveFile', { id: dir.value.id, parent: child.value.id }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.into-itself' } })

    const file = ok<{ id: string }>(await host.domain.act('createFile', { name: 'spec.md', body: 'hello' }, actor))
    const fileId = EntityId(file.value.id)
    const doc = ok<{ id: string }>(await host.domain.act('createDoc', { title: 'Spec Ref', body: `See dsh-file:${fileId}` }, actor))
    const renamed = ok(await host.domain.act('renameFile', { id: fileId, name: 'spec-v2.md' }, actor))
    const docAfter = host.domain.get('doc', EntityId(doc.value.id), actor)
    expect(docAfter?.['body']).toContain(`dsh-file:${fileId}`)
    const renamedUndo = renamed.undo
    if (renamedUndo === undefined) throw new Error('Expected undo token for renameFile')
    ok(await host.domain.undo(renamedUndo.id, actor))
    expect(host.domain.get('file', fileId, actor)?.['name']).toBe('spec.md')

    // Replace tracked file on disk with a symlink pointing outside; read/write/rename must refuse or omit body.
    const secret = join(host.directory, '.secret-outside')
    await writeDisk(secret, 'TOP_SECRET')
    const trackedPath = join(host.directory, 'spec.md')
    await symlink(secret, `${trackedPath}.swap`)
    const swapInfo = await lstat(`${trackedPath}.swap`)
    expect(swapInfo.isSymbolicLink()).toBe(true)
    await rename(`${trackedPath}.swap`, trackedPath)

    expect(host.domain.get('file', fileId, actor)?.['body']).toBeUndefined()
    expect(await host.domain.act('writeFile', { id: fileId, body: 'overwrite' }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.bad-name' } })
    expect(await host.domain.act('renameFile', { id: fileId, name: 'spec-escaped.md' }, actor))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.bad-name' } })
    expect(await readFile(secret, 'utf8')).toBe('TOP_SECRET')
  })
})
