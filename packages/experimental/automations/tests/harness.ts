import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { SessionId } from '@moonweaveai/orsus-session'
import type { AdmissionDecision, DutyService, TriggerEvent } from '@moonweaveai/orsus-experimental-duty'
import { DutyId, ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import {
  InboxItemId, type HumanInboxItem, type HumanInboxService, type InboxChange, type InboxChangeListener, type NewInboxItem, NewSystemAlert,
} from '@moonweaveai/orsus-experimental-human-inbox/types'
import {
  AutomationsEngine, ruleDomainSpec, runDomainSpec,
  type AutomationAction, type AutomationEvent, type AutomationRule, type AutomationSpacePort, type AutomationsEngineOptions,
  type DataOperation, type DataReceipt, type LegacyTrigger, type NewAutomationRule, type PrincipalId, type RecordSnapshot,
  type RuleDomain, type RunDomain,
} from '../src/index.ts'

/** Friday 09:00 UTC. */
export const START = new Date('2026-11-13T09:00:00.000Z')
export const MINUTE = 60_000
export const ada = 'ada'
export const SCOPE = 'db-1'

export const contexts: Context[] = []

/** A record under the scope page. */
export function record(id: string, extra: Partial<RecordSnapshot> = {}): RecordSnapshot {
  return {
    id, spaceId: 'space-1', parentId: SCOPE, title: `Row ${id}`, status: null, assignee: null, dueAt: null, labels: [], creator: null,
    properties: {}, ...extra,
  }
}

/** In-memory Space whose access, failures, and writes a test controls. */
export class FakeSpace implements AutomationSpacePort {
  readonly records = new Map<string, RecordSnapshot>()
  readonly denied = new Set<string>()
  readonly executed: { principal: PrincipalId; operation: DataOperation }[] = []
  readonly legacy: LegacyTrigger[] = []
  dueList: RecordSnapshot[] = []
  failNext: Error | undefined
  private created = 0

  constructor() {
    this.records.set(SCOPE, { ...record(SCOPE), parentId: null, title: 'Tasks' })
    this.records.set('r1', record('r1'))
  }

  record(pageId: string): RecordSnapshot | undefined {
    return this.records.get(pageId)
  }

  canAct(principal: PrincipalId, pageId: string, action: 'read' | 'write'): boolean {
    return !this.denied.has(`${principal}:${pageId}:${action}`) && !this.denied.has(`${principal}:*`)
  }

  execute(principal: PrincipalId, operation: DataOperation): Promise<DataReceipt> {
    if (this.failNext !== undefined) {
      const error = this.failNext
      this.failNext = undefined
      return Promise.reject(error)
    }
    this.executed.push({ principal, operation })
    if (operation.kind === 'create-record') {
      this.created += 1
      return Promise.resolve({ detail: `new-${String(this.created)}` })
    }
    return Promise.resolve({})
  }

  legacyTriggers(): readonly LegacyTrigger[] {
    return this.legacy
  }

  owners(): readonly PrincipalId[] {
    return []
  }

  /** People who may not give "Full access". */
  readonly notManagers = new Set<PrincipalId>()

  mayGrantFullAccess(_pageId: string, principal: PrincipalId): boolean {
    return !this.notManagers.has(principal)
  }

  dueRecords(_scopePage: string, beforeMs: number): readonly RecordSnapshot[] {
    return this.dueList.filter(item => item.dueAt === null || item.dueAt <= beforeMs)
  }
}

/** Inbox that stores posted items and lets a test settle them. */
export class FakeInbox {
  readonly items = new Map<string, HumanInboxItem>()
  readonly listeners = new Set<InboxChangeListener>()
  failPost: Error | undefined
  failAlert: Error | undefined
  readonly alerts: NewSystemAlert[] = []
  private n = 0

  readonly service: HumanInboxService = {
    revokeResident: async () => undefined,
    expireRetiredRequests: async () => undefined,
    describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => {} }),
    registerRecipientRouter: () => () => undefined,
    bindQuestionContinuation: () => () => undefined,
    closeQuestion: () => Promise.reject(new Error('unused')),
    post: async (input: NewInboxItem, admit) => {
      if (this.failPost !== undefined) return Promise.reject(this.failPost)
      this.n += 1
      const item: HumanInboxItem = {
        id: InboxItemId(`inbox-${String(this.n)}`), kind: input.kind, to: input.to, from: input.from, title: input.title, body: input.body,
        basis: input.basis ?? {}, section: input.section ?? input.kind, state: 'open', createdAt: START.getTime(),
        ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      }
      await admit?.(item)
      this.items.set(item.id, item)
      return item
    },
    postSystemAlert: (alert) => {
      if (this.failAlert !== undefined) return Promise.reject(this.failAlert)
      this.alerts.push(alert)
      const id = InboxItemId(`system-alert:${alert.source}:${alert.incidentId}`)
      const existing = this.items.get(id)
      if (existing !== undefined) return Promise.resolve({ item: existing, created: false })
      const item: HumanInboxItem = {
        id, kind: 'alert', to: alert.to, from: { kind: 'agent', resident: ResidentId(alert.source) }, title: alert.title,
        body: alert.body, basis: alert.basis ?? {}, section: 'alert', state: 'open', createdAt: START.getTime(),
      }
      this.items.set(id, item)
      return Promise.resolve({ item, created: true })
    },
    decide: () => Promise.reject(new Error('unused')),
    setLater: () => Promise.reject(new Error('unused')),
    snooze: () => Promise.reject(new Error('unused')),
    reopen: () => Promise.reject(new Error('unused')),
    answerQuestion: () => Promise.reject(new Error('unused')),
    performAction: () => Promise.reject(new Error('unused')),
    setRead: () => Promise.reject(new Error('unused')),
    markAllRead: () => Promise.reject(new Error('unused')),
    registerApproverPolicy: () => () => undefined,
    registerApprovalOwner: () => () => undefined,
    reply: () => Promise.reject(new Error('unused')),
    list: () => ({ items: [], total: 0 }),
    audit: () => [],
    get: id => this.items.get(id),
    onChange: (listener) => {
      this.listeners.add(listener)
      return () => { this.listeners.delete(listener) }
    },
  }

  settle(id: string, state: HumanInboxItem['state'], principal?: PrincipalId): InboxChange {
    const found = this.items.get(id)
    if (found === undefined) throw new Error(`no inbox item ${id}`)
    const decider = principal ?? found.to[0] ?? ''
    const decision = state === 'approved' || state === 'rejected'
      ? {
        verdict: state,
        ...(state === 'approved' ? { scope: 'once' as const } : {}),
        by: { kind: 'human' as const, principal: decider },
        at: START.getTime(),
      }
      : found.decision
    const item: HumanInboxItem = {
      ...found,
      state,
      ...(decision === undefined ? {} : { decision }),
    }
    this.items.set(id, item)
    const change: InboxChange = { type: state === 'expired' ? 'expired' : 'decided', item }
    for (const listener of this.listeners) listener(change)
    return change
  }
}

/** Duty service that records deliveries and answers with a scripted decision. */
export class FakeDuties {
  readonly events: TriggerEvent[] = []
  decide: (event: TriggerEvent) => AdmissionDecision | Promise<AdmissionDecision> = event => ({
    decision: 'activated', eventId: event.id, residentId: event.targets?.[0] ?? ResidentId('none'), dutyId: DutyId('duty'),
    topicKey: TopicKey('topic'), sessionId: SessionId('session'),
  })

  readonly service: DutyService = {
    usageSince: () => Promise.resolve([]),
    registerSource: () => () => undefined,
    registerLifecycleAdmission: () => () => undefined,
    deliverDirectMessage: () => Promise.reject(new Error('Automations deliver trigger events.')),
    deliver: async (event) => {
      this.events.push(event)
      return await this.decide(event)
    },
    ledger: () => Promise.resolve([]),
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    isPaused: () => false,
    setTriageHandler: () => undefined,
    beforeDelivery: () => () => undefined,
    pendingTopics: () => [],
    setInterruptGate: () => () => undefined,
    interruptGate: () => undefined,
    onUserActivity: () => () => undefined,
  }
}

export interface EngineHarness {
  readonly engine: AutomationsEngine
  readonly ruleDomain: RuleDomain
  readonly runDomain: RunDomain
  readonly clock: FakeClock
  readonly space: FakeSpace
  readonly inbox: FakeInbox
  readonly duties: FakeDuties
  readonly reported: unknown[]
  readonly executors: { calls: AutomationAction[] }
}

/** Engine over in-memory domains and fakes. */
export async function bootEngine(
  options: Partial<AutomationsEngineOptions> & { readonly media?: MemoryStorageMedia } = {},
): Promise<EngineHarness> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(START)
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const ruleDomain = await ctx.storageDomain.open(ruleDomainSpec)
  const runDomain = await ctx.storageDomain.open(runDomainSpec)
  const space = new FakeSpace()
  const inbox = new FakeInbox()
  const duties = new FakeDuties()
  const reported: unknown[] = []
  let n = 0
  const engine = new AutomationsEngine(ruleDomain, runDomain, {
    clock, ids: () => `id-${String(n++)}`, space, duties: duties.service, inbox: inbox.service,
    limits: { maxActions: 10, maxConditionNodes: 50, maxConditionDepth: 4, maxTextChars: 8000, maxArgsChars: 8000 },
    maxRules: 1000, maxRulesPerScope: 100, maxRunsRetained: 5000, maxScopeDepth: 16, loopWindowSeconds: 60,
    maxFiresPerRecordInWindow: 5,
    maxExternalFiresInWindow: options.maxExternalFiresInWindow ?? options.maxFiresPerRecordInWindow ?? 20,
    scheduleTickSeconds: 60, agentWaitMinutes: 60, agentRetrySeconds: 20, scheduleTimeZone: 'UTC',
    dueScanMinutes: 15, maxDueRecordsPerScan: 500, externalTimeoutSeconds: 30,
    approvalExpiryHours: 72, failureAlertWindowMinutes: 1440, report: (error) => { reported.push(error) },
    autonomy: {
      decide: request => request.standingApproval || request.freshApproval ? { outcome: 'allow' } : { outcome: 'approval' },
    },
    ...options,
  })
  return { engine, ruleDomain, runDomain, clock, space, inbox, duties, reported, executors: { calls: [] } }
}

export const setStatus: AutomationAction = { kind: 'set-property', propertyId: 'p-status', value: 'Done' }

/** A disabled-by-default rule input; tests pass `enabled: true` to turn it on. */
export function ruleInput(extra: Partial<NewAutomationRule> = {}): NewAutomationRule {
  return {
    scopePage: SCOPE, authorizer: ada, name: 'When created', trigger: { kind: 'record.created' }, actions: [setStatus], enabled: true, ...extra,
  }
}

/** Create a rule as its authorizer. */
export function createRule(h: EngineHarness, extra: Partial<NewAutomationRule> = {}, approveExternal = false): Promise<AutomationRule> {
  const input = ruleInput(extra)
  return h.engine.create(input, { principal: input.authorizer, approveExternal })
}

let counter = 0

/** A record event. */
export function event(extra: Partial<AutomationEvent> = {}): AutomationEvent {
  counter += 1
  return {
    id: `evt-${String(counter)}`, kind: 'record.created', pageId: 'r1', actor: ada, at: START.getTime(), trust: 'internal', data: {}, ...extra,
  }
}
