import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, FiberState } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import { RoleId, type Circle, type OrgService } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { TaskMarketService } from '@moonweaveai/dsh-experimental-task-market'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { DutyAdmissionHook, DutyService, TriggerEvent } from '@moonweaveai/dsh-experimental-duty'
import { TriggerEventId } from '@moonweaveai/dsh-experimental-duty'
import { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  Config, apply, createWorkforcePlugin, credentialGrantDomainSpec, experimentDomainSpec, inject, name,
  requisitionDomainSpec, scorecardDomainSpec,
  offboardingDomainSpec, workforceRecordDomainSpec, workforceReviewSessionDomainSpec,
} from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function host(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const circle: Circle = { id: CircleId('c'), name: 'C', purpose: 'p', domains: [], coordinatorRole: RoleId('r') }
  const org: Pick<OrgService, 'circle' | 'coordinatorOf' | 'roles' | 'role'> = {
    role: () => undefined, roles: () => [], circle: () => circle,
    coordinatorOf: () => ({ kind: 'human', principal: 'owner' }),
  }
  ctx.provide('org', org)
  ctx.provide('humanInbox', {} as HumanInboxService)
  ctx.provide('residents', { registerAdmissionPrecondition: () => () => undefined } as Partial<ResidentService> as ResidentService)
  return ctx
}

describe('workforce plugin', () => {
  it('keeps domains readable until dependent cleanup finishes during service withdrawal', async () => {
    const ctx = await host()
    const clock = createFakeClock(new Date(0))
    const provider = await ctx.plugin(createWorkforcePlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const finished = Promise.withResolvers<undefined>()
    await ctx.inject(['workforce'], (scope) => {
      const workforce = scope.workforce
      scope.effect(() => async () => {
        entered.resolve(undefined)
        await release.promise
        expect(workforce.requisitions()).toEqual([])
        expect(workforce.records()).toEqual([])
        finished.resolve(undefined)
      })
    })
    let disposed = false
    const disposing = provider.dispose().then(() => { disposed = true })
    try {
      await entered.promise
      expect(disposed).toBe(false)
      expect(ctx.get('workforce')).toBeUndefined()
    } finally {
      release.resolve(undefined)
      await disposing
    }
    await finished.promise
    expect(disposed).toBe(true)
  })

  it('exports its name, injected services, and defaults', () => {
    expect(name).toBe('workforce')
    expect(inject).toEqual(['storageDomain', 'humanInbox', 'org', 'residents'])
    expect(Config({ ownerPrincipal: 'owner' })).toEqual({
      ownerPrincipal: 'owner', dormancyRetentionDays: 45, temporaryMaxDays: 14, temporaryMaxDailyCostUsd: 5,
      probationPassRate: 0.75, maxHiresPerWeek: 2, maxHeadcountPerCircle: 12, overloadThreadsPerMember: 4,
      overloadDays: 3, gapScanMinutes: 15, scorecardPeriodDays: 14, scorecardCheckMinutes: 60, scorecardMinMissedMetrics: 2,
      scorecardImprovementPeriods: 2,
      scorecardSourceTimeoutSeconds: 30, scorecardMinFirstPassAcceptance: 0.6,
      scorecardMaxCostPerAcceptedTaskUsd: 5, scorecardMinDeadlineAdherence: 0.7,
      scorecardMinUsefulProactiveRate: 0.6, scorecardMinPeerFeedback: 0.5,
      scorecardMaxSafetyEvents: 0, scorecardMinWeeklyActivations: 1,
      experimentDays: 7, experimentCheckMinutes: 60, experimentLedgerLimit: 4096, experimentMaxAssignments: 4096,
      experimentMinSample: 2,
    })
  })

  it.each<[string, Record<string, unknown>]>([
    ['a missing owner', {}],
    ['a blank owner', { ownerPrincipal: '' }],
    ['a pass rate above 1', { ownerPrincipal: 'o', probationPassRate: 1.5 }],
    ['zero hires per week', { ownerPrincipal: 'o', maxHiresPerWeek: 0 }],
    ['a fractional retention', { ownerPrincipal: 'o', dormancyRetentionDays: 1.5 }],
    ['a scorecard rate above 1', { ownerPrincipal: 'o', scorecardMinPeerFeedback: 1.5 }],
    ['more missed metrics than metrics', { ownerPrincipal: 'o', scorecardMinMissedMetrics: 8 }],
    ['a source timeout above a day', { ownerPrincipal: 'o', scorecardSourceTimeoutSeconds: 86_401 }],
    ['a zero scorecard period', { ownerPrincipal: 'o', scorecardPeriodDays: 0 }],
    ['zero experiment days', { ownerPrincipal: 'o', experimentDays: 0 }],
    ['a zero ledger limit', { ownerPrincipal: 'o', experimentLedgerLimit: 0 }],
    ['an experiment check past seven days', { ownerPrincipal: 'o', experimentCheckMinutes: 10_081 }],
    ['a zero minimum sample', { ownerPrincipal: 'o', experimentMinSample: 0 }],
  ])('rejects %s at load', (_name, input) => {
    expect(() => Config(input as never)).toThrow()
  })

  it('provides ctx.workforce through createWorkforcePlugin and closes on dispose', async () => {
    const ctx = await host()
    const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
    await ctx.plugin(createWorkforcePlugin({ clock, ids: () => 'x' }), Config({ ownerPrincipal: 'owner' }))
    expect(ctx.workforce.records()).toEqual([])
    const workforce = ctx.workforce
    await ctx.fiber.dispose()
    await expect(workforce.scanCapabilityGaps()).rejects.toMatchObject({ code: 'closed' })
  })

  it('starts through apply with random ids and the system clock', async () => {
    const ctx = await host()
    await apply(ctx, Config({ ownerPrincipal: 'owner' }))
    expect(ctx.workforce.requisitions()).toEqual([])
    expect(createWorkforcePlugin({ clock: createFakeClock(new Date(0)) })).toMatchObject({ name, inject })
  })

  it('assigns the next trial version before a duty trigger is delivered', async () => {
    const ctx = await host()
    const clock = createFakeClock(new Date(0))
    const provider = await ctx.plugin(createWorkforcePlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
    let hook: DutyAdmissionHook | undefined
    let removed = false
    const duties = {
      beforeDelivery(next: DutyAdmissionHook) {
        hook = next
        return () => { removed = true }
      },
    } as DutyService
    ctx.provide('duties', duties)
    for (let step = 0; step < 20 && hook === undefined; step += 1) await Promise.resolve()
    expect(hook).toBeTypeOf('function')
    const event: TriggerEvent = {
      id: TriggerEventId('event-1'), kind: 'feed', origin: { source: 'test' }, trust: 'verified',
      dedupeKey: 'event-1', occurredAt: new Date(5), payload: [],
    }
    await expect(hook?.({
      residentId: ResidentId('resident-1'), dutyId: DutyId('duty-1'), event,
    })).resolves.toBeUndefined()
    await provider.dispose()
    expect(removed).toBe(true)
  })

  it('scans the task market for gaps when it is loaded and reads none when it is not', async () => {
    const ctx = await host()
    const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
    await ctx.plugin(createWorkforcePlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
    await clock.advance(15 * 60_000)
    expect(ctx.workforce.signals()).toEqual([])
    const market: Pick<TaskMarketService, 'capabilityGaps'> = {
      capabilityGaps: () => [{ id: 'call-1', taskRef: 'task-1', circleId: CircleId('c'), skills: ['go'] }] as never,
    }
    ctx.provide('taskMarket', market as TaskMarketService)
    await clock.advance(15 * 60_000)
    expect(ctx.workforce.signals().map(signal => signal.id)).toEqual(['gap:call-1'])
  })

  it('closes a domain whose layout check fails', async () => {
    const ctx = await host()
    let closed = 0
    const stub = {
      transaction: () => Promise.reject(new Error('unsupported layout')),
      close: () => { closed += 1; return Promise.resolve(undefined) },
    } as never
    ctx.storageDomain.open = () => Promise.resolve(stub)
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('unsupported layout')
    expect(closed).toBe(1)
  })

  it('provides ctx.scorecards, scores on its timer, and withdraws it on dispose', async () => {
    const ctx = await host()
    const clock = createFakeClock(new Date('2026-11-12T09:00:00.000Z'))
    await ctx.plugin(createWorkforcePlugin({ clock }), Config({ ownerPrincipal: 'owner' }))
    const scorecards = ctx.scorecards
    const experiments = ctx.experiments
    expect(scorecards.cards(ResidentId('nobody'))).toEqual([])
    expect(experiments.list()).toEqual([])
    const measured = await scorecards.measure(ResidentId('nobody'), { from: 0, to: 1 })
    expect(measured).toHaveLength(7)
    expect(measured.every(item => item.status === 'no-source')).toBe(true)
    await clock.advance(60 * 60_000)
    expect(await scorecards.run()).toMatchObject({ applied: [], failed: [] })
    await ctx.fiber.dispose()
    await expect(scorecards.run()).rejects.toMatchObject({ code: 'closed' })
    await expect(scorecards.measure(ResidentId('nobody'), { from: 0, to: 1 })).rejects.toMatchObject({ code: 'closed' })
    expect(() => { experiments.list() }).toThrow(/closed/)
  })

  it('releases the scorecard and workforce domains when the experiment domain cannot be opened', async () => {
    const ctx = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = (spec, migration) => {
      return spec.name === experimentDomainSpec.name ? Promise.reject(new Error('experiment open failed')) : real(spec, migration)
    }
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('experiment open failed')
    ctx.storageDomain.open = real
    for (const spec of [
      requisitionDomainSpec, workforceRecordDomainSpec, scorecardDomainSpec, credentialGrantDomainSpec, experimentDomainSpec,
    ]) {
      const domain = await real(spec)
      await domain.close()
    }
  })

  it('releases the earlier domains when the credential grant domain cannot be opened', async () => {
    const ctx = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    const opened: Parameters<typeof real>[0][] = []
    ctx.storageDomain.open = (spec, migration) => {
      if (spec.name === credentialGrantDomainSpec.name) return Promise.reject(new Error('grant open failed'))
      opened.push(spec)
      return real(spec, migration)
    }
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('grant open failed')
    ctx.storageDomain.open = real
    expect(opened).toHaveLength(4)
    for (const spec of opened) await (await real(spec)).close()
  })

  it('releases both workforce domains when the scorecard domain cannot be opened', async () => {
    const ctx = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = (spec, migration) => {
      return spec.name === scorecardDomainSpec.name ? Promise.reject(new Error('scorecard open failed')) : real(spec, migration)
    }
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('scorecard open failed')
    ctx.storageDomain.open = real
    for (const spec of [requisitionDomainSpec, workforceRecordDomainSpec, scorecardDomainSpec]) {
      const domain = await real(spec)
      await domain.close()
    }
  })

  it('stays mounted and reports when offboarding orchestration cannot start', async () => {
    const ctx = await host()
    const errors = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    for (const name of ['workforceOffboardingHost', 'budget', 'duties']) {
      ctx.provide(name as never, { registerLifecycleAdmission: () => () => undefined, beforeDelivery: () => () => undefined } as never)
    }
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = (spec, migration) => spec.name === offboardingDomainSpec.name
      ? Promise.reject(new Error('offboarding open failed')) : real(spec, migration)
    const fiber = await ctx.plugin(createWorkforcePlugin({ clock: createFakeClock(new Date(0)) }), Config({ ownerPrincipal: 'owner' }))
    expect(fiber.state).toBe(FiberState.ACTIVE)
    expect(ctx.get('workforceAdmission')).toBeDefined()
    expect(errors.mock.calls.flat().join(' ')).toContain('offboarding open failed')
  })

  it('releases both workforce domains when the review session domain cannot be opened', async () => {
    const ctx = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = (spec, migration) => spec.name === workforceReviewSessionDomainSpec.name
      ? Promise.reject(new Error('review session open failed')) : real(spec, migration)
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('review session open failed')
    ctx.storageDomain.open = real
    for (const spec of [requisitionDomainSpec, workforceRecordDomainSpec, workforceReviewSessionDomainSpec]) {
      const domain = await real(spec)
      await domain.close()
    }
  })

  it('closes the first domain when the second cannot be opened, and leaves the layouts usable', async () => {
    const ctx = await host()
    const real = ctx.storageDomain.open.bind(ctx.storageDomain)
    let opened = 0
    ctx.storageDomain.open = (spec, migration) => {
      opened += 1
      return opened === 2 ? Promise.reject(new Error('open failed')) : real(spec, migration)
    }
    await expect(apply(ctx, Config({ ownerPrincipal: 'owner' }))).rejects.toThrow('open failed')
    ctx.storageDomain.open = real
    const domain = await real(requisitionDomainSpec)
    expect(domain.name).toBe('requisition')
    await domain.close()
    const records = await real(workforceRecordDomainSpec)
    expect(records.name).toBe('workforce_record')
    await records.close()
  })
})
