import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { CircleId, DecisionRecordId } from '@moonweaveai/dsh-experimental-org'
import type { DecisionRecord, DecisionRecordId as DecisionId } from '@moonweaveai/dsh-experimental-org'
import { ACTION_CLASSES, DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {
  ApprovalRef, AutonomyLevel, Charter, CharterPatch, DutySpec, ResidentView,
} from '@moonweaveai/dsh-experimental-resident/types'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { WorkforceInvalid } from '../src/errors.ts'
import type { ExperimentLimits } from '../src/experiments-config.ts'
import type { DutyActivationPage } from '../src/experiments-ledger.ts'
import { ExperimentProvider } from '../src/experiments.ts'
import { experimentDomainSpec } from '../src/experiments-schema.ts'
import { ExperimentId } from '../src/experiments-types.ts'
import type { Experiment, ExperimentAssignment, ExperimentRequest } from '../src/experiments-types.ts'
import { SCORECARD_METRICS } from '../src/scorecard-types.ts'
import type { MetricResult, ScorecardMetric, ScorecardWindow } from '../src/scorecard-types.ts'
import { RequisitionId } from '../src/types.ts'
import type { WorkforceRecord } from '../src/types.ts'

const DAY = 86_400_000
const START = 1_700_000_000_000
const residentId = ResidentId('resident-1')
const otherResident = ResidentId('resident-2')
const dutyId = DutyId('duty-1')
const otherDuty = DutyId('duty-2')
const circleId = CircleId('circle-1')
const APPROVAL: ApprovalRef = { kind: 'human', principal: 'ada', at: new Date(5), requestId: 'req-1' }
const LIMITS: ExperimentLimits = {
  experimentDays: 7, experimentCheckMinutes: 60, experimentLedgerLimit: 50, experimentMaxAssignments: 20,
  experimentMinSample: 2,
}

interface ManualClock extends Clock {
  set(at: number): void
  fire(): Promise<void>
  break(): void
}

interface Opened {
  lab: Lab
  provider: ExperimentProvider
  domain: Domain<typeof experimentDomainSpec>
  clock: ManualClock
}

const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closers.splice(0).map(close => close()))
})

function manualClock(start = START): ManualClock {
  let at = start
  let broken = false
  let callback: (() => void | Promise<void>) | undefined
  return {
    now: () => broken ? new Date(Number.NaN) : new Date(at),
    set(value: number) { at = value },
    break() { broken = true },
    setTimeout: () => ({}),
    clearTimeout() {},
    setInterval(fn) { callback = fn; return {} },
    clearInterval() {},
    async fire() { await callback?.() },
  }
}

function autonomy(level: AutonomyLevel = 1): Charter['autonomy'] {
  return Object.fromEntries(ACTION_CLASSES.map(action => [action, level])) as Charter['autonomy']
}

function makeDuty(id: DutyId, procedure: DutySpec['procedure'] = 'write it'): DutySpec {
  return {
    id, kind: 'routine', triggers: [{ kind: 'schedule', config: {} }], procedure, output: 'message', autonomy: 1,
    topicKey: { template: 'work' }, cooldownMs: 0, maxActivationsPerDay: 1,
  }
}

function makeCharter(id: ResidentId, duties: readonly DutySpec[]): Charter {
  return {
    residentId: id, revision: 1, role: { title: 'Analyst' }, purpose: 'Original purpose',
    domains: [{ kind: 'space-page', id: 'page-1' }], accountabilities: ['Summarize'], duties,
    autonomy: autonomy(), budget: { dailyTokenLimit: 100_000 },
    scopes: [{ scope: { kind: 'space-page', id: 'page-1' }, access: 'read' }],
    escalation: [{ kind: 'human', principal: 'ada' }],
    quietHours: [{ cron: '0 22 * * *', durationMinutes: 60 }],
    presetId: 'default', personaPage: { spaceId: 'space-1', pageId: 'page-1' }, kpis: [{ metric: 'digests', target: 1 }],
  }
}

function makeView(charter: Charter, state: ResidentView['state'] = 'active'): ResidentView {
  return {
    id: charter.residentId, name: 'Ada', state, charterRevision: charter.revision, charter, createdAt: 1,
    ...(state === 'archived'
      ? { archivedAt: 2, archivedBy: { kind: 'human' as const, principal: 'ada', at: 2, requestId: 'arch' } }
      : {}),
  }
}

function makeRecord(id: ResidentId, state: WorkforceRecord['state']): WorkforceRecord {
  return {
    residentId: id, state, role: 'Analyst', circleId, kind: 'standing', requisitionId: RequisitionId('requisition-1'),
    hiredAt: 1, since: 1, history: [{ kind: 'transition', seq: 1, from: 'probation', to: state, at: 1, by: { kind: 'system' } }],
  }
}

function card(kind: 'low' | 'high'): MetricResult[] {
  return SCORECARD_METRICS.map((metric: ScorecardMetric) => {
    const higher = metric !== 'costPerAcceptedTask' && metric !== 'safetyEvents'
    const value = kind === 'high' ? (higher ? 0.9 : 0) : (higher ? 0.1 : 5)
    return { metric, status: 'met', value, sample: 2, limit: 1 }
  })
}

class Lab {
  readonly roleTitles = new Map<ResidentId, readonly string[]>()
  readonly views = new Map<ResidentId, ResidentView>()
  readonly records = new Map<ResidentId, WorkforceRecord>()
  readonly amends: { patch: CharterPatch; approval: ApprovalRef | undefined }[] = []
  readonly warnings: string[] = []
  readonly reads: ScorecardWindow[] = []
  readonly decisions = new Map<string, DecisionRecord>()
  idQueue: string[] = []
  fixedId: string | undefined
  counter = 0
  amendAttempts = 0
  conflictsLeft = 0
  amendError: unknown
  amendHang: Promise<ResidentView> | undefined
  amendPause: Promise<void> | undefined
  cancelAmendOnAbort = false
  lastAmendSignal: AbortSignal | undefined
  onAmend: (() => void) | undefined
  onOpen: (() => void) | undefined
  onResolve: (() => void) | undefined
  page: DutyActivationPage = { rows: [], truncated: false, untrusted: false }
  activationError: unknown
  activationHang: Promise<void> | undefined
  onActivate: (() => void) | undefined
  preparePage: (() => Promise<void>) | undefined
  activationCalls = 0
  metricError: unknown
  metricHang: Promise<void> | undefined
  onMetric: (() => void) | undefined
  metricFor: (window: ScorecardWindow) => readonly MetricResult[] = () => card('low')
  openError: unknown
  openHang: Promise<void> | undefined
  cancelOpenOnAbort = false
  lastOpenSignal: AbortSignal | undefined
  resolveMode: 'ok' | 'throw' | 'accept-then-throw' | 'escalated' = 'ok'
  resolveHang: Promise<void> | undefined
  cancelResolveOnAbort = false
  lastResolveSignal: AbortSignal | undefined
  decisionError: unknown
  resolveCalls = 0
  openCalls = 0
  decisionSeq = 0

  constructor() {
    this.add(residentId)
  }

  add(id: ResidentId, duties: readonly DutySpec[] = [makeDuty(dutyId), makeDuty(otherDuty)]): void {
    const charter = makeCharter(id, duties)
    this.views.set(id, makeView(charter))
    this.records.set(id, makeRecord(id, 'active'))
  }

  nextId(): string {
    if (this.fixedId !== undefined) return this.fixedId
    const queued = this.idQueue.shift()
    if (queued !== undefined) return queued
    this.counter += 1
    return `exp-${this.counter}`
  }

  view(id = residentId): ResidentView {
    const found = this.views.get(id)
    if (found === undefined) throw new Error(`missing view ${id}`)
    return found
  }

  async amend(
    id: ResidentId, patch: CharterPatch, expected: number, approval?: ApprovalRef, signal?: AbortSignal,
  ): Promise<ResidentView> {
    this.amendAttempts += 1
    this.lastAmendSignal = signal
    this.onAmend?.()
    if (this.amendPause !== undefined) await this.amendPause
    if (this.cancelAmendOnAbort && signal?.aborted) throw new Error('amend aborted')
    if (this.amendHang !== undefined) return this.amendHang
    if (this.conflictsLeft > 0) {
      this.conflictsLeft -= 1
      throw { code: 'revision-conflict' }
    }
    if (this.amendError !== undefined) throw this.amendError
    const current = this.view(id)
    if (current.charter.revision !== expected) throw { code: 'revision-conflict' }
    const charter = { ...current.charter, ...patch, revision: expected + 1 }
    const next = { ...current, charter, charterRevision: charter.revision }
    this.views.set(id, next)
    this.amends.push({ patch, approval })
    return next
  }

  async open(
    input: { circleIds: readonly CircleId[]; proposal: string }, signal?: AbortSignal,
  ): Promise<DecisionRecord> {
    this.openCalls += 1
    this.lastOpenSignal = signal
    this.onOpen?.()
    if (this.openHang !== undefined) await this.openHang
    if (this.cancelOpenOnAbort && signal?.aborted) throw new Error('open aborted')
    if (this.openError !== undefined) throw this.openError
    this.decisionSeq += 1
    const id = DecisionRecordId(`decision-${this.decisionSeq}`)
    const record: DecisionRecord = {
      id, circleIds: [...input.circleIds], proposal: input.proposal, rounds: [], outcome: 'open',
    }
    this.decisions.set(id, record)
    return record
  }

  async resolve(id: DecisionId, signal?: AbortSignal): Promise<DecisionRecord> {
    this.resolveCalls += 1
    this.lastResolveSignal = signal
    this.onResolve?.()
    if (this.resolveHang !== undefined) await this.resolveHang
    if (this.cancelResolveOnAbort && signal?.aborted) throw new Error('resolve aborted')
    const current = this.decisions.get(id)
    if (current === undefined) throw new Error('missing decision')
    if (this.resolveMode === 'throw') throw new Error('resolve failed')
    if (this.resolveMode === 'accept-then-throw') {
      const accepted: DecisionRecord = { ...current, outcome: 'accepted' }
      this.decisions.set(id, accepted)
      this.resolveMode = 'ok'
      throw new Error('resolve failed after accept')
    }
    if (this.resolveMode === 'escalated') {
      const escalated: DecisionRecord = { ...current, outcome: 'escalated' }
      this.decisions.set(id, escalated)
      return escalated
    }
    const accepted: DecisionRecord = { ...current, outcome: 'accepted' }
    this.decisions.set(id, accepted)
    return accepted
  }

  decision(id: DecisionId): DecisionRecord | undefined {
    if (this.decisionError !== undefined) throw this.decisionError
    return this.decisions.get(id)
  }

  async activations(): Promise<DutyActivationPage> {
    this.activationCalls += 1
    this.onActivate?.()
    if (this.activationHang !== undefined) await this.activationHang
    if (this.preparePage !== undefined) await this.preparePage()
    if (this.activationError !== undefined) throw this.activationError
    return this.page
  }

  async measure(_id: ResidentId, window: ScorecardWindow): Promise<readonly MetricResult[]> {
    this.reads.push(window)
    this.onMetric?.()
    if (this.metricHang !== undefined) await this.metricHang
    if (this.metricError !== undefined) throw this.metricError
    return this.metricFor(window)
  }
}

/** `reuse` starts a second provider over the same stored trials and the same fake services, as after a restart. */
async function boot(options?: { clock?: Clock; limits?: Partial<ExperimentLimits>; reuse?: Opened }): Promise<Opened> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  const domain = options?.reuse?.domain ?? await ctx.storageDomain.open(experimentDomainSpec)
  const clock = options?.clock ?? options?.reuse?.clock ?? manualClock()
  const manual = clock as ManualClock
  const lab = options?.reuse?.lab ?? new Lab()
  const limits = { ...LIMITS, ...options?.limits }
  const provider = new ExperimentProvider(domain, {
    clock,
    ids: () => lab.nextId(),
    limits,
    logger: { warn: (message) => { lab.warnings.push(message) } },
    workforce: { record: id => lab.records.get(id) },
    residents: {
      get: id => lab.views.get(id),
      roleTitles: id => lab.roleTitles.get(id),
      amendCharter: (id, patch, revision, approval, signal) => lab.amend(id, patch, revision, approval, signal),
    },
    org: {
      openDecision: (input, signal) => lab.open(input, signal),
      resolve: (id, _outcome, signal) => lab.resolve(id, signal),
      decision: id => lab.decision(id),
    },
    metrics: { read: (id, window) => lab.measure(id, window) },
    activations: () => lab.activations(),
  })
  let closed = false
  closers.push(async () => {
    if (closed) return
    closed = true
    await provider.close()
    if (options?.reuse === undefined) await domain.close()
  })
  return { lab, provider, domain, clock: manual }
}

function charterRequest(
  a: CharterPatch = { purpose: 'Version A' },
  b: CharterPatch = { purpose: 'Version B' },
  approval?: ApprovalRef,
  duty = dutyId,
  resident = residentId,
): ExperimentRequest {
  return { kind: 'charter', residentId: resident, dutyId: duty, a, b, ...(approval === undefined ? {} : { approval }) }
}

function storedCount(domain: Domain<typeof experimentDomainSpec>): number {
  return [...domain.table('trials').entries()].length
}

async function settle(opened: Opened, trial: Experiment): Promise<Experiment> {
  opened.clock.set(trial.endsAt)
  await opened.provider.run()
  const kept = opened.provider.get(trial.id)
  if (kept === undefined) throw new Error('trial disappeared')
  return kept
}

describe('experiment limits', () => {
  it.each<[string, Partial<ExperimentLimits>]>([
    ['a fractional day count', { experimentDays: 1.5 }],
    ['zero days', { experimentDays: 0 }],
    ['too many days', { experimentDays: 367 }],
    ['a fractional check interval', { experimentCheckMinutes: 1.5 }],
    ['zero check minutes', { experimentCheckMinutes: 0 }],
    ['a check interval past seven days', { experimentCheckMinutes: 10_081 }],
    ['a fractional ledger limit', { experimentLedgerLimit: 1.5 }],
    ['a zero ledger limit', { experimentLedgerLimit: 0 }],
    ['a ledger limit past 10000', { experimentLedgerLimit: 10_001 }],
    ['one assignment', { experimentMaxAssignments: 1 }],
    ['a fractional assignment limit', { experimentMaxAssignments: 2.5 }],
    ['too many assignments', { experimentMaxAssignments: 100_001 }],
    ['a zero minimum sample', { experimentMinSample: 0 }],
    ['a fractional minimum sample', { experimentMinSample: 1.5 }],
    ['a minimum sample past one million', { experimentMinSample: 1_000_001 }],
  ])('rejects %s before starting the timer', async (_name, limits) => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(experimentDomainSpec)
    const intervals: number[] = []
    const clock: Clock = {
      now: () => new Date(START),
      setTimeout: () => ({}),
      clearTimeout() {},
      setInterval: (_callback, delay) => { intervals.push(delay); return {} },
      clearInterval() {},
    }
    const lab = new Lab()
    expect(() => new ExperimentProvider(domain, {
      clock, ids: () => 'exp-1', limits: { ...LIMITS, ...limits }, logger: { warn() {} },
      workforce: { record: () => undefined },
      residents: { get: () => undefined, roleTitles: () => undefined, amendCharter: () => Promise.reject(new Error('unused')) },
      org: {
        openDecision: () => Promise.reject(new Error('unused')),
        resolve: () => Promise.reject(new Error('unused')),
        decision: () => undefined,
      },
      metrics: { read: () => Promise.reject(new Error('unused')) },
      activations: () => Promise.reject(new Error('unused')),
    })).toThrow(WorkforceInvalid)
    expect(intervals).toEqual([])
    expect(lab.counter).toBe(0)
    await domain.close()
  })

  it('starts a timer at the configured interval', async () => {
    const opened = await boot()
    expect(opened.provider.list()).toEqual([])
    await opened.provider.close()
  })
})

describe('starting a trial', () => {
  it('rejects a resident, record, duty, patch, or id that cannot start, and writes nothing', async () => {
    const opened = await boot()
    const { lab, provider, domain } = opened
    lab.views.delete(residentId)
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.add(residentId)
    lab.views.set(residentId, makeView(lab.view().charter, 'archived'))
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.views.set(residentId, makeView(lab.view().charter))
    lab.records.delete(residentId)
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    for (const state of ['probation', 'dormant', 'offboarding', 'assembly', 'archived'] as const) {
      lab.records.set(residentId, makeRecord(residentId, state))
      await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    }
    lab.records.set(residentId, makeRecord(residentId, 'active'))
    await expect(provider.start(charterRequest(
      { purpose: 'A' }, { purpose: 'B' }, undefined, DutyId('missing'),
    ))).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start(charterRequest({ purpose: 'Same' }, { purpose: 'Same' }))).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start(charterRequest({ duties: [] }, { purpose: 'B' }))).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start(charterRequest({ purpose: 'A' }, { duties: [] }))).rejects.toMatchObject({ code: 'experiment-invalid' })
    const bad: CharterPatch = JSON.parse('{"autonomy":{"read":9}}')
    await expect(provider.start(charterRequest(bad, { purpose: 'B' }))).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start({
      kind: 'skill', residentId, dutyId, a: 'alpha', b: 'alpha',
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start({
      kind: 'skill', residentId, dutyId, a: '', b: 'beta',
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start({
      kind: 'skill', residentId, dutyId, a: 'alpha', b: '',
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start({
      kind: 'skill', residentId, dutyId, a: 'a'.repeat(201), b: 'beta',
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.start({
      kind: 'skill', residentId, dutyId, a: 'bad\nname', b: 'beta',
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.fixedId = 'bad id'
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.fixedId = ''
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.fixedId = 'a'.repeat(81)
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    lab.fixedId = undefined
    opened.clock.break()
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-invalid' })
    expect(storedCount(domain)).toBe(0)
  })

  it('requires approval when either charter version changes a protected field, and deduplicates that field', async () => {
    const { provider, domain } = await boot()
    const budgetA = { budget: { dailyTokenLimit: 10 } }
    const budgetB = { budget: { dailyTokenLimit: 20 } }
    await expect(provider.start(charterRequest(budgetA, budgetB))).rejects.toThrow(
      'Protected charter fields (budget) need a human approval.',
    )
    expect(storedCount(domain)).toBe(0)
    const started = await provider.start(charterRequest(budgetA, budgetB, APPROVAL))
    expect(started.approval?.requestId).toBe('req-1')
    expect(started.state).toBe('running')
  })

  it('starts an active or improvement resident, then refuses a second open trial on the same duty', async () => {
    const { lab, provider } = await boot()
    const first = await provider.start(charterRequest())
    expect(first.dutyId).toBe(dutyId)
    await expect(provider.start(charterRequest())).rejects.toMatchObject({ code: 'experiment-conflict' })
    lab.records.set(residentId, makeRecord(residentId, 'improvement'))
    const second = await provider.start(charterRequest({ purpose: 'A2' }, { purpose: 'B2' }, undefined, otherDuty))
    expect(second.dutyId).toBe(otherDuty)
    lab.add(otherResident)
    const third = await provider.start(charterRequest({ purpose: 'A3' }, { purpose: 'B3' }, undefined, dutyId, otherResident))
    expect(provider.list()).toHaveLength(3)
    expect(provider.list(residentId).map(item => item.id)).toEqual([first.id, second.id])
    expect(provider.list(otherResident).map(item => item.id)).toEqual([third.id])
    expect(provider.list(ResidentId('nobody'))).toEqual([])
    expect(provider.get(ExperimentId('missing'))).toBeUndefined()
  })

  it('sorts trials by start time and then by id', async () => {
    const opened = await boot()
    opened.lab.idQueue = ['b-id', 'a-id']
    const laterId = await opened.provider.start(charterRequest())
    const earlierId = await opened.provider.start(charterRequest({ purpose: 'A2' }, { purpose: 'B2' }, undefined, otherDuty))
    expect(opened.provider.list().map(item => item.id)).toEqual([earlierId.id, laterId.id])
    const forward = await boot()
    forward.lab.idQueue = ['a-id', 'b-id']
    await forward.provider.start(charterRequest())
    await forward.provider.start(charterRequest({ purpose: 'A2' }, { purpose: 'B2' }, undefined, otherDuty))
    expect(forward.provider.list().map(item => item.id)).toEqual(['a-id', 'b-id'])
    const timed = await boot()
    const first = await timed.provider.start(charterRequest())
    timed.clock.set(first.startedAt + 5)
    const second = await timed.provider.start(charterRequest({ purpose: 'A2' }, { purpose: 'B2' }, undefined, otherDuty))
    expect(timed.provider.list().map(item => item.id)).toEqual([first.id, second.id])
  })

  it('returns a copy from get', async () => {
    const { provider } = await boot()
    const started = await provider.start(charterRequest())
    const copy = provider.get(started.id)
    const assignments = copy?.assignments as ExperimentAssignment[] | undefined
    assignments?.push({ triggerId: 'extra', variant: 'a', at: started.startedAt, appliedAt: started.startedAt })
    expect(provider.get(started.id)?.assignments).toEqual([])
  })

  it('rejects a duplicate minted id', async () => {
    const { lab, provider } = await boot()
    lab.fixedId = 'same-id'
    await provider.start(charterRequest())
    await expect(provider.start(charterRequest(
      { purpose: 'A2' }, { purpose: 'B2' }, undefined, otherDuty,
    ))).rejects.toMatchObject({ code: 'experiment-invalid' })
  })
})

describe('assigning triggers', () => {
  it('alternates versions, ignores a replay, and passes approval only for a protected patch', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start(charterRequest(
      { purpose: 'Version A' },
      { purpose: 'Version B', budget: { dailyTokenLimit: 20 } },
      APPROVAL,
    ))
    const first = await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt + 10 })
    const replay = await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt + 99 })
    const second = await provider.noteTrigger({ residentId, dutyId, triggerId: 't-b' })
    expect(first).toMatchObject({ variant: 'a', triggerId: 't-a' })
    expect(replay).toEqual(first)
    expect(second).toMatchObject({ variant: 'b', at: started.startedAt })
    expect(lab.amends.map(item => item.approval?.requestId)).toEqual([undefined, 'req-1'])
    expect(lab.view().charter.purpose).toBe('Version B')
    expect(lab.view().charter.budget.dailyTokenLimit).toBe(20)
    expect(lab.amendAttempts).toBe(2)
  })

  it('rejects a bad trigger id or time and leaves the trial unchanged', async () => {
    const { provider } = await boot()
    const started = await provider.start(charterRequest())
    for (const triggerId of ['', 'x'.repeat(201), 'bad\nid']) {
      await expect(provider.noteTrigger({ residentId, dutyId, triggerId })).rejects.toMatchObject({ code: 'experiment-invalid' })
    }
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 't', at: 1.5,
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 't', at: -1,
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 'early', at: started.startedAt - 1,
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 'bad-source', occurredAt: 1.5,
    })).rejects.toMatchObject({ code: 'experiment-invalid' })
    expect(provider.get(started.id)?.state).toBe('running')
    expect(await provider.noteTrigger({ residentId, dutyId: otherDuty, triggerId: 'none' })).toBeUndefined()
    expect(provider.get(started.id)?.assignments).toEqual([])
  })

  it('stops at the assignment limit', async () => {
    const { provider } = await boot({ limits: { experimentMaxAssignments: 2 } })
    const started = await provider.start(charterRequest())
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't1', at: started.startedAt })
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't2', at: started.startedAt + 1 })
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 't3', at: started.startedAt + 2,
    })).rejects.toMatchObject({ code: 'experiment-assignment-limit' })
    expect(provider.get(started.id)?.assignments).toHaveLength(2)
  })

  it('retries one revision conflict and reports a conflict that persists', async () => {
    const retry = await boot()
    const started = await retry.provider.start(charterRequest())
    retry.lab.conflictsLeft = 1
    await retry.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    expect(retry.lab.amendAttempts).toBe(2)
    expect(retry.provider.get(started.id)?.assignments).toHaveLength(1)
    const stuck = await boot()
    const open = await stuck.provider.start(charterRequest())
    stuck.lab.conflictsLeft = 5
    await expect(stuck.provider.noteTrigger({
      residentId, dutyId, triggerId: 't', at: open.startedAt,
    })).rejects.toMatchObject({ code: 'experiment-charter-rejected' })
    expect(stuck.lab.amendAttempts).toBe(2)
    expect(stuck.lab.conflictsLeft).toBe(3)
    expect(stuck.provider.get(open.id)?.assignments).toEqual([])
  })

  it('wraps amendment failures other than shutdown and records nothing', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start(charterRequest())
    for (const error of ['down', null, { code: 1 }, {}]) {
      lab.amendError = error
      await expect(provider.noteTrigger({
        residentId, dutyId, triggerId: 't', at: started.startedAt,
      })).rejects.toMatchObject({ code: 'experiment-charter-rejected' })
    }
    lab.amendError = undefined
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    expect(provider.get(started.id)?.assignments).toHaveLength(1)
  })

  it('does not record a trigger when the duty is gone', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start({ kind: 'skill', residentId, dutyId, a: 'alpha', b: 'beta' })
    lab.views.set(residentId, { ...lab.view(), charter: { ...lab.view().charter, duties: [] } })
    await expect(provider.noteTrigger({
      residentId, dutyId, triggerId: 't', at: started.startedAt,
    })).rejects.toMatchObject({ code: 'experiment-charter-rejected' })
    expect(provider.get(started.id)?.assignments).toEqual([])
  })

  it('alternates skill procedures', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start({ kind: 'skill', residentId, dutyId, a: 'alpha', b: 'beta' })
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt })
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-b', at: started.startedAt + 1 })
    expect(lab.view().charter.duties[0]?.procedure).toEqual({ skill: 'beta' })
    expect(lab.view().charter.duties[1]?.procedure).toBe('write it')
  })

  it('puts each charter version on the captured baseline', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start(charterRequest(
      { purpose: 'Version A' },
      { accountabilities: ['Version B'] },
    ))
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt })
    expect(lab.view().charter.purpose).toBe('Version A')
    expect(lab.view().charter.accountabilities).toEqual(['Summarize'])
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-b', at: started.startedAt + 1 })
    expect(lab.view().charter.purpose).toBe('Original purpose')
    expect(lab.view().charter.accountabilities).toEqual(['Version B'])
  })

  it('scores by application time when the source event is earlier or before the trial', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    opened.clock.set(started.startedAt + 100)
    const laterSource = await opened.provider.noteTrigger({
      residentId, dutyId, triggerId: 'later-source', occurredAt: started.startedAt + 500,
    })
    opened.clock.set(started.startedAt + 200)
    const earlierSource = await opened.provider.noteTrigger({
      residentId, dutyId, triggerId: 'earlier-source', occurredAt: started.startedAt - 50,
    })
    expect(laterSource).toMatchObject({
      variant: 'a', at: started.startedAt + 500, appliedAt: started.startedAt + 100, identity: { purpose: 'Version A' },
    })
    expect(earlierSource).toMatchObject({
      variant: 'b', at: started.startedAt - 50, appliedAt: started.startedAt + 200, identity: { purpose: 'Version B' },
    })
    const replay = await opened.provider.noteTrigger({
      residentId, dutyId, triggerId: 'later-source', occurredAt: started.startedAt,
    })
    expect(replay).toEqual(laterSource)
    opened.lab.metricFor = window => card(window.from === started.startedAt + 200 ? 'high' : 'low')
    const kept = await settle(opened, started)
    expect(opened.lab.reads.map(read => read.from)).toEqual([started.startedAt + 100, started.startedAt + 200])
    expect(kept.outcome?.kept).toBe('b')
  })

  it('stores the assigned role titles in the identity, as other identity sites do', async () => {
    const { provider, lab } = await boot()
    lab.roleTitles.set(residentId, ['Editor', 'Reviewer'])
    const started = await provider.start(charterRequest())
    const admitted = await provider.noteTrigger({ residentId, dutyId, triggerId: 't-roles', at: started.startedAt })
    expect(admitted?.identity).toMatchObject({ roleTitles: ['Editor', 'Reviewer'] })
  })

  it('fails closed when a stored assignment has no identity', async () => {
    const { provider, domain, lab } = await boot()
    const started = await provider.start(charterRequest())
    await domain.transaction((tx) => {
      tx.table('trials').put(started.id, {
        ...started,
        assignments: [{ triggerId: 'preloaded', variant: 'a', at: started.startedAt, appliedAt: started.startedAt }],
      })
    })
    await expect(provider.noteTrigger({ residentId, dutyId, triggerId: 'preloaded', at: started.startedAt }))
      .rejects.toThrow(/no stored identity/)
    expect(lab.amends).toEqual([])
  })

  it('returns the identity of the version that admitted each trigger after a restart', async () => {
    const first = await boot()
    const started = await first.provider.start(charterRequest())
    const a = await first.provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt })
    await first.provider.noteTrigger({ residentId, dutyId, triggerId: 't-b', at: started.startedAt + 1 })
    await first.provider.close()
    const restarted = await boot({ reuse: first })
    const amendsBefore = first.lab.amends.length
    const replay = await restarted.provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt + 9 })
    expect(replay).toEqual(a)
    expect(replay).toMatchObject({ variant: 'a', identity: { purpose: 'Version A' } })
    expect(first.lab.view().charter.purpose).toBe('Version B')
    expect(first.lab.amends).toHaveLength(amendsBefore)
  })

  it('stamps the application time after the charter amendment commits', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    opened.lab.amendPause = gate.promise
    opened.lab.onAmend = () => { entered.resolve(undefined) }
    opened.clock.set(started.startedAt + 100)
    const noting = opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't' })
    await entered.promise
    opened.clock.set(started.startedAt + 500)
    gate.resolve(undefined)
    expect(await noting).toMatchObject({ variant: 'a', at: started.startedAt + 500, appliedAt: started.startedAt + 500 })
    expect(opened.provider.get(started.id)?.assignments[0]).toMatchObject({ appliedAt: started.startedAt + 500 })
  })
})

describe('settling a trial', () => {
  it('keeps the version that wins more metrics and skips a charter that already matches', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    const first = await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt + 10 })
    const second = await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't-b', at: started.startedAt + 20 })
    opened.lab.metricFor = window => card(window.from === second?.at ? 'high' : 'low')
    const kept = await settle(opened, started)
    await opened.provider.run()
    expect(kept.state).toBe('kept')
    expect(kept.outcome).toMatchObject({ comparison: 'winner', kept: 'b' })
    expect(kept.outcome?.metrics.find(item => item.metric === 'firstPassAcceptance')).toMatchObject({
      aSample: 2, bSample: 2,
    })
    expect(opened.lab.view().charter.purpose).toBe('Version B')
    expect(opened.lab.amends).toHaveLength(2)
    expect(opened.lab.decisions.get(kept.outcome?.decisionId ?? '')?.outcome).toBe('accepted')
    expect(opened.lab.decisions.get(kept.outcome?.decisionId ?? '')?.proposal).toContain(started.id)
    expect(first?.variant).toBe('a')
    const again = await opened.provider.start(charterRequest({ purpose: 'Later A' }, { purpose: 'Later B' }))
    expect(again.state).toBe('running')
    expect(await opened.provider.noteTrigger({
      residentId, dutyId, triggerId: 'after-kept', at: again.startedAt,
    })).toMatchObject({ variant: 'a' })
  })

  it('restores the starting charter on a tie, a one-sided sample, and an empty sample', async () => {
    const tied = await boot()
    const tieTrial = await tied.provider.start(charterRequest())
    await tied.provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: tieTrial.startedAt })
    await tied.provider.noteTrigger({ residentId, dutyId, triggerId: 't-b', at: tieTrial.startedAt + 10 })
    const tieKept = await settle(tied, tieTrial)
    expect(tieKept.outcome).toMatchObject({ comparison: 'tie', kept: 'baseline' })
    expect(tied.lab.view().charter.purpose).toBe('Original purpose')
    expect(tied.lab.amends).toHaveLength(3)
    const one = await boot()
    const oneTrial = await one.provider.start(charterRequest())
    await one.provider.noteTrigger({ residentId, dutyId, triggerId: 'only-a', at: oneTrial.startedAt })
    const oneKept = await settle(one, oneTrial)
    expect(oneKept.outcome?.comparison).toBe('inconclusive')
    expect(one.lab.view().charter.purpose).toBe('Original purpose')
    const none = await boot()
    const noneTrial = await none.provider.start(charterRequest())
    const noneKept = await settle(none, noneTrial)
    expect(noneKept.outcome).toMatchObject({ comparison: 'inconclusive', kept: 'baseline' })
    expect(none.lab.amends).toEqual([])
    expect(none.lab.reads).toEqual([])
    expect(none.lab.decisions.size).toBe(1)
    const short = await boot()
    const shortTrial = await short.provider.start(charterRequest())
    const firstAt = shortTrial.startedAt
    const secondAt = shortTrial.startedAt + 10
    await short.provider.noteTrigger({ residentId, dutyId, triggerId: 'one-a', at: firstAt })
    await short.provider.noteTrigger({ residentId, dutyId, triggerId: 'one-b', at: secondAt })
    short.lab.metricFor = window => [{
      metric: 'firstPassAcceptance',
      status: 'met' as const,
      value: window.from === secondAt ? 0 : 1,
      sample: 1,
      limit: 1,
    }]
    const shortKept = await settle(short, shortTrial)
    expect(shortKept.outcome).toMatchObject({
      comparison: 'inconclusive',
      kept: 'baseline',
      reason: 'no metric reached 2 observations on both versions',
    })
    expect(shortKept.outcome?.metrics.find(item => item.metric === 'firstPassAcceptance')).toMatchObject({
      a: 1, b: 0, aSample: 1, bSample: 1,
    })
    expect(short.lab.view().charter.purpose).toBe('Original purpose')
  })

  it('keeps the starting charter when the ledger page is partial, without reading metrics', async () => {
    for (const page of [
      { truncated: true, untrusted: false },
      { truncated: false, untrusted: true },
    ]) {
      const opened = await boot()
      const started = await opened.provider.start(charterRequest())
      opened.lab.page = {
        rows: [{ triggerId: 'seen', dutyId, at: started.startedAt }],
        ...page,
      }
      const kept = await settle(opened, started)
      expect(kept.truncated).toBe(true)
      expect(kept.assignments).toEqual([])
      expect(kept.outcome?.comparison).toBe('inconclusive')
      expect(opened.lab.reads).toEqual([])
      expect(opened.lab.warnings.some(line => line.includes('partial'))).toBe(true)
      expect(opened.lab.decisions.size).toBe(1)
    }
  })

  it('does not label triggers that are already in the duty ledger', async () => {
    const { lab, provider } = await boot()
    const started = await provider.start(charterRequest())
    lab.page = {
      truncated: false, untrusted: false,
      rows: [
        { triggerId: 'later', dutyId, at: started.startedAt + 50 },
        { triggerId: 'm-same', dutyId, at: started.startedAt + 10 },
        { triggerId: 'a-same', dutyId, at: started.startedAt + 10 },
        { triggerId: 'a-same', dutyId, at: started.startedAt + 10 },
        { triggerId: 'other', dutyId: 'other-duty', at: started.startedAt + 10 },
        { triggerId: 'before', dutyId, at: started.startedAt - 1 },
        { triggerId: 'after', dutyId, at: started.endsAt },
      ],
    }
    await provider.run()
    expect(provider.get(started.id)?.assignments).toEqual([])
    await provider.run()
    expect(lab.amendAttempts).toBe(0)
    expect(lab.view().charter.purpose).toBe('Original purpose')
  })

  it('skips a zero-length window when two triggers share a time', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    const at = started.startedAt + 10
    await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 'c-trig', at })
    await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 'a-trig', at })
    await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 'b-trig', at })
    await settle(opened, started)
    expect(opened.lab.reads).toHaveLength(1)
    expect(opened.lab.reads[0]?.from).toBe(at)
  })

  it('stays running when metrics or the ledger fail, then settles on the next run', async () => {
    const metrics = await boot()
    const trial = await metrics.provider.start(charterRequest())
    await metrics.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: trial.startedAt })
    metrics.clock.set(trial.endsAt)
    metrics.lab.metricError = new Error('metric-down')
    await expect(metrics.provider.run()).rejects.toMatchObject({ code: 'experiment-metric-failed' })
    expect(metrics.provider.get(trial.id)?.state).toBe('running')
    metrics.lab.metricError = undefined
    metrics.lab.metricFor = () => SCORECARD_METRICS.map(metric => ({
      metric, status: 'met' as const, value: metric === 'firstPassAcceptance' ? Number.NaN : 1, sample: 1, limit: 1,
    }))
    await expect(metrics.provider.run()).rejects.toMatchObject({ code: 'experiment-metric-failed' })
    metrics.lab.metricFor = () => card('low')
    expect((await settle(metrics, trial)).state).toBe('kept')
    const ledger = await boot()
    const open = await ledger.provider.start(charterRequest())
    ledger.lab.activationError = new Error('ledger')
    await expect(ledger.provider.run()).rejects.toThrow('ledger')
    expect(ledger.provider.get(open.id)?.state).toBe('running')
    ledger.lab.activationError = undefined
    ledger.lab.page = { rows: [{ triggerId: 'from-ledger', dutyId, at: open.startedAt }], truncated: false, untrusted: false }
    await ledger.provider.run()
    expect(ledger.provider.get(open.id)?.assignments).toEqual([])
    expect(ledger.lab.amendAttempts).toBe(0)
  })

  it('logs a routine failure and does not log shutdown as a failure', async () => {
    const logged = await boot()
    const trial = await logged.provider.start(charterRequest())
    logged.lab.activationError = 'ledger-down'
    await logged.clock.fire()
    expect(logged.lab.warnings.some(line => line.includes('ledger-down'))).toBe(true)
    expect(logged.provider.get(trial.id)?.state).toBe('running')
    logged.lab.activationError = new Error('ledger-error')
    await logged.clock.fire()
    expect(logged.lab.warnings.some(line => line.includes('ledger-error'))).toBe(true)
    const quiet = await boot()
    await quiet.clock.fire()
    expect(quiet.lab.warnings).toEqual([])
  })

  it('drops a nested routine run and a run that starts after close', async () => {
    const opened = await boot()
    await opened.provider.start(charterRequest())
    let nested = 0
    opened.lab.onActivate = () => { nested += 1; void opened.clock.fire() }
    await opened.clock.fire()
    expect(opened.lab.activationCalls).toBe(1)
    expect(nested).toBe(1)
    await opened.provider.close()
    await opened.clock.fire()
    expect(opened.lab.activationCalls).toBe(1)
  })

  it('abandons an in-flight routine without logging it as a failure', async () => {
    const opened = await boot()
    await opened.provider.start(charterRequest())
    const entered = Promise.withResolvers<undefined>()
    opened.lab.onActivate = () => { entered.resolve(undefined) }
    opened.lab.activationHang = new Promise(() => {})
    const pending = opened.clock.fire()
    await entered.promise
    await opened.provider.close()
    await pending
    expect(opened.lab.warnings.some(line => line.includes('routine failed'))).toBe(false)
  })

  it('rejects overlapping runs once the service closes', async () => {
    const opened = await boot()
    await opened.provider.start(charterRequest())
    const entered = Promise.withResolvers<undefined>()
    opened.lab.onActivate = () => { entered.resolve(undefined) }
    opened.lab.activationHang = new Promise(() => {})
    const first = opened.provider.run()
    await entered.promise
    const second = opened.provider.run()
    const closing = opened.provider.close()
    await expect(first).rejects.toMatchObject({ code: 'closed' })
    await expect(second).rejects.toMatchObject({ code: 'closed' })
    await closing
    await expect(opened.provider.run()).rejects.toMatchObject({ code: 'closed' })
    expect(() => { opened.provider.list() }).toThrow(/closed/)
    expect(() => { opened.provider.get(ExperimentId('exp-1')) }).toThrow(/closed/)
  })

  it('closes while a metric read is in flight', async () => {
    const reading = await boot()
    const readTrial = await reading.provider.start(charterRequest())
    await reading.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: readTrial.startedAt })
    reading.clock.set(readTrial.endsAt)
    const metricEntered = Promise.withResolvers<undefined>()
    reading.lab.onMetric = () => { metricEntered.resolve(undefined) }
    reading.lab.metricHang = new Promise(() => {})
    const scoring = reading.provider.run()
    await metricEntered.promise
    await reading.provider.close()
    await expect(scoring).rejects.toMatchObject({ code: 'closed' })
  })

  it('reports a missing trial row discovered while reading the ledger', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    opened.lab.page = { rows: [{ triggerId: 't', dutyId, at: started.startedAt }], truncated: false, untrusted: false }
    opened.lab.preparePage = async () => {
      await opened.domain.transaction((tx) => { tx.table('trials').delete(started.id) })
    }
    await expect(opened.provider.run()).rejects.toMatchObject({ code: 'experiment-not-found' })
  })

  it('waits for a replacement approval and then keeps the starting charter', async () => {
    const { lab, provider, clock } = await boot()
    const started = await provider.start(charterRequest(
      { budget: { dailyTokenLimit: 10 } },
      { budget: { dailyTokenLimit: 20 } },
      APPROVAL,
    ))
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt })
    lab.amendError = { code: 'approval-rejected' }
    clock.set(started.endsAt)
    await provider.run()
    expect(provider.get(started.id)?.state).toBe('awaiting-approval')
    expect(lab.warnings.filter(line => line.includes('waiting'))).toHaveLength(1)
    expect(lab.view().charter.budget.dailyTokenLimit).toBe(10)
    const replacement: ApprovalRef = { kind: 'human', principal: 'ada', at: new Date(6), requestId: 'req-2' }
    await provider.supplyApproval(started.id, replacement)
    expect(provider.get(started.id)?.state).toBe('awaiting-approval')
    expect(lab.warnings.filter(line => line.includes('waiting'))).toHaveLength(1)
    lab.amendError = { code: 'approval-required' }
    await provider.supplyApproval(started.id, replacement)
    expect(provider.get(started.id)?.state).toBe('awaiting-approval')
    lab.amendError = undefined
    const kept = await provider.supplyApproval(started.id, { ...replacement, requestId: 'req-3' })
    expect(kept.state).toBe('kept')
    expect(kept.outcome?.kept).toBe('baseline')
    expect(lab.view().charter.budget.dailyTokenLimit).toBe(100_000)
    expect(lab.amends.at(-1)?.approval?.requestId).toBe('req-3')
    const again = await provider.supplyApproval(kept.id, { ...replacement, requestId: 'req-4' })
    expect(again.approval?.requestId).toBe('req-3')
  })

  it('stores an approval during the window and rejects an incomplete one', async () => {
    const { provider } = await boot()
    const started = await provider.start(charterRequest())
    for (const approval of [
      { ...APPROVAL, principal: '' },
      { ...APPROVAL, requestId: '' },
      { ...APPROVAL, at: new Date(Number.NaN) },
      { ...APPROVAL, at: new Date(-1) },
    ]) {
      await expect(provider.supplyApproval(started.id, approval)).rejects.toMatchObject({ code: 'experiment-invalid' })
    }
    const stored = await provider.supplyApproval(started.id, APPROVAL)
    expect(stored.state).toBe('running')
    expect(stored.approval?.requestId).toBe('req-1')
    expect(provider.get(started.id)?.state).toBe('running')
  })

  it('finishes from a late trigger without assigning that trigger', async () => {
    const { provider, clock } = await boot()
    const started = await provider.start(charterRequest())
    clock.set(started.endsAt)
    expect(await provider.noteTrigger({ residentId, dutyId, triggerId: 'late', at: started.startedAt })).toBeUndefined()
    expect(provider.get(started.id)?.state).toBe('kept')
    expect(provider.get(started.id)?.assignments).toEqual([])
    const inside = await boot()
    const open = await inside.provider.start(charterRequest())
    expect(await inside.provider.noteTrigger({ residentId, dutyId, triggerId: 'past', at: open.endsAt })).toBeUndefined()
    expect(inside.provider.get(open.id)?.state).toBe('kept')
  })

  it('leaves a skill trial settling when the duty disappeared', async () => {
    const { lab, provider, clock } = await boot()
    const started = await provider.start({ kind: 'skill', residentId, dutyId, a: 'alpha', b: 'beta' })
    lab.views.set(residentId, { ...lab.view(), charter: { ...lab.view().charter, duties: [] } })
    clock.set(started.endsAt)
    await expect(provider.run()).rejects.toMatchObject({ code: 'experiment-charter-rejected' })
    expect(provider.get(started.id)?.state).toBe('settling')
  })

  it('retries the same decision after a resolve failure and opens a new one when the record is gone', async () => {
    const retried = await boot()
    const trial = await retried.provider.start(charterRequest())
    retried.clock.set(trial.endsAt)
    retried.lab.resolveMode = 'throw'
    await expect(retried.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    expect(retried.provider.get(trial.id)?.state).toBe('settling')
    retried.lab.resolveMode = 'ok'
    expect((await retried.provider.run(), retried.provider.get(trial.id)?.state)).toBe('kept')
    expect(retried.lab.openCalls).toBe(1)
    expect(retried.lab.resolveCalls).toBe(2)
    const accepted = await boot()
    const acceptedTrial = await accepted.provider.start(charterRequest())
    accepted.clock.set(acceptedTrial.endsAt)
    accepted.lab.resolveMode = 'accept-then-throw'
    await expect(accepted.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    expect((await accepted.provider.run(), accepted.provider.get(acceptedTrial.id)?.state)).toBe('kept')
    expect(accepted.lab.resolveCalls).toBe(1)
    const escalated = await boot()
    const escalatedTrial = await escalated.provider.start(charterRequest())
    escalated.clock.set(escalatedTrial.endsAt)
    escalated.lab.resolveMode = 'escalated'
    await expect(escalated.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    await expect(escalated.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    expect(escalated.provider.get(escalatedTrial.id)?.state).toBe('settling')
    const opened = await boot()
    const openTrial = await opened.provider.start(charterRequest())
    opened.clock.set(openTrial.endsAt)
    opened.lab.openError = new Error('open failed')
    await expect(opened.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    expect(opened.provider.get(openTrial.id)?.outcome?.decisionId).toBeUndefined()
    opened.lab.openError = undefined
    expect((await opened.provider.run(), opened.provider.get(openTrial.id)?.state)).toBe('kept')
    const lost = await boot()
    const lostTrial = await lost.provider.start(charterRequest())
    lost.clock.set(lostTrial.endsAt)
    lost.lab.resolveMode = 'throw'
    await expect(lost.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    lost.lab.decisions.clear()
    lost.lab.resolveMode = 'ok'
    expect((await lost.provider.run(), lost.provider.get(lostTrial.id)?.state)).toBe('kept')
    expect(lost.lab.openCalls).toBe(2)
    const unreadable = await boot()
    const unreadableTrial = await unreadable.provider.start(charterRequest())
    unreadable.clock.set(unreadableTrial.endsAt)
    unreadable.lab.resolveMode = 'throw'
    await expect(unreadable.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    unreadable.lab.decisionError = new Error('unreadable')
    await expect(unreadable.provider.run()).rejects.toMatchObject({ code: 'experiment-decision-failed' })
    expect(unreadable.provider.get(unreadableTrial.id)?.state).toBe('settling')
  })

  it('waits when the kept patch changes a protected field and the trial has no approval', async () => {
    const { lab, provider, domain, clock } = await boot()
    const started = await provider.start(charterRequest(
      { budget: { dailyTokenLimit: 10 } },
      { budget: { dailyTokenLimit: 20 } },
      APPROVAL,
    ))
    await provider.noteTrigger({ residentId, dutyId, triggerId: 't-a', at: started.startedAt })
    const stored = provider.get(started.id)
    if (stored === undefined) throw new Error('missing trial')
    const { approval: _approval, ...without } = stored
    await domain.transaction((tx) => { tx.table('trials').put(stored.id, without) })
    clock.set(started.endsAt)
    await provider.run()
    expect(provider.get(started.id)?.state).toBe('awaiting-approval')
    expect(lab.view().charter.budget.dailyTokenLimit).toBe(10)
    const kept = await provider.supplyApproval(started.id, APPROVAL)
    expect(kept.state).toBe('kept')
    expect(lab.view().charter.budget.dailyTokenLimit).toBe(100_000)
  })

  it('ignores a new trigger after a partial page and still settles when the window ends', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    opened.lab.page = { rows: [], truncated: true, untrusted: false }
    await opened.provider.run()
    expect(await opened.provider.noteTrigger({
      residentId, dutyId, triggerId: 'later', at: started.startedAt + 1,
    })).toBeUndefined()
    expect(opened.provider.get(started.id)?.assignments).toEqual([])
    const kept = await settle(opened, started)
    expect(kept.outcome?.comparison).toBe('inconclusive')
  })

  it('finishes a due trial when approval arrives and reports a charter write that is not an approval block', async () => {
    const due = await boot()
    const dueTrial = await due.provider.start(charterRequest())
    due.clock.set(dueTrial.endsAt)
    expect((await due.provider.supplyApproval(dueTrial.id, APPROVAL)).state).toBe('kept')
    const rejected = await boot()
    const trial = await rejected.provider.start(charterRequest())
    await rejected.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: trial.startedAt })
    rejected.clock.set(trial.endsAt)
    rejected.lab.amendError = new Error('nope')
    await expect(rejected.provider.run()).rejects.toMatchObject({ code: 'experiment-charter-rejected' })
    expect(rejected.provider.get(trial.id)?.state).toBe('settling')
  })

  it('drains a charter amendment released after shutdown and keeps the assignment', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    opened.lab.amendPause = gate.promise
    opened.lab.onAmend = () => { entered.resolve(undefined) }
    const noting = opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    await entered.promise
    let closed = false
    const closing = opened.provider.close().then(() => { closed = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(closed).toBe(false)
    expect(opened.lab.lastAmendSignal?.aborted).toBe(true)
    expect(opened.lab.view().charter.purpose).toBe('Original purpose')
    gate.resolve(undefined)
    await closing
    await expect(noting).resolves.toMatchObject({ triggerId: 't', variant: 'a', at: started.startedAt })
    expect(opened.domain.table('trials').get(started.id)?.assignments).toMatchObject([
      { triggerId: 't', variant: 'a', at: started.startedAt, appliedAt: started.startedAt, identity: { purpose: 'Version A' } },
    ])
    expect(opened.lab.view().charter.purpose).toBe('Version A')
  })

  it('drops an amendment that rejects because shutdown already aborted it', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    opened.lab.amendPause = gate.promise
    opened.lab.cancelAmendOnAbort = true
    opened.lab.onAmend = () => { entered.resolve(undefined) }
    const noting = opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    await entered.promise
    const closing = opened.provider.close()
    gate.resolve(undefined)
    await closing
    await expect(noting).rejects.toMatchObject({ code: 'closed' })
    expect(opened.domain.table('trials').get(started.id)?.assignments).toEqual([])
    expect(opened.lab.view().charter.purpose).toBe('Original purpose')
    expect(opened.lab.amends).toEqual([])
  })

  it('drains a decision write released after shutdown and keeps the accepted decision', async () => {
    const deciding = await boot()
    const decisionTrial = await deciding.provider.start(charterRequest())
    deciding.clock.set(decisionTrial.endsAt)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    deciding.lab.openHang = gate.promise
    deciding.lab.onOpen = () => { entered.resolve(undefined) }
    const opening = deciding.provider.run()
    await entered.promise
    let closed = false
    const closing = deciding.provider.close().then(() => { closed = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(closed).toBe(false)
    expect(deciding.lab.lastOpenSignal?.aborted).toBe(true)
    expect(deciding.lab.decisions.size).toBe(0)
    gate.resolve(undefined)
    await closing
    await opening
    const stored = deciding.domain.table('trials').get(decisionTrial.id)
    expect(stored?.state).toBe('kept')
    const decisionId = stored?.outcome?.decisionId
    expect(decisionId).toBeDefined()
    expect(deciding.lab.decisions.get(decisionId ?? '')?.outcome).toBe('accepted')
  })

  it('stops a decision write that rejects because shutdown already aborted it', async () => {
    const resolving = await boot()
    const resolveTrial = await resolving.provider.start(charterRequest())
    resolving.clock.set(resolveTrial.endsAt)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    resolving.lab.resolveHang = gate.promise
    resolving.lab.cancelResolveOnAbort = true
    resolving.lab.onResolve = () => { entered.resolve(undefined) }
    const pending = resolving.provider.run()
    await entered.promise
    const closing = resolving.provider.close()
    gate.resolve(undefined)
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'closed' })
    const stored = resolving.domain.table('trials').get(resolveTrial.id)
    expect(stored?.state).toBe('settling')
    const decisionId = stored?.outcome?.decisionId
    expect(decisionId).toBeDefined()
    expect(resolving.lab.decisions.get(decisionId ?? '')?.outcome).toBe('open')
  })

  it('stops an opening decision that rejects because shutdown already aborted it', async () => {
    const deciding = await boot()
    const decisionTrial = await deciding.provider.start(charterRequest())
    deciding.clock.set(decisionTrial.endsAt)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    deciding.lab.openHang = gate.promise
    deciding.lab.cancelOpenOnAbort = true
    deciding.lab.onOpen = () => { entered.resolve(undefined) }
    const pending = deciding.provider.run()
    await entered.promise
    const closing = deciding.provider.close()
    gate.resolve(undefined)
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'closed' })
    const stored = deciding.domain.table('trials').get(decisionTrial.id)
    expect(stored?.state).toBe('settling')
    expect(stored?.outcome?.decisionId).toBeUndefined()
    expect(deciding.lab.decisions.size).toBe(0)
  })

  it('drains the settlement charter write released after shutdown', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    opened.clock.set(started.endsAt)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    opened.lab.amendPause = gate.promise
    opened.lab.onAmend = () => { entered.resolve(undefined) }
    const pending = opened.provider.run()
    await entered.promise
    let closed = false
    const closing = opened.provider.close().then(() => { closed = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(closed).toBe(false)
    expect(opened.lab.view().charter.purpose).toBe('Version A')
    gate.resolve(undefined)
    await closing
    await pending
    expect(opened.domain.table('trials').get(started.id)?.state).toBe('kept')
    expect(opened.lab.view().charter.purpose).toBe('Original purpose')
    expect([...opened.lab.decisions.values()][0]?.outcome).toBe('accepted')
  })

  it('stops a settlement amendment that rejects because shutdown already aborted it', async () => {
    const opened = await boot()
    const started = await opened.provider.start(charterRequest())
    await opened.provider.noteTrigger({ residentId, dutyId, triggerId: 't', at: started.startedAt })
    opened.clock.set(started.endsAt)
    const gate = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    opened.lab.amendPause = gate.promise
    opened.lab.cancelAmendOnAbort = true
    opened.lab.onAmend = () => { entered.resolve(undefined) }
    const pending = opened.provider.run()
    await entered.promise
    const closing = opened.provider.close()
    gate.resolve(undefined)
    await closing
    await expect(pending).rejects.toMatchObject({ code: 'closed' })
    expect(opened.lab.view().charter.purpose).toBe('Version A')
    const stored = opened.domain.table('trials').get(started.id)
    expect(stored?.state).toBe('settling')
    expect(stored?.outcome?.kept).toBe('baseline')
    expect(opened.lab.decisions.size).toBe(0)
  })

  it('settles from the timer without an explicit run', async () => {
    const start = Date.parse('2026-11-12T00:00:00.000Z')
    const clock = createFakeClock(new Date(start))
    const opened = await boot({ clock, limits: { experimentDays: 1, experimentCheckMinutes: 1440 } })
    const started = await opened.provider.start(charterRequest())
    await clock.advance(DAY)
    expect(opened.provider.get(started.id)?.state).toBe('kept')
    expect(opened.lab.decisions.size).toBe(1)
  })

  it('rejects a note that arrives before the service has a trial only when none is open', async () => {
    const { provider } = await boot()
    expect(await provider.noteTrigger({ residentId, dutyId, triggerId: 'none' })).toBeUndefined()
  })
})
