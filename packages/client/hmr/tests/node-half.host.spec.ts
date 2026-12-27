/**
 * Host half: events and the graph route follow the module host, bundle checks
 * happen on graph and plugin-management changes, and bundle files are watched
 * only when configured.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientArtifactBaseline, ClientModuleRegistry, WebBootGraph } from '@moonweaveai/orsus-client-modules'
import type { ConnectionFetchRoute, HostConnectionHandle } from '@moonweaveai/orsus-client-connection'
import { apply, Config, GRAPH_ENDPOINT, inject } from '../src/index.ts'
import type {} from '../src/types.ts'

const calls = vi.hoisted(() => ({ stat: 0, watch: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    statSync: ((...args: Parameters<typeof fs.statSync>) => {
      calls.stat++
      return fs.statSync(...args)
    }) as typeof fs.statSync,
    watch: ((...args: Parameters<typeof fs.watch>) => {
      calls.watch++
      return fs.watch(...args)
    }) as typeof fs.watch,
  }
})

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orsus-hmr-'))
  calls.stat = 0
  calls.watch = 0
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function artifactBaseline(path: string): ClientArtifactBaseline {
  const bundle = statSync(path)
  return { path, mtimeMs: bundle.mtimeMs, ctimeMs: bundle.ctimeMs, size: bundle.size }
}

/** Module host fake over a mutable id to bundle-path table; the plugin touches only this surface. */
function fakeClientModuleHost(rows: Map<string, string>, rebuilt: (id: string) => void = () => {}) {
  const graphListeners = new Set<() => void>()
  const rebuiltListeners = new Set<(id: string, rev: string) => void>()
  const rebuiltCalls: string[] = []
  const baselines = new Map([...rows].map(([id, path]) => [id, artifactBaseline(path)]))
  const fake = {
    rebuiltCalls,
    fireGraphChanged: () => { for (const listener of graphListeners) listener() },
    fireRebuilt: (id: string, rev: string) => { for (const listener of rebuiltListeners) listener(id, rev) },
    graph: (): WebBootGraph => ({
      rev: 'r',
      entries: [...rows.keys()].map(id => ({ id, url: `plugins/??${id}/client.js&rev=r`, rev: 'r' })),
      batches: [],
    }),
    artifactBaseline: (id: string) => {
      const path = rows.get(id)
      if (path === undefined) return undefined
      let baseline = baselines.get(id)
      if (baseline?.path !== path) {
        baseline = artifactBaseline(path)
        baselines.set(id, baseline)
      }
      return { ...baseline }
    },
    rebuilt: (id: string) => {
      rebuiltCalls.push(id)
      rebuilt(id)
      return 'r2'
    },
    onRebuilt: (listener: (id: string, rev: string) => void) => {
      rebuiltListeners.add(listener)
      return () => { rebuiltListeners.delete(listener) }
    },
    onGraphChanged: (listener: () => void) => {
      graphListeners.add(listener)
      return () => { graphListeners.delete(listener) }
    },
  }
  return fake
}

async function mount(host: ReturnType<typeof fakeClientModuleHost>, config: Config = {}) {
  const ctx = new Context()
  const routes: ConnectionFetchRoute[] = []
  const connection = {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.push(route)
        return async () => {}
      },
    },
  } as unknown as HostConnectionHandle
  ctx.provide('clientModules', host as unknown as ClientModuleRegistry)
  ctx.provide('connection', connection)
  const events: unknown[][] = []
  ctx.on('client-hmr/graph-changed', () => { events.push(['graph-changed']) })
  ctx.on('client-hmr/rebuilt', (id, rev) => { events.push(['rebuilt', id, rev]) })
  const fiber = ctx.plugin({ inject: [...inject], Config, apply }, config)
  await fiber.await()
  return { ctx, fiber, routes, events }
}

describe('without watch (the product)', () => {
  it('announces changes as events and answers the current graph on one short request', async () => {
    const rows = new Map<string, string>()
    const host = fakeClientModuleHost(rows)
    const { fiber, routes, events } = await mount(host)
    host.fireGraphChanged()
    host.fireRebuilt('pkg-a', 'r2')
    expect(events).toEqual([['graph-changed'], ['rebuilt', 'pkg-a', 'r2']])
    expect(routes.map(route => [route.path, route.methods])).toEqual([[GRAPH_ENDPOINT, ['GET']]])
    const response = await routes[0]!.fetch(new Request(`http://host${GRAPH_ENDPOINT}`))
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual(host.graph())
    await fiber.dispose()
    host.fireGraphChanged()
    expect(events).toHaveLength(2)
  })

  it('reads no file while idle, and checks bundles when plugin management reports a change', async () => {
    const bundle = join(dir, 'a.js')
    writeFileSync(bundle, 'v1')
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]))
    const interval = vi.spyOn(globalThis, 'setInterval')
    const { ctx, fiber } = await mount(host)
    expect(interval).not.toHaveBeenCalled()
    interval.mockRestore()

    writeFileSync(bundle, 'v2-longer')
    calls.stat = 0
    await sleep(700)
    expect(calls).toEqual({ stat: 0, watch: 0 })
    expect(host.rebuiltCalls).toEqual([])

    ctx.emit('plugin-manager/changed', { reason: 'install' })
    expect(host.rebuiltCalls).toEqual(['pkg-a'])
    ctx.emit('plugin-manager/changed', { reason: 'install' })
    expect(host.rebuiltCalls).toEqual(['pkg-a'])
    await fiber.dispose()
  })

  it('checks a row once when the graph gains it', async () => {
    const early = join(dir, 'early.js')
    const late = join(dir, 'late.js')
    writeFileSync(early, 'v1')
    writeFileSync(late, 'v1')
    const rows = new Map([['pkg-early', early]])
    const host = fakeClientModuleHost(rows)
    const { fiber } = await mount(host)
    rows.set('pkg-late', late)
    host.fireGraphChanged()
    calls.stat = 0
    host.fireGraphChanged()
    expect(calls.stat).toBe(0)
    expect(host.rebuiltCalls).toEqual([])
    await fiber.dispose()
  })
})

describe('with watch (development)', () => {
  it('reports rewritten bundles, ignores sibling files and stops on dispose', async () => {
    const bundle = join(dir, 'a.js')
    writeFileSync(bundle, 'v1')
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]))
    const { fiber } = await mount(host, { watch: true })
    await sleep(200)
    writeFileSync(`${bundle}.map`, '{"version":3}')
    await sleep(200)
    expect(host.rebuiltCalls).toEqual([])
    calls.stat = 0
    await sleep(300)
    expect(calls.stat).toBe(0)

    writeFileSync(bundle, 'v2-longer')
    await vi.waitFor(() => { expect(host.rebuiltCalls).toEqual(['pkg-a']) }, { timeout: 5_000 })

    await fiber.dispose()
    writeFileSync(bundle, 'v3-after-dispose')
    await sleep(200)
    expect(host.rebuiltCalls).toEqual(['pkg-a'])
  })

  it('follows a bundle that a clean build removes and creates again', async () => {
    const lib = join(dir, 'lib')
    mkdirSync(lib)
    const bundle = join(lib, 'client.js')
    writeFileSync(bundle, 'v1')
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]))
    const { fiber } = await mount(host, { watch: true })
    await sleep(200)
    rmSync(lib, { recursive: true })
    await sleep(300)
    mkdirSync(lib)
    writeFileSync(bundle, 'v2-longer')
    await vi.waitFor(() => { expect(host.rebuiltCalls).toContain('pkg-a') }, { timeout: 5_000 })
    host.rebuiltCalls.length = 0
    await sleep(200)
    writeFileSync(bundle, 'v3-even-longer')
    await vi.waitFor(() => { expect(host.rebuiltCalls).toContain('pkg-a') }, { timeout: 5_000 })
    await fiber.dispose()
  })

  it('publishes a ctime change when a rewrite preserves mtime and size', async () => {
    const bundle = join(dir, 'preserved-mtime.js')
    writeFileSync(bundle, 'seed')
    const fixedTime = new Date(1_600_000_000_000)
    utimesSync(bundle, fixedTime, fixedTime)
    const baseline = statSync(bundle)
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]))
    const { fiber } = await mount(host, { watch: true })
    await sleep(200)
    // Filesystem ctime can advance more coarsely than Date.now(); the fixture needs a distinct value.
    await expect.poll(() => {
      writeFileSync(bundle, 'next')
      utimesSync(bundle, fixedTime, fixedTime)
      return statSync(bundle).ctimeMs
    }).not.toBe(baseline.ctimeMs)
    await vi.waitFor(() => { expect(host.rebuiltCalls).toContain('pkg-a') }, { timeout: 5_000 })
    await fiber.dispose()
  })

  it('retries a publication that raced a rename', async () => {
    const bundle = join(dir, 'rename.js')
    writeFileSync(bundle, 'v1')
    let first = true
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]), () => {
      if (!first) return
      first = false
      throw Object.assign(new Error('bundle renamed'), { code: 'ENOENT' })
    })
    writeFileSync(bundle, 'v2-written-before-mount')
    const { fiber } = await mount(host, { watch: true })
    await vi.waitFor(() => { expect(host.rebuiltCalls).toEqual(['pkg-a', 'pkg-a']) }, { timeout: 5_000 })
    await fiber.dispose()
  })

  it('also checks on an interval when one is configured', async () => {
    const bundle = join(dir, 'polled.js')
    writeFileSync(bundle, 'v1')
    const host = fakeClientModuleHost(new Map([['pkg-a', bundle]]))
    const { fiber } = await mount(host, { watch: true, pollIntervalMs: 20 })
    calls.stat = 0
    await vi.waitFor(() => { expect(calls.stat).toBeGreaterThan(4) }, { timeout: 5_000 })
    await fiber.dispose()
  })
})
