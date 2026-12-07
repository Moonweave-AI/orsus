/** The local organization binding stops where it is when its Host unloads while it is being published. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import Space from '@moonweaveai/cantilune-space'
import { mountLocalOrganizationSpace, resolveLocalOwner } from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

describe('local organization binding teardown', () => {
  it('finishes unloading when the Host starts unloading as the binding is announced, and stops following it', async () => {
    const ctx = new Context()
    roots.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(Space).await()
    ctx.provide('connection', { allowsRemoteAuthorities: false } as never)
    const owner = vi.fn((spaceId?: string) => resolveLocalOwner(ctx.spaceRegistry,
      { enabled: true, bootstrap: false, ...spaceId === undefined ? {} : { spaceId } }))
    ctx.provide('resolveLocalSpaceOwner', owner)
    const announced: string[] = []
    let unloaded: Promise<void> | undefined
    const pages = ctx.inject(['connection', 'spaceRegistry', 'storageDomain'], mountLocalOrganizationSpace)
    ctx.on('space/changed', ({ reason, spaceId }) => {
      if (reason !== 'local-organization-bound') return
      announced.push(spaceId)
      unloaded = pages.dispose()
    })
    await pages.await()
    // Binding after load, so the unload does not wait for the plugin to finish starting.
    const space = await ctx.spaceRegistry.createSpace('Only')
    await ctx.spaceRegistry.provisionLocalOwner(space.id, 'Olive')
    await vi.waitFor(() => { expect(unloaded).toBeDefined() })
    await unloaded
    expect(announced).toEqual([space.id])
    expect(ctx.get('localOrganizationSpace')).toBeUndefined()
    owner.mockClear()
    await ctx.spaceRegistry.createSpace('Later')
    expect(owner).not.toHaveBeenCalled()
  })

  async function bootHost(allowsRemoteAuthorities: boolean): Promise<Context> {
    const ctx = new Context()
    roots.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(Space).await()
    ctx.provide('connection', { allowsRemoteAuthorities } as never)
    ctx.provide('resolveLocalSpaceOwner', (spaceId?: string) => resolveLocalOwner(ctx.spaceRegistry,
      { enabled: true, bootstrap: false, ...spaceId === undefined ? {} : { spaceId } }))
    return ctx
  }

  it('selects no Space while the binding is still starting', async () => {
    const ctx = await bootHost(false)
    const mounting = mountLocalOrganizationSpace(ctx)
    const organization = ctx.get('localOrganizationSpace')
    await expect(organization?.setActiveSpace?.('space-1')).resolves.toBeUndefined()
    organization?.clearActiveSpace?.()
    await mounting
  })
})
