/** Clean first-boot default Space, multi-Space switching, and account-bound Space isolation. */

import { hostname } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/orsus-api-gateway'
import RemoteAccess from '@moonweaveai/orsus-api-remote-access'
import * as Connection from '@moonweaveai/orsus-client-connection'
import Space, { accountOwnerPrincipalId, type AccountSpaceOwnerIdentity } from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { Remote, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import {
  spaceCreateEndpoint, spacePeerInviteLookupRoute, spacePeerJoinSpaceRoute, spacePeerProofHeader, spacePeerSelectSpaceRoute,
  spacePeerUnaryEndpoints,
} from '../src/protocol.ts'

const roots: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

interface MockAccountController {
  identity: AccountSpaceOwnerIdentity | null
  registered: boolean
  emitChange: (next: AccountSpaceOwnerIdentity | null, registered?: boolean) => void
}

async function bootOrgHost(options: {
  initialAccount?: AccountSpaceOwnerIdentity | null
  registered?: boolean
  sessionVisibleIds?: (ids: readonly string[]) => Promise<ReadonlySet<string>>
} = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection, { trustedHosts: [] })

  const account: MockAccountController = {
    identity: options.initialAccount ?? null,
    registered: options.registered ?? (options.initialAccount != null),
    emitChange(next, registered) {
      account.identity = next
      if (registered !== undefined) account.registered = registered
      else if (next !== null) account.registered = true
      ;(ctx as Context & { emit(event: 'orsus-account/identity-changed', identity: AccountSpaceOwnerIdentity | null): void })
        .emit('orsus-account/identity-changed', next)
    },
  }
  ctx.provide('orsusAccount' as never, {
    getActiveIdentity: async () => account.identity,
    hasRegisteredAccounts: async () => account.registered,
    ...options.sessionVisibleIds === undefined ? {} : { sessionVisibleIds: options.sessionVisibleIds },
  } as never)

  const plugin = ctx.plugin(SpacePeerAuth, {
    localOwner: { bindOrganization: true, waitForOrganizationPages: true },
  })
  await plugin.await()
  const peer = () => ctx.connection.createPeer({ principal: { kind: 'owner' } })
  return { ctx, plugin, registry: ctx.spaceRegistry, peer, account }
}

type OrgHost = Awaited<ReturnType<typeof bootOrgHost>>

async function projectAccess(ctx: Context, peer: OrgHost['peer'], spaceId: Parameters<OrgHost['registry']['attachMount']>[0]) {
  const registry = ctx.spaceRegistry
  const mount = await registry.attachMount(spaceId, 'project', null, null, hostname())
  const caller = peer()
  const access = () => ctx.mountedProjectSessions.authorize(
    { endpoint: 'session/create', args: {}, peer: caller },
    { spaceId, mountId: mount.id }, { id: 'project', path: '/synthetic-project' },
  )
  return { caller, access }
}

describe('clean first boot, multi-Space switching, and account isolation', () => {
  it('creates one clean Personal Space on first boot with zero demo data and switches cleanly to Space #2', async () => {
    const { ctx, registry, peer } = await bootOrgHost()
    const spaces = registry.listSpaces()
    expect(spaces).toHaveLength(1)
    const space1 = spaces[0]!
    expect(space1.title).toBe('Personal')
    expect(registry.listPages(space1.id)).toEqual([])
    expect(registry.listAgents(space1.id)).toEqual([])

    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: space1.id })
    expect(ctx.get('organizationPagesSpace')).toBe(space1.id)

    // Create Space #2 and switch to it through the select-space HTTP route.
    const space2 = await registry.createSpace('Research Lab')
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const selectRes = await shared.fetch(new Request(`http://local.test/api${spacePeerSelectSpaceRoute.replace(/^\/api/, '')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId: space2.id }),
    }), peer())
    expect(selectRes.status).toBe(200)
    const selectBody = await selectRes.json() as { owner: { spaceId: string; principalId: string } }
    expect(selectBody.owner.spaceId).toBe(space2.id)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: space2.id })
    expect(ctx.get('organizationPagesSpace')).toBe(space2.id)

    // Switch back to Space #1 cleanly.
    const backOwner = await ctx.get('localOrganizationSpace')?.setActiveSpace?.(space1.id)
    expect(backOwner?.spaceId).toBe(space1.id)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: space1.id })
  })

  it('lets this computer\'s own page create its first Space after a sign-out, and nobody else', async () => {
    const identity = { userId: 'earlier-owner', name: 'Test Owner', email: 'owner@example.test' }
    const { ctx, registry, peer, account } = await bootOrgHost({ initialAccount: identity })
    const [theirs] = registry.visibleSpaces(null)
    account.emitChange(null, true)
    await vi.waitFor(() => { expect(registry.getAccountScope()).toEqual({ mode: 'local-owner' }) })
    expect(registry.visibleSpaces(null)).toEqual([])
    class SpaceFixture extends TypertRemoteService {
      constructor(host: Context) { super(host, 'space') }

      @Remote
      async createSpace(title: string) { return { space: await registry.createSpace(title) } }
    }
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccess)
    await ctx.plugin(Gateway)
    await ctx.plugin(SpaceFixture)
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const create = (caller = peer(), headers: Record<string, string> = {}) => shared.fetch(
      new Request(`http://local.test/api/${spaceCreateEndpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        // An account Space that this page cannot see does not take the name away.
        body: JSON.stringify({ type: 'client-request', rpcId: 'create', method: spaceCreateEndpoint, payload: { args: { title: theirs!.title } } }),
      }), caller)

    expect((await create(peer(), { [spacePeerProofHeader]: 'f'.repeat(64) })).status).toBe(401)
    expect((await create(ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: [spaceCreateEndpoint] }))).status).toBe(403)
    expect(registry.visibleSpaces(null)).toEqual([])

    const created = await create()
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ result: { ok: true, value: { space: { title: theirs!.title } } } })
    const [space] = registry.visibleSpaces(null)
    const selected = await shared.fetch(new Request(`http://local.test${spacePeerSelectSpaceRoute}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spaceId: space!.id }),
    }), peer())
    expect(selected.status).toBe(200)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: space!.id })
    expect(space!.id).not.toBe(theirs!.id)
  })

  it('uses the active local owner on first boot and refuses that mount after a Space switch', async () => {
    const { ctx, registry, peer } = await bootOrgHost()
    const spaceId = registry.listSpaces()[0]!.id
    const { caller, access } = await projectAccess(ctx, peer, spaceId)
    const admission = access()
    await admission.bind('local-project-session')
    expect(ctx.spaceRoot.spaceOfSession('local-project-session')).toBe(spaceId)
    const next = await registry.createSpace('Second')
    await registry.provisionLocalOwner(next.id, 'Test owner')
    await ctx.localOrganizationSpace.setActiveSpace?.(next.id)
    expect(SpacePeerAuth.verifiedSpaceMember(caller)?.spaceId).toBe(next.id)
    expect(access).toThrow()
    expect(() => { admission.verify() }).toThrow()
  })

  it('withdraws project access on account sign-out even with the same live desktop peer', async () => {
    const identity = { userId: 'project-owner', name: 'Test Owner', email: 'owner@example.test' }
    const { ctx, registry, peer, account } = await bootOrgHost({ initialAccount: identity })
    const spaceId = registry.visibleSpaces(null)[0]!.id
    const { caller, access } = await projectAccess(ctx, peer, spaceId)
    const admission = access()
    account.emitChange(null, true)
    await vi.waitFor(() => { expect(SpacePeerAuth.verifiedSpaceMember(caller)).toBeUndefined() })
    expect(access).toThrow()
    expect(() => { admission.verify() }).toThrow()
    await expect(admission.bind('stale-project-session')).rejects.toThrow()
    expect(ctx.spaceRoot.spaceOfSession('stale-project-session')).toBeUndefined()
  })

  it('isolates Spaces per account on sign-in and revokes local owner leases on sign-out', async () => {
    const alice: AccountSpaceOwnerIdentity = { userId: 'alice-1', name: 'Alice', email: 'alice@example.com' }
    const bob: AccountSpaceOwnerIdentity = { userId: 'bob-2', name: 'Bob', email: 'bob@example.com' }

    const { ctx, registry, peer, account } = await bootOrgHost({ initialAccount: alice, registered: true })
    const alicePrincipal = accountOwnerPrincipalId(alice.userId)
    const aliceSpaces = registry.visibleSpaces(null)
    expect(aliceSpaces).toHaveLength(1)
    const aliceSpace = aliceSpaces[0]!
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({
      spaceId: aliceSpace.id,
      principalId: alicePrincipal,
    })

    // Alice signs out while registered accounts exist -> lease revoked and no Spaces leaked.
    account.emitChange(null, true)
    await vi.waitFor(() => {
      expect(SpacePeerAuth.verifiedSpaceMember(peer())).toBeUndefined()
    })
    expect(registry.visibleSpaces(null)).toEqual([])
    expect(registry.getAccountScope()).toEqual({ mode: 'local-owner' })

    // Bob signs in -> gets his own dedicated Space isolated from Alice's Space.
    account.emitChange(bob, true)
    const bobPrincipal = accountOwnerPrincipalId(bob.userId)
    await vi.waitFor(() => {
      expect(SpacePeerAuth.verifiedSpaceMember(peer())?.principalId).toBe(bobPrincipal)
    })
    const bobSpaces = registry.visibleSpaces(null)
    expect(bobSpaces).toHaveLength(1)
    const bobSpace = bobSpaces[0]!
    expect(bobSpace.id).not.toBe(aliceSpace.id)

    // Bob cannot switch to Alice's Space.
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const denied = await shared.fetch(new Request(`http://local.test/api${spacePeerSelectSpaceRoute.replace(/^\/api/, '')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId: aliceSpace.id }),
    }), peer())
    expect(denied.status).toBe(403)
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({
      spaceId: bobSpace.id,
      principalId: bobPrincipal,
    })
  })

  it.each([
    ['keeps no Session list', undefined, {}],
    ['holds the Session', async (ids: readonly string[]) => new Set(ids), {}],
    ['does not hold the Session', async () => new Set<string>(), { refused: 'space-managers-only' }],
  ])('decides a restore by a member at this computer when the account %s', async (_name, sessionVisibleIds, verdict) => {
    const alice: AccountSpaceOwnerIdentity = { userId: 'alice-1', name: 'Alice', email: 'alice@example.com' }
    const { ctx, registry, peer } = await bootOrgHost({ initialAccount: alice, ...sessionVisibleIds && { sessionVisibleIds } })
    const root = ctx.get('spaceRoot')!
    vi.spyOn(root, 'spaceOfSession').mockReturnValue(registry.listSpaces()[0]!.id)
    vi.spyOn(root, 'starterOfSession').mockReturnValue(undefined)
    const members = registry.listMembers(registry.listSpaces()[0]!.id)
    vi.spyOn(registry, 'listMembers').mockReturnValue(members.map(member => ({ ...member, role: 'member' as const })))
    const restore = (from: ReturnType<typeof peer>) => ctx.waterfall('remote/admit-call',
      { endpoint: 'session/restore', args: { request: { sessionId: 'a-session' } }, peer: from }, () => Promise.resolve({}))
    await expect(restore(peer())).resolves.toEqual(verdict)
    // A connection that is neither this computer's person nor a signed-in member may not act in the Space at all.
    const restricted = ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: ['inbox/list'] })
    await expect(restore(restricted)).resolves.toEqual({ refused: 'space-not-a-member' })
  })

  it('auto-claims pending email invitations on account sign-in and supports invite link lookup + join routes', async () => {
    const ownerId: AccountSpaceOwnerIdentity = { userId: 'owner-1', name: 'Owner', email: 'owner@example.com' }
    const aliceId: AccountSpaceOwnerIdentity = { userId: 'alice-invitee', name: 'Alice', email: 'alice@example.com' }

    const { ctx, registry, peer, account } = await bootOrgHost({ initialAccount: ownerId, registered: true })
    const ownerPrincipal = accountOwnerPrincipalId(ownerId.userId)
    const teamSpace = registry.visibleSpaces(null)[0]!

    // Invite Alice by email (auto-claim on sign-in) and Bob by link/code.
    const aliceInvite = await registry.inviteMember(teamSpace.id, ownerPrincipal, 'Alice', 'admin', 'temp-pass-1234', 'alice@example.com')
    expect(aliceInvite.inviteToken).toBeTruthy()
    const bobInvite = await registry.inviteMember(teamSpace.id, ownerPrincipal, 'Bob', 'member', 'temp-pass-5678', 'bob@example.com')
    expect(bobInvite.inviteToken).toBeTruthy()

    // Lookup route exposes Space metadata for prefilling SignInDialog.
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const lookupRes = await shared.fetch(new Request(
      `http://local.test/api${spacePeerInviteLookupRoute.replace(/^\/api/, '')}?token=${encodeURIComponent(bobInvite.inviteToken!)}`,
      { method: 'GET' },
    ), peer())
    expect(lookupRes.status).toBe(200)
    const lookupBody = await lookupRes.json() as { invitation: { spaceId: string; email: string; role: string } }
    expect(lookupBody.invitation).toMatchObject({ spaceId: teamSpace.id, email: 'bob@example.com', role: 'member' })

    // Alice signs in -> automatically claims her pending email invitation and becomes an active admin in teamSpace.
    account.emitChange(aliceId, true)
    const alicePrincipal = accountOwnerPrincipalId(aliceId.userId)
    await vi.waitFor(() => {
      expect(SpacePeerAuth.verifiedSpaceMember(peer())?.principalId).toBe(alicePrincipal)
    })
    const aliceMember = registry.listMembers(teamSpace.id).find(m => m.principalId === alicePrincipal)
    expect(aliceMember).toMatchObject({ principalId: alicePrincipal, role: 'admin', status: 'active' })

    // Bob signs in with a different email and joins via the #/join/<token> link through /api/space-peer.join.
    const charlieId: AccountSpaceOwnerIdentity = { userId: 'charlie-link', name: 'Charlie', email: 'charlie@example.com' }
    account.emitChange(charlieId, true)
    const charliePrincipal = accountOwnerPrincipalId(charlieId.userId)
    await vi.waitFor(() => {
      expect(SpacePeerAuth.verifiedSpaceMember(peer())?.principalId).toBe(charliePrincipal)
    })
    const joinRes = await shared.fetch(new Request(`http://local.test/api${spacePeerJoinSpaceRoute.replace(/^\/api/, '')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: `https://app.orsus.local/#/join/${bobInvite.inviteToken!}` }),
    }), peer())
    expect(joinRes.status).toBe(200)
    const charlieMember = registry.listMembers(teamSpace.id).find(m => m.principalId === charliePrincipal)
    expect(charlieMember).toMatchObject({ principalId: charliePrincipal, role: 'member', status: 'active' })
    expect(SpacePeerAuth.verifiedSpaceMember(peer())).toMatchObject({ spaceId: teamSpace.id, principalId: charliePrincipal })

    // Verify spacePeerUnaryEndpoints covers session/*, space/*, and workspace/*.
    expect(spacePeerUnaryEndpoints).toContain('session/forWork')
    expect(spacePeerUnaryEndpoints).toContain('space/listSpaces')
    expect(spacePeerUnaryEndpoints).toContain('workspace/act')
  })
})
