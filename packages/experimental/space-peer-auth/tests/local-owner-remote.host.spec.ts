import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/cantilune-api-gateway'
import RemoteAccess from '@moonweaveai/cantilune-api-remote-access'
import * as Connection from '@moonweaveai/cantilune-client-connection'
import Space from '@moonweaveai/cantilune-space'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import { spaceLocalOwnerEndpoint, spacePeerProofHeader } from '../src/protocol.ts'

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function boot(trustedHosts: string[] = []) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection, { trustedHosts })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
  await ctx.plugin(SpacePeerAuth, { localOwner: { bootstrap: false } })
  const space = await ctx.spaceRegistry.createSpace('Owner remote')
  return { ctx, space }
}

function call(ctx: Context, peer: ReturnType<Context['connection']['createPeer']>) {
  return ctx.typertGateway.invoke({ peer, namespace: 'spaceMemberSearch', method: 'localOwner', args: {} })
}

describe('spaceMemberSearch.localOwner', () => {
  it('reports the bound owner member to an unrestricted owner Peer and nothing before an owner exists', async () => {
    const { ctx, space } = await boot()
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    await expect(call(ctx, peer)).resolves.toEqual({ owner: null })
    const owner = await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
    await expect(call(ctx, peer)).resolves.toEqual({ owner: { spaceId: space.id, principalId: owner.principalId } })
    await ctx.spaceRegistry.setArchived(space.id, true)
    await expect(call(ctx, peer)).resolves.toEqual({ owner: null })
  })

  it('reports no owner for a call made outside a Remote invocation', async () => {
    const { ctx, space } = await boot()
    await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
    expect(ctx.spaceMemberSearch.localOwner(new AbortController().signal)).toEqual({ owner: null })
  })

  it('reports no owner on a Host that accepts remote authorities', async () => {
    const { ctx, space } = await boot(['space.example.com'])
    await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
    await expect(call(ctx, ctx.connection.createPeer({ principal: { kind: 'owner' } }))).resolves.toEqual({ owner: null })
  })

  it('refuses a proof header and is unreachable for a Peer restricted to the member routes', async () => {
    const { ctx, space } = await boot()
    await ctx.spaceRegistry.inviteMember(space.id, null, 'Owner', 'owner', 'fixture-password')
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const request = (proof?: string) => new Request(`http://local.test/api/${spaceLocalOwnerEndpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...proof === undefined ? {} : { [spacePeerProofHeader]: proof } },
      body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: spaceLocalOwnerEndpoint, payload: { args: {} } }),
    })
    const plain = await shared.fetch(request(), ctx.connection.browserPeer)
    expect(await plain.json()).toMatchObject({ result: { ok: true, value: { owner: { spaceId: space.id } } } })
    const forged = await shared.fetch(request('f'.repeat(64)), ctx.connection.browserPeer)
    expect(forged.status).toBe(403)
    const restricted = ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: ['inbox/list'] })
    const refused = await shared.fetch(request(), restricted)
    expect(refused.status).toBe(403)
    await expect(call(ctx, restricted)).rejects.toMatchObject({ code: 'remote-access/denied' })
  })
})
