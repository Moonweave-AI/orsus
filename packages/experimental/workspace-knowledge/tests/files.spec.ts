/** File kind: disk reconciliation, every file action, the Orsus trash, bindings, tabs, notices, and undo. */
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile as writeDisk, rm } from 'node:fs/promises'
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

const files = (host: Host, principal = host.owner) => host.domain.query('file', {}, host.human(principal)).items
const byName = (host: Host, name: string) => files(host).find(file => file.name === name)!
const exists = async (path: string) => stat(path).then(() => true, () => false)

describe('disk reconciliation', () => {
  it('adopts disk entries once, follows size changes, and drops entries removed outside', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    await mkdir(join(directory, 'docs'))
    await writeDisk(join(directory, 'docs', 'a.md'), 'hello')
    await writeDisk(join(directory, 'b.csv'), 'x,y')
    await mkdir(join(directory, '.git'))
    await writeDisk(join(directory, 'link-target.txt'), 't')
    await symlink(join(directory, 'link-target.txt'), join(directory, 'link.txt'))
    ok(await domain.act('syncFiles', {}, human(owner)))
    expect(files(host).map(file => [file.name, file.kind]).toSorted()).toEqual([['a.md', 'md'], ['b.csv', 'csv'], ['docs', 'folder'], ['link-target.txt', 'text']])
    const a = byName(host, 'a.md')
    expect(a.parent).toBe(byName(host, 'docs').id)
    expect(host.changes.at(-1)?.activityId).toBeUndefined()
    expect(domain.activity({ op: 'syncFiles' }, human(owner)).items).toEqual([])
    await writeDisk(join(directory, 'docs', 'a.md'), 'hello world')
    const again = ok(await domain.act('syncFiles', {}, human(owner)))
    expect(again.patches).toHaveLength(1)
    expect(byName(host, 'a.md')).toMatchObject({ id: a.id, size: 11 })
    expect(ok(await domain.act('syncFiles', {}, human(owner))).patches).toEqual([])
    ok(await domain.act('openTab', { fileId: a.id }, human(owner)))
    await rm(join(directory, 'docs'), { recursive: true })
    const gone = ok(await domain.act('syncFiles', {}, human(owner)))
    expect(gone.patches.map(patch => `${patch.kind}:${patch.op}`).toSorted()).toEqual(['file:drop', 'file:drop', 'tab:drop'])
    expect(domain.query('tab', {}, human(owner)).items).toEqual([])
  })

  it('keeps every row while the directory is unreachable and refuses names Windows refuses', async () => {
    const { domain, owner, human, directory } = await fixture()
    ok(await domain.act('createFile', { name: '笔记.md', body: 'x' }, human(owner)))
    await rename(directory, `${directory}-moved`)
    expect(ok(await domain.act('syncFiles', {}, human(owner))).patches).toEqual([])
    expect(files({ domain, owner, human } as Host).map(file => file.name)).toEqual(['笔记.md'])
    await rename(`${directory}-moved`, directory)
    for (const name of ['CON', 'nul.txt', 'Com1.md', 'trailing.', 'space ']) {
      expect(await domain.act('createFile', { name }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.bad-name' } })
    }
    ok(await domain.act('createFile', { name: 'console.md' }, human(owner)))
  })

  it('stops adopting at the scan limit and keeps unseen rows', async () => {
    const host = await fixture()
    for (let index = 0; index < 60; index += 1) await writeDisk(join(host.directory, `f${String(index).padStart(2, '0')}.txt`), 'x')
    ok(await host.domain.act('syncFiles', {}, host.human(host.owner)))
    expect(files(host)).toHaveLength(50)
    await rm(join(host.directory, 'f00.txt'))
    ok(await host.domain.act('syncFiles', {}, host.human(host.owner)))
    expect(files(host).length).toBeGreaterThanOrEqual(50)
  })

  it('refuses file actions in a Space without a mounted directory', async () => {
    const { domain, bareOwner, bare, human } = await fixture()
    expect(await domain.act('syncFiles', {}, human(bareOwner, bare.id))).toMatchObject({ status: 'invalid', reason: { key: 'file.no-directory' } })
    expect(await domain.act('createFile', { name: 'a.txt' }, human(bareOwner, bare.id))).toMatchObject({ status: 'invalid', reason: { key: 'file.no-directory' } })
  })
})

describe('create, rename, move, write', () => {
  it('writes a new file with upsert, and refuses upsert over a link or folder that is on disk but not listed', async () => {
    const { domain, owner, human, directory } = await fixture()
    ok(await domain.act('createFile', { name: 'fresh.md', body: 'new', upsert: true }, human(owner)))
    expect(await readFile(join(directory, 'fresh.md'), 'utf8')).toBe('new')
    await symlink(join(directory, 'fresh.md'), join(directory, 'link.md'))
    await mkdir(join(directory, 'made-outside'))
    expect(await domain.act('createFile', { name: 'link.md', body: 'x', upsert: true }, human(owner)))
      .toMatchObject({ status: 'invalid', reason: { key: 'file.bad-name' } })
    expect(await domain.act('createFile', { name: 'made-outside', body: 'x', upsert: true }, human(owner)))
      .toMatchObject({ status: 'invalid', reason: { key: 'file.is-folder' } })
    expect(await readFile(join(directory, 'fresh.md'), 'utf8')).toBe('new')
  })

  it('takes back a creation without comparing content when the caller states no expected content', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const made = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner)))
    await writeDisk(join(directory, 'a.txt'), 'changed outside')
    ok(await domain.act('uncreateFile', { id: made.value.id }, human(owner)))
    expect(await exists(join(directory, 'a.txt'))).toBe(false)
    expect(files(host)).toMatchObject([{ name: 'a.txt', trashed: true }])
  })

  it('creates files and folders with the name rules, and undoes a create', async () => {
    const host = await fixture()
    const { domain, owner, human, directory, agent } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'notes', folder: true }, human(owner)))
    const made = ok<{ id: string }>(await domain.act('createFile', { name: 'a.md', parent: dir.value.id, body: 'hi', open: true }, human(owner)))
    expect(await readFile(join(directory, 'notes', 'a.md'), 'utf8')).toBe('hi')
    expect(domain.get('file', EntityId(made.value.id), human(owner))).toMatchObject({ name: 'a.md', kind: 'md', parent: dir.value.id, size: 2, body: 'hi' })
    expect(domain.query('tab', {}, human(owner)).items).toMatchObject([{ fileId: made.value.id, title: 'a.md', owner }])
    expect(await domain.act('createFile', { name: 'A.MD', parent: dir.value.id }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
    for (const name of ['', 'a/b', '..', '.git', '.orsus-trash', 'x*y']) {
      expect(await domain.act('createFile', { name }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.bad-name' } })
    }
    expect(await domain.act('createFile', { name: 'x.txt', parent: made.value.id }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.not-a-folder' } })
    expect(await domain.act('createFile', { name: 'x.txt', parent: 'missing' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.not-found' } })
    expect(await domain.act('createFile', { name: 'big.txt', body: 'x'.repeat(65) }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.too-large' } })
    await writeDisk(join(directory, 'taken.txt'), 'x')
    expect(await domain.act('createFile', { name: 'taken.txt' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
    const bot = ok<{ id: string }>(await domain.act('createFile', { name: 'bot.txt' }, agent('full')))
    expect(domain.get('file', EntityId(bot.value.id), human(owner))).toMatchObject({ by: 'full' })
    expect(domain.query('tab', {}, agent('full')).items).toEqual([])
    const first = ok<{ id: string }>(await domain.act('createFile', { name: 'undo-me.txt' }, human(owner)))
    ok(await domain.undo(first.undo!.id, human(owner)))
    expect(await exists(join(directory, 'undo-me.txt'))).toBe(false)
    expect(domain.get('file', EntityId(first.value.id), human(owner))).toMatchObject({ trashed: true })
    await rm(join(directory, 'notes'), { recursive: true })
    expect(await domain.act('createFile', { name: 'z.txt', parent: dir.value.id }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
  })

  it('renames and moves with sibling and subtree checks, rewrites tab titles, and undoes both', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    const sub = ok<{ id: string }>(await domain.act('createFile', { name: 'sub', parent: dir, folder: true }, human(owner))).value.id
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', open: true }, human(owner))).value.id
    await domain.act('createFile', { name: 'b.txt' }, human(owner))
    const renamed = ok(await domain.act('renameFile', { id: a, name: 'a.md' }, human(owner)))
    expect(renamed.patches.map(patch => patch.kind).toSorted()).toEqual(['file', 'tab'])
    expect(domain.get('file', EntityId(a), human(owner))).toMatchObject({ name: 'a.md', kind: 'md' })
    expect(domain.query('tab', {}, human(owner)).items[0]).toMatchObject({ title: 'a.md' })
    expect(await exists(join(directory, 'a.md'))).toBe(true)
    ok(await domain.undo(renamed.undo!.id, human(owner)))
    expect(await exists(join(directory, 'a.txt'))).toBe(true)
    expect(await domain.act('renameFile', { id: a, name: 'B.txt' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
    expect(await domain.act('renameFile', { id: a, name: 'x/y' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.bad-name' } })
    const renamedDir = ok(await domain.act('renameFile', { id: dir, name: 'folder' }, human(owner)))
    expect(domain.get('file', EntityId(dir), human(owner))).toMatchObject({ kind: 'folder' })
    ok(await domain.undo(renamedDir.undo!.id, human(owner)))
    const moved = ok(await domain.act('moveFile', { id: a, parent: sub }, human(owner)))
    expect(await exists(join(directory, 'dir', 'sub', 'a.txt'))).toBe(true)
    ok(await domain.undo(moved.undo!.id, human(owner)))
    expect(await exists(join(directory, 'a.txt'))).toBe(true)
    expect(await domain.act('moveFile', { id: dir, parent: sub }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.into-itself' } })
    await writeDisk(join(directory, 'dir', 'sub', 'a.txt'), 'x')
    ok(await domain.act('syncFiles', {}, human(owner)))
    expect(await domain.act('moveFile', { id: a, parent: sub }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
    await writeDisk(join(directory, 'dir', 'sub', 'z.txt'), 'x')
    await rm(join(directory, 'a.txt'))
    expect(await domain.act('renameFile', { id: a, name: 'q.txt' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
  })

  it('refuses to follow a path that became a link', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    await rm(join(directory, 'a.txt'))
    await writeDisk(join(directory, 'real.txt'), 'x')
    await symlink(join(directory, 'real.txt'), join(directory, 'a.txt'))
    expect(await domain.act('writeFile', { id: a, body: 'two' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.bad-name' } })
  })

  it('writes text with undo, marks the agent writer, and refuses folders and oversize bodies', async () => {
    const host = await fixture()
    const { domain, owner, human, agent, directory } = host
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', body: 'one' }, human(owner))).value.id
    const written = ok(await domain.act('writeFile', { id: a, body: 'two!' }, agent('full')))
    expect(await readFile(join(directory, 'a.txt'), 'utf8')).toBe('two!')
    expect(domain.get('file', EntityId(a), human(owner))).toMatchObject({ body: 'two!', size: 4, by: 'full' })
    ok(await domain.undo(written.undo!.id, human(owner)))
    expect(await readFile(join(directory, 'a.txt'), 'utf8')).toBe('one')
    ok(await domain.act('writeFile', { id: a, body: 'three' }, human(owner)))
    expect(domain.get('file', EntityId(a), human(owner))).toMatchObject({ body: 'three', by: 'full' })
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'd', folder: true }, human(owner))).value.id
    expect(await domain.act('writeFile', { id: dir, body: 'x' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.is-folder' } })
    expect(await domain.act('writeFile', { id: a, body: 'x'.repeat(65) }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.too-large' } })
    const png = ok<{ id: string }>(await domain.act('createFile', { name: 'p.png', body: 'png' }, human(owner))).value.id
    const rewritten = ok(await domain.act('writeFile', { id: png, body: 'new' }, human(owner)))
    expect(rewritten.undo).toBeUndefined()
    expect(domain.get('file', EntityId(png), human(owner))).not.toHaveProperty('body')
  })
})

describe('trash, bindings, and notices', () => {
  it('stops a delete while a tab is open, then deletes with force, closes tabs with notices, and restores', async () => {
    const host = await fixture()
    const { domain, owner, member, human, directory } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', parent: dir, body: 'x', open: true }, human(owner))).value.id
    ok(await domain.act('openTab', { fileId: a }, human(member)))
    ok(await domain.act('openTab', { fileId: a }, human(member)))
    const blocked = await domain.act('deleteFile', { id: dir }, human(owner))
    expect(blocked).toMatchObject({ ok: false, status: 'in-use', bindings: [{ kind: 'tab', why: 'tab', label: 'a.txt' }, { kind: 'tab' }] })
    const deleted = ok(await domain.act('deleteFile', { id: dir }, human(owner), { force: true }))
    expect(await exists(join(directory, 'dir'))).toBe(false)
    expect((await readdir(join(directory, '.orsus-trash'))).length).toBe(1)
    expect(domain.get('file', EntityId(a), human(owner))).toMatchObject({ trashed: true, trashedWith: dir, trashedBy: owner })
    expect(domain.get('file', EntityId(a), human(owner))).not.toHaveProperty('body')
    expect(domain.query('tab', {}, human(owner)).items).toEqual([])
    const notices = domain.query('notice', {}, human(member)).items
    expect(notices).toMatchObject([{ kind: 'file-closed', target: a, text: { key: 'file.closed', params: { name: 'a.txt' } } }])
    expect(domain.get('notice', notices[0]!.id, human(owner))).toBeUndefined()
    ok(await domain.act('dismissNotice', { id: notices[0]!.id }, human(member)))
    expect(domain.query('notice', {}, human(member)).items).toEqual([])
    expect(await domain.act('dismissNotice', { id: notices[0]!.id }, human(member))).toMatchObject({ status: 'invalid', reason: { key: 'notice.not-found' } })
    ok(await domain.undo(deleted.undo!.id, human(owner)))
    expect(await readFile(join(directory, 'dir', 'a.txt'), 'utf8')).toBe('x')
    expect(domain.get('file', EntityId(a), human(owner))).not.toHaveProperty('trashed')
    expect(await readdir(join(directory, '.orsus-trash'))).toEqual([])
  })

  it('treats a delete by an agent with bindings as sensitive, and asks the owner', async () => {
    const host = await fixture()
    const { domain, owner, human, agent, inbox } = host
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', open: true }, human(owner))).value.id
    expect(await domain.act('deleteFile', { id: a }, agent('ask'))).toMatchObject({ status: 'in-use' })
    expect(await domain.act('deleteFile', { id: a }, agent('ask'), { force: true })).toMatchObject({ status: 'pending' })
    expect(inbox.items).toHaveLength(1)
  })

  it('restores a subtree root only into a live parent without a name clash', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', parent: dir }, human(owner))).value.id
    ok(await domain.act('deleteFile', { id: a }, human(owner)))
    ok(await domain.act('deleteFile', { id: dir }, human(owner)))
    expect(await domain.act('restoreFile', { id: a }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.parent-trashed' } })
    expect(await domain.act('deleteFile', { id: dir }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.trashed' } })
    ok(await domain.act('restoreFile', { id: dir }, human(owner)))
    expect(await exists(join(directory, 'dir'))).toBe(true)
    ok(await domain.act('restoreFile', { id: a }, human(owner)))
    expect(await readFile(join(directory, 'dir', 'a.txt'), 'utf8')).toBe('')
    ok(await domain.act('deleteFile', { id: a }, human(owner)))
    ok(await domain.act('createFile', { name: 'a.txt', parent: dir }, human(owner)))
    expect(await domain.act('restoreFile', { id: a }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
    ok(await domain.act('deleteFile', { id: dir }, human(owner)))
    expect(await domain.act('restoreFile', { id: a }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.parent-trashed' } })
  })

  it('refuses a restore when the parent is trashed, the bytes are gone, or the name is taken on disk', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', parent: dir }, human(owner))).value.id
    ok(await domain.act('deleteFile', { id: a }, human(owner)))
    ok(await domain.act('deleteFile', { id: dir }, human(owner)))
    expect(await domain.act('restoreFile', { id: a }, human(owner))).toMatchObject({ status: 'invalid' })
    const b = ok<{ id: string }>(await domain.act('createFile', { name: 'b.txt' }, human(owner))).value.id
    ok(await domain.act('deleteFile', { id: b }, human(owner)))
    await rm(join(directory, '.orsus-trash'), { recursive: true })
    expect(await domain.act('restoreFile', { id: b }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
    const c = ok<{ id: string }>(await domain.act('createFile', { name: 'c.txt' }, human(owner))).value.id
    ok(await domain.act('deleteFile', { id: c }, human(owner)))
    await writeDisk(join(directory, 'c.txt'), 'new')
    expect(await domain.act('restoreFile', { id: c }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.exists' } })
  })

  it('refuses to delete a file whose bytes vanished', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt' }, human(owner))).value.id
    await rm(join(directory, 'a.txt'))
    expect(await domain.act('deleteFile', { id: a }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.missing' } })
  })

  it('purges a trashed subtree for good, as a sensitive action for agents', async () => {
    const host = await fixture()
    const { domain, owner, human, agent, directory, inbox } = host
    const dir = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt', parent: dir }, human(owner))).value.id
    expect(await domain.act('purgeFile', { id: dir }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'file.not-trash-root' } })
    ok(await domain.act('deleteFile', { id: dir }, human(owner)))
    expect(await domain.act('purgeFile', { id: dir }, agent('ask'))).toMatchObject({ status: 'pending' })
    expect(inbox.items).toHaveLength(1)
    const purged = ok(await domain.act('purgeFile', { id: dir }, human(owner)))
    expect(purged.undo).toBeUndefined()
    expect(purged.patches.map(patch => patch.op)).toEqual(['drop', 'drop'])
    expect(domain.get('file', EntityId(a), human(owner))).toBeUndefined()
    expect(await readdir(join(directory, '.orsus-trash'))).toEqual([])
  })

  it('restores and purges what an earlier release moved to its own trash folder, and never lists that folder', async () => {
    const host = await fixture()
    const { domain, owner, human, directory } = host
    const kept = ok<{ id: string }>(await domain.act('createFile', { name: 'kept.txt', body: 'x' }, human(owner))).value.id
    const gone = ok<{ id: string }>(await domain.act('createFile', { name: 'gone.txt', body: 'y' }, human(owner))).value.id
    const deleted = ok(await domain.act('deleteFile', { id: kept }, human(owner)))
    ok(await domain.act('deleteFile', { id: gone }, human(owner)))
    await rename(join(directory, '.orsus-trash'), join(directory, '.dsh-trash'))
    expect(await domain.act('createFile', { name: '.dsh-trash', folder: true }, human(owner))).toMatchObject({ ok: false })
    ok(await domain.undo(deleted.undo!.id, human(owner)))
    expect(await readFile(join(directory, 'kept.txt'), 'utf8')).toBe('x')
    ok(await domain.act('purgeFile', { id: gone }, human(owner)))
    expect(await readdir(join(directory, '.dsh-trash'))).toEqual([])
    expect(domain.query('file', {}, human(owner)).items.map(item => 'name' in item && item.name)).toEqual(['kept.txt'])
  })
})

describe('tabs and read access', () => {
  it('lets a viewer open and close tabs, and shows each member only their own', async () => {
    const host = await fixture()
    const { domain, owner, guest, human } = host
    const a = ok<{ id: string }>(await domain.act('createFile', { name: 'a.txt' }, human(owner))).value.id
    const opened = ok(await domain.act('openTab', { fileId: a }, human(guest)))
    expect(opened.patches).toHaveLength(1)
    expect(opened.undo).toBeUndefined()
    expect(domain.query('tab', {}, human(guest)).items).toHaveLength(1)
    expect(domain.query('tab', {}, human(owner)).items).toHaveLength(0)
    expect(domain.get('tab', EntityId(`${guest}:${a}`), human(owner))).toBeUndefined()
    expect(domain.get('tab', EntityId(`${guest}:${a}`), human(guest))).toMatchObject({ fileId: a })
    expect(ok(await domain.act('closeTab', { fileId: a }, human(guest))).patches).toHaveLength(1)
    expect(ok(await domain.act('closeTab', { fileId: a }, human(guest))).patches).toEqual([])
    expect(await domain.act('openTab', { fileId: 'missing' }, human(guest))).toMatchObject({ status: 'invalid', reason: { key: 'file.not-found' } })
    expect(await domain.act('createFile', { name: 'x.txt' }, human(guest))).toMatchObject({ status: 'forbidden' })
    expect(domain.activity({}, human(owner)).items.every(item => item.op !== 'openTab' && item.op !== 'closeTab')).toBe(true)
  })

  it('pages the file list and hides other Spaces', async () => {
    const host = await fixture()
    const { domain, owner, human, bareOwner, bare } = host
    for (const name of ['a.txt', 'b.txt', 'c.txt']) ok(await domain.act('createFile', { name }, human(owner)))
    const first = domain.query('file', { limit: 2 }, human(owner))
    expect(first.items).toHaveLength(2)
    const second = domain.query('file', { limit: 2, cursor: first.nextCursor! }, human(owner))
    expect(second).toMatchObject({ nextCursor: null })
    expect(second.items).toHaveLength(1)
    expect(domain.query('file', {}, human(bareOwner, bare.id)).items).toEqual([])
    expect(domain.get('file', first.items[0]!.id, human(bareOwner, bare.id))).toBeUndefined()
    expect(domain.get('file', EntityId('missing'), human(owner))).toBeUndefined()
    expect(domain.query('notice', { limit: 1 }, human(owner)).items).toEqual([])
    expect(domain.get('notice', EntityId('missing'), human(owner))).toBeUndefined()
  })

  it('preserves monotonic tab open order and projects dirty flag and UTF-8 byte size', async () => {
    const host = await fixture()
    const { domain, owner, human, knowledge, space, directory } = host
    const actor = human(owner)
    const readme = ok<{ id: string }>(await domain.act('createFile', { name: 'README.md', body: '你好', open: true }, actor)).value.id
    const login = ok<{ id: string }>(await domain.act('createFile', { name: 'login.ts', body: 'export {}' }, actor)).value.id
    const utils = ok<{ id: string }>(await domain.act('createFile', { name: 'utils.ts', body: 'x' }, actor)).value.id
    // Check UTF-8 byte length on get() even after disk change
    expect(domain.get('file', EntityId(readme), actor)).toMatchObject({ size: 6, body: '你好' })
    await writeDisk(join(directory, 'README.md'), '你好世界')
    expect(domain.get('file', EntityId(readme), actor)).toMatchObject({ size: 12, body: '你好世界' })

    // Open remaining tabs in the same millisecond; order must strictly follow open sequence
    ok(await domain.act('openTab', { fileId: login }, actor))
    ok(await domain.act('openTab', { fileId: utils }, actor))
    const tabs = domain.query('tab', {}, actor).items
    expect(tabs.map(t => t['title'])).toEqual(['README.md', 'login.ts', 'utils.ts'])
    expect(Number(tabs[0]!['openedAt'])).toBeLessThan(Number(tabs[1]!['openedAt']))
    expect(Number(tabs[1]!['openedAt'])).toBeLessThan(Number(tabs[2]!['openedAt']))

    // Legacy tabs without openedAt fall back to id order and project optional dirty flag
    await knowledge().transaction((tx) => {
      tx.table('tab').put(`${owner}:legacy-b`, { id: `${owner}:legacy-b`, spaceId: space.id, owner, fileId: 'legacy-b', dirty: true, rev: 1 })
      tx.table('tab').put(`${owner}:legacy-a`, { id: `${owner}:legacy-a`, spaceId: space.id, owner, fileId: 'legacy-a', rev: 1 })
    })
    const extra = ok<{ id: string }>(await domain.act('createFile', { name: 'extra.ts', body: 'y', open: true }, actor)).value.id
    const withLegacy = domain.query('tab', {}, actor).items
    expect(withLegacy.slice(0, 2).map(t => t['fileId'])).toEqual(['legacy-a', 'legacy-b'])
    expect(withLegacy.find(t => t['fileId'] === 'legacy-b')).toMatchObject({ dirty: true })
    expect(withLegacy.at(-1)).toMatchObject({ fileId: extra })
  })

  it('auto-syncs real disk files on startup and on mount-attached / mount-detached space changes', async () => {
    const { mkdtemp } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { Context } = await import('@moonweaveai/cordis')
    const { mountMemoryStorageDomain } = await import('@moonweaveai/orsus-agent-loop-testkit')
    const SpaceRegistry = (await import('@moonweaveai/orsus-space')).default
    const domainPlugin = await import('@moonweaveai/orsus-experimental-workspace-domain')
    const knowledgePlugin = await import('../src/index.ts')

    const bootDir = await mkdtemp(join(tmpdir(), 'orsus-boot-sync-'))
    const attachDir = await mkdtemp(join(tmpdir(), 'orsus-attach-sync-'))
    const ctx = new Context()
    try {
      await writeDisk(join(bootDir, 'README.md'), '# Hello')
      await writeDisk(join(attachDir, 'guide.md'), '# Guide')
      await mountMemoryStorageDomain(ctx)
      await ctx.plugin(SpaceRegistry)
      const registry = ctx.spaceRegistry
      const mounted = await registry.createSpace('Mounted', 'ws-boot')
      const bare = await registry.createSpace('Bare')
      const owner = (await registry.inviteMember(mounted.id, null, 'Ada', 'owner', 'password-ada')).principalId
      const bareOwner = (await registry.inviteMember(bare.id, null, 'Bea', 'owner', 'password-bea')).principalId
      ctx.provide('humanInbox', { post: async () => ({}), onChange: () => () => undefined, registerApproverPolicy: () => () => undefined } as never)
      ctx.provide('residents', { get: () => undefined } as never)
      ctx.provide('workspaceRegistry', {
        get: (id: string) => id === 'ws-boot' ? { path: bootDir } : id === 'ws-attach' ? { path: attachDir } : undefined,
      } as never)
      await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
      await ctx.plugin(knowledgePlugin, knowledgePlugin.Config({ maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash' }))

      // Startup background sync discovers pre-existing files without any manual syncFiles call
      await vi.waitFor(() => {
        const items = ctx.workspaceDomain.query('file', {}, { kind: 'human', id: owner, spaceId: mounted.id }).items
        expect(items.map(item => item['name'])).toEqual(['README.md'])
      })

      // Attaching a mount triggers space/changed ('mount-attached') and syncs disk files automatically
      const mount = await registry.attachMount(bare.id, 'ws-attach', 'Docs', null)
      await vi.waitFor(() => {
        const items = ctx.workspaceDomain.query('file', {}, { kind: 'human', id: bareOwner, spaceId: bare.id }).items
        expect(items.map(item => item['name'])).toEqual(['guide.md'])
      })

      // Detaching the mount triggers space/changed ('mount-detached') and clears tracked rows
      await registry.detachMount(mount.id)
      await vi.waitFor(() => {
        const items = ctx.workspaceDomain.query('file', {}, { kind: 'human', id: bareOwner, spaceId: bare.id }).items
        expect(items).toEqual([])
      })
    } finally {
      await ctx.fiber.dispose()
      await rm(bootDir, { recursive: true, force: true })
      await rm(attachDir, { recursive: true, force: true })
    }
  })
})
