import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { workspaceKnowledgeSpec } from '../src/schema.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.cleanup())) })

describe('files an agent writes, and file access', () => {
  it('marks the file from the filesystem write intent until the turn ends, and stops that turn', async () => {
    const host = await setup(async (_ctx, { directory }) => {
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'a.md'), 'one')
    })
    hosts.push(host)
    const { ctx, domain, owner, human, directory } = host
    // Wait for the plugin's initial startup syncSpace to settle so it cannot overlap the test's rev assertions.
    await vi.waitFor(() => { expect(domain.query('file', {}, human(owner)).items).toHaveLength(1) })
    const id = String(domain.query('file', {}, human(owner)).items[0]!.id)
    const cancel = vi.fn()
    const session = { id: 'session-1', header: {}, snapshotEvents: () => [] }
    ctx.provide('fs', { processPath: (target: { path: string }) => target.path } as never)
    ctx.provide('residentBindings', { boundResidentId: () => 'full' } as never)

    const target = { path: join(directory, 'a.md') } as never
    const call = { agent: { id: 'session-1', session, cancel } }
    await ctx.waterfall('fs/write-intent', target, call, () => undefined)
    await writeFile(join(directory, 'a.md'), 'agent text')
    ctx.emit('fs/observed', target, { kind: 'present', version: 'v' } as never, call)

    const read = () => domain.get('file', EntityId(id), human(owner))
    await vi.waitFor(() => { expect(read()?.rev).toBe(2) })
    expect(read()?.['writing']).toBe('full')
    expect((await domain.act('stopFileWriter', { id }, human(owner))).ok).toBe(true)
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' })

    ctx.emit('session/event', session as never, { type: 'turn/end' } as never)
    expect(read()?.['writing']).toBeUndefined()
    expect(read()?.['written']).toEqual({ by: 'full', before: 'one' })

    // A member's later save leaves nothing to undo back to.
    expect((await domain.act('writeFile', { id, body: 'member text' }, human(owner))).ok).toBe(true)
    expect(read()?.['written']).toBeUndefined()
  })

  it('keeps the mark of a tool write in the stored table and drops it with the write', async () => {
    const host = await writing()
    const { domain, human, owner, target, turn, intend, observe, file, id, directory, knowledge, session, ctx } = host
    host.provideFs()
    const call = turn()
    await intend(target('a.md'), call)
    await writeFile(join(directory, 'a.md'), 'agent text')
    observe(target('a.md'), call)
    await vi.waitFor(() => { expect([...knowledge().table('agent_write').entries()]).toHaveLength(1) })
    expect([...knowledge().table('agent_write').entries()][0]![1]).toMatchObject({ path: 'a.md', by: 'full', before: 'one', after: 'agent text' })
    ctx.emit('session/event', session as never, { type: 'turn/end' } as never)
    expect(file()?.['by']).toBe('full')
    expect((await domain.act('writeFile', { id, body: 'member text' }, human(owner))).ok).toBe(true)
    expect(file()?.['by']).toBeUndefined()
    await vi.waitFor(() => { expect([...knowledge().table('agent_write').entries()]).toHaveLength(0) })
  })

  it('marks a file again from the write an earlier Host stored', async () => {
    const host = await setup(async (ctx, { spaceId, directory }) => {
      await writeFile(join(directory, 'a.md'), 'agent text')
      const store = await ctx.storageDomain.open(workspaceKnowledgeSpec)
      await store.table('agent_write').put(`${spaceId}\0a.md`, { spaceId, path: 'a.md', by: 'full', before: 'one', after: 'agent text' })
      await store.close()
    })
    hosts.push(host)
    const { domain, owner, human } = host
    await domain.act('syncFiles', {}, human(owner))
    expect(domain.query('file', {}, human(owner)).items).toMatchObject([{ by: 'full', written: { by: 'full', before: 'one' } }])
  })

  it('logs a mark the store refuses', async () => {
    const host = await writing()
    const { target, turn, intend, observe, directory, knowledge, warn } = host
    host.provideFs()
    const table = knowledge().table('agent_write')
    vi.spyOn(table, 'put').mockRejectedValue(new Error('full disk'))
    const call = turn()
    await intend(target('a.md'), call)
    await writeFile(join(directory, 'a.md'), 'agent text')
    observe(target('a.md'), call)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('an agent write mark was not stored: %o', expect.any(Error)) })
  })

  it('reports a guest as a viewer whose writes are refused', async () => {
    const host = await setup()
    hosts.push(host)
    const { domain, owner, guest, human } = host
    expect(domain.query('file_access', {}, human(guest)).items).toMatchObject([{ role: 'viewer' }])
    expect(domain.query('file_access', {}, human(owner)).items).toMatchObject([{ role: 'owner' }])
    expect(await domain.act('createFile', { name: 'x.txt' }, human(guest))).toMatchObject({ ok: false, reason: { key: 'act.viewer' } })
  })
})

/** A host whose `full` agent writes through the filesystem intents, with `a.md` already listed. */
async function writing() {
  const host = await setup(async (_ctx, { directory }) => {
    await writeFile(join(directory, 'a.md'), 'one')
  })
  hosts.push(host)
  const { ctx, domain, owner, human, directory } = host
  // Wait for the plugin's initial startup syncSpace to settle so it cannot overlap the test's rev assertions.
  await vi.waitFor(() => { expect(domain.query('file', {}, human(owner)).items).toHaveLength(1) })
  const id = String(domain.query('file', {}, human(owner)).items[0]!.id)
  ctx.provide('residentBindings', { boundResidentId: () => 'full' } as never)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const session = { id: 'session-1', header: {}, snapshotEvents: () => [] }
  const turn = () => ({ agent: { id: 'session-1', session, cancel: vi.fn() } })
  const target = (...names: string[]) => ({ path: join(directory, ...names) }) as never
  const intend = async (path: never, actor: object | undefined, event: 'fs/write-intent' | 'fs/edit-intent' = 'fs/write-intent') => {
    await ctx.waterfall(event, path, actor, () => undefined)
  }
  const observe = (path: never, actor: object | undefined) => {
    ctx.emit('fs/observed', path, { kind: 'present', version: 'v' } as never, actor)
  }
  const file = () => domain.get('file', EntityId(id), human(owner))
  const provideFs = () => { ctx.provide('fs', { processPath: (value: { path: string }) => value.path } as never) }
  return { ...host, id, warn, session, turn, target, intend, observe, file, provideFs }
}

describe('which tool writes mark a file', () => {
  it('marks nothing for a write outside a Space, in its trash or `.git`, or without an agent or a filesystem path', async () => {
    const host = await writing()
    const { registry, bare, directory, intend, target, turn, file, warn } = host
    await registry.setDeleted(bare.id, true)
    await intend(target('a.md'), turn())
    host.provideFs()
    await intend(target('a.md'), undefined)
    await intend(target('a.md'), {})
    await intend(target('a.md'), { agent: undefined })
    await intend({ path: join(directory, '..', 'elsewhere.md') } as never, turn())
    await intend({ path: join(directory, '..') } as never, turn())
    await intend(target(), turn())
    await intend(target('.git', 'config'), turn())
    await intend(target('.orsus-trash', 'a.md'), turn())
    expect(file()).not.toHaveProperty('writing')
    expect(file()?.rev).toBe(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('marks a root file whose name starts with two dots', async () => {
    const host = await writing()
    const { domain, owner, human, directory, intend, target, turn } = host
    host.provideFs()
    await writeFile(join(directory, '..notes'), 'one')
    await domain.act('syncFiles', {}, human(owner))
    await intend(target('..notes'), turn())
    expect(domain.query('file', {}, human(owner)).items.find(item => item['name'] === '..notes')).toMatchObject({ writing: 'full' })
  })

  it('announces one change for an edit, none for a second write of the same turn, and ends it when the Session closes', async () => {
    const host = await writing()
    const { ctx, directory, intend, observe, target, turn, file, session } = host
    host.provideFs()
    const call = turn()
    await intend(target('a.md'), call, 'fs/edit-intent')
    await writeFile(join(directory, 'a.md'), 'two')
    observe(target('a.md'), call)
    await vi.waitFor(() => { expect(file()?.rev).toBe(2) })
    await intend(target('a.md'), turn())
    observe(target('a.md'), {})
    observe(target('a.md'), undefined)
    ctx.emit('session/event', session as never, { type: 'turn/start' } as never)
    expect(file()).toMatchObject({ rev: 2, writing: 'full' })
    ctx.emit('session/disposed', session as never)
    await vi.waitFor(() => { expect(file()?.rev).toBe(3) })
    expect(file()?.['written']).toEqual({ by: 'full', before: 'one' })
  })

  it('offers no earlier text for a file too large to read, and drops the mark when a member writes through a tool', async () => {
    const host = await writing()
    const { ctx, owner, space, directory, intend, target, turn, file } = host
    host.provideFs()
    await writeFile(join(directory, 'a.md'), 'x'.repeat(65))
    await intend(target('a.md'), turn())
    expect(file()).toMatchObject({ writing: 'full' })
    vi.spyOn(ctx.get('executionEnvelope')!, 'resolve')
      .mockReturnValue({ actor: { kind: 'human', id: owner, spaceId: space.id } } as never)
    await intend(target('a.md'), turn())
    expect(file()).not.toHaveProperty('writing')
  })

  it('lets the tool call go on when the written path cannot be read, and warns', async () => {
    const host = await writing()
    const { directory, intend, observe, target, turn, warn } = host
    host.provideFs()
    await intend(target('a.md', 'below'), turn())
    expect(warn).toHaveBeenLastCalledWith('an agent write was not recorded: %o', expect.objectContaining({ code: 'ENOTDIR' }))
    await mkdir(join(directory, 'sub'))
    const call = turn()
    await intend(target('sub', 'new.md'), call)
    await chmod(join(directory, 'sub'), 0o000)
    try {
      observe(target('sub', 'new.md'), call)
    } finally {
      await chmod(join(directory, 'sub'), 0o700)
    }
    expect(warn).toHaveBeenLastCalledWith('an agent write was not read back: %o', expect.objectContaining({ code: 'EACCES' }))
  })

  it('keeps the file list readable after the folder of a written file is replaced by a file', async () => {
    const host = await writing()
    const { ctx, domain, owner, human, directory, intend, observe, target, turn, session } = host
    host.provideFs()
    await mkdir(join(directory, 'sub'))
    await writeFile(join(directory, 'sub', 'n.md'), 'one')
    await domain.act('syncFiles', {}, human(owner))
    const call = turn()
    await intend(target('sub', 'n.md'), call)
    await writeFile(join(directory, 'sub', 'n.md'), 'two')
    observe(target('sub', 'n.md'), call)
    ctx.emit('session/event', session as never, { type: 'turn/end' } as never)
    await rm(join(directory, 'sub'), { recursive: true })
    await writeFile(join(directory, 'sub'), 'now a file')
    const listed = domain.query('file', {}, human(owner)).items.find(item => item['name'] === 'n.md')
    expect(listed).toBeDefined()
    expect(listed).not.toHaveProperty('written')
  })

  it('records a write reached through a symlinked folder under the real path', async () => {
    const host = await writing()
    const { directory, intend, target, turn, file } = host
    host.provideFs()
    await symlink(directory, join(directory, 'here'))
    await intend(target('here', 'a.md'), turn())
    expect(file()).toMatchObject({ writing: 'full' })
  })

  it('warns when the change of state cannot be saved', async () => {
    const host = await writing()
    const { intend, target, turn, warn, space, knowledge } = host
    host.provideFs()
    vi.spyOn(knowledge(), 'transaction').mockRejectedValueOnce(new Error('disk full'))
    await intend(target('a.md'), turn())
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('agent write state of Space %s was not announced: %o', space.id, expect.any(Error))
    })
  })

  it('announces nothing for a turn that ends while the plugin unloads', async () => {
    const host = await writing()
    const { ctx, intend, target, turn, file, session, changes, warn } = host
    host.provideFs()
    await intend(target('a.md'), turn())
    await vi.waitFor(() => { expect(file()?.rev).toBe(2) })
    changes.length = 0
    ctx.emit('session/disposed', session as never)
    await ctx.fiber.dispose()
    expect(changes).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('a finished write without earlier text', () => {
  it('names the writer and offers nothing to go back to', async () => {
    const host = await writing()
    const { ctx, directory, intend, observe, target, turn, file, session } = host
    host.provideFs()
    await writeFile(join(directory, 'a.md'), 'x'.repeat(65))
    const call = turn()
    await intend(target('a.md'), call)
    await writeFile(join(directory, 'a.md'), 'short')
    observe(target('a.md'), call)
    ctx.emit('session/event', session as never, { type: 'turn/end' } as never)
    expect(file()?.['written']).toEqual({ by: 'full' })
  })
})

describe('a trashed file', () => {
  it('shows no writer', async () => {
    const host = await writing()
    const { domain, id, owner, human, intend, target, turn, file } = host
    host.provideFs()
    await intend(target('a.md'), turn())
    ok(await domain.act('deleteFile', { id }, human(owner)))
    expect(file()).toMatchObject({ trashed: true })
    expect(file()).not.toHaveProperty('writing')
  })
})

describe('stopping a file writer', () => {
  it('is refused when no turn is writing the file, and to agents', async () => {
    const host = await writing()
    const { domain, id, owner, human, agent, intend, target, turn } = host
    host.provideFs()
    expect(await domain.act('stopFileWriter', { id }, human(owner))).toMatchObject({ ok: false, reason: { key: 'file.no-writer' } })
    const call = turn()
    await intend(target('a.md'), call)
    expect(await domain.act('stopFileWriter', { id }, agent('full')))
      .toMatchObject({ ok: false, reason: { key: 'file.stop-forbidden' } })
    expect(call.agent.cancel).not.toHaveBeenCalled()
    ok(await domain.act('stopFileWriter', { id }, human(owner)))
    expect(call.agent.cancel).toHaveBeenCalledOnce()
  })
})

describe('stopping the writer of a file by the rule of the Session', () => {
  async function writingIn(where: 'own' | 'other', header: { origin?: string; parentSession?: string } = {}) {
    const host = await writing()
    const { ctx, space, bare, intend, target } = host
    const spaceRoot = ctx.get('spaceRoot')!
    await spaceRoot.bindSession(where === 'own' ? space.id : bare.id, header.parentSession ?? 'session-1')
    if (header.parentSession !== undefined) await spaceRoot.bindSession(space.id, 'session-1')
    host.provideFs()
    const cancel = vi.fn()
    await intend(target('a.md'), { agent: { id: 'session-1', session: { id: 'session-1', header, snapshotEvents: () => [] }, cancel } })
    return { ...host, cancel }
  }
  const forbidden = { ok: false, reason: { key: 'file.stop-forbidden' } }

  it('refuses a member without a role in the Space of the writing Session, and marks nothing to stop', async () => {
    const host = await writingIn('other')
    const { domain, id, member, human, cancel } = host
    expect(domain.get('file', EntityId(id), human(member))).not.toHaveProperty('stoppable')
    expect(await domain.act('stopFileWriter', { id }, human(member))).toMatchObject(forbidden)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('lets a member of the Session Space stop it, and refuses a viewer without an approved request', async () => {
    const host = await writingIn('own')
    const { domain, id, member, guest, human, cancel } = host
    expect(domain.get('file', EntityId(id), human(member))).toMatchObject({ stoppable: true })
    expect(domain.get('file', EntityId(id), human(guest))).not.toHaveProperty('stoppable')
    expect(await domain.act('stopFileWriter', { id }, human(guest))).toMatchObject({ ok: false, reason: { key: 'act.viewer' } })
    ok(await domain.act('stopFileWriter', { id }, human(member)))
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('lets a viewer with an approved request for the Session stop it', async () => {
    const host = await writingIn('own')
    const { domain, id, guest, human, cancel, registry } = host
    vi.spyOn(registry, 'hasAccessGrant').mockImplementation((_space, kind, target) => kind === 'session' && target === 'session-1')
    expect(domain.get('file', EntityId(id), human(guest))).toMatchObject({ stoppable: true })
    ok(await domain.act('stopFileWriter', { id }, human(guest)))
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('asks for the parent of a subagent too', async () => {
    const host = await writingIn('other', { origin: 'subagent', parentSession: 'parent-1' })
    const { domain, id, member, human, cancel } = host
    expect(await domain.act('stopFileWriter', { id }, human(member))).toMatchObject(forbidden)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('refuses when the owner of the Session does not let it be opened', async () => {
    const host = await writingIn('own')
    const { ctx, domain, id, owner, human, cancel } = host
    ctx.provide('sessions', { checkUse: () => new Error('Resident admissions are frozen.') } as never)
    expect(await domain.act('stopFileWriter', { id }, human(owner))).toMatchObject(forbidden)
    expect(cancel).not.toHaveBeenCalled()
  })
})

describe('the file access entry', () => {
  it('answers each member for itself only, and nothing for someone who is not one', async () => {
    const host = await setup()
    hosts.push(host)
    const { domain, owner, member, human } = host
    expect(domain.summarizeEntity('file_access', EntityId(member), human(member)))
      .toEqual({ title: 'File access', icon: 'file', href: `orsus://file_access/${member}` })
    expect(domain.get('file_access', EntityId(owner), human(member))).toBeUndefined()
    expect(domain.query('file_access', {}, human('stranger')).items).toEqual([])
    expect(domain.get('file_access', EntityId('stranger'), human('stranger'))).toBeUndefined()
  })
})
