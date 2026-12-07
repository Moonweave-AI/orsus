/** Local owner provisioning keeps one human owner per Space under every call order. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function open() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
}

it('provisions one local-user owner, records the activity, and refuses a second call', async () => {
  const registry = await open()
  const space = await registry.createSpace('test space')
  const results = await Promise.all([registry.provisionLocalOwner(space.id, 'ada'), registry.provisionLocalOwner(space.id, 'bob')])
  expect(results.filter(result => result !== undefined)).toHaveLength(1)
  const [owner] = registry.listMembers(space.id)
  expect(registry.getPrincipal(owner!.principalId)).toMatchObject({ kind: 'local-user', displayName: 'ada' })
  expect(registry.teamActivity({ spaceId: space.id, actorId: owner!.principalId, limit: 5, cursor: null }).items)
    .toMatchObject([{ action: 'local-owner-bootstrap', actorId: 'local-owner-bootstrap' }])
  expect(await registry.provisionLocalOwner(space.id, 'ada')).toBeUndefined()
})

it('leaves archived, missing, and already owned Spaces alone, and ignores an owner member without a principal record', async () => {
  const registry = await open()
  const archived = await registry.createSpace('archived')
  await registry.setArchived(archived.id, true)
  expect(await registry.provisionLocalOwner(archived.id, 'ada')).toBeUndefined()
  expect(await registry.provisionLocalOwner('missing', 'ada')).toBeUndefined()
  const owned = await registry.createSpace('owned')
  await registry.inviteMember(owned.id, null, 'Existing', 'owner', 'fixture-password')
  expect(await registry.provisionLocalOwner(owned.id, 'ada')).toBeUndefined()
  const dangling = await registry.createSpace('dangling')
  await registry.setMember(dangling.id, 'no-principal-record', 'owner')
  expect(await registry.provisionLocalOwner(dangling.id, 'ada')).toMatchObject({ role: 'owner' })
  const member = await registry.provisionLocalOwner((await registry.createSpace('fresh')).id, 'ada')
  expect(member).toMatchObject({ role: 'owner', status: 'active' })
})
