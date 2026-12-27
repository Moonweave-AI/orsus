import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  CharterRevisionConflict, DutyId, ResidentArchived, ResidentId, ResidentInputInvalid, ResidentLimitReached,
  ResidentNotFound, ResidentSessionUnbound, ResidentThreadsUnavailable, TopicKey,
} from '../src/index.ts'
import type { ResidentChange } from '../src/index.ts'
import * as residentPlugin from '../src/index.ts'
import { ResidentRegistry } from '../src/registry.ts'
import { charterRevisionKey, residentDomainSpec } from '../src/schema.ts'
import { acceptAllResolver } from './charter-fixtures.ts'
import { approval, boot, bootStorage, charterDraft, makeRoot, provisionRequest, retainProbation } from './harness.ts'
import { Config } from '../src/index.ts'

describe('brands', () => {
  it('return the string unchanged', () => {
    expect([ResidentId('r'), DutyId('d'), TopicKey('t')]).toEqual(['r', 'd', 't'])
  })
})

describe('provision, get, and list', () => {
  it('activates only a current enrollment from a passing probation and emits once', async () => {
    const booted = await boot(await makeRoot())
    const { ctx } = booted
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await retainProbation(booted, resident.id)
    const changes: ResidentChange[] = []
    ctx.residents.onChange((change) => { changes.push(change) })
    const settledAt = Date.now()
    await expect(ctx.residents.activateProbation(resident.id, settledAt)).resolves.toBe('activated')
    await expect(ctx.residents.activateProbation(resident.id, settledAt)).resolves.toBe('already-active')
    expect(ctx.residents.get(resident.id)).toMatchObject({ state: 'active', charterRevision: resident.charterRevision })
    expect(changes).toEqual([{ kind: 'activated', resident: ctx.residents.get(resident.id) }])

    await ctx.residents.archive(resident.id, { ...approval, requestId: 'archive-after-probation' })
    await expect(ctx.residents.activateProbation(resident.id, settledAt)).resolves.toBe('ineligible')
    const rehire = { ...approval, requestId: 'rehire-after-probation', at: new Date(settledAt + 1000) }
    await ctx.residents.reactivate(resident.id, { reason: 'Approved enrollment', approvedBy: rehire })
    await expect(ctx.residents.activateProbation(resident.id, settledAt)).resolves.toBe('ineligible')
    expect(ctx.residents.get(resident.id)?.state).toBe('active')
    await retainProbation(booted, resident.id)
    await ctx.residentControls.freezeResident(resident.id, 'Operator froze this enrollment')
    await expect(ctx.residents.activateProbation(resident.id, settledAt + 2000)).resolves.toBe('ineligible')
    await ctx.residentControls.releaseResident(resident.id, { ...approval, requestId: 'release-after-probation' })
    // The release itself activates the retained enrollment.
    await expect(ctx.residents.activateProbation(resident.id, settledAt + 2000)).resolves.toBe('already-active')
    expect(ctx.residents.get(resident.id)?.state).toBe('active')
    expect(changes.at(-1)).toEqual({ kind: 'activated', resident: ctx.residents.get(resident.id) })
    expect(ctx.residents.roleTitles(resident.id)).toBeUndefined()
    const remove = ctx.residents.registerRoleTitles(() => ['Editor'])
    expect(ctx.residents.roleTitles(resident.id)).toEqual(['Editor'])
    remove()
    await ctx.residentControls.freezeResident(resident.id, 'Operator froze an active agent')
    await expect(ctx.residents.activateProbation(resident.id, settledAt + 2000)).resolves.toBe('ineligible')
  })

  it('stores revision 1 with the approval and serves the resident with its charter', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T09:00:00.000Z') })
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    expect(resident).toMatchObject({
      name: 'Ada', state: 'active', charterRevision: 1, createdAt: Date.parse('2026-11-08T09:00:00.000Z'),
      charter: { residentId: resident.id, revision: 1, purpose: 'Keep the team informed about its field.' },
    })
    expect(resident).not.toHaveProperty('archivedAt')
    expect(ctx.residents.get(resident.id)).toEqual(resident)
    expect(ctx.residents.get(ResidentId('missing'))).toBeUndefined()
  })

  it('lists residents by creation time, then id', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T09:00:00.000Z') })
    const { ctx } = await boot(await makeRoot())
    const first = await ctx.residents.provision(provisionRequest('First'), approval)
    vi.setSystemTime(new Date('2026-11-08T09:05:00.000Z'))
    const sameTime = [
      await ctx.residents.provision(provisionRequest('TieB'), approval),
      await ctx.residents.provision(provisionRequest('TieC'), approval),
      await ctx.residents.provision(provisionRequest('TieA'), approval),
    ].map(resident => resident.id).sort()
    expect(ctx.residents.list().map(resident => resident.id)).toEqual([first.id, ...sameTime])
  })

  it('rejects invalid input without writing', async () => {
    const { ctx } = await boot(await makeRoot())
    const emptyName = await ctx.residents.provision(provisionRequest(''), approval).catch((error: unknown) => error)
    expect(emptyName).toBeInstanceOf(ResidentInputInvalid)
    expect(emptyName).toMatchObject({ code: 'input-invalid' })
    expect((emptyName as ResidentInputInvalid).issues.map(issue => issue.path)).toContain('name')
    await expect(ctx.residents.provision(provisionRequest('Ada'), { ...approval, at: new Date(Number.NaN) }))
      .rejects.toBeInstanceOf(ResidentInputInvalid)
    expect(ctx.residents.list()).toEqual([])
  })

  it('describes every issue of a rejected input', () => {
    const failure = new ResidentInputInvalid([{ path: '', message: 'bad' }, { path: 'charter.presetId', message: 'empty' }])
    expect(failure.message).toBe(
      'The resident input is invalid (2 issues): (input): bad; charter.presetId: empty. Nothing was written.',
    )
    expect(new ResidentInputInvalid([{ path: 'name', message: 'empty' }]).message).toContain('(1 issue)')
  })

  it('keeps unrelated fields out of the stored charter', async () => {
    const { ctx } = await boot(await makeRoot())
    const draft = { ...charterDraft(), extra: 'ignored' }
    const resident = await ctx.residents.provision({ name: 'Ada', charter: draft }, approval)
    expect(resident.charter).not.toHaveProperty('extra')
  })

  it('defaults new resident charters to an isolated persistent GUI desktop with host fallback unless overridden', async () => {
    const { ctx } = await boot(await makeRoot())
    const defaulted = await ctx.residents.provision(provisionRequest('Ada'), approval)
    expect(defaulted.charter.environment).toEqual({
      mode: 'own',
      profile: 'gui',
      persistentVolumes: true,
      autoFallbackToHost: true,
    })

    const explicitHost = await ctx.residents.provision({
      name: 'HostOnly',
      charter: { ...charterDraft(), environment: { mode: 'host' } },
    }, approval)
    expect(explicitHost.charter.environment).toEqual({ mode: 'host' })
  })
})

describe('limit', () => {
  it('refuses to exceed maxResidents and does not count archived residents', async () => {
    const { ctx } = await boot(await makeRoot(), { maxResidents: 2 })
    const first = await ctx.residents.provision(provisionRequest('One'), approval)
    await ctx.residents.provision(provisionRequest('Two'), approval)
    const refusal = await ctx.residents.provision(provisionRequest('Three'), approval).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ResidentLimitReached)
    expect(refusal).toMatchObject({ code: 'limit-reached', limit: 2 })
    expect(ctx.residents.list()).toHaveLength(2)

    await ctx.residents.archive(first.id, approval)
    await ctx.residents.provision(provisionRequest('Three'), approval)
    expect(ctx.residents.list()).toHaveLength(3)
  })
})

describe('Config', () => {
  it('defaults to 24 residents and 120 idle minutes', () => {
    expect(Config({})).toEqual({
      maxResidents: 24, threadIdleCloseMinutes: 120, memoryRecallBudgetMs: 15_000, requireToolPolicy: false,
      requireReadIsolation: false, requireBudgetAdmission: false, requireWorkforceAdmission: false,
    })
  })

  it.each([{ maxResidents: 0 }, { maxResidents: 1.5 }, { threadIdleCloseMinutes: 0 }])('rejects %j at load', async (config) => {
    await expect(boot(await makeRoot(), config)).rejects.toThrow()
  })
})

describe('amendCharter', () => {
  it('appends the next revision and moves the resident to it in one step', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T09:00:00.000Z') })
    const root = await makeRoot()
    const { ctx } = await boot(root)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    vi.setSystemTime(new Date('2026-11-08T10:00:00.000Z'))
    const amended = await ctx.residents.amendCharter(resident.id, { purpose: 'New purpose' }, 1, approval)
    expect(amended).toMatchObject({ charterRevision: 2, charter: { revision: 2, purpose: 'New purpose', presetId: 'default' } })
    expect(ctx.residents.get(resident.id)).toEqual(amended)
    await ctx.fiber.dispose()

    const { facility } = await bootStorage(root)
    const domain = await facility.open(residentDomainSpec)
    expect(domain.table('residents').get(resident.id)?.charterRevision).toBe(2)
    const stored = [1, 2].map(revision => domain.table('charter_revisions').get(charterRevisionKey(resident.id, revision)))
    expect(stored.map(record => record?.charter.purpose)).toEqual([resident.charter.purpose, 'New purpose'])
    expect(stored[0]).toMatchObject({
      state: 'applied',
      approvedBy: {
        kind: 'human', principal: 'principal-owner', at: Date.parse('2026-11-08T08:00:00.000Z'), requestId: 'request-1',
      },
    })
    expect(stored[1]).toMatchObject({ createdAt: Date.parse('2026-11-08T10:00:00.000Z') })
  })

  it('records no approval when the caller supplies none', async () => {
    const root = await makeRoot()
    const { ctx } = await boot(root)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.residents.amendCharter(resident.id, { accountabilities: [] }, 1)
    await ctx.fiber.dispose()

    const { facility } = await bootStorage(root)
    const domain = await facility.open(residentDomainSpec)
    expect(domain.table('charter_revisions').get(charterRevisionKey(resident.id, 2))).not.toHaveProperty('approvedBy')
  })

  it('rejects a stale expected revision with the current revision and writes nothing', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.residents.amendCharter(resident.id, { purpose: 'Second' }, 1)

    const refusal = await ctx.residents.amendCharter(resident.id, { purpose: 'Stale' }, 1).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(CharterRevisionConflict)
    expect(refusal).toMatchObject({ code: 'revision-conflict', residentId: resident.id, expected: 1, current: 2 })
    expect(ctx.residents.get(resident.id)).toMatchObject({ charterRevision: 2, charter: { purpose: 'Second' } })

    const retried = await ctx.residents.amendCharter(resident.id, { purpose: 'Third' }, 2)
    expect(retried.charterRevision).toBe(3)
  })

  it('lets exactly one of two concurrent amendments from the same revision win', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const outcomes = await Promise.allSettled([
      ctx.residents.amendCharter(resident.id, { purpose: 'A' }, 1),
      ctx.residents.amendCharter(resident.id, { purpose: 'B' }, 1),
    ])
    expect(outcomes.map(outcome => outcome.status)).toEqual(['fulfilled', 'rejected'])
    expect(outcomes[1]).toMatchObject({ reason: { code: 'revision-conflict', current: 2 } })
    expect(ctx.residents.get(resident.id)).toMatchObject({ charterRevision: 2, charter: { purpose: 'A' } })
  })

  it('stamps each revision with the clock at commit, so queued amendments keep their order', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T09:00:00.000Z') })
    const { ctx, facility } = await bootStorage(await makeRoot())
    const fiber = await ctx.plugin(residentPlugin, residentPlugin.Config({}))
    ctx.residents.registerCharterResolver(acceptAllResolver)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const first = ctx.residents.amendCharter(resident.id, { purpose: 'A' }, 1)
    const second = ctx.residents.amendCharter(resident.id, { purpose: 'B' }, 2)
    const committedAt = Date.parse('2026-11-08T11:00:00.000Z')
    vi.setSystemTime(committedAt)
    await Promise.all([first, second])
    await fiber.dispose()

    const domain = await facility.open(residentDomainSpec)
    const createdAt = [1, 2, 3].map(revision => domain.table('charter_revisions').get(charterRevisionKey(resident.id, revision))?.createdAt)
    expect(createdAt).toEqual([resident.createdAt, committedAt, committedAt])
  })

  it('writes neither record when the patched charter is invalid', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await expect(ctx.residents.amendCharter(resident.id, { presetId: '' }, 1)).rejects.toBeInstanceOf(ResidentInputInvalid)
    expect(ctx.residents.get(resident.id)).toEqual(resident)
    expect((await ctx.residents.amendCharter(resident.id, { purpose: 'Valid' }, 1)).charterRevision).toBe(2)
  })

  it('refuses unknown and archived residents', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.residents.archive(resident.id, approval)

    const unknown = await ctx.residents.amendCharter(ResidentId('ghost'), {}, 1).catch((error: unknown) => error)
    expect(unknown).toBeInstanceOf(ResidentNotFound)
    expect(unknown).toMatchObject({ code: 'not-found', residentId: 'ghost' })
    const archived = await ctx.residents.amendCharter(resident.id, {}, 1).catch((error: unknown) => error)
    expect(archived).toBeInstanceOf(ResidentArchived)
    expect(archived).toMatchObject({ code: 'archived', residentId: resident.id })
  })
})

describe('archive', () => {
  it('marks the resident archived and keeps its charter readable', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-08T09:00:00.000Z') })
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    vi.setSystemTime(new Date('2026-11-09T09:00:00.000Z'))
    const archived = await ctx.residents.archive(resident.id, approval)
    expect(archived).toMatchObject({
      state: 'archived', archivedAt: Date.parse('2026-11-09T09:00:00.000Z'), charter: resident.charter,
      archivedBy: { kind: 'human', principal: 'principal-owner', at: approval.at.getTime(), requestId: 'request-1' },
    })
    expect(ctx.residents.get(resident.id)).toEqual(archived)
    expect(ctx.residents.list()).toEqual([archived])
  })

  it('refuses unknown residents and a second archive', async () => {
    const { ctx } = await boot(await makeRoot())
    await expect(ctx.residents.archive(ResidentId('ghost'), approval)).rejects.toBeInstanceOf(ResidentNotFound)
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await ctx.residents.archive(resident.id, approval)
    await expect(ctx.residents.archive(resident.id, approval)).rejects.toBeInstanceOf(ResidentArchived)
  })
})

describe('openThread', () => {
  it('names every missing Agent service and writes nothing', async () => {
    const { ctx } = await boot(await makeRoot())
    const refusal = await ctx.residents.openThread(ResidentId('any'), TopicKey('topic')).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ResidentThreadsUnavailable)
    expect(refusal).toMatchObject({ code: 'threads-unavailable', missing: ['agents', 'agentPresets', 'agentDefaultModel'] })
  })
})

describe('onChange', () => {
  it('reports each durable change in commit order until the subscription is removed', async () => {
    const { ctx } = await boot(await makeRoot())
    const seen: ResidentChange[] = []
    const stop = ctx.residents.onChange((change) => { seen.push(change) })
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const amended = await ctx.residents.amendCharter(resident.id, { purpose: 'P' }, 1)
    const archived = await ctx.residents.archive(resident.id, approval)
    expect(seen).toEqual([
      { kind: 'provisioned', resident },
      { kind: 'charter-amended', resident: amended, previous: resident.charter },
      { kind: 'archived', resident: archived },
    ])

    stop()
    stop()
    await ctx.residents.provision(provisionRequest('Ben'), approval)
    expect(seen).toHaveLength(3)
  })

  it('does not report refused changes', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const seen: ResidentChange[] = []
    ctx.residents.onChange((change) => { seen.push(change) })
    await ctx.residents.amendCharter(resident.id, {}, 9).catch(() => {})
    expect(seen).toEqual([])
  })

  it('logs a throwing listener and still informs the others', async () => {
    const { ctx, warn } = await boot(await makeRoot())
    const seen: string[] = []
    ctx.residents.onChange(() => { throw new Error('listener failed') })
    ctx.residents.onChange((change) => { seen.push(change.kind) })
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    expect(seen).toEqual(['provisioned'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`'provisioned' for '${resident.id}': Error: listener failed`))
  })

  it('logs a listener whose promise rejects and still informs the others', async () => {
    const { ctx, warn } = await boot(await makeRoot())
    const seen: string[] = []
    ctx.residents.onChange(() => Promise.reject(new Error('async listener failed')))
    ctx.residents.onChange(async (change) => { seen.push(change.kind) })
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`'provisioned' for '${resident.id}': Error: async listener failed`))
    })
    expect(seen).toEqual(['provisioned'])
  })

  it('removes the service, drops listeners, and releases the domain when the plugin unloads', async () => {
    const { ctx, facility } = await bootStorage(await makeRoot())
    const fiber = await ctx.plugin(residentPlugin, residentPlugin.Config({}))
    const service = ctx.residents
    const seen: ResidentChange[] = []
    service.onChange((change) => { seen.push(change) })
    await fiber.dispose()
    expect(ctx.residents).toBeUndefined()
    await expect(service.provision(provisionRequest('Late'), approval)).rejects.toThrow()
    expect(seen).toEqual([])
    const reopened = await facility.open(residentDomainSpec)
    expect(reopened.table('residents').size).toBe(0)
  })

  it('drops every listener on dispose', async () => {
    const { facility } = await bootStorage(await makeRoot())
    const domain = await facility.open(residentDomainSpec)
    const registry = new ResidentRegistry(domain, 24, { warn: () => {} }, {
      openThread: () => Promise.reject(new Error('no threads in this test')),
      threads: () => [],
      registerIdentityMessage: () => () => {},
      registerRoleTitles: () => () => {},
      roleTitles: () => undefined,
    })
    const seen: ResidentChange[] = []
    registry.onChange((change) => { seen.push(change) })
    registry.announceActivation(ResidentId('missing'))
    registry.dispose()
    registry.registerCharterResolver(acceptAllResolver)
    await registry.provision(provisionRequest('Ada'), approval)
    expect(seen).toEqual([])
  })
})

describe('restart', () => {
  it('serves the same residents and charters after the plugin loads again', async () => {
    const root = await makeRoot()
    const first = await boot(root)
    const ada = await first.ctx.residents.provision(provisionRequest('Ada'), approval)
    const ben = await first.ctx.residents.provision(provisionRequest('Ben'), approval)
    await retainProbation(first, ben.id)
    const amended = await first.ctx.residents.amendCharter(ada.id, { purpose: 'Changed' }, 1, approval)
    const before = first.ctx.residents.list()
    await first.ctx.fiber.dispose()

    const second = await boot(root)
    expect(second.ctx.residents.list()).toEqual(before)
    expect(second.ctx.residents.get(ada.id)).toEqual(amended)
    const next = await second.ctx.residents.amendCharter(ada.id, { purpose: 'Again' }, 2)
    expect(next.charterRevision).toBe(3)
  })
})

it('requires tool-policy dependencies and refuses an unresolved triage route', async () => {
  const { ctx } = await bootStorage(await makeRoot())
  await expect(residentPlugin.apply(ctx, Config({ requireToolPolicy: true })))
    .rejects.toThrow('Resident tool policy requires ctx.tools and ctx.sessions.')
  await expect(residentPlugin.apply(ctx, Config({ requireReadIsolation: true })))
    .rejects.toThrow('Resident read isolation requires requireToolPolicy.')
  await ctx.plugin(residentPlugin, Config({}))
  await expect(ctx.residentTriage.resolveModel({ model: 'mock' })).rejects.toThrow('Resident triage needs an LLM runtime')
  await expect(ctx.residentTriage.resolveModel({ provider: 'mock', model: 'mock' }))
    .rejects.toThrow('Resident triage needs an LLM runtime')
})

describe('external Session bindings', () => {
  it('resolves charterForSession for an active resident bound via registerSessionBinding and refuses unbound or archived residents', async () => {
    const { ctx } = await boot(await makeRoot())
    const ada = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const workSession = SessionId('work-session-1')
    const unboundSession = SessionId('unbound-session-1')

    expect(() => ctx.residentCharters.charterForSession(unboundSession)).toThrow(ResidentSessionUnbound)
    expect(() => ctx.residentCharters.charterForSession(workSession)).toThrow(ResidentSessionUnbound)

    const release = ctx.residentBindings.registerSessionBinding!(workSession, ada.id)
    expect(ctx.residentCharters.charterForSession(workSession)).toEqual(ada.charter)

    await ctx.residents.archive(ada.id, { ...approval, requestId: 'archive-ada' })
    expect(() => ctx.residentCharters.charterForSession(workSession)).toThrow(ResidentSessionUnbound)

    release()
    const ben = await ctx.residents.provision(provisionRequest('Ben'), approval)
    const releaseBen = ctx.residentBindings.registerSessionBinding!(workSession, ben.id)
    expect(ctx.residentCharters.charterForSession(workSession)).toEqual(ben.charter)
    releaseBen()
    expect(() => ctx.residentCharters.charterForSession(workSession)).toThrow(ResidentSessionUnbound)
  })
})
