import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { RequisitionInvalid } from '../src/index.ts'
import { assistant, circle, otherCircle, setup, standingDraft, type Harness } from './harness.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof setup>): Promise<Harness> => {
  const h = await setup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const DAY = 86_400_000
const noon = Date.parse('2026-11-10T12:00:00.000Z')

describe('capability-gap intake', () => {
  it('records each gap once and lets the workforce resident draft from it', async () => {
    const h = await boot({ withGapSource: true })
    h.gaps.current = [
      { id: 'call-1', taskRef: 'task-1', circleId: circle, skills: ['rust', 'sql'] },
      { id: 'call-2', taskRef: 'task-2', circleId: otherCircle, skills: [] },
    ]
    const first = await h.workforce.scanCapabilityGaps()
    expect(first.recorded.map(signal => signal.id)).toEqual(['gap:call-1', 'gap:call-2'])
    expect(first.recorded[0]).toMatchObject({
      kind: 'capability-gap', circleId: circle, state: 'open', detail: 'No bids for task task-1; required skills: rust, sql',
    })
    expect(first.recorded[1]?.detail).toBe('No bids for task task-2; required skills: none')
    expect((await h.workforce.scanCapabilityGaps()).recorded).toEqual([])
    const requisition = await h.workforce.draftRequisition(assistant, standingDraft({ signalId: 'gap:call-1' }))
    expect(h.workforce.signals().find(signal => signal.id === 'gap:call-1'))
      .toMatchObject({ state: 'drafted', requisitionId: requisition.id })
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ signalId: 'gap:call-1' })))
      .rejects.toBeInstanceOf(RequisitionInvalid)
    await expect(h.workforce.draftRequisition(assistant, standingDraft({ signalId: 'gap:none' }))).rejects.toThrow(/not open/)
    expect(h.workforce.requisitions()).toHaveLength(1)
  })

  it('refuses a scan when no source is loaded', async () => {
    const h = await boot()
    await expect(h.workforce.scanCapabilityGaps()).rejects.toMatchObject({ code: 'invalid' })
  })

  it('scans on the configured interval and logs a failed scan', async () => {
    const h = await boot({ withGapSource: true })
    h.gaps.current = [{ id: 'call-1', taskRef: 'task-1', circleId: circle, skills: [] }]
    await h.clock.advance(15 * 60_000)
    expect(h.workforce.signals().map(signal => signal.id)).toEqual(['gap:call-1'])
    await h.workforce.close()
    await h.clock.advance(15 * 60_000)
    expect(h.warnings).toEqual([])
    const failing = await boot({ withGapSource: true })
    failing.gaps.current = [{ id: 'x', taskRef: 't', circleId: circle, skills: [] }]
    await failing.workforce.close()
    const broken = await boot({ withGapSource: true })
    Object.defineProperty(broken.gaps, 'current', { get: () => { throw new Error('market offline') } })
    await broken.clock.advance(15 * 60_000)
    expect(broken.warnings).toEqual(['workforce: capability-gap scan failed: Error: market offline'])
  })
})

describe('overload intake', () => {
  it('raises one signal when load stays above the threshold for three consecutive days', async () => {
    const h = await boot()
    expect((await h.workforce.recordLoad(circle, 5, noon)).recorded).toEqual([])
    expect((await h.workforce.recordLoad(circle, 5, noon + DAY)).recorded).toEqual([])
    const third = await h.workforce.recordLoad(circle, 6, noon + 2 * DAY)
    expect(third.recorded).toHaveLength(1)
    expect(third.recorded[0]).toMatchObject({
      id: `overload:circle-1:${String(Math.floor(noon / DAY))}`, kind: 'overload', circleId: circle, state: 'open',
      detail: 'Active threads per member stayed above 4 for 3 days',
    })
    expect((await h.workforce.recordLoad(circle, 6, noon + 3 * DAY)).recorded).toEqual([])
    expect((await h.workforce.recordLoad(circle, 6, noon + 3 * DAY + 1000)).recorded).toEqual([])
    expect(h.workforce.signals()).toHaveLength(1)
  })

  it('does not count a day at the threshold, a gap day, or another circle', async () => {
    const h = await boot()
    await h.workforce.recordLoad(circle, 5, noon)
    await h.workforce.recordLoad(circle, 4, noon + DAY)
    expect((await h.workforce.recordLoad(circle, 5, noon + 2 * DAY)).recorded).toEqual([])
    await h.workforce.recordLoad(circle, 5, noon + 4 * DAY)
    await h.workforce.recordLoad(otherCircle, 9, noon + 5 * DAY)
    expect((await h.workforce.recordLoad(circle, 5, noon + 5 * DAY)).recorded).toEqual([])
    expect(h.workforce.signals()).toEqual([])
  })

  it('keeps the day\'s peak, accepts samples out of order, and starts a new signal after a broken streak', async () => {
    const h = await boot({ limits: { overloadDays: 2 } })
    await h.workforce.recordLoad(circle, 9, noon)
    await h.workforce.recordLoad(circle, 1, noon + 1000)
    const second = await h.workforce.recordLoad(circle, 5, noon + DAY)
    expect(second.recorded).toHaveLength(1)
    await h.workforce.recordLoad(circle, 5, noon + 3 * DAY)
    const again = await h.workforce.recordLoad(circle, 5, noon + 4 * DAY)
    expect(again.recorded).toHaveLength(1)
    expect(h.workforce.signals().map(signal => signal.id)).toEqual([
      `overload:circle-1:${String(Math.floor(noon / DAY) + 3)}`, `overload:circle-1:${String(Math.floor(noon / DAY))}`,
    ])
  })

  it.each([
    [circle, -1, noon], [circle, Number.NaN, noon], [circle, Number.POSITIVE_INFINITY, noon], [circle, 1, Number.NaN],
  ])('rejects load sample %s %s %s', async (id, load, at) => {
    const h = await boot()
    await expect(h.workforce.recordLoad(id, load, at)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('rejects a sample for an unknown circle', async () => {
    const h = await boot()
    await expect(h.workforce.recordLoad(CircleId('missing'), 1, noon)).rejects.toThrow(/does not exist/)
  })
})
