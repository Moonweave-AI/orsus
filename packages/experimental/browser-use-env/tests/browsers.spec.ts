/** Shared environment browsers: start once, stop with the last reference, recover from failures. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { brandString } from '@moonweaveai/cantilune-brand'
import { BrowserPool } from '../src/browsers.ts'
import { fakeWorld, type FakeWorld } from './support/fake-world.ts'
import { createRig, type Rig } from './support/harness.ts'

const env = (name: string): EnvironmentId => brandString<EnvironmentId>(name)

describe('BrowserPool', () => {
  let rig: Rig
  let worlds: FakeWorld[]
  let warn: ReturnType<typeof vi.fn<(message: string, error: unknown) => void>>
  let pool: BrowserPool
  let openWorld: () => FakeWorld

  beforeEach(async () => {
    rig = await createRig()
    worlds = []
    warn = vi.fn<(message: string, error: unknown) => void>()
    openWorld = () => { const world = fakeWorld(rig.dir, 'fake-chromium'); worlds.push(world); return world }
    pool = new BrowserPool(() => Promise.resolve(openWorld().world), rig.config, systemClock, warn)
  })
  afterEach(async () => {
    await pool.dispose()
    await rig.dispose()
  })

  it('shares one browser per environment and stops it with the last reference', async () => {
    const signal = new AbortController().signal
    const [first, second] = await Promise.all([pool.acquire(env('a'), rig.dir, signal), pool.acquire(env('a'), rig.dir, signal)])
    expect(first.browser).toBe(second.browser)
    expect(worlds).toHaveLength(1)
    first.release()
    first.release()
    expect(worlds[0]?.launches[0]?.terminated).toBe(false)
    second.release()
    await expect.poll(() => worlds[0]?.closed).toBe(1)
    expect(worlds[0]?.launches[0]?.terminated).toBe(true)
    const again = await pool.acquire(env('a'), rig.dir, signal)
    expect(worlds).toHaveLength(2)
    again.release()
  })

  it('starts separate browsers for separate environments', async () => {
    const signal = new AbortController().signal
    const a = await pool.acquire(env('a'), rig.dir, signal)
    const b = await pool.acquire(env('b'), rig.dir, signal)
    expect(a.browser).not.toBe(b.browser)
    a.release()
    b.release()
  })

  it('lets the next caller retry after a failed start', async () => {
    rig.browser.refuse = 1000
    const pending = pool.acquire(env('a'), rig.dir, new AbortController().signal)
    await expect.poll(() => worlds[0]?.launches.length).toBe(1)
    worlds[0]?.launches[0]?.exit(1)
    await expect(pending).rejects.toMatchObject({ code: 'BROWSER_ENV_START' })
    rig.browser.refuse = 0
    const retry = await pool.acquire(env('a'), rig.dir, new AbortController().signal)
    expect(worlds).toHaveLength(2)
    retry.release()
  })

  it('forgets a failed world opening', async () => {
    const failing = new BrowserPool(() => Promise.reject(new Error('lease refused')), rig.config, systemClock, warn)
    await expect(failing.acquire(env('a'), rig.dir, new AbortController().signal)).rejects.toThrow('lease refused')
    await expect(failing.acquire(env('a'), rig.dir, new AbortController().signal)).rejects.toThrow('lease refused')
    await failing.dispose()
  })

  it('starts a new browser after the running one crashes', async () => {
    const signal = new AbortController().signal
    const first = await pool.acquire(env('a'), rig.dir, signal)
    worlds[0]?.launches[0]?.exit(139)
    await expect.poll(() => worlds[0]?.closed).toBe(1)
    const second = await pool.acquire(env('a'), rig.dir, signal)
    expect(second.browser).not.toBe(first.browser)
    expect(worlds).toHaveLength(2)
    first.release()
    second.release()
  })

  it('stops a start nobody waits for any more', async () => {
    rig.browser.refuse = 1000
    const controller = new AbortController()
    const pending = pool.acquire(env('a'), rig.dir, controller.signal)
    await expect.poll(() => worlds[0]?.launches.length).toBe(1)
    controller.abort(new Error('caller left'))
    await expect(pending).rejects.toThrow('caller left')
    await expect.poll(() => worlds[0]?.closed).toBe(1)
    await expect(pool.acquire(env('a'), rig.dir, AbortSignal.abort(new Error('already aborted')))).rejects.toThrow('already aborted')
  })

  it('keeps a start that another caller still waits for', async () => {
    rig.browser.refuse = 3
    const leaving = new AbortController()
    const stays = pool.acquire(env('a'), rig.dir, new AbortController().signal)
    const leaves = pool.acquire(env('a'), rig.dir, leaving.signal)
    leaving.abort(new Error('left'))
    await expect(leaves).rejects.toThrow('left')
    const handle = await stays
    expect(worlds).toHaveLength(1)
    handle.release()
  })

  it('reports a browser that does not stop cleanly', async () => {
    const handle = await pool.acquire(env('a'), rig.dir, new AbortController().signal)
    worlds[0]!.failClose = true
    handle.release()
    await expect.poll(() => warn.mock.calls.length).toBe(1)
    expect(warn.mock.calls[0]?.[0]).toBe('An environment browser did not stop cleanly.')
  })

  it('stops everything on disposal and refuses later acquisitions', async () => {
    const signal = new AbortController().signal
    await pool.acquire(env('a'), rig.dir, signal)
    rig.browser.refuse = 1000
    const starting = pool.acquire(env('b'), rig.dir, signal)
    await expect.poll(() => worlds[1]?.launches.length).toBe(1)
    await pool.dispose()
    await expect(starting).rejects.toThrow()
    expect(worlds.map(world => world.closed)).toEqual([1, 1])
    await expect(pool.acquire(env('a'), rig.dir, signal)).rejects.toMatchObject({ code: 'BROWSER_ENV_CLOSED' })
  })
})
