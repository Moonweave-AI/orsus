import { vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type {
  HumanInboxItem, HumanInboxService, InboxAuditEntry, InboxChange, NewInboxItem,
} from '@moonweaveai/dsh-experimental-human-inbox/types'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type { OrgService } from '@moonweaveai/dsh-experimental-org/types'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import {
  CircleId, KeyResultId, ReplanConfig, SignalId, createReplanPlugin,
  type NewReplanProposal, type ReplanApplier, type ReplanApplyRequest, type ReplanConfigInput, type ReplanService,
  type SignalsService, type SpaceSignalInput,
} from '../src/index.ts'
import { START, boot, movableClock, resident, type Harness } from './harness.ts'

export const HOUR = 3_600_000
export const CIRCLE = CircleId('circle-a')
export const AUTHOR = ResidentId('author')
export const COORDINATOR = ResidentId('coord')
export const OWNER = 'owner-1'

/** In-memory inbox with the three methods the service reads plus a settle helper. */
export interface FakeInbox extends HumanInboxService {
  readonly items: HumanInboxItem[]
  readonly posted: NewInboxItem[]
  failPosts: boolean
  listeners: Set<(change: InboxChange) => void>
  settle(id: string, state: HumanInboxItem['state'], actor?: InboxAuditEntry['actor'], notify?: boolean): void
  /** Forget an item so `get` returns undefined. */
  remove(id: string): void
}

export function fakeInbox(): FakeInbox {
  const items = new Map<string, HumanInboxItem>()
  const audits = new Map<string, InboxAuditEntry[]>()
  const inbox: FakeInbox = {
    items: [],
    posted: [],
    failPosts: false,
    listeners: new Set(),
    postSystemAlert: () => Promise.reject(new Error('unused')),
    revokeResident: () => Promise.resolve(),
    decide: () => Promise.reject(new Error('unused')),
    setLater: () => Promise.reject(new Error('unused')),
    snooze: () => Promise.reject(new Error('unused')),
    reopen: () => Promise.reject(new Error('unused')),
    reply: () => Promise.reject(new Error('unused')),
    list: () => ({ items: [], total: 0 }),
    post: (item) => {
      if (inbox.failPosts) return Promise.reject(new Error('inbox down'))
      inbox.posted.push(item)
      const stored: HumanInboxItem = {
        id: InboxItemId(`item-${inbox.posted.length}`),
        kind: item.kind,
        to: item.to,
        from: item.from,
        title: item.title,
        body: item.body,
        basis: item.basis ?? {},
        section: item.section ?? item.kind,
        state: 'open',
        createdAt: 0,
        expiresAt: item.expiresAt,
      }
      items.set(stored.id, stored)
      inbox.items.push(stored)
      return Promise.resolve(stored)
    },
    get: id => items.get(id),
    audit: id => audits.get(id) ?? [],
    onChange: (listener) => {
      inbox.listeners.add(listener)
      return () => { inbox.listeners.delete(listener) }
    },
    settle: (id, state, actor, notify = true) => {
      const current = items.get(id)
      if (current === undefined) throw new Error('no item')
      const next = { ...current, state }
      items.set(id, next)
      if (actor !== undefined) {
        audits.set(id, [{ seq: 1, itemId: current.id, action: state as InboxAuditEntry['action'], actor, at: 0 }])
      }
      if (notify) for (const listener of inbox.listeners) listener({ type: 'decided', item: next })
    },
    remove: (id) => { items.delete(id) },
  }
  return inbox
}

export interface ReplanHarness {
  readonly base: Harness
  readonly ctx: Context
  readonly replans: ReplanService
  readonly inbox: FakeInbox
  readonly applied: ReplanApplyRequest[]
  readonly reported: unknown[]
  readonly coordinator: { current: MemberRef | undefined; throws: boolean }
  readonly circles: Set<string>
  readonly clock: ReturnType<typeof movableClock>
  readonly signals: SignalsService
  readonly applier: ReplanApplier
  /** Ids of fresh spaces and feeds, in order. */
  space(id: string, extra?: Partial<SpaceSignalInput>): ReturnType<SignalsService['ingestSpace']>
}

/** Resident with every autonomy level the test names. */
export function withAutonomy(id: string, task: 0 | 1 | 2 | 3 | 4, state: 'active' | 'archived' = 'active') {
  const view = resident({ id, state })
  return { ...view, charter: { ...view.charter, autonomy: { ...view.charter.autonomy, task } } }
}

export async function bootReplans(options: {
  readonly config?: Partial<ReplanConfigInput>
  readonly residents?: ReturnType<typeof withAutonomy>[]
  readonly withApplier?: boolean
  readonly ids?: () => string
  readonly prepare?: (ctx: Context) => Promise<void>
} = {}): Promise<ReplanHarness> {
  const clock = movableClock(START.getTime())
  const base = await boot({
    clock,
    residents: options.residents ?? [withAutonomy('author', 1), withAutonomy('coord', 3)],
  })
  const inbox = fakeInbox()
  const circles = new Set<string>([CIRCLE])
  const coordinator: ReplanHarness['coordinator'] = { current: { kind: 'agent', resident: COORDINATOR }, throws: false }
  const org: Pick<OrgService, 'circle' | 'coordinatorOf'> = {
    circle: id => (circles.has(id) ? ({ id } as never) : undefined),
    coordinatorOf: () => {
      if (coordinator.throws || coordinator.current === undefined) throw new Error('no coordinator')
      return coordinator.current
    },
  }
  base.ctx.provide('org', org as OrgService)
  base.ctx.provide('humanInbox', inbox)
  await options.prepare?.(base.ctx)
  let n = 0
  await base.ctx.plugin(
    createReplanPlugin({ clock, ids: options.ids ?? (() => `p${n++}`) }),
    ReplanConfig({ ownerPrincipal: OWNER, ...options.config }),
  )
  const reported: unknown[] = []
  vi.spyOn(base.ctx.logger, 'warn').mockImplementation((error: unknown) => { reported.push(error) })
  const applied: ReplanApplyRequest[] = []
  const applier: ReplanApplier = {
    apply: (request) => {
      applied.push(request)
      return Promise.resolve({ revisions: [`rev-${request.proposalId}`] })
    },
  }
  if (options.withApplier !== false) base.ctx.replans.registerApplier(applier)
  return {
    base,
    ctx: base.ctx,
    replans: base.ctx.replans,
    inbox,
    applied,
    reported,
    coordinator,
    circles,
    clock,
    signals: base.signals,
    applier,
    space: (id, extra = {}) => base.signals.ingestSpace({
      spaceId: 'space', reason: 'change', title: `Title ${id}`, body: `Body ${id} #tag${id} #shared`, eventId: id,
      publishedAt: START.getTime(), ...extra,
    }),
  }
}

/** A valid low-impact proposal over one task, citing the given signal. */
export function proposalFor(signal: string, extra: Partial<NewReplanProposal> = {}): NewReplanProposal {
  return {
    author: AUTHOR,
    circleId: CIRCLE,
    impact: { keyResults: [], projects: ['project-1'], scheduleDeltaDays: 1 },
    changes: [{ op: 'update', target: { kind: 'task', id: 'task-1' }, patch: { title: 'Renamed' } }],
    evidence: { signals: [SignalId(signal)], summary: 'A vendor shipped a change.' },
    ...extra,
  }
}

export { KeyResultId }
