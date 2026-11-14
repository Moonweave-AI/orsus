import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { OrgRegistry, assignmentDomainSpec, circleDomainSpec, decisionRecordDomainSpec, roleDomainSpec }
  from '@moonweaveai/dsh-experimental-org'
import { OffboardingSeatHandoffs } from '../src/offboarding-handoffs.ts'
import type { OffboardingWorkId, OffboardingWorkRevision } from '../src/offboarding.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })
async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(new Date('2026-11-13T00:00:00Z'))
  await mountMemoryStorageDomain(ctx)
  const domains = {
    circle: await ctx.storageDomain.open(circleDomainSpec), role: await ctx.storageDomain.open(roleDomainSpec),
    assignment: await ctx.storageDomain.open(assignmentDomainSpec), decision: await ctx.storageDomain.open(decisionRecordDomainSpec),
  }
  let ids = 0
  const org = new OrgRegistry(domains, { clock, ids: () => String(++ids), ownerPrincipal: 'owner',
    inbox: { post: async () => { throw new Error('unexpected inbox post') } } })
  const resident = ResidentId('resident')
  for (const name of ['one', 'two']) {
    const circle = await org.createCircle({ name, purpose: 'work', domains: [] })
    await org.createRole({ id: circle.coordinatorRole, circleId: circle.id, name: 'coordinator', purpose: 'lead', accountabilities: [] })
    await org.assign(circle.coordinatorRole, { kind: 'agent', resident })
    const role = await org.createRole({ circleId: circle.id, name: 'other', purpose: 'other', accountabilities: [] })
    await org.assign(role.id, { kind: 'human', principal: 'other' })
  }
  const handoffs = new OffboardingSeatHandoffs(org)
  return { clock, org, resident, handoffs }
}

describe('organization seats in offboarding', () => {
  it('captures all circles and transfers each seat through real org CAS with replay protection', async () => {
    const h = await fixture()
    const work = h.handoffs.work(h.resident)
    expect(work).toHaveLength(2)
    await h.clock.advance(1)
    const to = { kind: 'human' as const, principal: 'successor' }
    for (const seat of work) {
      await h.handoffs.transfer(seat, h.resident, to)
      await h.handoffs.transfer(seat, h.resident, to)
    }
    expect(h.handoffs.work(h.resident)).toEqual([])
    for (const circle of h.org.circles()) expect(h.org.coordinatorOf(circle.id)).toEqual(to)
  })

  it('excludes closed seats and rejects stale or malformed persisted CAS tokens without changing ownership', async () => {
    const h = await fixture()
    const seat = h.handoffs.work(h.resident)[0]!
    await h.clock.advance(1)
    const circle = h.org.circles()[0]!
    await h.org.endAssignment(circle.coordinatorRole)
    expect(h.handoffs.work(h.resident)).toHaveLength(1)
    const to = { kind: 'human' as const, principal: 'successor' }
    await expect(h.handoffs.transfer(seat, h.resident, to)).rejects.toMatchObject({ code: 'assignment-invalid' })
    for (const item of [
      { ...seat, kind: 'task' as const }, { ...seat, id: '' as OffboardingWorkId },
      { ...seat, revision: 'bad' as OffboardingWorkRevision }, { ...seat, revision: '9999999999999999999' as OffboardingWorkRevision },
    ]) {
      await expect(h.handoffs.transfer(item, h.resident, to)).rejects.toMatchObject({ stage: 'seat-inventory' })
    }
  })
})
