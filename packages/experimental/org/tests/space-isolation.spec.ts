/** Multi-Space isolation for circles and roles in OrgRegistry. */

import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { CircleId, circleDomainSpec, Config, createOrgPlugin, OrgCircleNotFound, OrgInvalid, RoleId, roleDomainSpec } from '../src/index.ts'

describe('org multi-Space isolation', () => {
  it('isolates circles and roles per active Space without leaking between Spaces', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      ctx.provide('humanInbox', { post: async () => ({ id: 'item-1' }) } as never)

      let activeSpaceId = 'space-1'
      ctx.provide('localOrganizationSpace', {
        readOwner: () => ({ kind: 'space-member', spaceId: activeSpaceId, principalId: 'owner-1' }),
      } as never)

      await ctx.plugin(createOrgPlugin({ clock: systemClock }), Config({ ownerPrincipal: '$local' }))

      // Create Circle & Role in Space #1.
      const c1 = await ctx.org.createCircle({ name: 'Product', purpose: 'Build product', domains: ['product'] })
      expect(c1.spaceId).toBe('space-1')
      const r1 = await ctx.org.createRole({
        circleId: c1.id, name: 'PM', purpose: 'Prioritize roadmap', accountabilities: ['roadmap'],
      })
      expect(r1.spaceId).toBe('space-1')
      expect(ctx.org.circles().map(circle => circle.id)).toEqual([c1.id])
      expect(ctx.org.roles(c1.id).map(role => role.id)).toEqual([r1.id])

      // Switch to Space #2: Space #1's circles and roles must not leak.
      activeSpaceId = 'space-2'
      expect(ctx.org.circles()).toEqual([])
      expect(ctx.org.circle(c1.id)).toBeUndefined()
      expect(ctx.org.role(r1.id)).toBeUndefined()
      expect(() => ctx.org.roles(c1.id)).toThrow(OrgCircleNotFound)

      // Cannot parent a Space #2 circle under a Space #1 circle.
      await expect(ctx.org.createCircle({
        name: 'Cross', purpose: 'Invalid cross-space', domains: [], parent: c1.id,
      })).rejects.toBeInstanceOf(OrgInvalid)

      // Create Circle & Role in Space #2.
      const c2 = await ctx.org.createCircle({ name: 'Operations', purpose: 'Run ops', domains: ['ops'] })
      expect(c2.spaceId).toBe('space-2')
      const r2 = await ctx.org.createRole({
        circleId: c2.id, name: 'Ops Lead', purpose: 'Keep systems healthy', accountabilities: ['uptime'],
      })
      expect(ctx.org.circles().map(circle => circle.id)).toEqual([c2.id])
      expect(ctx.org.roles(c2.id).map(role => role.id)).toEqual([r2.id])

      // Switch back to Space #1: only Space #1 circles and roles appear for ambient reads,
      // while explicit spaceId reads still access Space #2 circles and roles cleanly.
      activeSpaceId = 'space-1'
      expect(ctx.org.circles().map(circle => circle.id)).toEqual([c1.id])
      expect(ctx.org.circle(c2.id)).toBeUndefined()
      expect(ctx.org.role(r2.id)).toBeUndefined()
      expect(ctx.org.role(r2.id, false, 'space-2')?.id).toBe(r2.id)
      expect(ctx.org.roles(c2.id, false, 'space-2').map(role => role.id)).toEqual([r2.id])
      expect(ctx.org.role(r2.id, false, 'space-1')).toBeUndefined()
      expect(() => ctx.org.roles(c2.id, false, 'space-1')).toThrow(OrgCircleNotFound)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('backfills legacy unscoped records only when one active Space exists and refuses ambiguous multi-Space guessing', async () => {
    const seedLegacy = async (): Promise<MemoryStorageMedia> => {
      const media = new MemoryStorageMedia()
      const seedCtx = new Context()
      try {
        await mountMemoryStorageDomain(seedCtx, { media })
        const circles = await seedCtx.storageDomain.open(circleDomainSpec)
        const roles = await seedCtx.storageDomain.open(roleDomainSpec)
        await circles.table('records').put(CircleId('legacy-c'), {
          id: CircleId('legacy-c'),
          name: 'Legacy Circle',
          purpose: 'Pre-multi-space',
          domains: ['core'],
          coordinatorRole: RoleId('legacy-coord'),
          revision: 1,
        })
        await roles.table('records').put(RoleId('legacy-r'), {
          id: RoleId('legacy-r'),
          circleId: CircleId('legacy-c'),
          name: 'Legacy Role',
          purpose: 'Operate',
          accountabilities: ['ops'],
        })
        await roles.close()
        await circles.close()
      } finally {
        await seedCtx.fiber.dispose()
      }
      return media
    }

    // Single non-archived Space: backfills deterministically into space-primary only.
    const singleMedia = await seedLegacy()
    const singleCtx = new Context()
    try {
      await mountMemoryStorageDomain(singleCtx, { media: singleMedia })
      singleCtx.provide('humanInbox', { post: async () => ({ id: 'item-1' }) } as never)
      singleCtx.provide('spaceRegistry', {
        listSpaces: () => [{ id: 'archived-space', archived: true }, { id: 'space-primary', archived: false }],
      } as never)
      let activeSpaceId = 'space-primary'
      singleCtx.provide('localOrganizationSpace', {
        readOwner: () => ({ kind: 'space-member', spaceId: activeSpaceId, principalId: 'owner-1' }),
      } as never)
      await singleCtx.plugin(createOrgPlugin({ clock: systemClock }), Config({ ownerPrincipal: '$local' }))

      expect(singleCtx.org.circle(CircleId('legacy-c'))?.spaceId).toBe('space-primary')
      expect(singleCtx.org.role(RoleId('legacy-r'))?.spaceId).toBe('space-primary')

      activeSpaceId = 'space-other'
      expect(singleCtx.org.circle(CircleId('legacy-c'))).toBeUndefined()
      expect(singleCtx.org.role(RoleId('legacy-r'))).toBeUndefined()
    } finally {
      await singleCtx.fiber.dispose()
    }

    // Multiple non-archived Spaces: refuses to guess firstActive so records never leak to the wrong Space.
    const multiMedia = await seedLegacy()
    const multiCtx = new Context()
    try {
      await mountMemoryStorageDomain(multiCtx, { media: multiMedia })
      multiCtx.provide('humanInbox', { post: async () => ({ id: 'item-2' }) } as never)
      multiCtx.provide('spaceRegistry', {
        listSpaces: () => [{ id: 'space-primary', archived: false }, { id: 'space-other', archived: false }],
      } as never)
      multiCtx.provide('localOrganizationSpace', {
        readOwner: () => ({ kind: 'space-member', spaceId: 'space-primary', principalId: 'owner-1' }),
      } as never)
      await multiCtx.plugin(createOrgPlugin({ clock: systemClock }), Config({ ownerPrincipal: '$local' }))

      expect(multiCtx.org.circle(CircleId('legacy-c'))).toBeUndefined()
      expect(multiCtx.org.role(RoleId('legacy-r'))).toBeUndefined()
    } finally {
      await multiCtx.fiber.dispose()
    }
  })
})
