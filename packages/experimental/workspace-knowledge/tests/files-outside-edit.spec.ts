/** Edits made on disk outside the app, before the file list is read again, survive every Undo and save. */
import { chmod, mkdir, readFile, rm, stat, writeFile as writeDisk } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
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

const exists = async (path: string) => stat(path).then(() => true, () => false)
const byName = (host: Host, name: string) => host.domain.query('file', {}, host.human(host.owner)).items.find(file => file.name === name)!
const refused = { ok: false, status: 'invalid', reason: { key: 'file.changed-outside' } }
const notEmpty = { ok: false, status: 'invalid', reason: { key: 'file.folder-not-empty' } }

describe('Undo after an outside edit', () => {
  it('keeps the outside edit of a file that was written, and shows it', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const path = join(directory, 'a.txt')
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    const written = ok(await domain.act('writeFile', { id, body: 'two' }, human(owner)))
    await writeDisk(path, 'edited outside')
    const rev = byName(host, 'a.txt')['rev']
    expect(await domain.undo(written.undo!.id, human(owner))).toMatchObject(refused)
    expect(await readFile(path, 'utf8')).toBe('edited outside')
    expect(byName(host, 'a.txt')).toMatchObject({ rev: rev + 1, size: 14 })
  })

  it('keeps the outside edit of a file an upsert overwrote, and of one larger than the inline limit', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const path = join(directory, 'a.txt')
    ok(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner)))
    const upsert = ok(await domain.act('createFile', { name: 'a.txt', body: 'two', upsert: true }, human(owner)))
    await writeDisk(path, 'x'.repeat(200))
    expect(await domain.undo(upsert.undo!.id, human(owner))).toMatchObject(refused)
    expect(await readFile(path, 'utf8')).toBe('x'.repeat(200))
  })

  it('refuses once a folder took the place of the written file', async () => {
    const { domain, owner, human, directory } = await fixture()
    const path = join(directory, 'a.txt')
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    const written = ok(await domain.act('writeFile', { id, body: 'two' }, human(owner)))
    await rm(path)
    await mkdir(path)
    expect(await domain.undo(written.undo!.id, human(owner))).toMatchObject(refused)
    expect((await stat(path)).isDirectory()).toBe(true)
  })

  it('leaves a created file or folder in place once it holds something else', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const file = ok(await domain.act('createFile', { name: 'b.txt', body: 'draft' }, human(owner)))
    const folder = ok(await domain.act('createFile', { name: 'box', folder: true }, human(owner)))
    await writeDisk(join(directory, 'b.txt'), 'kept')
    await writeDisk(join(directory, 'box', 'inside.txt'), 'kept too')
    expect(await domain.undo(file.undo!.id, human(owner))).toMatchObject(refused)
    expect(await domain.undo(folder.undo!.id, human(owner))).toMatchObject(notEmpty)
    expect(await readFile(join(directory, 'b.txt'), 'utf8')).toBe('kept')
    expect(await readFile(join(directory, 'box', 'inside.txt'), 'utf8')).toBe('kept too')
  })

  it('leaves a created folder in place once a file was added to it inside Orsus', async () => {
    const { domain, owner, human, directory } = await fixture()
    const folder = ok<{ id: string }>(await domain.act('createFile', { name: 'box', folder: true }, human(owner)))
    ok(await domain.act('createFile', { name: 'inner.txt', parent: folder.value.id, body: 'added here' }, human(owner)))
    expect(await domain.undo(folder.undo!.id, human(owner))).toMatchObject(notEmpty)
    expect(await readFile(join(directory, 'box', 'inner.txt'), 'utf8')).toBe('added here')
  })

  it('still takes back a write, a new file and an empty folder nobody touched', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const created = ok<{ id: string }>(await domain.act('createFile', { name: 'c.txt', body: 'é' }, human(owner)))
    const folder = ok(await domain.act('createFile', { name: 'box', folder: true }, human(owner)))
    await writeDisk(join(directory, 'box', '.DS_Store'), '')
    const written = ok(await domain.act('writeFile', { id: created.value.id, body: '' }, human(owner)))
    ok(await domain.undo(written.undo!.id, human(owner)))
    expect(await readFile(join(directory, 'c.txt'), 'utf8')).toBe('é')
    ok(await domain.undo(folder.undo!.id, human(owner)))
    expect(await exists(join(directory, 'box'))).toBe(false)
  })
})

describe('saving over an outside edit', () => {
  it('refuses a save whose starting text the disk no longer holds', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const path = join(directory, 'a.txt')
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    await writeDisk(path, 'edited outside')
    expect(await domain.act('writeFile', { id, body: 'mine', expectedBody: 'one' }, human(owner)))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'file.changed-outside' } })
    expect(await readFile(path, 'utf8')).toBe('edited outside')
    ok(await domain.act('writeFile', { id, body: 'mine', expectedBody: 'edited outside' }, human(owner)))
    expect(await readFile(path, 'utf8')).toBe('mine')
  })

  it('keeps the text of an untracked file that an upsert replaces, and refuses one it cannot keep', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    await mkdir(join(directory, 'docs'))
    await writeDisk(join(directory, 'notes.txt'), 'made outside')
    await writeDisk(join(directory, 'big.txt'), 'y'.repeat(200))
    const upsert = ok(await domain.act('createFile', { name: 'notes.txt', body: 'new', upsert: true }, human(owner)))
    ok(await domain.undo(upsert.undo!.id, human(owner)))
    expect(await readFile(join(directory, 'notes.txt'), 'utf8')).toBe('made outside')
    expect(await domain.act('createFile', { name: 'big.txt', body: 'new', upsert: true }, human(owner)))
      .toMatchObject({ ok: false, reason: { key: 'file.exists' } })
    expect(await readFile(join(directory, 'big.txt'), 'utf8')).toBe('y'.repeat(200))
  })
})

describe('what an overwrite must not lose', () => {
  it('keeps the file mode through a write and its Undo', async () => {
    const { domain, owner, human, directory } = await fixture()
    const path = join(directory, 'run.sh')
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'run.sh', body: 'one' }, human(owner))).value.id
    await chmod(path, 0o755)
    const written = ok(await domain.act('writeFile', { id, body: 'two' }, human(owner)))
    expect((await stat(path)).mode & 0o777).toBe(0o755)
    ok(await domain.undo(written.undo!.id, human(owner)))
    expect((await stat(path)).mode & 0o777).toBe(0o755)
  })

  it('refuses to overwrite bytes that are not UTF-8, which no Undo could write back', async () => {
    const { domain, owner, human, directory } = await fixture()
    const path = join(directory, 'a.txt')
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9])
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    await writeDisk(path, bytes)
    await writeDisk(join(directory, 'b.txt'), bytes)
    const notText = { ok: false, reason: { key: 'file.not-utf8' } }
    expect(await domain.act('writeFile', { id, body: 'mine' }, human(owner))).toMatchObject(notText)
    expect(await domain.act('createFile', { name: 'a.txt', body: 'mine', upsert: true }, human(owner))).toMatchObject(notText)
    expect(await domain.act('createFile', { name: 'b.txt', body: 'mine', upsert: true }, human(owner))).toMatchObject(notText)
    expect(await readFile(path)).toEqual(bytes)
    expect(await readFile(join(directory, 'b.txt'))).toEqual(bytes)
  })

  it('refuses a stored Undo that does not say which text it may overwrite', async () => {
    const { domain, owner, human, directory } = await fixture()
    const id = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    domain.registerAction('test.storedWithoutText', {
      authority: 'routine',
      input: domain.schemaKit.object({}),
      plan: () => ({
        target: { kind: 'file', id: EntityId(id) },
        text: { key: 'file.written' },
        apply: () => Promise.resolve({ value: null, patches: [] }),
        inverse: () => ({ action: 'writeFile', input: { id, body: 'older' } }),
      }),
    })
    const stored = ok(await domain.act('test.storedWithoutText', {}, human(owner)))
    expect(await domain.undo(stored.id, human(owner))).toMatchObject({ ok: false, reason: { key: 'file.undo-unverifiable' } })
    expect(await readFile(join(directory, 'a.txt'), 'utf8')).toBe('one')
  })
})
