import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { SessionId } from '@moonweaveai/dsh-session'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type { DutyService, TriggerEvent } from '@moonweaveai/dsh-experimental-duty'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import {
  DutyId, ResidentId, TopicKey,
  type Charter, type DutySpec, type ResidentView, type ScopeGrant, type TriggerSpec,
} from '@moonweaveai/dsh-experimental-resident/types'
import { Config, createSignalsPlugin, type ConfigInput, type SignalsService } from '../src/index.ts'
import type { FeedSignalInput } from '../src/types.ts'

/** Friday 00:00 UTC, the default fake-clock start. */
export const START = new Date('2026-11-13T00:00:00.000Z')

export type Admission = Awaited<ReturnType<DutyService['deliver']>>

export interface Harness {
  readonly ctx: Context
  readonly clock: Clock
  readonly signals: SignalsService
  readonly events: TriggerEvent[]
  readonly residents: ResidentView[]
  readonly reported: unknown[]
  decide: (event: TriggerEvent) => Admission | Promise<Admission>
}

export const contexts: Context[] = []

/** Clock whose instant can move backward. The pipeline only reads `now()`. */
export function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  const handle = {}
  return {
    now: () => new Date(time),
    set: (next: number) => {
      time = next
    },
    setTimeout: () => handle,
    clearTimeout: () => undefined,
    setInterval: () => handle,
    clearInterval: () => undefined,
  }
}

/** Return the next scripted id, in order. */
export function scriptedIds(values: readonly string[]): () => string {
  let index = 0
  return () => {
    const next = values[index]
    index += 1
    if (next === undefined) throw new Error('id script ran out')
    return next
  }
}

/** One watch duty whose signal trigger uses `config`. */
export function watchDuty(
  id: string,
  config: TriggerSpec['config'],
  kind: DutySpec['kind'] = 'watch',
): DutySpec {
  return {
    id: DutyId(id),
    kind,
    triggers: [{ kind: 'signal', config }],
    procedure: 'watch',
    output: 'memory-only',
    autonomy: 0,
    topicKey: { template: 'signal' },
    cooldownMs: 0,
    maxActivationsPerDay: 100,
  }
}

function autonomy(): Charter['autonomy'] {
  return {
    read: 0,
    'write-domain': 0,
    task: 0,
    'message-agent': 0,
    'message-human': 0,
    'external-send': 0,
    'merge-deploy': 0,
    spend: 0,
    workforce: 0,
  }
}

/** A resident view with the duties and scope grants a test needs. */
export function resident(options: {
  readonly id: string
  readonly state?: ResidentView['state']
  readonly duties?: readonly DutySpec[]
  readonly scopes?: readonly ScopeGrant[]
}): ResidentView {
  const id = ResidentId(options.id)
  const state = options.state ?? 'active'
  const archived = state === 'archived'
    ? { archivedAt: 0, archivedBy: { kind: 'human' as const, principal: 'ada', at: 0, requestId: 'req' } }
    : {}
  return {
    id,
    name: options.id,
    state,
    charterRevision: 1,
    createdAt: 0,
    ...archived,
    charter: {
      residentId: id,
      revision: 1,
      role: { title: 'Analyst' },
      purpose: 'Watch',
      domains: [],
      accountabilities: [],
      duties: options.duties ?? [],
      autonomy: autonomy(),
      budget: {},
      scopes: options.scopes ?? [],
      escalation: [],
      quietHours: [],
      presetId: 'preset',
      personaPage: { spaceId: 'space', pageId: 'page' },
      kpis: [],
    },
  }
}

/** A feed item about one entity. Tests override fields they care about. */
export function feed(id: string, extra: Partial<FeedSignalInput> = {}): FeedSignalInput {
  return {
    sourceId: 'alpha',
    id,
    title: 'Acme storage release',
    summary: 'Acme shipped the storage release #acme #storage',
    entities: ['acme'],
    publishedAt: START.getTime(),
    ...extra,
  }
}

function providePorts(ctx: Context, harness: Harness): void {
  const duties: DutyService = {
    registerSource: () => () => undefined,
    deliver: async (event) => {
      harness.events.push(event)
      return harness.decide(event)
    },
    ledger: () => Promise.resolve([]),
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    isPaused: () => false,
    setTriageHandler: () => undefined,
    registerLifecycleAdmission: () => () => undefined,
    beforeDelivery: () => () => undefined,
  }
  const residents: ResidentService = {
    provision: () => Promise.reject(new Error('unused')),
    get: id => harness.residents.find(item => item.id === id),
    list: () => harness.residents,
    amendCharter: () => Promise.reject(new Error('unused')),
    openThread: () => Promise.reject(new Error('unused')),
    threads: () => [],
    archive: () => Promise.reject(new Error('unused')),
    reactivate: () => Promise.reject(new Error('unused')),
    activateProbation: () => Promise.reject(new Error('unused')),
    validateCharter: () => Promise.resolve(),
    registerCharterResolver: () => () => undefined,
    registerIdentityMessage: () => () => undefined,
    onChange: () => () => undefined,
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
    rename: () => Promise.reject(new Error('Unexpected rename')),
  }
  ctx.provide('duties', duties)
  ctx.provide('residents', residents)
}

/** Boot the pipeline on an in-memory domain with a deterministic clock. */
export async function boot(options: {
  readonly config?: Partial<ConfigInput>
  readonly ids?: () => string
  readonly start?: Date
  readonly clock?: Clock
  readonly residents?: ResidentView[]
} = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = options.clock ?? createFakeClock(options.start ?? START)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const harness: Harness = {
    ctx,
    clock,
    signals: undefined as never,
    events: [],
    residents: options.residents ?? [],
    reported: [],
    decide: event => ({
      decision: 'activated',
      eventId: event.id,
      residentId: event.targets?.[0] ?? ResidentId('none'),
      dutyId: event.targetDutyId ?? DutyId('duty'),
      topicKey: TopicKey('topic'),
      sessionId: SessionId('session'),
    }),
  }
  providePorts(ctx, harness)
  let n = 0
  await ctx.plugin(
    createSignalsPlugin({ clock, ids: options.ids ?? (() => `id-${n++}`) }),
    Config({ ...options.config }),
  )
  vi.spyOn(ctx.logger, 'warn').mockImplementation((error: unknown) => {
    harness.reported.push(error)
  })
  return Object.assign(harness, { signals: ctx.signals })
}

/** The open domain runtime, for tests that stage a storage failure or a bad row. */
export function openDomain(ctx: Context, name: string) {
  const domain = ctx.storageDomain.get(name)
  if (domain === undefined) throw new Error(`domain '${name}' is not open`)
  return domain
}
