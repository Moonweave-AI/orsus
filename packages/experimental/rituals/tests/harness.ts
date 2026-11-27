import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { SessionId } from '@moonweaveai/dsh-session'
import type { DutyService, TriggerEvent } from '@moonweaveai/dsh-experimental-duty'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin, type Circle } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { DutyId, ResidentId, TopicKey, type MemberRef, type ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { Config, createRitualsPlugin, type ConfigInput, type RitualService } from '../src/index.ts'

/** Monday 08:00 UTC. */
export const START = new Date('2026-11-09T08:00:00.000Z')
export const DAY = 24 * 60 * 60_000

export const human: MemberRef = { kind: 'human', principal: 'ada' }
export const alice = { kind: 'agent', resident: ResidentId('alice') } as const satisfies MemberRef
export const bob = { kind: 'agent', resident: ResidentId('bob') } as const satisfies MemberRef

export type Admission = Awaited<ReturnType<DutyService['deliver']>>

export interface Harness {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly rituals: RitualService
  readonly events: TriggerEvent[]
  readonly posts: NewInboxItem[]
  readonly known: Set<string>
  /** Decision per delivered event; the default activates the thread. */
  decide: (event: TriggerEvent) => Admission | Promise<Admission>
  failInbox: boolean
  readonly reported: unknown[]
}

export const contexts: Context[] = []

export async function boot(options: {
  readonly media?: MemoryStorageMedia
  readonly start?: Date
  readonly config?: Partial<ConfigInput>
  readonly ids?: () => string
} = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(options.start ?? START)
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const posts: NewInboxItem[] = []
  const events: TriggerEvent[] = []
  const known = new Set(['alice', 'bob'])
  const harness: Harness = {
    ctx, clock, media, events, posts, known,
    rituals: undefined as never,
    reported: [],
    failInbox: false,
    decide: event => ({
      decision: 'activated',
      eventId: event.id,
      residentId: ResidentId('alice'),
      dutyId: DutyId('duty'),
      topicKey: TopicKey('topic'),
      sessionId: SessionId('session'),
    }),
  }
  const inbox: HumanInboxService = {
    revokeResident: async () => undefined,
    describeToolApproval: () => ({ approved: () => false, release: () => {} }),
    post: async (item) => {
      if (harness.failInbox) throw new Error('inbox down')
      posts.push(structuredClone(item))
      const stored: HumanInboxItem = {
        id: InboxItemId(`inbox-${posts.length}`), kind: item.kind, to: [...item.to], from: item.from, title: item.title,
        body: item.body, basis: item.basis ?? {}, section: item.section ?? item.kind, state: 'open', createdAt: 0,
      }
      return stored
    },
    decide: () => Promise.reject(new Error('unused')),
    setLater: () => Promise.reject(new Error('unused')),
    snooze: () => Promise.reject(new Error('unused')),
    reopen: () => Promise.reject(new Error('unused')),
    reply: () => Promise.reject(new Error('unused')),
    postSystemAlert: () => Promise.reject(new Error('unused')),
    get: () => undefined,
    list: () => ({ items: [], total: 0 }),
    audit: () => [],
    onChange: () => () => undefined,
  }
  const duties: DutyService = {
    usageSince: () => Promise.resolve([]),
    registerSource: () => () => undefined,
    deliverDirectMessage: () => Promise.reject(new Error('Rituals deliver trigger events.')),
    deliver: async (event) => {
      events.push(event)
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
    validateCharter: async () => undefined,
    provision: vi.fn<ResidentService['provision']>(),
    get: id => known.has(id) ? { id, name: `Name ${id}` } as ResidentView : undefined,
    lastNamedDailyCostLimitUsd: () => undefined,
    list: () => [],
    amendCharter: vi.fn<ResidentService['amendCharter']>(),
    openThread: vi.fn<ResidentService['openThread']>(),
    threads: () => [],
    archive: vi.fn<ResidentService['archive']>(),
    reactivate: vi.fn<ResidentService['reactivate']>(),
    activateProbation: vi.fn<ResidentService['activateProbation']>(() => Promise.reject(new Error('Unexpected probation activation'))),
    registerCharterResolver: () => () => undefined,
    registerIdentityMessage: () => () => undefined,
    onChange: () => () => undefined,
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
    rename: () => Promise.reject(new Error('Unexpected rename')),
  }
  ctx.provide('humanInbox', inbox)
  ctx.provide('duties', duties)
  ctx.provide('residents', residents)
  let org = 0
  await ctx.plugin(createOrgPlugin({ clock, ids: () => `org-${org++}` }), OrgConfig({ ownerPrincipal: 'owner' }))
  let n = 0
  await ctx.plugin(createRitualsPlugin({ clock, ids: options.ids ?? (() => `ritual-${n++}`) }), Config({ ownerPrincipal: 'owner', ...options.config }))
  vi.spyOn(ctx.logger, 'error').mockImplementation((error: unknown) => { harness.reported.push(error) })
  return Object.assign(harness, { rituals: ctx.rituals })
}

/** Create a circle whose coordinator is `alice` and whose other role is filled by `bob` and the human. */
export async function circleOf(h: Harness): Promise<Circle> {
  const { org } = h.ctx
  const circle = await org.createCircle({ name: 'Product engineering', purpose: 'Ship', domains: ['product'] })
  await org.createRole({ id: circle.coordinatorRole, circleId: circle.id, name: 'Coordinator', purpose: 'Coordinate', accountabilities: ['plan'] })
  await org.assign(circle.coordinatorRole, alice)
  const builder = await org.createRole({ circleId: circle.id, name: 'Builder', purpose: 'Build', accountabilities: ['build'] })
  await org.assign(builder.id, bob)
  const reviewer = await org.createRole({ circleId: circle.id, name: 'Reviewer', purpose: 'Review', accountabilities: ['review'] })
  await org.assign(reviewer.id, human)
  return circle
}
