import { hostname } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import * as Connection from '@moonweaveai/orsus-client-connection'
import Space from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

interface BootOptions {
  readonly trustedHosts?: string[]
  readonly localOwner?: Partial<SpacePeerAuth.LocalOwnerConfig>
  readonly withPlugin?: boolean
}

async function boot(options: BootOptions = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection, { trustedHosts: options.trustedHosts ?? [] })
  const plugin = options.withPlugin === false
    ? undefined
    : ctx.plugin(SpacePeerAuth, { localOwner: options.localOwner ?? {} })
  await plugin?.await()
  const space = await ctx.spaceRegistry.createSpace('Owner binding')
  const owner = await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
  const peer = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  return { ctx, plugin, space, owner, peer }
}

describe('local owner binding', () => {
  it('binds an unrestricted owner Peer to the single human owner member without a sign-in', async () => {
    const { ctx, space, owner, peer } = await boot()
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toEqual({
      kind: 'space-member', spaceId: space.id, principalId: owner.principalId,
    })
    expect(SpacePeerAuth.verifiedSpaceMember(ctx.connection.browserPeer)).toMatchObject({ principalId: owner.principalId })
    expect(ctx.verifiedSpaceMember(peer())).toMatchObject({ principalId: owner.principalId })
  })

  it('never binds a unary-restricted Peer, an aborted Peer, or a Peer of another Host', async () => {
    const first = await boot()
    const second = await boot({ withPlugin: false })
    const restricted = first.ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: ['inbox/list'] })
    expect(SpacePeerAuth.verifiedSpaceMember(restricted)).toBeUndefined()
    const ended = first.peer()
    await ended.dispose()
    expect(SpacePeerAuth.verifiedSpaceMember(ended)).toBeUndefined()
    expect(SpacePeerAuth.verifiedSpaceMember(second.peer())).toBeUndefined()
  })

  it('does not bind on a Host that accepts remote authorities', async () => {
    const { peer } = await boot({ trustedHosts: ['space.example.com'] })
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toBeUndefined()
  })

  it('does not bind when disabled in the configuration', async () => {
    const { ctx, space, peer } = await boot({ localOwner: { enabled: false } })
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toBeUndefined()
    const mount = await ctx.spaceRegistry.attachMount(space.id, 'project', null, null, hostname())
    expect(() => ctx.mountedProjectSessions.authorize(
      { endpoint: 'session/create', args: {}, peer: peer() },
      { spaceId: space.id, mountId: mount.id }, { id: 'project', path: '/synthetic-project' },
    )).toThrow()
  })

  it('ends the binding when the owner membership is removed or the Space is archived', async () => {
    const { ctx, space, owner, peer } = await boot()
    const second = await ctx.spaceRegistry.inviteMember(space.id, owner.principalId, 'Second', 'owner', 'fixture-password')
    const connection = peer()
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toBeUndefined()
    await ctx.spaceRegistry.removeMember(space.id, owner.principalId, second.principalId)
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toMatchObject({ principalId: owner.principalId })
    await ctx.spaceRegistry.setArchived(space.id, true)
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toBeUndefined()
  })

  it('binds nothing while several active Spaces exist and resumes when one is archived', async () => {
    const { ctx, space, owner, peer } = await boot()
    const other = await ctx.spaceRegistry.createSpace('Other')
    const connection = peer()
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toBeUndefined()
    const pinned = SpacePeerAuth.Config({ localOwner: { spaceId: space.id } }).localOwner
    expect(SpacePeerAuth.resolveLocalOwner(ctx.spaceRegistry, pinned)).toMatchObject({ principalId: owner.principalId })
    await ctx.spaceRegistry.setArchived(other.id, true)
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toMatchObject({ principalId: owner.principalId })
  })

  it('selects the named Space and owner member and rejects a different name', async () => {
    const named = await boot()
    const spaceId = named.space.id
    await named.ctx.spaceRegistry.createSpace('Second Space')
    const matching = await named.ctx.spaceRegistry.inviteMember(spaceId, named.owner.principalId, 'Admin', 'admin', 'fixture-password')
    const config = SpacePeerAuth.Config({ localOwner: { spaceId, principalId: named.owner.principalId } })
    const registry = named.ctx.spaceRegistry
    expect(SpacePeerAuth.resolveLocalOwner(registry, config.localOwner)).toMatchObject({ principalId: named.owner.principalId })
    expect(SpacePeerAuth.resolveLocalOwner(registry, { ...config.localOwner, principalId: matching.principalId })).toBeUndefined()
    expect(SpacePeerAuth.resolveLocalOwner(registry, { ...config.localOwner, spaceId: 'missing-space' })).toBeUndefined()
  })

  it('refuses an owner member whose principal is not a human', async () => {
    const { ctx, owner } = await boot()
    const registry = ctx.spaceRegistry
    const principal = registry.getPrincipal(owner.principalId)
    if (principal === undefined) throw new Error('fixture owner principal is absent')
    const config = SpacePeerAuth.Config({}).localOwner
    expect(SpacePeerAuth.resolveLocalOwner(registry, config)).toMatchObject({ principalId: owner.principalId })
    const getPrincipal = vi.spyOn(registry, 'getPrincipal')
    try {
      getPrincipal.mockReturnValueOnce({ ...principal, kind: 'agent' })
      expect(SpacePeerAuth.resolveLocalOwner(registry, config)).toBeUndefined()
      getPrincipal.mockReturnValueOnce(undefined)
      expect(SpacePeerAuth.resolveLocalOwner(registry, config)).toBeUndefined()
    } finally {
      getPrincipal.mockRestore()
    }
  })

  it('rejects a pinned member without a pinned Space when the configuration loads', () => {
    expect(() => SpacePeerAuth.resolveConfig({ localOwner: { principalId: 'someone' } })).toThrow('localOwner.principalId requires localOwner.spaceId')
    expect(SpacePeerAuth.resolveConfig().localOwner).toEqual({ enabled: true, bootstrap: true })
  })

  it('stops binding when the plugin unloads', async () => {
    const { plugin, peer } = await boot()
    const connection = peer()
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toBeDefined()
    await plugin?.dispose()
    expect(SpacePeerAuth.verifiedSpaceMember(connection)).toBeUndefined()
  })
})
