import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import * as Connection from '@moonweaveai/cantilune-client-connection'
import Space from '@moonweaveai/cantilune-space'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import { bootstrapLocalOwner, desktopUserName, isLoopbackOnlyHost } from '../src/local-owner.ts'

const roots: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

interface BootOptions {
  readonly trustedHosts?: string[]
  readonly webHost?: string
  readonly localOwner?: Partial<SpacePeerAuth.LocalOwnerConfig>
  readonly prepare?: (ctx: Context) => Promise<void>
}

/** Boot Space and Connection, let `prepare` seed Spaces, then load the plugin so its load-time provisioning sees them. */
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
  if (options.webHost !== undefined) {
    ctx.provide('webServer', { host: options.webHost, protocol: 'http:', register: () => () => {} } as never)
  }
  await options.prepare?.(ctx)
  const plugin = ctx.plugin(SpacePeerAuth, { localOwner: options.localOwner ?? {} })
  await plugin.await()
  const peer = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  return { ctx, plugin, registry: ctx.spaceRegistry, peer }
}

const withSpace = async (ctx: Context): Promise<void> => { await ctx.spaceRegistry.createSpace('test space') }

function humanOwners(ctx: Context, spaceId: string) {
  return ctx.spaceRegistry.listMembers(spaceId).filter(member => member.role === 'owner'
    && ctx.spaceRegistry.getPrincipal(member.principalId)?.kind === 'local-user')
}

describe('local owner bootstrap', () => {
  it('provisions one named owner member that the local binding then resolves, and records the activity', async () => {
    const { ctx, registry, peer } = await boot({
      prepare: withSpace,
    })
    const [space] = registry.listSpaces()
    const owners = humanOwners(ctx, space!.id)
    expect(owners).toHaveLength(1)
    const principal = registry.getPrincipal(owners[0]!.principalId)
    expect(principal).toMatchObject({ kind: 'local-user', displayName: desktopUserName() })
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: space!.id, principalId: owners[0]!.principalId })
    const activity = registry.teamActivity({ spaceId: space!.id, actorId: owners[0]!.principalId, limit: 10, cursor: null })
    expect(JSON.stringify(activity)).toContain('local-owner-bootstrap')
  })

  it('is idempotent when the plugin loads again and when the registry method is called twice', async () => {
    const { ctx, registry, plugin } = await boot({ prepare: withSpace })
    const [space] = registry.listSpaces()
    await plugin.dispose()
    await ctx.plugin(SpacePeerAuth, { localOwner: {} }).await()
    expect(humanOwners(ctx, space!.id)).toHaveLength(1)
    expect(await registry.provisionLocalOwner(space!.id, 'Again')).toBeUndefined()
    expect(humanOwners(ctx, space!.id)).toHaveLength(1)
  })

  it('creates exactly one owner under concurrent provisioning', async () => {
    const { ctx, registry } = await boot({ prepare: withSpace, localOwner: { bootstrap: false } })
    const [space] = registry.listSpaces()
    const results = await Promise.all([1, 2, 3, 4].map(n => registry.provisionLocalOwner(space!.id, `Owner ${String(n)}`)))
    expect(results.filter(result => result !== undefined)).toHaveLength(1)
    expect(humanOwners(ctx, space!.id)).toHaveLength(1)
  })

  it('never adds an owner to a Space that already has a human owner', async () => {
    let existing = ''
    const { ctx, registry } = await boot({
      prepare: async (c) => {
        const space = await c.spaceRegistry.createSpace('test space')
        existing = (await c.spaceRegistry.inviteMember(space.id, null, 'Existing', 'owner', 'fixture-password')).principalId
      },
    })
    const [space] = registry.listSpaces()
    expect(humanOwners(ctx, space!.id).map(member => member.principalId)).toEqual([existing])
  })

  it('counts only a member with a human principal record as an owner', async () => {
    const { registry } = await boot({ prepare: withSpace, localOwner: { bootstrap: false } })
    const [space] = registry.listSpaces()
    await registry.setMember(space!.id, 'no-principal-record', 'owner')
    expect(await registry.provisionLocalOwner(space!.id, 'Name')).toMatchObject({ role: 'owner' })
  })

  it('provisions nothing for an archived or missing Space', async () => {
    const { registry } = await boot({ prepare: withSpace, localOwner: { bootstrap: false } })
    const [space] = registry.listSpaces()
    await registry.setArchived(space!.id, true)
    expect(await registry.provisionLocalOwner(space!.id, 'Name')).toBeUndefined()
    expect(await registry.provisionLocalOwner('missing', 'Name')).toBeUndefined()
    expect(registry.listMembers(space!.id)).toEqual([])
  })

  it('provisions nothing when several active Spaces exist without a pinned spaceId', async () => {
    const { registry } = await boot({ prepare: async (c) => { await withSpace(c); await c.spaceRegistry.createSpace('second') } })
    expect(registry.listSpaces().flatMap(space => registry.listMembers(space.id))).toEqual([])
  })

  it('provisions only the pinned Space among several', async () => {
    let pinned = ''
    const { ctx, registry } = await boot({
      prepare: async (c) => {
        await withSpace(c)
        pinned = (await c.spaceRegistry.createSpace('pinned')).id
      },
      localOwner: { get spaceId() { return pinned } },
    })
    expect(humanOwners(ctx, pinned)).toHaveLength(1)
    const other = registry.listSpaces().find(space => space.id !== pinned)!
    expect(registry.listMembers(other.id)).toEqual([])
  })

  it('provisions nothing on a Host that accepts remote authorities', async () => {
    const { registry } = await boot({ prepare: withSpace, trustedHosts: ['space.example.com'] })
    expect(registry.listMembers(registry.listSpaces()[0]!.id)).toEqual([])
  })

  it('provisions nothing and binds nothing on a LAN-bound Host with empty trustedHosts', async () => {
    const { ctx, registry, peer } = await boot({ prepare: withSpace, webHost: '192.168.1.20' })
    expect(registry.listMembers(registry.listSpaces()[0]!.id)).toEqual([])
    expect(isLoopbackOnlyHost(ctx)).toBe(false)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toBeUndefined()
  })

  it('stops binding an existing owner when the carrier is LAN-bound', async () => {
    const { registry, peer } = await boot({
      webHost: '192.168.1.20',
      prepare: async (c) => {
        const space = await c.spaceRegistry.createSpace('test space')
        await c.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
      },
    })
    expect(registry.listSpaces()).toHaveLength(1)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toBeUndefined()
  })

  it('treats a loopback carrier as local', async () => {
    const { ctx, registry } = await boot({ prepare: withSpace, webHost: '127.0.0.1' })
    expect(isLoopbackOnlyHost(ctx)).toBe(true)
    expect(humanOwners(ctx, registry.listSpaces()[0]!.id)).toHaveLength(1)
  })

  it('provisions nothing when localOwner.enabled is false or bootstrap is false', async () => {
    for (const localOwner of [{ enabled: false }, { bootstrap: false }]) {
      const { registry } = await boot({ prepare: withSpace, localOwner })
      expect(registry.listMembers(registry.listSpaces()[0]!.id)).toEqual([])
    }
  })

  it('does not provision when a principalId is pinned', async () => {
    const { registry } = await boot({ prepare: withSpace })
    const [space] = registry.listSpaces()
    const config = SpacePeerAuth.resolveConfig({ localOwner: { spaceId: space!.id, principalId: 'someone' } }).localOwner
    expect(await bootstrapLocalOwner(registry, config, 'Name')).toBeUndefined()
  })

  it('logs and survives a provisioning failure without failing the load', async () => {
    const error = vi.fn()
    const { ctx, registry } = await boot({
      prepare: async (c) => {
        await withSpace(c)
        vi.spyOn(c.spaceRegistry, 'provisionLocalOwner').mockRejectedValue(new Error('disk full'))
        vi.spyOn(c.logger, 'error').mockImplementation(error)
      },
    })
    expect(error).toHaveBeenCalledOnce()
    expect(humanOwners(ctx, registry.listSpaces()[0]!.id)).toEqual([])
  })
})

describe('desktopUserName', () => {
  it('names the desktop user and falls back to Owner when the name is blank or the lookup throws', () => {
    expect(desktopUserName(() => ({ username: ' ada ' }))).toBe('ada')
    expect(desktopUserName(() => ({ username: '  ' }))).toBe('Owner')
    expect(desktopUserName(() => { throw new Error('no entry') })).toBe('Owner')
    expect(desktopUserName()).not.toBe('')
  })
})
