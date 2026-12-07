/** Unit tests for SpaceRootService (`ctx.spaceRoot`) and bi-directional `space-fs/touched` sync. */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry, { SpaceRootService, type SpaceFsTouchedEvent } from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

describe('SpaceRootService', () => {
  it('auto-provisions and mounts one canonical directory under ORSUS_HOME/workspaces and deduplicates concurrent ensure()', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'dsh-space-root-home-'))
    const prevDshHome = process.env['ORSUS_HOME']
    process.env['ORSUS_HOME'] = tempHome
    const ctx = new Context()
    disposers.push(async () => {
      await ctx.fiber.dispose()
      if (prevDshHome === undefined) delete process.env['ORSUS_HOME']
      else process.env['ORSUS_HOME'] = prevDshHome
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
    expect(ctx.spaceRoot.peek(space.id)?.rootDir).toBe(first.rootDir)
    expect(ctx.spaceRoot.resolveDirSync(space.id)).toBe(first.rootDir)
  })

  it('locates absolute paths and emits debounced space-fs/touched on fs/observed and bash tools/result', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'dsh-space-root-dir-'))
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
    await new Promise(resolve => setTimeout(resolve, 180))
    expect(touched.some(ev => ev.spaceId === space.id && ev.source === 'fs-tool' && ev.paths.includes('notes/hello.md'))).toBe(true)

    const beforeBash = touched.length
    ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit(
      'tools/result',
      { toolName: 'bash', agent: { session: { header: { cwd: rootDir! } } } },
      { isError: false },
    )
    await new Promise(resolve => setTimeout(resolve, 180))
    expect(touched.slice(beforeBash).some(ev => ev.spaceId === space.id && ev.source === 'bash' && ev.paths.length === 0)).toBe(true)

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
    const dirA = await mkdtemp(join(tmpdir(), 'dsh-space-root-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'dsh-space-root-b-'))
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
