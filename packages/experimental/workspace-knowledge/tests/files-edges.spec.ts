/** File kind edge paths: unexpected file-system errors, races between plan and apply, and rows no action writes. */
import { mkdir, readFile, rm, writeFile as writeDisk } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

/** Faults armed per file-system function: `skip` calls pass first, `match` limits the fault to paths containing it. */
interface Fault { code?: string; raw?: unknown; skip?: number; match?: string; run?: (args: readonly unknown[]) => void }
const fault = vi.hoisted(() => ({ armed: new Map<string, Fault>() }))

function trip(name: string, args: readonly unknown[]): void {
  const armed = fault.armed.get(name)
  if (armed === undefined || (armed.match !== undefined && !String(args[0]).includes(armed.match))) return
  if ((armed.skip ?? 0) > 0) { armed.skip = (armed.skip ?? 0) - 1; return }
  if (armed.run !== undefined) { armed.run(args); return }
  if (armed.raw !== undefined) throw armed.raw
  throw Object.assign(new Error(`${name} ${armed.code ?? 'failed'}`), armed.code === undefined ? {} : { code: armed.code })
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const wrap = <F extends (...args: never[]) => unknown>(name: string, run: F) =>
    async (...args: Parameters<F>) => { trip(name, args); return run(...args) }
  return {
    ...actual, mkdir: wrap('mkdir', actual.mkdir), readdir: wrap('readdir', actual.readdir), readFile: wrap('readFile', actual.readFile),
    lstat: wrap('lstat', actual.lstat), rename: wrap('rename', actual.rename), rmdir: wrap('rmdir', actual.rmdir), stat: wrap('stat', actual.stat), writeFile: wrap('writeFile', actual.writeFile),
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, readFileSync: (...args: Parameters<typeof actual.readFileSync>) => { trip('readFileSync', args); return actual.readFileSync(...args) } }
})

const hosts: Host[] = []
afterEach(async () => {
  fault.armed.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

const fixture = async () => {
  const host = await setup()
  hosts.push(host)
  return host
}
const arm = (name: string, value: Fault) => { fault.armed.set(name, value) }
const create = async (host: Host, name: string, body = 'x', parent?: string) =>
  ok<{ id: string }>(await host.domain.act('createFile', { name, body, ...parent === undefined ? {} : { parent } }, host.human(host.owner))).value.id
const act = (host: Host, name: string, input: Record<string, unknown>) => host.domain.act(name, input, host.human(host.owner))

/** The knowledge tables, to place rows that no action writes. */
const tables = (host: Host) => Promise.resolve(host.knowledge())

describe('file classification and disk errors', () => {
  it('classifies html and image names', async () => {
    const host = await fixture()
    await create(host, 'a.html')
    await create(host, 'p.png')
    expect(host.domain.query('file', {}, host.human(host.owner)).items.map(file => file.kind).toSorted()).toEqual(['html', 'image'])
  })

  it('serves a body only when the read fails with a missing file, and rethrows other failures', async () => {
    const host = await fixture()
    const id = await create(host, 'a.md')
    arm('readFileSync', { code: 'ENOENT' })
    expect(host.domain.get('file', EntityId(id), host.human(host.owner))).not.toHaveProperty('body')
    arm('readFileSync', { code: 'EACCES' })
    expect(() => host.domain.get('file', EntityId(id), host.human(host.owner))).toThrow('EACCES')
    arm('readFileSync', { raw: 'plain failure' })
    expect(() => host.domain.get('file', EntityId(id), host.human(host.owner))).toThrow()
  })

  it('reports a delete whose bytes vanished and rethrows other trash failures', async () => {
    const host = await fixture()
    const gone = await create(host, 'gone.txt')
    const stuck = await create(host, 'stuck.txt')
    await rm(join(host.directory, 'gone.txt'))
    expect(await act(host, 'deleteFile', { id: gone })).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
    arm('rename', { code: 'EACCES', match: 'stuck.txt' })
    await expect(act(host, 'deleteFile', { id: stuck })).rejects.toThrow('EACCES')
  })

  const names = (host: Host) => host.domain.query('file', {}, host.human(host.owner)).items.map(file => typeof file.name === 'string' ? file.name : '').toSorted()
  const sync = async (host: Host, input: Record<string, unknown> = {}) =>
    ok<{ problems: unknown[]; problemCount: number; truncated: boolean }>(await act(host, 'syncFiles', input)).value

  it.each([
    ['EPERM', 'denied'], ['EACCES', 'denied'], ['EBUSY', 'busy'], ['ENOENT', 'missing'], ['ELOOP', 'loop'],
    ['ENAMETOOLONG', 'too-long'], ['EIO', 'unreadable'],
  ])('keeps the rows of a folder that fails with %s and reconciles the rest', async (code, reason) => {
    const host = await fixture()
    await mkdir(join(host.directory, 'held'))
    await writeDisk(join(host.directory, 'held', 'inside.txt'), 'x')
    await sync(host)
    await writeDisk(join(host.directory, 'new.txt'), 'x')
    arm('readdir', { code, match: 'held' })
    expect(await sync(host)).toEqual({ problems: [{ path: 'held', reason }], problemCount: 1, truncated: false })
    expect(names(host)).toEqual(['held', 'inside.txt', 'new.txt'])
  })

  it('keeps the row of one entry it cannot examine and the rows below it', async () => {
    const host = await fixture()
    await mkdir(join(host.directory, 'locked'))
    await writeDisk(join(host.directory, 'locked', 'inside.txt'), 'x')
    await writeDisk(join(host.directory, 'free.txt'), 'x')
    await sync(host)
    arm('stat', { code: 'EPERM', match: 'locked' })
    expect((await sync(host)).problems).toEqual([{ path: 'locked', reason: 'denied' }])
    expect(names(host)).toEqual(['free.txt', 'inside.txt', 'locked'])
  })

  it('names an entry whose name is not valid Unicode or not allowed', async () => {
    const host = await fixture()
    await writeDisk(join(host.directory, 'ok.txt'), 'x')
    await writeDisk(join(host.directory, 'bad\uFFFD.txt'), 'x')
    await writeDisk(join(host.directory, 'a:b.txt'), 'x')
    arm('stat', { code: 'ENOENT', match: 'bad' })
    expect((await sync(host)).problems.toSorted((l, r) => (l as { path: string }).path.localeCompare((r as { path: string }).path)))
      .toEqual([{ path: 'a:b.txt', reason: 'bad-name' }, { path: 'bad\uFFFD.txt', reason: 'bad-name' }])
    expect(names(host)).toEqual(['ok.txt'])
  })

  it('changes nothing while the directory itself cannot be read, and names it', async () => {
    const host = await fixture()
    await writeDisk(join(host.directory, 'a.txt'), 'x')
    await sync(host)
    await rm(join(host.directory, 'a.txt'))
    arm('readdir', { code: 'EPERM' })
    expect((await sync(host)).problems).toEqual([{ path: '', reason: 'denied' }])
    // A drive that disappears after the listing makes everything look deleted.
    arm('readdir', { run: () => undefined })
    arm('stat', { code: 'ENOENT', skip: 1 })
    expect((await sync(host)).problems).toEqual([{ path: '', reason: 'missing' }])
    expect(names(host)).toEqual(['a.txt'])
  })

  it('lists a dependency folder without reading it, and reads one level of it when asked', async () => {
    const host = await fixture()
    await mkdir(join(host.directory, 'dist', 'assets'), { recursive: true })
    await writeDisk(join(host.directory, 'dist', 'app.js'), 'x')
    await writeDisk(join(host.directory, 'dist', 'assets', 'logo.svg'), 'x')
    await sync(host)
    expect(names(host)).toEqual(['dist'])
    const dist = host.domain.query('file', {}, host.human(host.owner)).items[0]!
    expect(dist).toMatchObject({ unwalked: true })
    await sync(host, { folder: dist.id })
    expect(names(host)).toEqual(['app.js', 'assets', 'dist'])
    // A later full reconciliation keeps what was opened and reads nothing below the folder.
    await rm(join(host.directory, 'dist', 'app.js'))
    await sync(host)
    expect(names(host)).toEqual(['app.js', 'assets', 'dist'])
    await sync(host, { folder: dist.id })
    expect(names(host)).toEqual(['assets', 'dist'])
    await rm(join(host.directory, 'dist'), { recursive: true })
    await sync(host)
    expect(names(host)).toEqual([])
    const file = await create(host, 'plain.txt')
    expect(await act(host, 'syncFiles', { folder: file })).toMatchObject({ status: 'invalid', reason: { key: 'file.not-a-folder' } })
  })

  it('reports that the entry limit stopped it and drops nothing', async () => {
    const host = await fixture()
    for (let index = 0; index < 55; index += 1) await writeDisk(join(host.directory, `f${index}.txt`), 'x')
    expect((await sync(host)).truncated).toBe(true)
    expect(names(host)).toHaveLength(50)
  })

  it('stops scanning a directory once the plugin is disposed mid-sync', async () => {
    const host = await fixture()
    await writeDisk(join(host.directory, 'a.txt'), 'a')
    await writeDisk(join(host.directory, 'b.txt'), 'b')
    const scanned: string[] = []
    arm('stat', { run: (args) => { scanned.push(String(args[0])); void host.ctx.fiber.dispose() } })
    await act(host, 'syncFiles', {}).catch((_error: unknown) => undefined)
    expect(scanned).toHaveLength(1)
  })

  it('writes without an inverse when the prior text disappeared and rethrows other read failures', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt', 'before')
    arm('readFile', { code: 'ENOENT' })
    const written = ok(await act(host, 'writeFile', { id, body: 'after' }))
    expect(written.undo).toBeUndefined()
    arm('readFile', { code: 'EACCES' })
    await expect(act(host, 'writeFile', { id, body: 'again' })).rejects.toThrow('EACCES')
  })

  it('rethrows when the mode of the file to replace cannot be read, and leaves the file', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt', 'before')
    arm('stat', { code: 'EACCES', match: 'a.txt' })
    await expect(act(host, 'writeFile', { id, body: 'after' })).rejects.toThrow('EACCES')
    expect(await readFile(join(host.directory, 'a.txt'), 'utf8')).toBe('before')
  })

  it('rethrows when an upsert cannot check what is at the destination', async () => {
    const host = await fixture()
    arm('lstat', { code: 'EACCES', match: 'u.txt' })
    await expect(act(host, 'createFile', { name: 'u.txt', body: 'x', upsert: true })).rejects.toThrow('EACCES')
    await expect(readFile(join(host.directory, 'u.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rethrows a failed check of the destination and failed creation', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt')
    arm('lstat', { code: 'EACCES', match: 'b.txt' })
    await expect(act(host, 'renameFile', { id, name: 'b.txt' })).rejects.toThrow('EACCES')
    arm('writeFile', { code: 'EIO' })
    await expect(act(host, 'createFile', { name: 'c.txt', body: 'x' })).rejects.toThrow('EIO')
    arm('mkdir', { code: 'ENOENT' })
    expect(await act(host, 'createFile', { name: 'd', folder: true })).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
  })
})

describe('races between plan and apply', () => {
  it('refuses the second of two creates and two renames that claim one name', async () => {
    const host = await fixture()
    const [first, second] = await Promise.all([act(host, 'createFile', { name: 'same.txt' }), act(host, 'createFile', { name: 'same.txt' })])
    expect([first.ok, second.ok].toSorted()).toEqual([false, true])
    const a = await create(host, 'a.txt')
    const b = await create(host, 'b.txt')
    const renamed = await Promise.all([act(host, 'renameFile', { id: a, name: 'r.txt' }), act(host, 'renameFile', { id: b, name: 'r.txt' })])
    expect(renamed.map(result => result.ok).toSorted()).toEqual([false, true])
  })
})

describe('restore and purge failures', () => {
  it('refuses to restore a live file and reports bytes that vanished from the trash', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt')
    expect(await act(host, 'restoreFile', { id })).toMatchObject({ status: 'invalid', reason: { key: 'file.not-trash-root' } })
    ok(await act(host, 'deleteFile', { id }))
    await rm(join(host.directory, '.orsus-trash'), { recursive: true })
    expect(await act(host, 'restoreFile', { id })).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
  })

  it('rethrows a failed move out of the trash', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt')
    ok(await act(host, 'deleteFile', { id }))
    arm('rename', { code: 'EACCES' })
    await expect(act(host, 'restoreFile', { id })).rejects.toThrow('EACCES')
  })

  it('ignores a slot directory that is gone or not empty and rethrows other failures', async () => {
    const host = await fixture()
    for (const code of ['ENOENT', 'ENOTEMPTY']) {
      const id = await create(host, `${code}.txt`)
      ok(await act(host, 'deleteFile', { id }))
      arm('rmdir', { code })
      ok(await act(host, 'restoreFile', { id }))
    }
    const id = await create(host, 'last.txt')
    ok(await act(host, 'deleteFile', { id }))
    arm('rmdir', { code: 'EBUSY' })
    await expect(act(host, 'restoreFile', { id })).rejects.toThrow('EBUSY')
  })
})

describe('rows no action writes', () => {
  it('lists only a member own tabs and notices, with titles and optional fields', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt')
    const domain = await tables(host)
    const base = { spaceId: host.space.id, rev: 1 }
    await domain.transaction((tx) => {
      tx.table('tab').put('t-orphan', { ...base, id: 't-orphan', owner: host.owner, fileId: 'missing-file' })
      tx.table('tab').put('t-second', { ...base, id: 't-second', owner: host.owner, fileId: id })
      tx.table('tab').put('t-other', { ...base, id: 't-other', owner: host.member, fileId: id })
      tx.table('notice').put('n-info', { ...base, id: 'n-info', recipient: host.owner, kind: 'info', text: { key: 'x.info' }, at: 5 })
      tx.table('notice').put('n-later', { ...base, id: 'n-later', recipient: host.owner, kind: 'info', text: { key: 'x.later' }, at: 9 })
      tx.table('notice').put('n-old', { ...base, id: 'n-old', recipient: host.owner, kind: 'info', text: { key: 'x.old' }, at: 1, archivedAt: 2 })
      tx.table('notice').put('n-other', { ...base, id: 'n-other', recipient: host.member, kind: 'info', text: { key: 'x.other' }, at: 1 })
    })
    const human = host.human(host.owner)
    expect(host.domain.query('tab', {}, human).items).toMatchObject([{ id: 't-orphan', title: 'missing-file' }, { id: 't-second', title: 'a.txt' }])
    expect(host.domain.get('tab', EntityId('t-orphan'), human)).toMatchObject({ title: 'missing-file' })
    expect(host.domain.get('tab', EntityId('t-other'), human)).toBeUndefined()
    expect(host.domain.query('notice', {}, human).items).toMatchObject([{ id: 'n-later' }, { id: 'n-info', text: { key: 'x.info' } }])
    expect(host.domain.get('notice', EntityId('n-info'), human)).not.toHaveProperty('target')
    expect(host.domain.get('notice', EntityId('n-old'), human)).toBeUndefined()
    expect(host.domain.get('notice', EntityId('n-other'), human)).toBeUndefined()
    expect(host.domain.get('notice', EntityId('absent'), human)).toBeUndefined()
  })

  it('tolerates a trashed row whose root is gone and a row whose parent is missing', async () => {
    const host = await fixture()
    const id = await create(host, 'a.txt')
    const domain = await tables(host)
    const base = { spaceId: host.space.id, kind: 'text' as const, size: 0, mod: 1, rev: 1 }
    await domain.transaction((tx) => {
      tx.table('file').put('orphan', { ...base, id: 'orphan', parentId: 'ghost', name: 'o.txt' })
      tx.table('file').put('stray', { ...base, id: 'stray', parentId: null, name: 's.txt', trashed: { with: 'gone-root', at: 1, by: host.owner } })
    })
    const human = host.human(host.owner)
    expect(host.domain.get('file', EntityId('orphan'), human)).toMatchObject({ name: 'o.txt' })
    expect(host.domain.get('file', EntityId('stray'), human)).toMatchObject({ trashed: true })
    await writeDisk(join(host.directory, 's.txt'), 'x')
    expect(id).toBeTruthy()
  })
})
