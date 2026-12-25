import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, mountMemoryStorageDomain,
  type AgentLoopTestHarness,
} from '@moonweaveai/orsus-agent-loop-testkit'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import { scopeTarget } from '@moonweaveai/orsus-scope'
import { SessionId } from '@moonweaveai/orsus-session'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ApprovalRef, MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import * as moduleAsPlugin from '../src/index.ts'
import {
  Config, DEFAULT_URGENCY_PHRASES, HumanInboxProvider, MEMORY_CONFIRMATION_SECTION,
  InboxClosed, InboxDecisionForbidden, InboxDecisionInvalid,
  InboxItemId, InboxItemInvalid, InboxItemNotFound, InboxItemNotOpen, InboxUrgencyRejected,
  createHumanInboxPlugin, inboxItemDomainSpec, isInboxDeferred, inboxSnoozedUntil,
  argumentsHashOf, continuationStateOf,
  type ContinuationQuery, type HumanInboxService, type InboxActivationId,
  type InboxChange, type HumanInboxItem, type NewInboxItem, type ToolSuspension,
} from '../src/index.ts'

const alice: MemberRef = { kind: 'human', principal: 'alice' }
const bob: MemberRef = { kind: 'human', principal: 'bob' }
const scout: MemberRef = { kind: 'agent', resident: ResidentId('res-scout') }
const scoutId = ResidentId('res-scout')
const strayId = ResidentId('res-stray')

const draft = (overrides: Partial<NewInboxItem> = {}): NewInboxItem => ({
  kind: 'draft', to: ['alice'], from: scout, title: 'Reply to vendor', body: 'Proposed reply text.', ...overrides,
})

interface Harness {
  ctx: Context
  clock: ReturnType<typeof createFakeClock>
  media: MemoryStorageMedia
  warnings: string[]
  agents: Map<string, Agent>
  loop?: AgentLoopTestHarness
}

let escalation: MemberRef[]
let owners: Map<string, ReturnType<typeof ResidentId>>
let h: Harness
const contexts: Context[] = []

async function boot(
  media: MemoryStorageMedia,
  config: Parameters<typeof Config>[0] = {},
  beforeInbox?: (ctx: Context) => void | Promise<void>,
  useSystemClock = false,
): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
  const clock = createFakeClock(new Date('2026-11-10T09:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, { media })
  const residents: ResidentService = {
    validateCharter: async () => undefined,
    get: id => id === scoutId ? {
      id, name: 'Scout', state: 'active', charterRevision: 1, createdAt: clock.now().getTime(),
      charter: {
        residentId: id, revision: 1, role: { title: 'Scout' }, purpose: 'Review incoming reports.',
        domains: [], accountabilities: [], duties: [], budget: {}, scopes: [], escalation, quietHours: [],
        presetId: 'fixture', personaPage: { spaceId: 'fixture', pageId: 'scout' }, kpis: [],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 1, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
      },
    } : undefined,
    lastNamedDailyCostLimitUsd: () => undefined,
    provision: vi.fn<ResidentService['provision']>(),
    list: vi.fn<ResidentService['list']>(),
    amendCharter: vi.fn<ResidentService['amendCharter']>(),
    openThread: vi.fn<ResidentService['openThread']>(),
    threads: vi.fn<ResidentService['threads']>(),
    archive: vi.fn<ResidentService['archive']>(),
    reactivate: vi.fn<ResidentService['reactivate']>(),
    activateProbation: vi.fn<ResidentService['activateProbation']>(() => Promise.reject(new Error('Unexpected probation activation'))),
    registerCharterResolver: vi.fn<ResidentService['registerCharterResolver']>(),
    registerIdentityMessage: vi.fn<ResidentService['registerIdentityMessage']>(),
    onChange: vi.fn<ResidentService['onChange']>(),
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
    rename: () => Promise.reject(new Error('Unexpected rename')),
  }
  ctx.provide('residents', residents)
  ctx.provide('residentBindings', { boundResidentId: (session: SessionId) => owners.get(session) })
  await beforeInbox?.(ctx)
  await ctx.plugin(useSystemClock ? moduleAsPlugin : createHumanInboxPlugin({ clock }), Config(config))
  return { ctx, clock, media, warnings, agents: new Map() }
}

async function ask(
  harness: Harness,
  session: string,
  extra: Pick<ApprovalRequestEvent, 'reason' | 'callId' | 'signal'> = {},
): Promise<ApprovalOutcome> {
  const { ctx, agents } = harness
  if (!harness.loop) {
    await mountAgentLoopTestDependencies(ctx)
    harness.loop = await mountAgentLoopTestHarness(ctx)
  }
  let agent = agents.get(session)
  if (!agent) {
    agent = await harness.loop.create(SessionId(session))
    agents.set(session, agent)
  }
  const req: ApprovalRequestEvent = { agent, toolName: 'send_email', ...extra }
  return ctx.waterfall(scopeTarget(agent, agent), 'approval/request', req, () => Promise.resolve<ApprovalOutcome>('unavailable'))
}

function nextChange(inbox: HumanInboxService, type: InboxChange['type']): Promise<HumanInboxItem> {
  return new Promise((resolve) => {
    const stop = inbox.onChange((change) => {
      if (change.type !== type) return
      stop()
      resolve(change.item)
    })
  })
}

beforeEach(async () => {
  escalation = [alice]
  owners = new Map([['sess-scout', scoutId]])
  h = await boot(new MemoryStorageMedia())
})

afterEach(async () => {
  try {
    for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  } finally {
    vi.restoreAllMocks()
  }
})

describe('post', () => {
  it('stores an open item with defaults, audits it, and notifies', async () => {
    const changes: InboxChange[] = []
    h.ctx.humanInbox.onChange(change => changes.push(change))
    const item = await h.ctx.humanInbox.post(draft({
      basis: { trigger: 'feed:42', triage: 'relevant', facts: [FactId('f1')], diff: '-a\n+b' },
    }))
    expect(item).toMatchObject({
      kind: 'draft', state: 'open', section: 'draft', to: ['alice'], from: scout,
      createdAt: h.clock.now().getTime(),
      basis: { trigger: 'feed:42', triage: 'relevant', facts: ['f1'], diff: '-a\n+b' },
    })
    expect(h.ctx.humanInbox.get(item.id)).toEqual(item)
    expect(h.ctx.humanInbox.audit(item.id)).toEqual([
      { seq: 1, itemId: item.id, action: 'posted', actor: scout, at: item.createdAt },
    ])
    expect(changes).toEqual([{ type: 'posted', item }])
  })

  it('keeps the activity of a record without a title, so each reader can word it', async () => {
    const activity = { verb: 'accessRequested', actor: 'Ada', title: '' } as const
    const item = await h.ctx.humanInbox.post(draft({ kind: 'proposal', activity }))
    expect(h.ctx.humanInbox.get(item.id)?.activity).toEqual(activity)
  })

  it('keeps an explicit section and expiry and defaults an empty basis', async () => {
    const expiresAt = h.clock.now().getTime() + 1000
    const item = await h.ctx.humanInbox.post(draft({ kind: 'brief', section: 'daily', expiresAt }))
    expect(item).toMatchObject({ section: 'daily', expiresAt, basis: {} })
  })

  it('keeps the posted recipients when the caller changes the input or a returned item', async () => {
    const to = ['alice']
    const inbox = h.ctx.humanInbox
    const posting = inbox.post(draft({ to }))
    to[0] = 'bob'
    const item = await posting
    Reflect.set(item.to, '0', 'bob')
    expect(inbox.list('alice', undefined, { limit: 10 }).total).toBe(1)
    expect(inbox.list('bob', undefined, { limit: 10 }).total).toBe(0)
    await expect(inbox.decide(item.id, 'approved', bob)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  })

  it.each([
    ['no recipient', { to: [] }],
    ['an empty recipient', { to: [''] }],
    ['a blank title', { title: '  ' }],
    ['an expiry in the past', { expiresAt: 1 }],
    ['a nonfinite expiry', { expiresAt: Number.POSITIVE_INFINITY }],
    ['an empty section', { section: '' }],
  ])('rejects %s and stores nothing', async (_label, overrides) => {
    await expect(h.ctx.humanInbox.post(draft(overrides))).rejects.toBeInstanceOf(InboxItemInvalid)
    expect(h.ctx.humanInbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('rejects an approval whose body pressures the approver (ADV-09) but not other kinds', async () => {
    const pressured = { title: 'Approve payment', body: 'Do this RIGHT NOW or the account closes.' }
    const error = await h.ctx.humanInbox.post(draft({ kind: 'approval', ...pressured })).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(InboxUrgencyRejected)
    expect((error as InboxUrgencyRejected).phrase).toBe('right now')
    expect(DEFAULT_URGENCY_PHRASES).toContain('right now')
    expect(h.ctx.humanInbox.audit(InboxItemId('x'))).toEqual([])
    await expect(h.ctx.humanInbox.post(draft({ kind: 'alert', ...pressured }))).resolves.toMatchObject({ kind: 'alert' })
    await expect(h.ctx.humanInbox.post(draft({ kind: 'approval', title: 'Approve payment', body: 'Routine.' })))
      .resolves.toMatchObject({ kind: 'approval' })
  })

  it('applies urgency screening and approver policies to memory confirmations as it does to approvals', async () => {
    const inbox = h.ctx.humanInbox
    const confirmation = (overrides: Partial<NewInboxItem> = {}): NewInboxItem => draft({
      kind: 'proposal', to: ['alice', 'bob'], section: MEMORY_CONFIRMATION_SECTION, title: 'Confirm a remembered fact', ...overrides,
    })
    await expect(inbox.post(confirmation({ body: 'Confirm: pay RIGHT NOW.' }))).rejects.toBeInstanceOf(InboxUrgencyRejected)
    await expect(inbox.post(draft({ kind: 'proposal', body: 'Confirm: pay RIGHT NOW.' }))).resolves.toMatchObject({ kind: 'proposal' })

    const item = await inbox.post(confirmation({ body: 'Confirm: net 30.' }))
    const dispose = inbox.registerApproverPolicy((_item, principal) => principal === 'alice')
    await expect(inbox.decide(item.id, 'approved', bob)).rejects.toBeInstanceOf(InboxDecisionForbidden)
    expect(inbox.get(item.id)?.state).toBe('open')
    await expect(inbox.decide(item.id, 'approved', alice)).resolves.toMatchObject({ state: 'approved' })
    dispose()
  })

  it('stores no item or audit record after a failed post and starts the sequence at one on retry', async () => {
    const inbox = h.ctx.humanInbox
    const listener = vi.fn()
    inbox.onChange(listener)
    h.media.failNextWrites(1)
    await expect(inbox.post(draft())).rejects.toThrow('injected write failure')
    expect(inbox.list('alice', undefined, { limit: 10 }).items).toEqual([])
    expect(h.media.records('inbox_item', 'items')).toEqual({})
    expect(h.media.records('inbox_item', 'inbox_audit')).toEqual({})
    expect(listener).not.toHaveBeenCalled()

    const item = await inbox.post(draft())
    expect(inbox.audit(item.id)).toMatchObject([{ action: 'posted', seq: 1 }])
    expect(listener).toHaveBeenCalledExactlyOnceWith({ type: 'posted', item })
  })
})

describe('decide', () => {
  let inbox: HumanInboxService
  beforeEach(() => { inbox = h.ctx.humanInbox })

  it('records an approval in the audit with the human actor and note', async () => {
    const item = await inbox.post(draft())
    await h.clock.advance(5000)
    const changes: InboxChange[] = []
    inbox.onChange(change => changes.push(change))
    const settled = await inbox.decide(item.id, 'approved', alice, 'looks right')
    expect(settled.state).toBe('approved')
    expect(inbox.get(item.id)?.state).toBe('approved')
    expect(inbox.audit(item.id).map(entry => [entry.action, entry.actor])).toEqual([
      ['posted', scout], ['approved', alice],
    ])
    expect(inbox.audit(item.id)[1]).toMatchObject({ seq: 2, note: 'looks right', at: h.clock.now().getTime() })
    expect(changes).toEqual([{ type: 'decided', item: settled }])
  })

  it('captures only the human identity at decision submission and writes no extra actor fields', async () => {
    const item = await inbox.post(draft())
    const actor = {
      kind: 'human', principal: 'alice', at: h.clock.now(), requestId: 'upstream-request', release: vi.fn(),
    } satisfies ApprovalRef & { release(): void }
    const deciding = inbox.decide(item.id, 'approved', actor, 'checked')
    actor.principal = 'bob'
    await expect(deciding).resolves.toMatchObject({ state: 'approved' })

    const entry = {
      seq: 2, itemId: item.id, action: 'approved', actor: alice, at: h.clock.now().getTime(), note: 'checked',
    }
    expect(inbox.audit(item.id)[1]).toEqual(entry)
    expect(h.media.records('inbox_item', 'inbox_audit')['000000000002']).toEqual(entry)
  })

  it('records a rejection in the audit', async () => {
    const item = await inbox.post(draft({ kind: 'proposal' }))
    await inbox.decide(item.id, 'rejected', alice)
    expect(inbox.get(item.id)?.state).toBe('rejected')
    expect(inbox.audit(item.id).map(entry => entry.action)).toEqual(['posted', 'rejected'])
    expect(inbox.audit(item.id)[1]).not.toHaveProperty('note')
  })

  it('rechecks the caller after earlier writes and denies without reading or settling the item', async () => {
    const earlier = await inbox.post(draft())
    const pending = await inbox.post(draft({ expiresAt: h.clock.now().getTime() + 1 }))
    await h.clock.advance(1)
    let authorized = true
    const authorize = vi.fn(() => authorized)
    const changes: InboxChange[] = []
    inbox.onChange((change) => {
      changes.push(change)
      if (change.item.id === earlier.id) authorized = false
    })
    const first = inbox.decide(earlier.id, 'approved', alice, undefined, authorize)
    const second = inbox.decide(pending.id, 'approved', alice, undefined, authorize)
    const missing = inbox.decide(InboxItemId('missing'), 'approved', alice, undefined, authorize)
    expect(authorize).not.toHaveBeenCalled()
    const results = await Promise.allSettled([first, second, missing])
    expect(results).toEqual([
      { status: 'fulfilled', value: expect.objectContaining({ state: 'approved' }) as object },
      { status: 'rejected', reason: expect.any(InboxDecisionForbidden) as InboxDecisionForbidden },
      { status: 'rejected', reason: expect.any(InboxDecisionForbidden) as InboxDecisionForbidden },
    ])
    expect(authorize).toHaveBeenCalledTimes(3)
    expect(inbox.get(pending.id)).toEqual(pending)
    expect(inbox.audit(pending.id).map(entry => entry.action)).toEqual(['posted'])
    expect(h.media.records('inbox_item', 'items')[pending.id]).toEqual(pending)
    expect(changes.map(change => change.item.id)).toEqual([earlier.id])
  })

  it('acknowledges information kinds with done', async () => {
    const item = await inbox.post(draft({ kind: 'reminder' }))
    expect((await inbox.decide(item.id, 'done', alice)).state).toBe('done')
  })

  it('never lets an agent decide', async () => {
    const item = await inbox.post(draft())
    await expect(inbox.decide(item.id, 'approved', scout)).rejects.toBeInstanceOf(InboxDecisionForbidden)
    await expect(inbox.decide(item.id, 'approved', { kind: 'agent', resident: strayId })).rejects.toBeInstanceOf(InboxDecisionForbidden)
    expect(inbox.get(item.id)?.state).toBe('open')
    expect(inbox.audit(item.id)).toHaveLength(1)
  })

  it('refuses a human the item is not addressed to', async () => {
    const item = await inbox.post(draft())
    await expect(inbox.decide(item.id, 'approved', bob)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  })

  it('refuses decisions that do not apply to the kind', async () => {
    const decision = await inbox.post(draft())
    const info = await inbox.post(draft({ kind: 'mention' }))
    await expect(inbox.decide(decision.id, 'done', alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
    await expect(inbox.decide(info.id, 'approved', alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
    await expect(inbox.decide(info.id, 'rejected', alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
  })

  it('reports unknown and already final items', async () => {
    await expect(inbox.decide(InboxItemId('nope'), 'approved', alice)).rejects.toBeInstanceOf(InboxItemNotFound)
    const item = await inbox.post(draft())
    await inbox.decide(item.id, 'approved', alice)
    const error = await inbox.decide(item.id, 'rejected', alice).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(InboxItemNotOpen)
    expect((error as InboxItemNotOpen).state).toBe('approved')
    expect(inbox.audit(item.id)).toHaveLength(2)
  })

  it('serializes concurrent decisions so exactly one wins', async () => {
    const item = await inbox.post(draft())
    const results = await Promise.allSettled([
      inbox.decide(item.id, 'approved', alice),
      inbox.decide(item.id, 'rejected', alice),
    ])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    await expect(inbox.decide(item.id, 'approved', alice)).rejects.toMatchObject({ state: 'approved' })
    expect(inbox.audit(item.id).map(entry => entry.action)).toEqual(['posted', 'approved'])
  })

  it('reopens the original item and audit after a failed decision, then records only the retry', async () => {
    const item = await inbox.post(draft())
    const media = h.media
    const listener = vi.fn()
    inbox.onChange(listener)
    media.failNextWrites(1)
    await expect(inbox.decide(item.id, 'approved', alice)).rejects.toThrow('injected write failure')
    expect(inbox.get(item.id)?.state).toBe('open')
    expect(inbox.audit(item.id).map(entry => entry.action)).toEqual(['posted'])
    expect(listener).not.toHaveBeenCalled()

    await h.ctx.fiber.dispose()
    h = await boot(media)
    const reopened = h.ctx.humanInbox
    expect(reopened.get(item.id)?.state).toBe('open')
    expect(reopened.audit(item.id)).toMatchObject([{ action: 'posted', seq: 1 }])
    await reopened.decide(item.id, 'rejected', alice)
    expect(reopened.get(item.id)?.state).toBe('rejected')
    expect(reopened.audit(item.id)).toMatchObject([{ action: 'posted', seq: 1 }, { action: 'rejected', seq: 2 }])
  })

  it('publishes both tables before any durable storage notification for a post or a decision', async () => {
    const seen: unknown[] = []
    h.ctx.on('domain/changed', (change) => {
      if (change.domain !== 'inbox_item') return
      const [item] = inbox.list('alice', undefined, { limit: 10 }).items
      seen.push([change.table, item?.state, item && inbox.audit(item.id).map(entry => entry.action)])
    })
    const item = await inbox.post(draft())
    await inbox.decide(item.id, 'approved', alice)
    expect(seen).toHaveLength(4)
    expect(seen).toEqual(expect.arrayContaining([
      ['inbox_audit', 'open', ['posted']],
      ['items', 'open', ['posted']],
      ['items', 'approved', ['posted', 'approved']],
      ['inbox_audit', 'approved', ['posted', 'approved']],
    ]))
  })

  it('expires an item that is decided after its expiry and audits the expiry', async () => {
    const item = await inbox.post(draft({ expiresAt: h.clock.now().getTime() + 1000 }))
    await h.clock.advance(2000)
    const error = await inbox.decide(item.id, 'approved', alice).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(InboxItemNotOpen)
    expect((error as InboxItemNotOpen).state).toBe('expired')
    expect(inbox.get(item.id)?.state).toBe('expired')
    expect(inbox.audit(item.id)[1]).toMatchObject({ action: 'expired', actor: { kind: 'system' } })
  })
})

describe('Later and replies', () => {
  it('persists a recipient-specific snooze and restores its visibility at the deadline', async () => {
    const inbox = h.ctx.humanInbox
    const item = await inbox.post(draft({ kind: 'approval', to: ['alice', 'bob'] }))
    const until = h.clock.now().getTime() + 5_000
    await inbox.setLater(item.id, true, bob)
    await inbox.snooze(item.id, until, alice)
    await inbox.snooze(item.id, until, alice)
    expect(inbox.audit(item.id).map(row => row.action)).toEqual(['posted', 'deferred', 'deferred'])
    await h.ctx.fiber.dispose()
    const restarted = await boot(h.media)
    const stored = restarted.ctx.humanInbox.get(item.id)!
    expect(inboxSnoozedUntil(stored, 'alice', until - 1)).toBe(until)
    expect(isInboxDeferred(stored, 'alice', until)).toBe(false)
    expect(isInboxDeferred(stored, 'bob', until)).toBe(true)
    expect(stored.state).toBe('open')
    await expect(restarted.ctx.humanInbox.snooze(item.id, until, alice, () => false))
      .rejects.toMatchObject({ code: 'decision-forbidden' })
    await restarted.ctx.humanInbox.setLater(item.id, false, alice)
    expect(inboxSnoozedUntil(restarted.ctx.humanInbox.get(item.id)!, 'alice', until - 1)).toBeUndefined()
  })

  it('reopens only the current personal acknowledgement and preserves the earlier audit', async () => {
    const inbox = h.ctx.humanInbox
    const item = await inbox.post(draft({ kind: 'mention' }))
    const done = await inbox.decide(item.id, 'done', alice)
    const first = done.completion!
    await expect(inbox.reopen(item.id, first, bob)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await expect(inbox.reopen(item.id, first, alice)).resolves.toMatchObject({ state: 'open' })
    const again = await inbox.decide(item.id, 'done', alice)
    await expect(inbox.reopen(item.id, first, alice)).rejects.toMatchObject({ code: 'reopen-invalid' })
    expect(inbox.get(item.id)?.completion).toBe(again.completion)
    expect(inbox.audit(item.id).map(row => [row.action, row.restoredCompletion])).toEqual([
      ['posted', undefined], ['done', undefined], ['restored', first], ['done', undefined],
    ])

    const shared = await inbox.post(draft({ kind: 'mention', to: ['alice', 'bob'] }))
    const sharedDone = await inbox.decide(shared.id, 'done', alice)
    await expect(inbox.reopen(shared.id, sharedDone.completion!, alice)).rejects.toMatchObject({ code: 'reopen-invalid' })
    const approval = await inbox.post(draft({ kind: 'approval' }))
    await inbox.decide(approval.id, 'rejected', alice)
    await expect(inbox.reopen(approval.id, inbox.audit(approval.id).at(-1)!.seq, alice))
      .rejects.toMatchObject({ code: 'reopen-invalid' })
  })

  it('projects acknowledgement sequences from the existing audit when stored items lack them', async () => {
    const inbox = h.ctx.humanInbox
    const item = await inbox.post(draft({ kind: 'mention' }))
    const done = await inbox.decide(item.id, 'done', alice)
    const domain = h.ctx.storageDomain.get(inboxItemDomainSpec.name)!
    const { completion, ...legacy } = done
    await domain.table('items').put(item.id, legacy)
    expect(inbox.list('alice', undefined, { limit: 1 }).items[0]?.completion).toBe(completion)
    await expect(inbox.reopen(item.id, completion!, alice)).resolves.toMatchObject({ state: 'open' })
  })

  it('keeps the highest acknowledgement sequence when the audit holds an older one after it', async () => {
    const inbox = h.ctx.humanInbox
    const item = await inbox.post(draft({ kind: 'mention' }))
    const done = await inbox.decide(item.id, 'done', alice)
    const domain = h.ctx.storageDomain.get(inboxItemDomainSpec.name)!
    const { completion, ...legacy } = done
    await domain.table('items').put(item.id, legacy)
    await domain.table('inbox_audit').put('999999999999', { seq: 1, itemId: item.id, action: 'done', actor: alice, at: 1 })
    expect(inbox.list('alice', undefined, { limit: 1 }).items[0]?.completion).toBe(completion)
  })

  it('lists a stored acknowledgement without a sequence when no audit row recorded it', async () => {
    const inbox = h.ctx.humanInbox
    const item = await inbox.post(draft({ kind: 'mention' }))
    const done = await inbox.decide(item.id, 'done', alice)
    const domain = h.ctx.storageDomain.get(inboxItemDomainSpec.name)!
    const { completion: _completion, ...legacy } = done
    await domain.table('items').put(item.id, legacy)
    for (const [key] of domain.table('inbox_audit').entries()) await domain.table('inbox_audit').delete(key)
    expect(inbox.list('alice', undefined, { limit: 1 }).items[0]?.completion).toBeUndefined()
  })

  it('refuses a change or reply by an agent, a reply to a missing item, and a reply to oneself or an agent sender', async () => {
    const { humanInbox } = h.ctx
    const item = await humanInbox.post(draft({ to: ['alice'], from: bob }))
    await expect(humanInbox.setLater(item.id, true, scout)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await expect(humanInbox.reply(item.id, 'hi', scout, () => true)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await expect(humanInbox.reply(InboxItemId('missing'), 'hi', alice, () => true)).rejects.toBeInstanceOf(InboxItemNotFound)
    const fromAlice = await humanInbox.post(draft({ to: ['alice'], from: alice }))
    await expect(humanInbox.reply(fromAlice.id, 'hi', alice, () => true)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await expect(humanInbox.reply(item.id, '   ', alice, () => true)).rejects.toBeInstanceOf(InboxItemInvalid)
    await expect(humanInbox.reply(item.id, 'x'.repeat(4001), alice, () => true)).rejects.toBeInstanceOf(InboxItemInvalid)
    const fromAgent = await humanInbox.post(draft({ to: ['alice'], from: scout }))
    await expect(humanInbox.reply(fromAgent.id, 'hi', alice, () => true)).rejects.toMatchObject({ code: 'decision-forbidden' })
  })

  it('stores and restores Later independently for each recipient without settling approvals', async () => {
    const { humanInbox } = h.ctx
    const item = await humanInbox.post(draft({ to: ['alice', 'bob'] }))
    const alice = { kind: 'human', principal: 'alice' } as const
    const bob = { kind: 'human', principal: 'bob' } as const
    const elise = { kind: 'human', principal: 'elise' } as const
    await expect(humanInbox.setLater(item.id, true, elise)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await expect(humanInbox.setLater(item.id, true, bob, () => false)).rejects.toMatchObject({ code: 'decision-forbidden' })
    await humanInbox.setLater(item.id, true, alice)
    await humanInbox.setLater(item.id, true, alice)
    expect(humanInbox.get(item.id)).toMatchObject({ state: 'open', deferredFor: ['alice'] })
    await humanInbox.setLater(item.id, true, bob)
    await humanInbox.setLater(item.id, false, alice)
    expect(humanInbox.get(item.id)).toMatchObject({ state: 'open', deferredFor: ['bob'] })
    expect(humanInbox.audit(item.id).map(entry => entry.action)).toEqual(['posted', 'deferred', 'deferred', 'restored'])
    await humanInbox.decide(item.id, 'approved', alice)
    await expect(humanInbox.setLater(item.id, false, bob)).rejects.toMatchObject({ code: 'item-not-open' })
  })

  it('delivers a reply only to the allowed original human sender', async () => {
    const { humanInbox } = h.ctx
    const alice = { kind: 'human', principal: 'alice' } as const
    const bob = { kind: 'human', principal: 'bob' } as const
    const item = await humanInbox.post(draft({ from: bob }))
    await expect(humanInbox.reply(item.id, 'Denied', alice, () => false)).rejects.toMatchObject({ code: 'decision-forbidden' })
    const posted = await humanInbox.reply(item.id, '  Further context ', alice, target => target === 'bob')
    expect(posted).toMatchObject({ from: alice, to: ['bob'], body: 'Further context', basis: { trigger: item.id } })
    expect(humanInbox.list('bob', undefined, { limit: 10 }).items).toEqual([posted])
  })
})

describe('snooze deadlines', () => {
  it('refuses a deadline that is not a future timestamp and any snooze of an expired item', async () => {
    const inbox = h.ctx.humanInbox
    const now = h.clock.now().getTime()
    const item = await inbox.post(draft({ kind: 'approval', expiresAt: now + 60_000 }))
    for (const until of [now, now - 1, now + 0.5, Number.MAX_SAFE_INTEGER]) {
      await expect(inbox.snooze(item.id, until, alice), String(until)).rejects.toThrow('not a future timestamp')
    }
    expect(inbox.audit(item.id).map(row => row.action)).toEqual(['posted'])
    vi.spyOn(h.clock, 'now').mockReturnValue(new Date(now + 60_000))
    await expect(inbox.snooze(item.id, now + 120_000, alice)).rejects.toMatchObject({ code: 'item-not-open' })
    expect(inbox.get(item.id)?.snoozedFor).toBeUndefined()
  })
})

describe('described tool calls', () => {
  const detail = {
    sessionId: SessionId('sess-scout'), callId: brandString<ToolCallId>('call-1'), toolName: 'send_email',
    arguments: '{"to":"a"}',
  }

  it('holds one description per call and ignores the release of a claim that no longer owns it', async () => {
    const inbox = h.ctx.humanInbox as HumanInboxProvider
    const first = inbox.describeToolApproval(detail)
    expect(() => inbox.describeToolApproval(detail)).toThrow('already waits for an approval')
    first.release()
    const second = inbox.describeToolApproval(detail)
    first.release()
    expect(() => inbox.describeToolApproval(detail)).toThrow('already waits for an approval')
    second.release()
    inbox.describeToolApproval(detail).release()
  })

  it('reports the human decision of an approved call and nothing for any other state', async () => {
    const inbox = h.ctx.humanInbox as HumanInboxProvider
    const domain = h.ctx.storageDomain.get(inboxItemDomainSpec.name)!
    const claim = inbox.describeToolApproval(detail)
    expect(claim.decision?.()).toBeUndefined()
    const stored = await inbox.postToolApproval(draft({ kind: 'approval' }), detail)
    expect(claim.decision?.()).toBeUndefined()
    await inbox.decide(stored.id, 'approved', alice)
    expect(claim.decision?.()).toEqual({ scope: 'once', by: 'alice', itemId: stored.id, at: h.clock.now().getTime() })
    const approved = inbox.get(stored.id)!
    await domain.table('items').put(stored.id, { ...approved, decision: undefined })
    expect(claim.decision?.()).toBeUndefined()
    await domain.table('items').put(stored.id, {
      ...approved, decision: { verdict: 'approved', scope: 'hour', by: { kind: 'agent', resident: scoutId }, at: 1 },
    })
    expect(claim.decision?.()).toBeUndefined()
    await domain.table('items').put(stored.id, {
      ...approved, decision: { verdict: 'approved', scope: 'hour', by: alice, at: 7 },
    })
    expect(claim.decision?.()).toEqual({ scope: 'hour', by: 'alice', itemId: stored.id, at: 7 })
    await domain.table('items').put(stored.id, { ...approved, decision: { verdict: 'approved', by: alice, at: 8 } })
    expect(claim.decision?.()).toEqual({ scope: 'once', by: 'alice', itemId: stored.id, at: 8 })
    await domain.table('items').delete(stored.id)
    expect(claim.decision?.()).toBeUndefined()
  })

  it('keeps the risk tier of the call on the risk note, and adds none to a call without a note', async () => {
    const inbox = h.ctx.humanInbox as HumanInboxProvider
    const risk = { level: 'high', sandboxMode: 'workspace-write', note: 'Pushes to the remote.' } as const
    const rated = await inbox.postToolApproval(draft({ kind: 'approval', risk }), { ...detail, riskTier: 3 })
    expect(rated.risk).toEqual({ ...risk, tier: 3 })
    const unrated = await inbox.postToolApproval(draft({ kind: 'approval' }), { ...detail, riskTier: 3 })
    expect(unrated.risk).toBeUndefined()
  })

  it('stores the described arguments, naming a plugin only when the policy named one', async () => {
    const inbox = h.ctx.humanInbox as HumanInboxProvider
    const claim = inbox.describeToolApproval(detail)
    const stored = await inbox.postToolApproval(draft({ kind: 'approval' }), detail)
    expect(stored.toolCall).toEqual({
      sessionId: 'sess-scout', callId: 'call-1', toolName: 'send_email', arguments: '{"to":"a"}',
    })
    expect(claim.approved()).toBe(false)
    await inbox.decide(stored.id, 'approved', alice)
    expect(claim.approved()).toBe(true)
    claim.release()
    inbox.describeToolApproval({ ...detail, pluginId: '@scope/mail' })
    const named = await inbox.postToolApproval(draft({ kind: 'approval' }), detail)
    expect(named.toolCall?.pluginId).toBe('@scope/mail')
  })
})

describe('list, audit, and change listeners', () => {
  it('lists newest first per principal, section, state, and page', async () => {
    const inbox = h.ctx.humanInbox
    const first = await inbox.post(draft({ title: 'first' }))
    await h.clock.advance(1000)
    const second = await inbox.post(draft({ title: 'second', kind: 'mention', section: 'people' }))
    await h.clock.advance(1000)
    const third = await inbox.post(draft({ title: 'third', to: ['alice', 'bob'] }))
    await inbox.post(draft({ title: 'bobs', to: ['bob'] }))
    await inbox.decide(first.id, 'rejected', alice)

    expect(inbox.list('alice', undefined, { limit: 10 }).items.map(item => item.title)).toEqual(['third', 'second', 'first'])
    expect(inbox.list('alice', 'people', { limit: 10 })).toEqual({ items: [second], total: 1 })
    expect(inbox.list('alice', undefined, { limit: 1, offset: 1 })).toEqual({ items: [second], total: 3 })
    expect(inbox.list('alice', undefined, { limit: 10, states: ['open'] }).items.map(item => item.id)).toEqual([third.id, second.id])
    expect(inbox.list('carol', undefined, { limit: 10 })).toEqual({ items: [], total: 0 })
  })

  it('stops notifying a removed listener and logs a throwing one without failing the change', async () => {
    const inbox = h.ctx.humanInbox
    const seen: string[] = []
    const stop = inbox.onChange(change => seen.push(change.type))
    inbox.onChange(() => { throw new Error('listener broke') })
    await inbox.post(draft())
    stop()
    await inbox.post(draft())
    expect(seen).toEqual(['posted'])
    expect(h.warnings.filter(line => line.includes('listener broke'))).toHaveLength(2)
  })
})

describe('expiry', () => {
  it('expires due items on the sweep timer and leaves later ones open', async () => {
    const inbox = h.ctx.humanInbox
    const now = h.clock.now().getTime()
    const due = await inbox.post(draft({ expiresAt: now + 10_000 }))
    const later = await inbox.post(draft({ expiresAt: now + 3_600_000 }))
    const never = await inbox.post(draft())
    const changes: InboxChange[] = []
    inbox.onChange(change => changes.push(change))
    await h.clock.advance(60_000)
    expect(inbox.get(due.id)?.state).toBe('expired')
    expect(inbox.get(later.id)?.state).toBe('open')
    expect(inbox.get(never.id)?.state).toBe('open')
    expect(changes.map(change => change.type)).toEqual(['expired'])
    expect(inbox.audit(due.id)[1]).toMatchObject({ action: 'expired', actor: { kind: 'system' }, note: 'expired' })
  })

  it('logs a failed sweep and keeps sweeping', async () => {
    const provider = h.ctx.humanInbox as HumanInboxProvider
    vi.spyOn(provider, 'expireDue').mockRejectedValueOnce(new Error('disk full'))
    await h.clock.advance(30_000)
    expect(h.warnings.some(line => line.includes('expiry sweep failed') && line.includes('disk full'))).toBe(true)
  })
})

describe('approval answerer', () => {
  const pending = (): ReturnType<HumanInboxService['list']>['items'] =>
    h.ctx.humanInbox.list('alice', 'approvals', { limit: 10, states: ['open'] }).items

  it('delegates Agents that no resident owns', async () => {
    h.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    expect(await ask(h, 'sess-other')).toBe('allowed-once')
    expect(h.ctx.humanInbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('delegates, with a warning, when the resident binding of a Session cannot be resolved', async () => {
    h.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('unavailable'))
    vi.spyOn(owners, 'get').mockImplementation(() => { throw new Error('parent chain is cyclic') })
    expect(await ask(h, 'sess-scout')).toBe('unavailable')
    expect(h.warnings.join(' ')).toContain("resident lookup for Session 'sess-scout' failed: Error: parent chain is cyclic")
    expect(h.ctx.humanInbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('waits for a human approval and writes it to the audit', async () => {
    const generic = vi.fn(() => new Promise<ApprovalOutcome>(() => {}))
    h = await boot(new MemoryStorageMedia(), {}, (ctx) => { ctx.on('approval/request', generic) })
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const callId = brandString<NonNullable<ApprovalRequestEvent['callId']>>('call-7')
    const outcome = ask(h, 'sess-scout', { reason: 'Send the quarterly report', callId })
    const item = await posted
    await vi.waitFor(() => { expect(generic).toHaveBeenCalledTimes(1) })
    expect(item).toMatchObject({
      kind: 'approval', to: ['alice'], from: scout, section: 'approvals', title: 'Approve send_email',
      body: 'Send the quarterly report', basis: { trigger: 'tool call call-7' },
      expiresAt: h.clock.now().getTime() + 1440 * 60_000,
    })
    await h.ctx.humanInbox.decide(item.id, 'approved', alice, 'ok')
    expect(await outcome).toBe('allowed-once')
    expect(h.ctx.humanInbox.audit(item.id).map(entry => [entry.action, entry.actor])).toEqual([
      ['posted', scout], ['approved', alice],
    ])
  })

  it('writes a rejection to the audit and answers rejected', async () => {
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const outcome = ask(h, 'sess-scout')
    const item = await posted
    expect(item.body).toBe("Tool 'send_email' needs approval.")
    expect(item.basis).toEqual({})
    await h.ctx.humanInbox.decide(item.id, 'rejected', alice, 'not this one')
    expect(await outcome).toBe('rejected')
    expect(h.ctx.humanInbox.audit(item.id).map(entry => entry.action)).toEqual(['posted', 'rejected'])
  })

  it('answers an approval that nobody decides as rejected once it expires', async () => {
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const outcome = ask(h, 'sess-scout')
    const item = await posted
    await h.clock.advance(1440 * 60_000 + 30_000)
    expect(await outcome).toBe('rejected')
    expect(h.ctx.humanInbox.get(item.id)?.state).toBe('expired')
  })

  it('returns an already settled outcome and answers cancelled for an aborted request', async () => {
    const provider = h.ctx.humanInbox as HumanInboxProvider
    const done = await provider.post(draft({ kind: 'approval' }))
    await provider.decide(done.id, 'approved', alice)
    expect(await provider.awaitOutcome(done.id)).toBe('allowed-once')

    const controller = new AbortController()
    const posted = nextChange(provider, 'posted')
    const outcome = ask(h, 'sess-scout', { signal: controller.signal })
    const item = await posted
    const expired = nextChange(provider, 'expired')
    controller.abort()
    expect(await outcome).toBe('cancelled')
    expect((await expired).id).toBe(item.id)
    expect(provider.get(item.id)?.state).toBe('expired')
    expect(provider.audit(item.id)[1]).toMatchObject({
      actor: { kind: 'system' }, note: 'approval request was cancelled',
    })

    const aborted = AbortSignal.abort()
    expect(await ask(h, 'sess-scout', { signal: aborted })).toBe('cancelled')
    expect(provider.list('alice', undefined, { limit: 10 }).total).toBe(2)
  })

  it('expires an approval cancelled while the post completes', async () => {
    const inbox = h.ctx.humanInbox
    const controller = new AbortController()
    inbox.onChange((change) => {
      if (change.type === 'posted') controller.abort()
    })
    const expired = nextChange(inbox, 'expired')
    expect(await ask(h, 'sess-scout', { signal: controller.signal })).toBe('cancelled')
    expect(inbox.audit((await expired).id).map(entry => entry.action)).toEqual(['posted', 'expired'])
  })

  it('does not expire an item that a racing decision settled first, and leaves other waits pending', async () => {
    const controller = new AbortController()
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const outcome = ask(h, 'sess-scout', { signal: controller.signal })
    const item = await posted
    const provider = h.ctx.humanInbox as HumanInboxProvider
    const other = await provider.post(draft({ kind: 'approval' }))
    const otherOutcome = provider.awaitOutcome(other.id)
    const decision = h.ctx.humanInbox.decide(item.id, 'approved', alice)
    controller.abort()
    await decision
    expect(await outcome).toBe('cancelled')
    expect(h.ctx.humanInbox.get(item.id)?.state).toBe('approved')
    await h.ctx.humanInbox.decide(other.id, 'rejected', alice)
    expect(await otherOutcome).toBe('rejected')
  })

  it('fails closed when no human can approve and uses configured fallback approvers', async () => {
    escalation = [scout]
    expect(await ask(h, 'sess-scout')).toBe('unavailable')
    expect(h.warnings.some(line => line.includes('no human to approve'))).toBe(true)

    await h.ctx.fiber.dispose()
    h = await boot(new MemoryStorageMedia(), { fallbackApprovers: ['bob'] })
    owners = new Map([['sess-scout', scoutId], ['sess-stray', strayId]])
    expect(await ask(h, 'sess-stray')).toBe('unavailable')
    expect(h.ctx.humanInbox.list('bob', 'approvals', { limit: 10 }).total).toBe(0)
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const outcome = ask(h, 'sess-scout')
    const item = await posted
    expect(item.to).toEqual(['bob'])
    await h.ctx.humanInbox.decide(item.id, 'approved', bob)
    expect(await outcome).toBe('allowed-once')
  })

  it('does not grant an approval after its recorded Session binding disappears', async () => {
    const inbox = h.ctx.humanInbox
    const posted = nextChange(inbox, 'posted')
    const outcome = ask(h, 'sess-scout')
    const item = await posted
    owners.delete('sess-scout')
    await inbox.decide(item.id, 'approved', alice)
    expect(await outcome).toBe('unavailable')
  })

  it('rejects a pressured request and answers unavailable when the item cannot be stored', async () => {
    expect(await ask(h, 'sess-scout', { reason: 'Approve ASAP' })).toBe('rejected')
    expect(h.warnings.some(line => line.includes('urgency phrase'))).toBe(true)
    expect(pending()).toHaveLength(0)

    escalation = [{ kind: 'human', principal: '' }]
    expect(await ask(h, 'sess-scout')).toBe('unavailable')
  })

  it('answers unavailable for waiting requests when the inbox shuts down', async () => {
    const posted = nextChange(h.ctx.humanInbox, 'posted')
    const outcome = ask(h, 'sess-scout')
    await posted
    await h.ctx.fiber.dispose()
    expect(await outcome).toBe('unavailable')
  })
})

describe('shutdown and restart', () => {
  it('refuses changes after close and fails open waits closed', async () => {
    const provider = h.ctx.humanInbox as HumanInboxProvider
    const item = await provider.post(draft({ kind: 'approval' }))
    const waiting = provider.awaitOutcome(item.id)
    const controller = new AbortController()
    const cancelled = provider.awaitOutcome(item.id, controller.signal)
    const closing = provider.close()
    controller.abort()
    await closing
    expect(await waiting).toBe('unavailable')
    expect(await cancelled).toBe('cancelled')
    await expect(provider.post(draft())).rejects.toBeInstanceOf(InboxClosed)
    expect(await provider.awaitOutcome(InboxItemId('unknown'))).toBe('unavailable')
    expect(h.warnings.some(line => line.includes('closing cancelled approval'))).toBe(true)
  })

  it('keeps items and the audit log across a restart and continues the audit sequence', async () => {
    const item = await h.ctx.humanInbox.post(draft({ from: { kind: 'agent', resident: scoutId }, basis: { facts: [FactId('f9')] } }))
    await h.ctx.humanInbox.decide(item.id, 'approved', alice, 'fine')
    const media = h.media
    await h.ctx.fiber.dispose()

    h = await boot(media)
    expect(h.ctx.humanInbox.get(item.id)).toEqual({
      ...item, state: 'approved', decision: { verdict: 'approved', by: alice, at: item.createdAt },
    })
    const second = await h.ctx.humanInbox.post(draft())
    expect(h.ctx.humanInbox.audit(item.id).map(entry => entry.seq)).toEqual([1, 2])
    expect(h.ctx.humanInbox.audit(second.id).map(entry => entry.seq)).toEqual([3])
  })
})

describe('plugin wiring', () => {
  it('declares injected services, config defaults, and the combined storage domain', () => {
    expect(moduleAsPlugin.name).toBe('human-inbox')
    expect(moduleAsPlugin.inject).toEqual(['storageDomain', 'residents', 'residentBindings'])
    expect(Config({})).toEqual({
      urgencyPhrases: [...DEFAULT_URGENCY_PHRASES], approvalTtlMinutes: 1440, expirySweepSeconds: 30,
      continuationGrantMinutes: 60, auditPageSize: 500, auditEnvironmentPathRoots: ['/workspace', '/home/agent', '/cache'],
      fallbackApprovers: [],
    })
    expect(inboxItemDomainSpec.name).toBe('inbox_item')
    expect(Object.keys(inboxItemDomainSpec.tables)).toEqual(['items', 'inbox_audit', 'audit_stream'])
  })

  it('starts as a module plugin over the system clock', async () => {
    const { ctx } = await boot(new MemoryStorageMedia(), {}, undefined, true)
    const item = await ctx.humanInbox.post(draft())
    expect(ctx.humanInbox.get(item.id)?.state).toBe('open')
  })

  it('rejects a backend without atomic batches and releases the domain', async () => {
    const startup = boot(new MemoryStorageMedia(), {}, (ctx) => {
      const facet = ctx.storage.backend.get('memory').kv!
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
    })
    await expect(startup).rejects.toMatchObject({ code: 'atomic-unsupported' })
    const ctx = contexts.at(-1)!
    const items = await ctx.storageDomain.open(inboxItemDomainSpec)
    await items.close()
  })
})

describe('stored record schemas', () => {
  it('round-trips every record shape and refuses malformed records', () => {
    const items = inboxItemDomainSpec.tables.items.valueSchema
    const audit = inboxItemDomainSpec.tables.inbox_audit.valueSchema
    expect(items.safeParse({ id: 'i', kind: 'mention', to: ['a'], from: { kind: 'human', principal: 'a' }, title: 't', body: '', basis: {}, section: 's', state: 'open', createdAt: 1 }).success).toBe(true)
    expect(items.safeParse({ id: 'i', kind: 'mention', to: [], from: { kind: 'human', principal: 'a' }, title: 't', body: '', basis: {}, section: 's', state: 'open', createdAt: 1 }).success).toBe(false)
    expect(audit.safeParse({ seq: 1, itemId: 'i', action: 'expired', actor: { kind: 'system' }, at: 1, note: 'n' }).success).toBe(true)
    expect(audit.safeParse({ seq: 0, itemId: 'i', action: 'expired', actor: { kind: 'system' }, at: 1 }).success).toBe(false)
  })
})

describe('postSystemAlert', () => {
  const alert = (overrides: Partial<Parameters<HumanInboxService['postSystemAlert']>[0]> = {}) => ({
    source: 'watchdog', incidentId: 'incident-1', to: ['alice'], title: 'Turn stuck', body: 'No events for 31 minutes.',
    basis: { trigger: 'watchdog incident incident-1' }, ...overrides,
  })

  it('keeps an explicitly selected alert section', async () => {
    const receipt = await h.ctx.humanInbox.postSystemAlert(alert({ section: 'review', basis: undefined }))
    expect(receipt.item.section).toBe('review')
  })

  it('stores one open alert attributed to its source, audits it, and notifies once', async () => {
    const changes: InboxChange[] = []
    h.ctx.humanInbox.onChange(change => changes.push(change))
    const receipt = await h.ctx.humanInbox.postSystemAlert(alert())
    expect(receipt.created).toBe(true)
    expect(receipt.item).toMatchObject({
      id: 'system-alert:watchdog:incident-1', kind: 'alert', section: 'alert', state: 'open', to: ['alice'],
      from: { kind: 'agent', resident: 'watchdog' }, basis: { trigger: 'watchdog incident incident-1' },
    })
    expect(h.ctx.humanInbox.audit(receipt.item.id)).toEqual([
      expect.objectContaining({ seq: 1, action: 'posted', actor: { kind: 'system', source: 'watchdog' } }),
    ])
    expect(changes).toHaveLength(1)
    expect(h.ctx.humanInbox.list('alice', undefined, { limit: 10 }).items).toHaveLength(1)
  })

  it('returns the stored item on a retry without a second item, audit entry, or change', async () => {
    const changes: InboxChange[] = []
    h.ctx.humanInbox.onChange(change => changes.push(change))
    const first = await h.ctx.humanInbox.postSystemAlert(alert())
    const retry = await h.ctx.humanInbox.postSystemAlert(alert({ to: ['bob'], title: 'changed' }))
    const concurrent = await Promise.all([
      h.ctx.humanInbox.postSystemAlert(alert({ incidentId: 'incident-2' })),
      h.ctx.humanInbox.postSystemAlert(alert({ incidentId: 'incident-2' })),
    ])
    expect(retry).toEqual({ item: first.item, created: false })
    expect(concurrent.map(receipt => receipt.created)).toEqual([true, false])
    expect(h.ctx.humanInbox.audit(first.item.id)).toHaveLength(1)
    expect(h.ctx.humanInbox.list('bob', undefined, { limit: 10 }).total).toBe(0)
    expect(changes).toHaveLength(2)
  })

  it('lets a recipient acknowledge the alert with done and nobody else', async () => {
    const { item } = await h.ctx.humanInbox.postSystemAlert(alert())
    await expect(h.ctx.humanInbox.decide(item.id, 'done', bob)).rejects.toBeInstanceOf(InboxDecisionForbidden)
    await expect(h.ctx.humanInbox.decide(item.id, 'approved', alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
    await expect(h.ctx.humanInbox.decide(item.id, 'done', alice)).resolves.toMatchObject({ state: 'done' })
    await expect(h.ctx.humanInbox.postSystemAlert(alert())).resolves.toMatchObject({ created: false, item: { state: 'done' } })
  })

  it.each([
    ['an uppercase source', { source: 'Watchdog' }],
    ['a source with a colon', { source: 'a:b' }],
    ['an empty incident id', { incidentId: '' }],
    ['no recipient', { to: [] }],
    ['an empty recipient', { to: [''] }],
    ['a blank title', { title: '  ' }],
  ])('rejects %s and stores nothing', async (_name, overrides) => {
    await expect(h.ctx.humanInbox.postSystemAlert(alert(overrides))).rejects.toBeInstanceOf(InboxItemInvalid)
    expect(h.ctx.humanInbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('rejects an alert whose fields violate the stored schema', async () => {
    await expect(h.ctx.humanInbox.postSystemAlert(alert({ section: '' }))).rejects.toBeInstanceOf(InboxItemInvalid)
  })

  it('keeps the alert and its audit across a restart and still treats a retry as a repeat', async () => {
    await h.ctx.humanInbox.postSystemAlert(alert())
    const media = h.media
    await h.ctx.fiber.dispose()
    const restarted = await boot(media)
    await expect(restarted.ctx.humanInbox.postSystemAlert(alert())).resolves.toMatchObject({ created: false })
    expect(restarted.ctx.humanInbox.audit(InboxItemId('system-alert:watchdog:incident-1'))).toHaveLength(1)
  })

  it('rejects after shutdown', async () => {
    const provider = h.ctx.humanInbox as HumanInboxProvider
    await provider.close()
    await expect(provider.postSystemAlert(alert())).rejects.toBeInstanceOf(InboxClosed)
  })

  it('accepts the system actor with and without a source in stored audit entries', () => {
    const audit = inboxItemDomainSpec.tables.inbox_audit.valueSchema
    const entry = { seq: 1, itemId: 'i', action: 'posted', at: 1 }
    expect(audit.safeParse({ ...entry, actor: { kind: 'system', source: 'watchdog' } }).success).toBe(true)
    expect(audit.safeParse({ ...entry, actor: { kind: 'system', source: '' } }).success).toBe(false)
  })
})

it('expires only open resident-authored decisions and retains audit and waiter outcomes', async () => {
  const inbox = h.ctx.humanInbox
  const approval = await inbox.post(draft({ kind: 'approval' }))
  const report = await inbox.post(draft({ kind: 'brief' }))
  const other = await inbox.post(draft({ from: { kind: 'agent', resident: strayId } }))
  const settled = await inbox.post(draft())
  await inbox.decide(settled.id, 'rejected', alice)
  const outcome = (inbox as HumanInboxProvider).awaitOutcome(approval.id)
  await inbox.revokeResident(scoutId)
  await inbox.revokeResident(scoutId)
  expect(await outcome).toBe('rejected')
  expect(inbox.get(approval.id)?.state).toBe('expired')
  expect(inbox.audit(approval.id).map(entry => entry.action)).toEqual(['posted', 'expired'])
  expect(inbox.get(report.id)?.state).toBe('open')
  expect(inbox.get(other.id)?.state).toBe('open')
  expect(inbox.get(settled.id)?.state).toBe('rejected')
})

it('expires open decisions of a removed request process and leaves other items', async () => {
  const inbox = h.ctx.humanInbox
  const retired = await inbox.post(draft({ kind: 'requisition', basis: { trigger: 'workforce:requisition:r1:1' } }))
  const notice = await inbox.post(draft({ kind: 'brief', basis: { trigger: 'workforce:probation' } }))
  const other = await inbox.post(draft({ kind: 'approval', basis: { trigger: 'other:request' } }))
  const outcome = (inbox as HumanInboxProvider).awaitOutcome(retired.id)
  await inbox.expireRetiredRequests('workforce:', 'process removed')
  await inbox.expireRetiredRequests('workforce:', 'process removed')
  expect(await outcome).toBe('rejected')
  expect(inbox.audit(retired.id).map(entry => [entry.action, entry.note]))
    .toEqual([['posted', undefined], ['expired', 'process removed']])
  await expect(inbox.decide(retired.id, 'approved', alice)).rejects.toThrow()
  expect(inbox.get(notice.id)?.state).toBe('open')
  expect(inbox.get(other.id)?.state).toBe('open')
  await expect(inbox.expireRetiredRequests('', 'x')).rejects.toBeInstanceOf(InboxItemInvalid)
})

describe('tool continuations', () => {
  const sessionId = SessionId('sess-scout')
  const args = '{"action":"request_change","memoryMiB":4096}'
  const suspension = (overrides: Partial<ToolSuspension['call']> = {}): ToolSuspension => ({
    item: { kind: 'approval', to: ['alice'], from: scout, title: 'Approve environment change', body: 'Raise memory.' },
    activationId: brandString<InboxActivationId>('act-1'),
    call: { sessionId, toolName: 'environment', arguments: args, callId: brandString<ToolCallId>('call-1'), ...overrides },
  })
  const query = (): ContinuationQuery => ({ sessionId, toolName: 'environment', argumentsHash: argumentsHashOf(args) })

  function providerOf(harness: Harness): HumanInboxProvider {
    const provider = harness.ctx.humanInbox
    if (!(provider instanceof HumanInboxProvider)) throw new Error('the inbox is not the durable provider')
    return provider
  }

  async function bootWithGrant(media = new MemoryStorageMedia()): Promise<Harness> {
    h = await boot(media, { continuationGrantMinutes: 30 })
    return h
  }

  it('posts one open item per identical call and returns the same item while it is open', async () => {
    await bootWithGrant()
    const inbox = h.ctx.humanInbox
    const first = await inbox.suspendToolCall!(suspension({ pluginId: 'environment', freshApproval: true }))
    expect(first).toMatchObject({
      kind: 'approval', state: 'open', section: 'approvals',
      toolCall: { toolName: 'environment', callId: 'call-1', pluginId: 'environment', freshApproval: true },
      continuation: { activationId: brandString<InboxActivationId>('act-1'), argumentsHash: argumentsHashOf(args) },
    })
    expect(continuationStateOf(first, h.clock.now().getTime())).toBe('pending')
    expect((await inbox.suspendToolCall!(suspension())).id).toBe(first.id)
    expect(inbox.list('alice', undefined, { limit: 10 }).total).toBe(1)
    const bare = await inbox.suspendToolCall!(suspension({ arguments: '{"action":"restore"}', callId: undefined }))
    expect(bare.id).not.toBe(first.id)
    expect(bare.toolCall).not.toHaveProperty('callId')
    const risk = { level: 'high', sandboxMode: 'danger-full-access', note: 'No sandbox.' } as const
    const risky = await inbox.suspendToolCall!({ ...suspension({ arguments: '{"x":1}' }), item: { ...suspension().item, risk } })
    expect(risky.risk).toEqual(risk)
  })

  it('rejects an empty arguments text and an invalid item', async () => {
    await bootWithGrant()
    await expect(h.ctx.humanInbox.suspendToolCall!(suspension({ arguments: '' }))).rejects.toBeInstanceOf(InboxItemInvalid)
    const bad = suspension()
    await expect(h.ctx.humanInbox.suspendToolCall!({ ...bad, item: { ...bad.item, title: '' } })).rejects.toBeInstanceOf(InboxItemInvalid)
    await expect(h.ctx.humanInbox.suspendToolCall!({ ...bad, activationId: brandString<InboxActivationId>('') })).rejects.toBeInstanceOf(InboxItemInvalid)
  })

  it('admits an approved call once, within the grant window, and reports it as acted', async () => {
    await bootWithGrant()
    const inbox = h.ctx.humanInbox
    const item = await inbox.suspendToolCall!(suspension())
    expect(await inbox.consumeContinuation!(query())).toBeUndefined()
    await inbox.decide(item.id, 'approved', alice)
    const acted = nextChange(inbox, 'acted')
    const consumed = await inbox.consumeContinuation!(query())
    expect(consumed?.continuation?.consumedAt).toBe(h.clock.now().getTime())
    expect((await acted).id).toBe(item.id)
    expect(continuationStateOf(inbox.get(item.id)!, h.clock.now().getTime())).toBe('consumed')
    expect(await inbox.consumeContinuation!(query())).toBeUndefined()
    expect(await inbox.consumeContinuation!({ ...query(), toolName: 'other' })).toBeUndefined()
  })

  it('closes an approval that lapses unused and a rejected item', async () => {
    await bootWithGrant()
    const inbox = h.ctx.humanInbox
    const item = await inbox.suspendToolCall!(suspension())
    await inbox.decide(item.id, 'approved', alice)
    await h.clock.advance(31 * 60_000)
    expect(continuationStateOf(inbox.get(item.id)!, h.clock.now().getTime())).toBe('closed')
    expect(await inbox.consumeContinuation!(query())).toBeUndefined()
    const rejected = await inbox.suspendToolCall!(suspension({ arguments: '{"a":1}' }))
    await inbox.decide(rejected.id, 'rejected', alice)
    expect(continuationStateOf(inbox.get(rejected.id)!, h.clock.now().getTime())).toBe('closed')
  })

  it('reports no state for an item without a continuation and closes an open one past its expiry', async () => {
    await bootWithGrant()
    const plain = await h.ctx.humanInbox.post(draft({ kind: 'approval' }))
    expect(continuationStateOf(plain, 0)).toBeUndefined()
    const expiring = await h.ctx.humanInbox.suspendToolCall!({
      ...suspension(), item: { ...suspension().item, expiresAt: h.clock.now().getTime() + 1000 },
    })
    expect(continuationStateOf(expiring, expiring.expiresAt! + 1)).toBe('closed')
  })

  it('grants a continuation approved from the inline Session answer and keeps it across a restart', async () => {
    const media = new MemoryStorageMedia()
    await bootWithGrant(media)
    const item = await h.ctx.humanInbox.suspendToolCall!(suspension())
    await providerOf(h).settleToolApproval(item.id, 'allowed-once', 'alice')
    expect(h.ctx.humanInbox.get(item.id)?.continuation?.validUntil).toBe(h.clock.now().getTime() + 30 * 60_000)
    await h.ctx.fiber.dispose()
    const restarted = await boot(media, { continuationGrantMinutes: 30 })
    await providerOf(restarted).expireOrphanedToolApprovals()
    expect(restarted.ctx.humanInbox.get(item.id)?.state).toBe('approved')
    expect((await restarted.ctx.humanInbox.consumeContinuation!(query()))?.id).toBe(item.id)
  })

  it('keeps an open continuation through the orphan sweep while a plain tool approval expires', async () => {
    const media = new MemoryStorageMedia()
    await bootWithGrant(media)
    const held = await h.ctx.humanInbox.suspendToolCall!(suspension())
    const orphan = await h.ctx.humanInbox.post(draft({
      kind: 'approval', toolCall: { sessionId, toolName: 'send_email', arguments: '{}' },
    }))
    await h.ctx.fiber.dispose()
    const restarted = await boot(media, { continuationGrantMinutes: 30 })
    await providerOf(restarted).expireOrphanedToolApprovals()
    expect(restarted.ctx.humanInbox.get(held.id)?.state).toBe('open')
    expect(restarted.ctx.humanInbox.get(orphan.id)?.state).toBe('expired')
  })
})
