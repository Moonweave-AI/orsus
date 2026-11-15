/** Simulated G3 stand-up leg: three circles and eight residents over ten working days under a fake clock. */

import { afterEach, describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { boot, contexts, DAY, human, START } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const circles = [
  { name: 'Intelligence', members: ['analyst', 'knowledge'] },
  { name: 'Product engineering', members: ['pm', 'engineer', 'reviewer'] },
  { name: 'Knowledge and operations', members: ['librarian', 'workforce', 'chief'] },
] as const

describe('G3 (simulated): unattended stand-ups for three circles', () => {
  it('delivers ten working days of stand-ups to all eight residents with no call after setup', async () => {
    const h = await boot()
    for (const circle of circles) for (const id of circle.members) h.known.add(id)
    const rituals = []
    for (const config of circles) {
      const circle = await h.ctx.org.createCircle({ name: config.name, purpose: config.name, domains: [config.name] })
      await h.ctx.org.createRole({
        id: circle.coordinatorRole, circleId: circle.id, name: 'Coordinator', purpose: 'Coordinate', accountabilities: ['plan'],
      })
      const [lead, ...rest] = config.members.map((id): MemberRef => ({ kind: 'agent', resident: ResidentId(id) }))
      await h.ctx.org.assign(circle.coordinatorRole, lead!)
      for (const [index, member] of rest.entries()) {
        const role = await h.ctx.org.createRole({
          circleId: circle.id, name: `Member ${index}`, purpose: 'Deliver', accountabilities: ['deliver'],
        })
        await h.ctx.org.assign(role.id, member)
      }
      const reviewerRole = await h.ctx.org.createRole({ circleId: circle.id, name: 'Owner seat', purpose: 'Oversee', accountabilities: ['oversee'] })
      await h.ctx.org.assign(reviewerRole.id, human)
      rituals.push(await h.rituals.defineFromTemplate('standup', { circleId: circle.id }))
    }

    // Setup ends here: only the clock moves for the next two weeks.
    await h.clock.advanceTo(new Date(START.getTime() + 14 * DAY))

    const days = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13',
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']
    for (const ritual of rituals) {
      const runs = h.rituals.runs(ritual.id)
      expect(runs.map(run => new Date(run.scheduledFor).toISOString().slice(0, 10))).toEqual(days)
      expect(runs.every(run => run.state === 'delivered')).toBe(true)
    }
    const residentEvents = h.events.filter(event => event.kind === 'routine')
    expect(residentEvents.length).toBeGreaterThanOrEqual(8 * days.length)
    const recipients = new Set(residentEvents.flatMap(event => event.targets ?? []))
    expect(recipients.size).toBe(8)
    expect(h.events.every(event => event.trust === 'internal' && event.origin.source === 'rituals')).toBe(true)
    expect(h.reported).toEqual([])
  })
})
