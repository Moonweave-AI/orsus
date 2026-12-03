/** Multi-Space isolation for circles and roles in OrgRegistry. */

import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { Config, createOrgPlugin, OrgCircleNotFound, OrgInvalid } from '../src/index.ts'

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

      // Switch back to Space #1: only Space #1 circles and roles appear.
      activeSpaceId = 'space-1'
      expect(ctx.org.circles().map(circle => circle.id)).toEqual([c1.id])
      expect(ctx.org.circle(c2.id)).toBeUndefined()
      expect(ctx.org.role(r2.id)).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
