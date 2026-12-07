/** Narrow mount enumeration retains snapshot visibility and current role checks. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

it('lists detached mount metadata with the same snapshot roles without computing task or page projections', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry, space = await registry.createSpace('Mount visibility')
  const active = await registry.attachMount(space.id, 'workspace-active', 'Active', null)
  const detached = await registry.attachMount(space.id, 'workspace-detached', 'Detached', null)
  await registry.detachMount(detached.id)
  const other = await registry.createSpace('Unrelated mounts')
  await registry.attachMount(other.id, 'workspace-other', 'Other', null)
  for (const role of ['owner', 'admin', 'member', 'guest'] as const) await registry.setMember(space.id, `actor-${role}`, role)
  const viewers = ['owner', 'actor-owner', 'actor-admin', 'actor-member', 'actor-guest', 'unknown']
  const expected = viewers.map(viewer => registry.snapshot(space.id, viewer).mounts)
  const snapshots = vi.spyOn(registry, 'snapshot')
  for (const [index, viewer] of viewers.entries()) expect(registry.listMounts(space.id, viewer)).toEqual(expected[index])
  expect(snapshots).not.toHaveBeenCalled()
  expect(registry.listMounts(space.id, 'actor-member').map(row => row.status)).toEqual(['active', 'detached'])
  expect(() => registry.authorizeMount(active.id, 'actor-member')).toThrow('administrator')
  const [copy] = registry.listMounts(space.id, 'actor-admin')
  if (copy === undefined) throw new Error('The active mount is visible')
  copy.label = 'Caller-only mutation'
  expect(registry.listMounts(space.id, 'actor-admin')[0]?.label).toBe('Active')
  await registry.removeMember(space.id, 'owner', 'actor-admin')
  expect(registry.listMounts(space.id, 'actor-admin')).toEqual([])
  await registry.setRole(space.id, 'owner', 'actor-member', 'guest')
  expect(registry.listMounts(space.id, 'actor-member')).toEqual([])
})
