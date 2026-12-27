/** Unit tests for SpaceRootService (`ctx.spaceRoot`) and bi-directional `space-fs/touched` sync. */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry, { mayActInSession, mayRestoreSession, mayStopSession, SpaceRootService, type SpaceFsTouchedEvent } from '../src/index.ts'
import { isManagedSpaceDirectory, sameHostPath } from '../src/space-root.ts'
import type { MemberRole } from '../src/public-types.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

async function startRegistry(media: MemoryStorageMedia): Promise<Context> {
  const ctx = new Context()
  disposers.push(() => ctx.fiber.dispose())
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(SpaceRegistry)
  return ctx
}

describe('SpaceRootService', () => {
  it('auto-provisions and mounts one canonical directory under ORSUS_HOME/workspaces and deduplicates concurrent ensure()', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'orsus-space-root-home-'))
    const prevOrsusHome = process.env['ORSUS_HOME']
    process.env['ORSUS_HOME'] = tempHome
    const ctx = new Context()
    disposers.push(async () => {
      await ctx.fiber.dispose()
      if (prevOrsusHome === undefined) delete process.env['ORSUS_HOME']
      else process.env['ORSUS_HOME'] = prevOrsusHome
      await rm(tempHome, { recursive: true, force: true })
    })

    await mountMemoryStorageDomain(ctx)
    const createdWorkspaces = new Map<string, { id: string; path: string; title?: string }>()
    let counter = 0
    ctx.provide('workspaceRegistry' as never, {
      get: (id: string) => createdWorkspaces.get(id),
      list: () => [...createdWorkspaces.values()],
      create: async (path: string, title?: string) => {
        for (const existing of createdWorkspaces.values()) {
          if (existing.path === path) return existing
        }
        counter += 1
        const record = { id: `ws-auto-${counter}`, path, ...(title === undefined ? {} : { title }) }
        createdWorkspaces.set(record.id, record)
        return record
      },
    } as never)

    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Test Space')
    expect(ctx.spaceRoot.peek(space.id)).toBeUndefined()

    const [first, second] = await Promise.all([
      ctx.spaceRoot.ensure(space.id),
      ctx.spaceRoot.ensure(space.id),
    ])
    expect(first.rootDir).toBe(second.rootDir)
    expect(first.workspaceId).toBe('ws-auto-1')
    expect(counter).toBe(1)
    expect((await stat(first.rootDir)).isDirectory()).toBe(true)
    expect(ctx.spaceRegistry.getSpace(space.id)?.mountWorkspaceId).toBe('ws-auto-1')
    const mount = ctx.spaceRegistry.authorizeProject(space.id, null, 'owner')
    expect(mount.writerHost).toBe(hostname())
    expect(() => { ctx.spaceRegistry.assertMountWriter(mount.id, hostname()) }).not.toThrow()
    expect(() => { ctx.spaceRegistry.assertMountWriter(mount.id, 'other-host') }).toThrow()
    expect(ctx.spaceRoot.peek(space.id)?.rootDir).toBe(first.rootDir)
    expect(ctx.spaceRoot.resolveDirSync(space.id)).toBe(first.rootDir)
  })

  it('restores the local writer only for an active unclaimed primary directory owned by this installation', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orsus-root-update-'))
    vi.stubEnv('ORSUS_HOME', home)
    disposers.push(async () => {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    })
    const media = new MemoryStorageMedia()
    const paths = new Map<string, string>()
    const first = await startRegistry(media)
    const create = async (name: string) => {
      const space = await first.spaceRegistry.createSpace(name, name)
      const root = join(home, 'workspaces', space.id)
      paths.set(name, root)
      return { root, space: space.id }
    }
    const local = await create('local')
    const foreign = await create('foreign')
    const detached = await create('detached')
    const outside = await create('outside')
    const redirected = await create('redirected')
    const external = join(home, 'external')
    paths.set('outside', external)
    for (const root of [external, local.root, foreign.root, detached.root]) await mkdir(root, { recursive: true })
    await symlink(external, redirected.root, 'junction')
    await first.spaceRegistry.attachMount(foreign.space, 'foreign', null, null, 'other-host')
    await first.spaceRegistry.setMount(detached.space, null)
    await first.fiber.dispose()

    const second = await startRegistry(media)
    const ledger = second.spaceRegistry
    const writer = (id: string) => ledger.authorizeProject(id, null, 'owner').writerHost
    expect(writer(local.space)).toBe('')
    second.provide('workspaceRegistry' as never, {
      get: (id: string) => ({ id, path: paths.get(id) }),
    } as never)
    await vi.waitFor(() => { expect(writer(local.space)).toBe(hostname()) })
    expect(writer(foreign.space)).toBe('other-host')
    expect(writer(outside.space)).toBe('')
    expect(writer(redirected.space)).toBe('')
    expect(ledger.listMounts(detached.space)[0]).toMatchObject({ status: 'detached', writerHost: '' })
    expect(() => ledger.authorizeProject(local.space, null, 'outsider')).toThrow()
  })

  it('locates absolute paths and emits debounced space-fs/touched on fs/observed and bash tools/result', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'orsus-space-root-dir-'))
    const ctx = new Context()
    disposers.push(async () => {
      await ctx.fiber.dispose()
      await rm(tempDir, { recursive: true, force: true })
    })

    await mountMemoryStorageDomain(ctx)
    ctx.provide('workspaceRegistry' as never, {
      get: (id: string) => id === 'ws-mounted' ? { id: 'ws-mounted', path: tempDir } : undefined,
      list: () => [{ id: 'ws-mounted', path: tempDir }],
    } as never)

    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Mounted Space', 'ws-mounted')
    const rootDir = ctx.spaceRoot.resolveDirSync(space.id)
    expect(rootDir).toBeDefined()

    const nested = join(rootDir!, 'notes', 'hello.md')
    const matched = ctx.spaceRoot.locatePath(nested)
    expect(matched).toEqual({
      spaceId: space.id,
      rootDir: rootDir!,
      relativePath: 'notes/hello.md',
    })

    const touched: SpaceFsTouchedEvent[] = []
    ctx.on('space-fs/touched', (payload) => { touched.push(payload) })

    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit('fs/observed', { path: nested })
    await vi.waitFor(() => { expect(touched.some(ev => ev.spaceId === space.id && ev.source === 'fs-tool' && ev.paths.includes('notes/hello.md'))).toBe(true) }, { timeout: 5000 })

    const beforeBash = touched.length
    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit(
      'tools/result',
      { toolName: 'bash', agent: { session: { header: { cwd: rootDir! } } } },
      { isError: false },
    )
    await vi.waitFor(() => { expect(touched.slice(beforeBash).some(ev => ev.spaceId === space.id && ev.source === 'bash' && ev.paths.length === 0)).toBe(true) }, { timeout: 5000 })

    await writeFile(join(rootDir!, 'manual.txt'), 'hi', 'utf8')
    ctx.spaceRoot.notifyTouched(space.id, ['manual.txt'], 'manual')
    expect(touched.at(-1)).toEqual({
      spaceId: space.id,
      rootDir: rootDir!,
      paths: ['manual.txt'],
      source: 'manual',
    })
  })

  it('persists session-to-Space bindings, auto-binds on session/created and agent/created, and inherits parent Space', async () => {
    const dirA = await mkdtemp(join(tmpdir(), 'orsus-space-root-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'orsus-space-root-b-'))
    const ctx = new Context()
    disposers.push(async () => {
      await ctx.fiber.dispose()
      await rm(dirA, { recursive: true, force: true })
      await rm(dirB, { recursive: true, force: true })
    })

    await mountMemoryStorageDomain(ctx)
    ctx.provide('workspaceRegistry' as never, {
      get: (id: string) => id === 'ws-a' ? { id: 'ws-a', path: dirA } : id === 'ws-b' ? { id: 'ws-b', path: dirB } : undefined,
      list: () => [{ id: 'ws-a', path: dirA }, { id: 'ws-b', path: dirB }],
    } as never)

    await ctx.plugin(SpaceRegistry)
    const spaceA = await ctx.spaceRegistry.createSpace('Test', 'ws-a')
    const spaceB = await ctx.spaceRegistry.createSpace('Personal', 'ws-b')
    const rootA = ctx.spaceRoot.resolveDirSync(spaceA.id)!
    const rootB = ctx.spaceRoot.resolveDirSync(spaceB.id)!

    // Explicit bindSession is idempotent and queryable synchronously.
    await ctx.spaceRoot.bindSession(spaceA.id, 'sess-explicit')
    await ctx.spaceRoot.bindSession(spaceA.id, 'sess-explicit')
    expect(ctx.spaceRoot.spaceOfSession('sess-explicit')).toBe(spaceA.id)

    // session/created under Space A cwd auto-binds to Space A.
    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit('session/created', {
      id: 'sess-root-a',
      header: { cwd: join(rootA, 'sub') },
    })
    expect(ctx.spaceRoot.spaceOfSession('sess-root-a')).toBe(spaceA.id)

    // Child created via agent/created with parentSession inherits parent's Space even without matching cwd.
    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit('agent/created', {
      agent: {
        id: 'sess-child-a',
        session: {
          id: 'sess-child-a',
          header: { parentSession: 'sess-root-a', cwd: '/unrelated/tmp' },
        },
      },
    })
    expect(ctx.spaceRoot.spaceOfSession('sess-child-a')).toBe(spaceA.id)

    // Session under Space B binds exclusively to Space B.
    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit('session/created', {
      id: 'sess-root-b',
      header: { cwd: rootB },
    })
    expect(ctx.spaceRoot.spaceOfSession('sess-root-b')).toBe(spaceB.id)
    expect(ctx.spaceRoot.sessionsOfSpace(spaceA.id)).toEqual(expect.arrayContaining(['sess-explicit', 'sess-root-a', 'sess-child-a']))
    expect(ctx.spaceRoot.sessionsOfSpace(spaceA.id)).not.toContain('sess-root-b')
    expect(ctx.spaceRoot.sessionsOfSpace(spaceB.id)).toEqual(['sess-root-b'])
    const allSpaces = ctx.spaceRoot.allSessionSpaces()
    expect(allSpaces[spaceA.id]).toEqual(expect.arrayContaining(['sess-explicit', 'sess-root-a', 'sess-child-a']))
    expect(allSpaces[spaceB.id]).toEqual(['sess-root-b'])
  })

  it('falls back cleanly to in-memory session-to-Space ledger when storageDomain is absent', async () => {
    const ctx = new Context()
    disposers.push(async () => { await ctx.fiber.dispose() })
    const service = new SpaceRootService(ctx, {
      getSpace: () => undefined,
      listSpaces: () => [],
      setMount: async () => undefined,
    })
    const stop = service.start()
    disposers.push(async () => { await stop() })

    await service.bindSession('space-test', 'sess-1')
    expect(service.spaceOfSession('sess-1')).toBe('space-test')
    expect(service.sessionsOfSpace('space-test')).toEqual(['sess-1'])
    expect(service.allSessionSpaces()).toEqual({ 'space-test': ['sess-1'] })
  })
})

describe('Session rights', () => {
  it('lets members act, keeps guests and strangers out, and limits restore to managers or the owner of the Session', () => {
    expect(['owner', 'admin', 'member'].every(role => mayActInSession(role as MemberRole))).toBe(true)
    expect(mayActInSession('guest')).toBe(false)
    expect(mayActInSession(undefined)).toBe(false)
    expect(mayRestoreSession('admin', 'a', 'b')).toBe(true)
    expect(mayRestoreSession('member', 'a', 'a')).toBe(true)
    expect(mayRestoreSession('member', 'a', 'b')).toBe(false)
    expect(mayRestoreSession('member', 'a', undefined)).toBe(false)
    expect(mayRestoreSession('guest', 'a', 'a')).toBe(false)
  })

  it('lets anyone stop a Session outside every Space while no Space is active, and nobody unknown inside one', () => {
    const none = { listSpaces: () => [], listMembers: () => [], hasAccessGrant: () => false }
    expect(mayStopSession(none, undefined, 'sess', 'a')).toBe(true)
    expect(mayStopSession(none, 'space', 'sess', 'a')).toBe(false)
  })
})

describe('the person at this computer while signed in', () => {
  it('holds the rights of the signed-in account, not those of the Space owner', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('Shared')
    await ctx.spaceRegistry.setMember(space.id, 'account-viewer', 'guest')
    expect(() => { ctx.spaceRegistry.requireEditor(space.id, 'owner') }).not.toThrow()

    ctx.spaceRegistry.setAccountScope({ mode: 'account', principalId: 'account-viewer' })
    expect(() => { ctx.spaceRegistry.requireEditor(space.id, 'owner') }).toThrow('a guest cannot change this space')
    expect(() => { ctx.spaceRegistry.requireEditor(space.id, null) }).toThrow('a guest cannot change this space')
    ctx.spaceRegistry.setAccountScope({ mode: 'account', principalId: 'account-stranger' })
    expect(() => { ctx.spaceRegistry.requireEditor(space.id, 'owner') }).toThrow('is not a member')
    ctx.spaceRegistry.setAccountScope({ mode: 'unrestricted' })
  })
})

describe('who started a Session', () => {
  it('keeps the first record, hands it to child Sessions, and reads it back after a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await startRegistry(media)
    const space = await first.spaceRegistry.createSpace('Starters')
    await first.spaceRoot.noteSessionStarter(space.id, 'ses-a', 'ada')
    await first.spaceRoot.noteSessionStarter(space.id, 'ses-a', 'bo')
    expect(first.spaceRoot.starterOfSession('ses-a')).toBe('ada')
    await first.spaceRoot.bindSession(space.id, 'ses-unclaimed')
    await first.spaceRoot.bindSession(space.id, 'ses-b')
    await first.spaceRoot.noteSessionStarter(space.id, 'ses-b', 'bo')
    ;(first as { emit(event: string, ...args: unknown[]): void }).emit('session/created', { id: 'ses-child', header: { parentSession: 'ses-a' } })
    expect(first.spaceRoot.starterOfSession('ses-child')).toBe('ada')
    ;(first as { emit(event: string, ...args: unknown[]): void }).emit('session/created', { id: 'ses-forked', header: { parentSession: 'ses-a' } })
    await first.spaceRoot.noteSessionStarter(space.id, 'ses-forked', 'bo')
    await first.spaceRoot.noteSessionStarter(space.id, 'ses-forked', 'cara')
    expect(first.spaceRoot.starterOfSession('ses-forked')).toBe('bo')
    await first.fiber.dispose()

    const second = await startRegistry(media)
    await vi.waitFor(() => { expect(second.spaceRoot.starterOfSession('ses-a')).toBe('ada') })
    expect(second.spaceRoot.starterOfSession('ses-b')).toBe('bo')
    expect(second.spaceRoot.starterOfSession('ses-forked')).toBe('bo')
    expect(second.spaceRoot.starterOfSession('ses-unclaimed')).toBeUndefined()
    expect(second.spaceRoot.spaceOfSession('ses-unclaimed')).toBe(space.id)
  })
})

describe('SpaceRootService.locatePath', () => {
  it('finds the Space of a folder that was added beside its primary one and preserves ..-prefixed entry names', () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    const folders = new Map([['main', join(tmpdir(), 'orsus-main')], ['extra', join(tmpdir(), 'orsus-extra')]])
    ctx.provide('workspaceRegistry' as never, { get: (id: string) => ({ id, path: folders.get(id) }) } as never)
    const space = { id: 'space-1', title: 'One', mountWorkspaceId: 'main' }
    const roots = new SpaceRootService(ctx, {
      getSpace: () => space,
      listSpaces: () => [space],
      setMount: () => Promise.resolve(),
      listMounts: () => [{ directoryWorkspaceId: 'extra', status: 'active' }, { directoryWorkspaceId: 'main', status: 'detached' }],
    })
    expect(roots.locatePath(join(folders.get('extra')!, 'src'))).toMatchObject({ spaceId: 'space-1', relativePath: 'src' })
    expect(roots.locatePath(join(folders.get('extra')!, '..env'))).toMatchObject({ spaceId: 'space-1', relativePath: '..env' })
    expect(roots.locatePath(`${folders.get('extra')!}-sibling`)).toBeUndefined()
  })

  it('matches managed Windows Space directories across drive-letter case and trailing separators', async () => {
    const home = await mkdtemp(join(tmpdir(), 'Orsus-WinHome-'))
    vi.stubEnv('ORSUS_HOME', home)
    disposers.push(async () => {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    })
    const managed = join(home, 'workspaces', 'space-win')
    await mkdir(managed, { recursive: true })
    const otherCase = join(home, 'Workspaces')
    // A case-sensitive disk needs the second spelling as a link; Windows and macOS already open it.
    if (!existsSync(otherCase)) await symlink(join(home, 'workspaces'), otherCase)
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    ctx.provide('workspaceRegistry' as never, {
      get: (id: string) => id === 'ws-win' ? { id, path: `${join(otherCase, 'space-win')}/` } : undefined,
    } as never)
    expect(await isManagedSpaceDirectory(ctx, 'space-win', 'ws-win', 'win32')).toBe(true)
  })

  it('locates Windows Space paths across drive-letter case, UNC shares, \\\\?\\ extended prefixes, and >260-character paths', () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    const longDir = `C:\\Users\\Alice\\${'deep-segment-'.repeat(22)}Workspace`
    const uncDir = '\\\\fileserver\\TeamShare\\SpaceRoot'
    const folders = new Map([
      ['ws-long', longDir],
      ['ws-unc', uncDir],
    ])
    ctx.provide('workspaceRegistry' as never, { get: (id: string) => ({ id, path: folders.get(id) }) } as never)
    const spaces = [
      { id: 'space-long', title: 'Long', mountWorkspaceId: 'ws-long' },
      { id: 'space-unc', title: 'UNC', mountWorkspaceId: 'ws-unc' },
    ]
    const roots = new SpaceRootService(ctx, {
      getSpace: id => spaces.find(s => s.id === id),
      listSpaces: () => spaces,
      setMount: () => Promise.resolve(),
      listMounts: id => id === 'space-long'
        ? [{ directoryWorkspaceId: 'ws-long', status: 'active' }]
        : [{ directoryWorkspaceId: 'ws-unc', status: 'active' }],
    })

    expect(longDir.length).toBeGreaterThan(260)
    expect(roots.locatePath(`\\\\?\\${longDir.toLowerCase()}\\src\\main.ts`, 'win32'))
      .toMatchObject({ spaceId: 'space-long', relativePath: 'src/main.ts' })
    expect(roots.locatePath('\\\\?\\UNC\\FILESERVER\\teamshare\\spaceroot\\notes\\plan.md', 'win32'))
      .toMatchObject({ spaceId: 'space-unc', relativePath: 'notes/plan.md' })
    expect(sameHostPath(`\\\\?\\${longDir}`, `${longDir.toLowerCase()}\\`, 'win32')).toBe(true)
    expect(sameHostPath('\\\\?\\UNC\\fileserver\\TeamShare\\SpaceRoot', `${uncDir}\\`, 'win32')).toBe(true)
  })
})
