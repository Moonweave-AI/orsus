import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import { RitualEngine } from '../src/service.ts'
import { ritualDomainSpec } from '../src/schema.ts'
import { Config, RitualId, RitualInvalid, apply, createRitualsPlugin, inject, name } from '../src/index.ts'
import { boot, contexts, START } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function bare(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const post = vi.fn()
  ctx.provide('humanInbox', { post, decide: vi.fn(), get: vi.fn(), list: vi.fn(), audit: vi.fn(), onChange: vi.fn() })
  ctx.provide('duties', { registerSource: vi.fn(), deliver: vi.fn(), ledger: vi.fn(), pause: vi.fn(), resume: vi.fn(), isPaused: vi.fn(), setTriageHandler: vi.fn(), registerLifecycleAdmission: vi.fn() })
  ctx.provide('residents', {
    provision: vi.fn(), get: vi.fn(), list: vi.fn(), amendCharter: vi.fn(), openThread: vi.fn(), threads: vi.fn(),
    archive: vi.fn(), reactivate: vi.fn(), registerCharterResolver: vi.fn(), onChange: vi.fn(),
    registerAdmissionPrecondition: vi.fn(),
  })
  const clock = createFakeClock(START)
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: 'owner' }))
  return ctx
}

describe('plugin wiring', () => {
  it('declares the service name, injected services, and defaults', () => {
    expect(name).toBe('rituals')
    expect(inject).toEqual(['storageDomain', 'humanInbox', 'duties', 'org', 'residents'])
    expect(Config({ ownerPrincipal: 'owner' })).toEqual({
      ownerPrincipal: 'owner', defaultTimeZone: 'UTC', standupLines: 3, facilitatorDelayMinutes: 30, sprintWeeks: 2,
      standupTime: '09:30', weeklyReviewTime: '16:00', monthlyObjectivesTime: '10:00', sprintPlanningTime: '10:00',
      sprintReviewTime: '15:00', retroTime: '16:00', catchUpMinutes: 60, maxParticipants: 24,
    })
    expect(() => Config({} as never)).toThrow()
    expect(() => Config({ ownerPrincipal: '' })).toThrow()
    expect(() => Config({ ownerPrincipal: 'o', standupTime: '9:30' })).toThrow()
    expect(() => Config({ ownerPrincipal: 'o', standupLines: 0 })).toThrow()
  })

  it('starts from the module plugin over the system clock', async () => {
    const ctx = await bare()
    await ctx.plugin({ name, inject, Config, apply }, Config({ ownerPrincipal: 'owner' }))
    expect(ctx.rituals.templates()).toHaveLength(7)
    const ritual = await ctx.rituals.define({
      kind: 'standup', schedule: { kind: 'manual' }, participants: [{ kind: 'human', principal: 'ada' }],
      facilitator: { kind: 'human', principal: 'ada' }, pageTemplate: 'x',
    })
    expect(ritual.id.length).toBeGreaterThan(0)
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
  })

  it('rejects a blank owner and an invalid zone before opening the domain', async () => {
    const ctx = await bare()
    const clock = createFakeClock(START)
    await expect(ctx.plugin(createRitualsPlugin({ clock }), Config({ ownerPrincipal: ' ' }))).rejects.toBeInstanceOf(RitualInvalid)
    await expect(ctx.plugin(createRitualsPlugin({ clock }), Config({ ownerPrincipal: 'owner', defaultTimeZone: 'Mars/Base' })))
      .rejects.toBeInstanceOf(RitualInvalid)
    const domain = await ctx.storageDomain.open(ritualDomainSpec)
    await domain.close()
  })

  it('rejects a backend without atomic batches and releases the domain', async () => {
    const ctx = await bare()
    const facet = ctx.storage.backend.get('memory').kv
    if (facet === undefined) throw new Error('memory backend has no kv facet')
    const open = facet.open.bind(facet)
    vi.spyOn(facet, 'open').mockImplementationOnce(async (descriptor) => {
      const unit = await open(descriptor)
      return {
        loadAll: unit.loadAll.bind(unit),
        putRecord: unit.putRecord.bind(unit),
        deleteRecord: unit.deleteRecord.bind(unit),
        setGlobal: unit.setGlobal.bind(unit),
        close: unit.close.bind(unit),
      }
    })
    const clock = createFakeClock(START)
    await expect(ctx.plugin(createRitualsPlugin({ clock }), Config({ ownerPrincipal: 'owner' }))).rejects.toMatchObject({ code: 'atomic-unsupported' })
    const domain = await ctx.storageDomain.open(ritualDomainSpec)
    await domain.close()
  })

  it('reports an invalid stored ritual and starts the other rituals', async () => {
    const ctx = await bare()
    const clock = createFakeClock(START)
    const domain = await ctx.storageDomain.open(ritualDomainSpec)
    const base = {
      kind: 'standup' as const, participants: [{ kind: 'human' as const, principal: 'ada' }],
      facilitator: { kind: 'human' as const, principal: 'ada' }, pageTemplate: 'x',
      facilitatorDelayMinutes: 0, enabled: true, createdAt: START.getTime(),
    }
    const bad = RitualId('bad')
    const good = RitualId('good')
    await domain.transaction((tx) => {
      tx.table('rituals').put(bad, { ...base, id: bad, schedule: {
        kind: 'every-weeks', time: '09:30', timeZone: 'UTC', weekday: 1, intervalWeeks: 2, anchorDate: '2026-02-30',
      } })
      tx.table('rituals').put(good, { ...base, id: good, schedule: {
        kind: 'weekly', time: '09:30', timeZone: 'UTC', weekdays: [1],
      } })
    })
    await domain.close()
    const report = vi.spyOn(ctx.logger, 'error').mockImplementation(() => undefined)
    await ctx.plugin(createRitualsPlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid' }))
    expect(clock.pendingTimers).toBe(1)
    await clock.advanceTo(new Date('2026-11-09T09:30:00Z'))
    expect(ctx.rituals.runs(good)[0]?.state).toBe('delivered')
    expect(ctx.rituals.runs(bad)).toEqual([])
    expect(ctx.rituals.ritual(bad)).toBeDefined()
  })

  it('closes an engine and its armed timers when recovery fails during start', async () => {
    const ctx = await bare()
    const clock = createFakeClock(START)
    const recover = RitualEngine.prototype.recover
    vi.spyOn(RitualEngine.prototype, 'recover').mockImplementationOnce(async function (this: RitualEngine) {
      await this.define({
        kind: 'standup', schedule: { kind: 'weekly', time: '09:30', timeZone: 'UTC', weekdays: [1] },
        participants: [{ kind: 'human', principal: 'ada' }], facilitator: { kind: 'human', principal: 'ada' }, pageTemplate: 'x',
      })
      await recover.call(this)
      expect(clock.pendingTimers).toBe(1)
      throw new RitualInvalid('recovery interrupted')
    })
    await expect(ctx.plugin(createRitualsPlugin({ clock }), Config({ ownerPrincipal: 'owner' })))
      .rejects.toBeInstanceOf(RitualInvalid)
    expect(clock.pendingTimers).toBe(0)
    await clock.advanceTo(new Date('2026-11-09T10:00:00Z'))
    expect(ctx.humanInbox.post).not.toHaveBeenCalled()
    const domain = await ctx.storageDomain.open(ritualDomainSpec)
    await domain.close()
  })

  it('boots the harness with the default configuration', async () => {
    const h = await boot()
    expect(h.rituals.templates()).toHaveLength(7)
  })
})
