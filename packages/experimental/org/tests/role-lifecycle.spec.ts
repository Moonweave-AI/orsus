import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { ResidentId, type MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { Config, createOrgPlugin, RoleId, type Circle, type OrgService } from '../src/index.ts'
import { roleDomainMigration, roleDomainSpec, roleSchema } from '../src/schema.ts'

const human: MemberRef = { kind: 'human', principal: 'ada' }
const agent: MemberRef = { kind: 'agent', resident: ResidentId('resident-1') }
const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function boot(pool = new MemoryMediaPool()): Promise<{ org: OrgService; pool: MemoryMediaPool; ctx: Context; tick: () => void }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.provide('humanInbox', {})
  let now = 1_000
  let n = 0
  const clock = { now: () => new Date(now) } as never
  await ctx.plugin(createOrgPlugin({ clock, ids: () => `id-${n++}` }), Config({ ownerPrincipal: 'owner' }))
  return { org: ctx.org, pool, ctx, tick: () => { now += 10 } }
}

async function twoCircles(org: OrgService): Promise<{ a: Circle; b: Circle }> {
  return {
    a: await org.createCircle({ name: 'A', purpose: 'A', domains: [] }),
    b: await org.createCircle({ name: 'B', purpose: 'B', domains: [] }),
  }
}

it('deletes an unheld role to a tombstone that keeps its assignment history', async () => {
  const { org, tick } = await boot()
  const { a } = await twoCircles(org)
  const role = await org.createRole({ circleId: a.id, name: 'Seat', purpose: 'Work', accountabilities: [] })
  await org.assign(role.id, human)
  await expect(org.deleteRole(role.id)).rejects.toMatchObject({ code: 'assignment-invalid' })
  tick()
  await org.endAssignment(role.id)
  const gone = await org.deleteRole(role.id)
  expect(gone.deletedAt).toBe(1_010)
  expect(org.role(role.id)).toBeUndefined()
  expect(org.role(role.id, true)).toEqual(gone)
  expect(org.roles(a.id)).toEqual([])
  expect(org.roles(a.id, true)).toEqual([gone])
  expect(org.assignments(role.id)).toHaveLength(1)
  await expect(org.deleteRole(role.id)).rejects.toMatchObject({ code: 'role-not-found' })
  await expect(org.updateRole(role.id, { name: 'x', purpose: 'x', accountabilities: [] })).rejects.toMatchObject({ code: 'role-not-found' })
  await expect(org.assign(role.id, agent)).rejects.toMatchObject({ code: 'role-not-found' })
})

it('refuses to delete or move the coordinator role', async () => {
  const { org } = await boot()
  const { a, b } = await twoCircles(org)
  await org.createRole({ id: a.coordinatorRole, circleId: a.id, name: 'Coordinator', purpose: 'Coordinate', accountabilities: [] })
  await expect(org.deleteRole(a.coordinatorRole)).rejects.toMatchObject({ code: 'invalid' })
  await expect(org.moveRole(a.coordinatorRole, b.id)).rejects.toMatchObject({ code: 'invalid' })
})

it('restores a deleted role into its circle unless the circle is archived', async () => {
  const { org } = await boot()
  const { a } = await twoCircles(org)
  const role = await org.createRole({ circleId: a.id, name: 'Seat', purpose: 'Work', accountabilities: [] })
  await expect(org.restoreRole(role.id)).rejects.toMatchObject({ code: 'role-not-found' })
  await org.deleteRole(role.id)
  await org.setCircleArchived(a.id, true, {})
  await expect(org.restoreRole(role.id)).rejects.toMatchObject({ code: 'circle-change-refused', reason: 'parent-unavailable' })
  await org.setCircleArchived(a.id, false, {})
  const back = await org.restoreRole(role.id)
  expect(back.deletedAt).toBeUndefined()
  expect(org.role(role.id)).toEqual(back)
})

it('moves a role with its assignments and refuses a missing, deleted, or archived destination', async () => {
  const { org } = await boot()
  const { a, b } = await twoCircles(org)
  const role = await org.createRole({ circleId: a.id, name: 'Seat', purpose: 'Work', accountabilities: [] })
  await org.assign(role.id, human)
  const moved = await org.moveRole(role.id, b.id)
  expect(moved.circleId).toBe(b.id)
  expect(org.roles(a.id)).toEqual([])
  expect(org.assignments(role.id)).toHaveLength(1)
  await expect(org.moveRole(role.id, b.id.replace(/.*/, 'missing') as typeof b.id)).rejects.toMatchObject({ code: 'circle-not-found' })
  await expect(org.moveRole(RoleId('missing'), a.id)).rejects.toMatchObject({ code: 'role-not-found' })
  await org.setCircleArchived(a.id, true, {})
  await expect(org.moveRole(role.id, a.id)).rejects.toMatchObject({ code: 'circle-change-refused' })
})

it('rechecks authorization inside the delete transaction', async () => {
  const { org } = await boot()
  const { a } = await twoCircles(org)
  const role = await org.createRole({ circleId: a.id, name: 'Seat', purpose: 'Work', accountabilities: [] })
  await expect(org.deleteRole(role.id, () => { throw new Error('denied') })).rejects.toThrow('denied')
  expect(org.role(role.id)).toBeDefined()
})

it('upgrades a version 1 role domain without changing its records and stamps version 2', async () => {
  const first = await boot()
  const { a } = await twoCircles(first.org)
  const role = await first.org.createRole({ circleId: a.id, name: 'Seat', purpose: 'Work', accountabilities: ['x'] })
  await first.ctx.fiber.dispose()
  contexts.splice(contexts.indexOf(first.ctx), 1)
  first.pool.versions.set('role', 1)
  expect(roleDomainSpec.version).toBe(2)
  expect(roleDomainMigration.prepare({ tables: {}, global: null })).toEqual([])
  const again = await boot(first.pool)
  expect(first.pool.versions.get('role')).toBe(2)
  expect(again.org.role(role.id)).toEqual(role)
  expect(roleSchema.safeParse({ ...role, deletedAt: 5 }).success).toBe(true)
})
