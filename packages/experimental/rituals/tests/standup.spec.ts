import { afterEach, describe, expect, it } from 'vitest'
import { alice, bob, boot, circleOf, contexts, DAY, human, START } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('daily stand-up', () => {
  it('runs on ten consecutive working days under the fake clock without any call', async () => {
    const h = await boot()
    const circle = await circleOf(h)
    const ritual = await h.rituals.defineFromTemplate('standup', { circleId: circle.id })
    expect(ritual.participants).toEqual([alice, bob, human])
    expect(ritual.facilitator).toEqual(alice)

    await h.clock.advanceTo(new Date(START.getTime() + 14 * DAY))

    const runs = h.rituals.runs(ritual.id)
    expect(runs.map(run => new Date(run.scheduledFor).toISOString().slice(0, 10))).toEqual([
      '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13',
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20',
    ])
    for (const run of runs) {
      expect(run.state).toBe('delivered')
      expect(run.phases.map(phase => [phase.name, phase.dueAt - run.scheduledFor])).toEqual([['write', 0], ['collect', 30 * 60_000]])
      expect(run.phases.every(phase => phase.deliveredAt !== undefined)).toBe(true)
      expect(run.phases[0]?.deliveries.map(entry => entry.outcome)).toEqual(['delivered', 'delivered', 'delivered'])
      expect(run.page).toContain('Daily stand-up 2026-11-')
    }
    expect(h.events).toHaveLength(30)
    expect(h.events.every(event => event.kind === 'routine' && event.trust === 'internal' && event.origin.source === 'rituals')).toBe(true)
    expect(h.events[0]?.payload).toEqual([{ type: 'text', text: expect.stringContaining('exactly 3 lines') }])
    expect(h.posts.filter(post => post.kind === 'reminder')).toHaveLength(10)
    expect(h.rituals.nextOccurrence(ritual.id)).toBe(Date.parse('2026-11-23T09:30:00Z'))
    expect(h.reported).toEqual([])
  })

  it('collects blockers after the configured delay, not before', async () => {
    const h = await boot({ config: { facilitatorDelayMinutes: 45 } })
    const circle = await circleOf(h)
    const ritual = await h.rituals.defineFromTemplate('standup', { circleId: circle.id })
    await h.clock.advanceTo(new Date('2026-11-09T09:30:00Z'))
    expect(h.events).toHaveLength(2)
    await h.clock.advanceTo(new Date('2026-11-09T10:14:59Z'))
    expect(h.events).toHaveLength(2)
    expect(h.rituals.runs(ritual.id)[0]?.state).toBe('open')
    await h.clock.advanceTo(new Date('2026-11-09T10:15:00Z'))
    expect(h.events).toHaveLength(3)
    expect(h.events[2]?.payload).toEqual([{ type: 'text', text: expect.stringContaining('turn each blocker into a task') }])
    expect(h.rituals.runs(ritual.id)[0]?.state).toBe('delivered')
  })
})
