/** Local-Space mount retry for the Goals page. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { bindLocalSpace } from '../src/local-space.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

function context(): Context {
  const ctx = new Context()
  roots.push(ctx)
  return ctx
}

describe('a local Space bound after startup', () => {
  it('refuses a Host that accepts remote authorities', async () => {
    const ctx = context()
    ctx.provide('connection', { allowsRemoteAuthorities: true } as never)
    ctx.provide('localOrganizationSpace', { readOwner: () => undefined } as never)
    const mount = vi.fn(async () => {})
    await expect(bindLocalSpace(ctx, mount)).rejects.toThrow('loopback-only Host')
    expect(mount).not.toHaveBeenCalled()
  })

  it('logs a failed mount and mounts again on the next membership change', async () => {
    const ctx = context()
    const bound: { owner?: { spaceId: string } } = {}
    const logged = vi.fn()
    ctx.provide('connection', { allowsRemoteAuthorities: false } as never)
    ctx.provide('localOrganizationSpace', { readOwner: () => bound.owner } as never)
    const failure = new Error('storage unavailable')
    const mount = vi.fn<(scope: Context) => Promise<void>>(async () => {})
    mount.mockImplementationOnce(async (scope: Context) => {
      vi.spyOn(scope.logger, 'error').mockImplementation(logged)
      throw failure
    })
    await bindLocalSpace(ctx, mount)
    expect(mount).not.toHaveBeenCalled()
    bound.owner = { spaceId: 'space-1' }
    ctx.emit('space/changed', { spaceId: 'space-1', reason: 'member' })
    await vi.waitFor(() => { expect(logged).toHaveBeenCalledWith(failure) })
    ctx.emit('space/changed', { spaceId: 'space-1', reason: 'member' })
    await vi.waitFor(() => { expect(mount).toHaveBeenCalledTimes(2) })
  })
})
