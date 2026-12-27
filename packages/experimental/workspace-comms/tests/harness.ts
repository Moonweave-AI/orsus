/**
 * In-memory host for workspace-comms tests: real Space ledger, space-chat, workspace-domain, and this plugin over fake
 * inbox, allowances, and residents.
 */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/orsus-experimental-agent-bus'
import {
  HumanInboxError, InboxItemId, type HumanInboxItem, type InboxChange, type InboxChangeListener, type InboxDecision,
  type InboxDecisionScope, type NewInboxItem,
} from '@moonweaveai/orsus-experimental-human-inbox'
import { AutonomyError, AllowanceId, type AllowanceRecord, type GrantAllowanceRequest } from '@moonweaveai/orsus-experimental-autonomy'
import { ResidentId, type Charter, type MemberRef, type ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import { Config as ChatConfig, createSpaceChatPlugin, type SpaceChatService } from '@moonweaveai/orsus-experimental-space-chat'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { WorkspaceActor, WorkspaceChange } from '@moonweaveai/orsus-experimental-workspace-domain'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as plugin from '../src/index.ts'

/** Error the fake inbox raises. */
export class FakeInboxError extends HumanInboxError {
  readonly code = 'decision-forbidden'
}

/** Error the fake allowance store raises. */
export class FakeAutonomyError extends AutonomyError {
  readonly code = 'allowance-invalid'
}

/** Fake `ctx.humanInbox` with the operations the communication kinds call. */
export class CommsInbox {
  items: HumanInboxItem[] = []
  readonly listeners = new Set<InboxChangeListener>()
  /** Principals that may not decide. */
  readonly barred = new Set<string>()
  now = 1_000_000
  private completion = 0

  post(item: NewInboxItem): Promise<HumanInboxItem> {
    const stored = { basis: {}, section: item.kind, ...item, id: InboxItemId(`item-${this.items.length + 1}`), state: 'open', createdAt: this.now } as HumanInboxItem
    this.items.push(stored)
    this.emit('posted', stored)
    return Promise.resolve(stored)
  }

  /** Replace one stored item. */
  patch(id: string, patch: Partial<HumanInboxItem>): HumanInboxItem {
    const index = this.items.findIndex(item => item.id === id)
    const next = { ...this.items[index]!, ...patch } as HumanInboxItem
    this.items[index] = next
    return next
  }

  private emit(type: InboxChange['type'], item: HumanInboxItem): void {
    for (const listener of this.listeners) listener({ type, item })
  }

  registerApproverPolicy(): () => void {
    return () => undefined
  }

  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  get(id: string): HumanInboxItem | undefined {
    return this.items.find(item => item.id === id)
  }

  list(principal: string, _section: string | undefined, page: { limit: number; states?: readonly string[] }) {
    const mine = this.items.filter(item => item.to.includes(principal) && (page.states === undefined || page.states.includes(item.state)))
    return { items: mine.slice(0, page.limit), total: mine.length, limit: page.limit }
  }

  private open(id: string): HumanInboxItem {
    const item = this.get(id)
    if (item === undefined || item.state !== 'open') throw new FakeInboxError('not open')
    return item
  }

  decide(
    id: string, verdict: InboxDecision, actor: MemberRef, _note?: string, _authorize?: () => boolean, scope?: InboxDecisionScope,
  ): Promise<HumanInboxItem> {
    if (actor.kind === 'human' && this.barred.has(actor.principal)) return Promise.reject(new FakeInboxError('not an approver'))
    this.open(id)
    const state = verdict === 'approved' ? 'approved' : verdict === 'rejected' ? 'rejected' : 'done'
    const next = this.patch(id, {
      state, decision: { verdict, by: actor, at: this.now, ...scope === undefined ? {} : { scope } },
      ...state === 'done' ? { completion: ++this.completion } : {},
    })
    this.emit('decided', next)
    return Promise.resolve(next)
  }

  private readonly continuations = new Map<string, (answer: never) => boolean>()

  bindQuestionContinuation(id: string, deliver: (answer: never) => boolean): () => void {
    this.continuations.set(id, deliver)
    return () => { this.continuations.delete(id) }
  }

  closeQuestion(id: string, actor: MemberRef): Promise<HumanInboxItem> {
    this.open(id)
    const readBy = actor.kind === 'human' ? [actor.principal] : []
    const next = this.patch(id, { state: 'done', readBy, decision: { verdict: 'done', by: actor, at: this.now } })
    this.emit('decided', next)
    return Promise.resolve(next)
  }

  answerQuestion(
    id: string, answer: { answers: { id: string; selected: string[]; custom?: string }[] }, actor: MemberRef,
    bridge: (call: never, answer: never) => boolean,
  ): Promise<HumanInboxItem> {
    const item = this.open(id)
    const continuation = this.continuations.get(id)
    if (!(continuation === undefined ? bridge({ sessionId: 's', callId: 'c' } as never, answer as never) : continuation(answer as never))) return Promise.reject(new FakeInboxError('question closed'))
    const next = this.patch(id, { state: 'done', question: { ...item.question!, answer }, decision: { verdict: 'done', by: actor, at: this.now } })
    this.emit('answered', next)
    return Promise.resolve(next)
  }

  setRead(id: string, read: boolean, actor: MemberRef): Promise<HumanInboxItem> {
    const item = this.get(id)!
    const principal = actor.kind === 'human' ? actor.principal : ''
    const readBy = read ? [...item.readBy ?? [], principal] : (item.readBy ?? []).filter(entry => entry !== principal)
    const next = this.patch(id, { readBy })
    this.emit('read', next)
    return Promise.resolve(next)
  }

  setLater(id: string, later: boolean, actor: MemberRef): Promise<HumanInboxItem> {
    this.open(id)
    const principal = actor.kind === 'human' ? actor.principal : ''
    const next = this.patch(id, { deferredFor: later ? [principal] : [], snoozedFor: [] })
    this.emit('acted', next)
    return Promise.resolve(next)
  }

  snooze(id: string, until: number, actor: MemberRef): Promise<HumanInboxItem> {
    this.open(id)
    const principal = actor.kind === 'human' ? actor.principal : ''
    const next = this.patch(id, { snoozedFor: [{ principal, until }] })
    this.emit('acted', next)
    return Promise.resolve(next)
  }

  reopen(id: string, completion: number): Promise<HumanInboxItem> {
    const item = this.get(id)!
    if (item.completion !== completion) return Promise.reject(new FakeInboxError('stale'))
    const next = this.patch(id, { state: 'open' })
    this.emit('reopened', next)
    return Promise.resolve(next)
  }
}

/** Fake `ctx.autonomyAllowances`. */
export class FakeAllowances {
  records: AllowanceRecord[] = []
  now = 1_000_000
  failGrant = false

  grant(request: GrantAllowanceRequest): Promise<AllowanceRecord> {
    if (this.failGrant) return Promise.reject(new FakeAutonomyError('cannot grant'))
    const record = {
      id: AllowanceId(`al-${this.records.length + 1}`), scope: request.scope, residentId: request.residentId, sessionId: request.sessionId, toolName: request.toolName,
      matcher: { kind: 'any' }, createdAt: this.now, expiresAt: this.now + 3_600_000, grantedBy: request.grantedBy, approvalRef: request.approvalRef, uses: 0,
    } as AllowanceRecord
    this.records.push(record)
    return Promise.resolve(record)
  }

  use(call: { residentId: string; sessionId: string; toolName: string }): Promise<AllowanceRecord | undefined> {
    const found = this.records.find(item => item.revokedAt === undefined && item.residentId === call.residentId
      && item.toolName === call.toolName && (item.sessionId === undefined || item.sessionId === call.sessionId))
    if (found === undefined) return Promise.resolve(undefined)
    const used = { ...found, uses: found.uses + 1 }
    this.records[this.records.indexOf(found)] = used
    return Promise.resolve(used)
  }

  revoke(id: string, by: string): Promise<AllowanceRecord> {
    const index = this.records.findIndex(item => item.id === id)
    const next = { ...this.records[index]!, revokedAt: this.now, revokedBy: by } as AllowanceRecord
    this.records[index] = next
    return Promise.resolve(next)
  }

  list(filter?: { residentId?: string; includeEnded?: boolean }): AllowanceRecord[] {
    return this.records.filter(item => (filter?.residentId === undefined || item.residentId === filter.residentId)
      && (filter?.includeEnded === true || item.revokedAt === undefined))
  }

  get(id: string): AllowanceRecord | undefined {
    return this.records.find(item => item.id === id)
  }

  statusOf(record: AllowanceRecord): 'active' | 'revoked' | 'used' | 'expired' {
    if (record.revokedAt !== undefined) return 'revoked'
    return record.expiresAt <= this.now ? 'expired' : record.scope === 'once' && record.uses > 0 ? 'used' : 'active'
  }
}

function charter(id: ResidentId, spaceId: string, level: number): Charter {
  return {
    residentId: id, revision: 1, role: { title: 'Agent' }, purpose: 'Work', domains: [], accountabilities: [], duties: [],
    autonomy: { read: 4, 'write-domain': level, task: level, 'message-agent': level, 'message-human': level, 'external-send': 1, 'merge-deploy': 1, spend: 1, workforce: level },
    budget: {}, scopes: [], escalation: [], quietHours: [], presetId: 'default', personaPage: { spaceId, pageId: 'persona' }, kpis: [],
  } as Charter
}

/** Host plus the people and agents most tests need. */
export async function setup(
  options: {
    historyWindow?: number
    config?: Parameters<typeof plugin.Config>[0]
    agents?: boolean
    beforeComms?: (ctx: Context) => Promise<void>
    /** Chat provider the plugin under test sees in place of space-chat. */
    chat?: (chat: SpaceChatService) => SpaceChatService
  } = {},
) {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Org')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const third = (await registry.inviteMember(space.id, owner, 'Cy', 'member', 'password-cy')).principalId
  const other = await registry.createSpace('Other')
  const stranger = (await registry.inviteMember(other.id, null, 'Sam', 'owner', 'password-sam')).principalId
  const residents = new Map<string, ResidentView>()
  const resident = (id: string, name: string, state: ResidentView['state'] = 'active', level = 2, spaceId = space.id): ResidentView => {
    const view = {
      id: ResidentId(id), name, state, charterRevision: 1, createdAt: 0, charter: charter(ResidentId(id), spaceId, level),
    } as ResidentView
    residents.set(id, view)
    return view
  }
  resident('scout', 'Scout')
  resident('maker', 'Maker')
  resident('gone', 'Gone', 'archived')
  resident('abroad', 'Abroad', 'active', 2, other.id)
  resident('boss', 'Boss', 'active', 3)
  const delivered: unknown[] = []
  const residentListeners = new Set<(change: { readonly kind: string; readonly resident: ResidentView }) => void>()
  ctx.provide('residents', {
    get: (id: string) => residents.get(id),
    roleTitles: () => undefined,
    list: () => [...residents.values()],
    onChange: (listener: (change: { readonly kind: string; readonly resident: ResidentView }) => void) => {
      residentListeners.add(listener)
      return () => { residentListeners.delete(listener) }
    },
    threads: () => [],
    openThread: () => Promise.resolve({ id: 'sess', status: 'idle', cancel: () => {}, steer: (message: unknown) => { delivered.push(message) }, followup: (message: unknown) => { delivered.push(message) } }),
  } as never)
  const emitResidentChange = (
    kind: 'archived' | 'reactivated' | 'provisioned' | 'charter-amended' | 'activated',
    view: ResidentView,
  ) => {
    for (const listener of residentListeners) listener({ kind, resident: view })
  }
  const inbox = new CommsInbox()
  const allowances = new FakeAllowances()
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('autonomyAllowances', allowances as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.provide('verifiedSpaceMember', (peer: { member?: unknown }) => peer.member as never)
  const answers: { call: unknown; answer: unknown }[] = []
  const questionsOpen = { value: true }
  const runningSessions = new Set<string>()
  const liveAgents = new Map<string, unknown>()
  const initiator: { current?: unknown } = {}
  if (options.agents !== false) ctx.provide('agents', {
    get: (id: string) => liveAgents.get(id)
      ?? (questionsOpen.value ? { id, status: runningSessions.has(id) ? 'running' : 'idle', runMaintenance: <T>(task: () => Promise<T>) => task() } : undefined),
    list: () => [...liveAgents.values()],
    isOwnedBy: (id: string, owner: unknown) => (liveAgents.get(id) as { owner?: unknown } | undefined)?.owner === owner,
    currentInitiator: () => initiator.current,
  } as never)
  ctx.provide('userQuestions', { answer: (_agent: unknown, callId: string, answer: unknown) => { answers.push({ call: callId, answer }); return true } } as never)
  let next = 0
  const createId = () => `${++next}`
  await ctx.plugin(createAgentBusPlugin({ clock, createId }), BusConfig({}))
  await ctx.plugin(createSpaceChatPlugin({ clock, createId }), ChatConfig({}))
  await ctx.plugin(domainPlugin, domainPlugin.Config({}))
  if (options.beforeComms !== undefined) await options.beforeComms(ctx)
  let comms = ctx
  if (options.chat !== undefined) {
    const chat = options.chat(ctx.spaceChat)
    comms = ctx.isolate('spaceChat')
    comms.provide('spaceChat', chat)
  }
  const config = plugin.Config({
    ...options.config, ...options.historyWindow === undefined ? {} : { historyWindow: options.historyWindow },
  })
  let mounted = await comms.plugin(plugin, config)
  /** Stop the plugin and start it again over the same storage, as a restarted Host does. */
  const restart = async (): Promise<void> => {
    await mounted.dispose()
    mounted = await comms.plugin(plugin, config)
  }
  const domain = ctx.workspaceDomain
  const changes: WorkspaceChange[] = []
  domain.watch(change => changes.push(change))
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string, spaceId = space.id): WorkspaceActor => ({ kind: 'agent', id, spaceId })
  /** Run one action and return its result. */
  const act = (actor: WorkspaceActor, action: string, input: unknown, options?: { force?: boolean }) =>
    domain.act(action, input, actor, options)
  /** Let write-behind chains and listeners settle. */
  const settle = async () => { await domain.flush(); await new Promise(resolve => setTimeout(resolve, 0)) }
  const ref = (principal: string): MemberRef => ({ kind: 'human', principal })
  return {
    ctx, registry, space, owner, member, third, other, stranger, resident, residents, inbox, allowances, domain, changes,
    human, agent, act, settle, ref, clock, delivered, answers, questionsOpen, runningSessions, liveAgents, initiator, emitResidentChange,
    restart,
  }
}

export type Host = Awaited<ReturnType<typeof setup>>
