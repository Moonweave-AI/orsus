/** Unit tests for SpaceRootService (`ctx.spaceRoot`) and bi-directional `space-fs/touched` sync. */

import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry, { type SpaceFsTouchedEvent } from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

describe('SpaceRootService', () => {
  it('auto-provisions and mounts one canonical directory under DSH_HOME/workspaces and deduplicates concurrent ensure()', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'dsh-space-root-home-'))
    const prevDshHome = process.env['DSH_HOME']
    process.env['DSH_HOME'] = tempHome
    const ctx = new Context()
    disposers.push(async () => {
      await ctx.fiber.dispose()
      if (prevDshHome === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = prevDshHome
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
})
