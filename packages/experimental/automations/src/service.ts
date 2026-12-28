/**
 * Provider of `ctx.automations`: stores rules, matches events to them, rechecks the authorizer's access before
 * each action, and records every dispatch as a run.
 * @module @moonweaveai/orsus-experimental-automations/service
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { GroupMessagePosted } from '@moonweaveai/orsus-space'
import { fromGroupMessage } from './space-events.ts'
import type { DutyService } from '@moonweaveai/orsus-experimental-duty'
import { TriggerEventId } from '@moonweaveai/orsus-experimental-duty'
import type { HumanInboxItem, HumanInboxService, InboxChange } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { ConnectionId, IntegrationsService } from '@moonweaveai/orsus-experimental-integrations/types'
import { brandString } from '@moonweaveai/orsus-brand'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { localDayOf, type Clock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import {
  appConnection, appCallProblem, appRequest, fromIntegrationEvent, renderAppCall, runAppCall, usesApps, type AppCallAction,
} from './app-call.ts'
import type { ExternalAutonomy, ExternalAutonomyDecision } from './autonomy-gate.ts'
import { evaluateCondition, triggerMatches } from './conditions.ts'
import { agentPayload, runTokensOf, approvalRequest, describeAction, describeExternal, outcomeOf } from './dispatch.ts'
import { judgeAgentWork, type AgentLog } from './follow.ts'
import {
  AutomationClosed, AutomationExternalFailed, AutomationForbidden, AutomationInvalid, AutomationRevisionConflict, AutomationLimitExceeded,
  AutomationNoExecutor, AutomationNotFound, AutomationServiceUnavailable,
} from './errors.ts'
import { adaptLegacyTrigger, isLegacyId } from './legacy.ts'
import { automationMessage } from './locales.ts'
import type { HookSecrets } from './hook-secret.ts'
import { withRecordSources } from './record-sources.ts'
import type { PendingExternal, RuleStatsRow, ruleDomainSpec, runDomainSpec } from './schema.ts'
import { firesBetween } from './next-fire.ts'
import { AutomationId, AutomationRunId, EXTERNAL_ACTION_KINDS, MAX_NAME_CHARS, OVERLAP_POLICIES, REPLY_DRAFT_CHANNEL, TRIGGER_KINDS } from './types.ts'
import type {
  ActionDryRun, ActionReceipt, AutomationAction, AutomationApprovalAuthority, AutomationDryRun, RuleListFilter,
  AutomationEditor, AutomationEvent, AutomationProposalDecision, AutomationProposalId,
  AutomationCreatingRun, AutomationTrigger, AutomationTriggerInput, AutomationRule, AutomationRulePatch, AutomationRuleStats,
  OverlapPolicy, ResidentId, RunNowPreview, RunOutcome,
  AutomationRuleView, AutomationRun, AutomationRunChange, AutomationRunListener, AutomationSpacePort, AutomationsService,
  AutomationTestResult, ExternalAction, ExternalExecutor, NewAutomationRule, PrincipalId, RecordSnapshot, RecordSource, RunQuery,
} from './types.ts'
import { bindingField } from './binding.ts'
import { externalDigest, isExternal, validateBody } from './validate.ts'
import type { RuleLimits } from './validate.ts'

interface DraftChange {
  readonly spaceId: string
  readonly id: AutomationId
  readonly revision: number
  readonly schedule: boolean
  readonly removed: boolean
}

/** Rule domain the service holds open. The caller closes it after {@link AutomationsEngine.close}. */
export type RuleDomain = Domain<typeof ruleDomainSpec>

/** Run domain the service holds open. The caller closes it after {@link AutomationsEngine.close}. */
export type RunDomain = Domain<typeof runDomainSpec>

/** Tunables and dependencies of one service. */
export interface AutomationsEngineOptions {
  readonly clock: Clock
  /** Mints the raw text of a new id. Blank text is rejected. */
  readonly ids: () => string
  readonly space: AutomationSpacePort
  /** Secrets of incoming requests; without them no webhook secret can be created. */
  readonly secrets?: Pick<HookSecrets, 'prepare'> | undefined
  readonly duties: Pick<DutyService, 'deliver' | 'automationUseToday'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'postSystemAlert' | 'get' | 'list' | 'onChange' | 'registerRecipientRouter' | 'registerApprovalOwner' | 'expireRetiredRequests'>
  readonly limits: RuleLimits
  /** Most stored rules. */
  readonly maxRules: number
  /** Most stored rules per scope page. */
  readonly maxRulesPerScope: number
  /** Most stored runs. The oldest finished runs are removed first. */
  readonly maxRunsRetained: number
  /** Most ancestors examined when matching a record to a rule's scope. */
  readonly maxScopeDepth: number
  /** Seconds in the window that bounds how often one rule fires for one record. */
  readonly loopWindowSeconds: number
  /** Most times one rule starts for one record within the window before further events are skipped. */
  readonly maxFiresPerRecordInWindow: number
  /** Most times one rule starts from untrusted or outside events within the window before it pauses itself. */
  readonly maxExternalFiresInWindow?: number | undefined
  /** Most characters of an external-action approval body before the run is refused. */
  readonly maxApprovalChars?: number | undefined
  /** Seconds between checks for schedule rules. */
  readonly scheduleTickSeconds: number
  /** How long an `ask-resident` action waits for an agent that already works on as much as it may; 0 does not wait. */
  readonly agentWaitMinutes: number
  /** Seconds between two attempts of a waiting `ask-resident` action. */
  readonly agentRetrySeconds: number
  /** IANA zone given to a weekly or cron timing that arrives with neither a zone nor an offset. */
  readonly scheduleTimeZone: string
  /** Minutes between scans for due records. */
  readonly dueScanMinutes: number
  /** Most due records examined for one rule in one scan. */
  readonly maxDueRecordsPerScan: number
  /** Seconds an external executor may run. */
  readonly externalTimeoutSeconds: number
  /** Hours before an approval request lapses. */
  readonly approvalExpiryHours: number
  /** Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. */
  readonly failureAlertWindowMinutes: number
  /**
   * Receives a failure that happens outside a caller's request, such as a timer tick.
   * @param error - the failure.
   */
  readonly report: (error: unknown) => void
  /** Decides external actions from the authorizer's current autonomy allowance. */
  readonly autonomy: ExternalAutonomy
  /** Whether a principal is an agent. An agent does not approve an outside action; defaults to never. */
  readonly isAgent?: ((principal: string) => boolean) | undefined
  /** Space of an active resident agent, `null` when unknown or inactive, or `undefined` when no resident registry is mounted. */
  readonly residentSpace?: ((resident: ResidentId) => string | null | undefined) | undefined
  /** Record whom a work Session of a rule belongs to and name it; absent when the Host keeps neither. */
  readonly ownSession?: ((sessionId: string, owner: {
    readonly ruleId: string
    readonly spaceId: string
    readonly member: string
    readonly title: string
  }) => Promise<void>) | undefined
  /** Whether the agent of a Session is working now. */
  readonly sessionWorking?: ((sessionId: string) => boolean) | undefined
  /**
   * What an agent's work Session says about the requests delivered to it, undefined while it is not loaded. With it, or
   * after {@link AutomationsEngine.attachAgentLog}, a run stays running until the agent's turn ends; without it, delivery
   * ends the run.
   */
  readonly agentLog?: ((sessionId: string) => AgentLog | undefined) | undefined
}

type AdmitPending = (itemId: string, row: PendingExternal, waiting: ActionReceipt) => Promise<void>

/** Receipt detail of a request that waits for an agent already working on as much as it may. */
const AGENT_BUSY = 'agent-busy'

const waitsForAgent = (receipt: ActionReceipt): boolean => receipt.status === 'deferred' && receipt.detail === AGENT_BUSY

/** An agent step whose turn has not been judged yet. */
const withAgent = (receipt: ActionReceipt): boolean => receipt.kind === 'ask-resident' && receipt.sessionId !== undefined
  && (receipt.status === 'delivered' || receipt.status === 'pending-approval')

/** An agent step the duty service keeps until the agent's quiet hours end; it delivers the request later by itself. */
const heldByDuty = (receipt: ActionReceipt): boolean => receipt.kind === 'ask-resident' && receipt.status === 'deferred'
  && receipt.detail !== AGENT_BUSY

/** Quiet hours repeat daily, so a request still held after this long is not coming. */
const DUTY_HOLD_MS = 25 * 3_600_000

const unfinished = (run: AutomationRun): boolean => run.outcome === 'running' || run.outcome === 'pending-approval'

/** The codes of a failed agent step, as the failure alert says them. */
const AGENT_FAILURES: Readonly<Record<string, string>> = {
  'interrupted': 'Orsus stopped before the agent finished',
  'declined': 'a step the agent needed was declined',
  'request-expired': 'the request to you lapsed without an answer',
  'not-started': 'the agent did not start on it',
  'stopped': 'the agent was stopped',
  'token-limit': 'the run used up its token limit; raise the limit of the automation',
  'refused-repeatedly': 'the agent kept trying steps it is not allowed to take; check the permission of the automation',
  'blocked': 'the agent was not allowed to start its turn',
  'step-cap': 'the agent reached its step limit before finishing',
  'page-not-written': 'the agent finished, but the page got nothing new',
  'daily-cap': 'the daily run limit is reached, so the rule is paused',
}

/** A request to an agent never waits for an approval. */
const noApproval: AdmitPending = () => Promise.resolve()

const MINUTE_MS = 60_000
const SECOND_MS = 1000
const HOUR_MS = 3_600_000
const DEFAULT_RUN_LIMIT = 50
const PAYLOAD_CHARS = 2000
const APPROVAL_CHARS = 8000
const DEFAULT_MAX_EXTERNAL_FIRES = 200
/** Local calendar days that `runs30d` counts, today included. */
const STATS_DAYS = 30

/**
 * Name the place of a run in the run list, for `RunQuery.cursor`.
 * @param run - last run of an answer.
 * @returns the cursor; it stays valid when that run is removed.
 */
export function runCursor(run: Pick<AutomationRun, 'id' | 'startedAt'>): string {
  return `${String(run.startedAt)}:${run.id}`
}

function newestFirst(
  a: { readonly startedAt: number; readonly id: string }, b: { readonly startedAt: number; readonly id: string },
): number {
  return b.startedAt - a.startedAt || b.id.localeCompare(a.id)
}

function countRun(row: RuleStatsRow | undefined, run: AutomationRun, isNew: boolean, today: number): RuleStatsRow {
  const day = String(localDayOf(run.startedAt))
  const days = Object.fromEntries(Object.entries(row?.days ?? {}).filter(([key]) => Number(key) > today - STATS_DAYS))
  if (isNew && Number(day) > today - STATS_DAYS) days[day] = (days[day] ?? 0) + 1
  const last = row?.lastRun
  const newest = last === undefined || last.id === run.id || run.startedAt >= last.at
  return { days, lastRun: newest ? { id: run.id, at: run.startedAt, outcome: run.outcome } : last }
}

/** Drop the fields that were cleared. */
function stripped(receipt: ActionReceipt): ActionReceipt {
  const { inboxItem, detail, ...rest } = receipt
  return { ...rest, ...(inboxItem === undefined ? {} : { inboxItem }), ...(detail === undefined ? {} : { detail }) }
}

const eventSchema = z.object({
  id: z.string().min(1).max(500),
  kind: z.enum(TRIGGER_KINDS),
  pageId: z.string().min(1).max(500).optional(),
  scopePage: z.string().min(1).max(500).optional(),
  actor: z.string().min(1).max(200),
  at: z.number().int().nonnegative(),
  trust: z.enum(['verified', 'internal', 'untrusted']),
  data: z.record(z.string().max(100), z.union([z.string().max(5000), z.number(), z.boolean(), z.undefined()])),
}).strict()

/** Parts of a diagnostic that differ between two occurrences of one cause: UUIDs, times, long hex ids and long numbers. */
const VARIABLE_DIAGNOSTIC = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[\d:.]+Z?|\b[0-9a-f]{8,}\b|\d{6,}/gi

/** Identify the cause of a failure by its diagnostics without their variable parts. */
function alertCause(diagnostics: string): string {
  return createHash('sha256').update(diagnostics.replace(VARIABLE_DIAGNOSTIC, '#')).digest('hex').slice(0, 16)
}

const overlapSchema = z.enum(OVERLAP_POLICIES)
const projectSchema = z.string().min(1).max(MAX_NAME_CHARS).refine(value => value.trim().length > 0, 'project must not be blank')
const notifySchema = z.boolean()

/** The stored overlap field after a create or an update; undefined keeps the stored policy. */
function overlapField(next: OverlapPolicy | undefined, stored?: OverlapPolicy): { readonly overlap?: OverlapPolicy } {
  if (next === undefined) return stored === undefined ? {} : { overlap: stored }
  const parsed = overlapSchema.safeParse(next)
  if (!parsed.success) throw new AutomationInvalid(`overlap must be one of ${OVERLAP_POLICIES.join(', ')}`)
  return { overlap: parsed.data }
}

/** The stored project field after a create or an update; null clears it, undefined keeps the stored value. */
function projectField(next: string | null | undefined, stored?: string): { readonly project?: string } {
  if (next === null) return {}
  if (next === undefined) return stored === undefined ? {} : { project: stored }
  const parsed = projectSchema.safeParse(next)
  if (!parsed.success) throw new AutomationInvalid(`project must be a non-blank string up to ${MAX_NAME_CHARS} characters`)
  return { project: parsed.data }
}

/** The stored notify field after a create or an update; null clears it, undefined keeps the stored value. */
function notifyField(next: boolean | null | undefined, stored?: boolean): { readonly notify?: boolean } {
  if (next === null) return {}
  if (next === undefined) return stored === undefined ? {} : { notify: stored }
  const parsed = notifySchema.safeParse(next)
  if (!parsed.success) throw new AutomationInvalid('notify must be a boolean')
  return { notify: parsed.data }
}

/** Most fires one tick hands to the engine for one rule, so a long timer stall cannot flood it. */
const MAX_FIRES_PER_TICK = 5

/** One run that has been admitted and has not finished dispatching. */
interface ActiveRun {
  /** Set when a newer run of the rule cancels this one under the `cancel` policy. */
  cancelled: boolean
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

/** Whether a rule was made in the Session, or is made, authorized, or used by the agent. */
function ofWindow(rule: AutomationRuleView, filter: RuleListFilter): boolean {
  const made = rule.origin.kind === 'native' ? rule.origin : undefined
  if (filter.sessionId !== undefined && made?.sessionId === filter.sessionId) return true
  const agent = filter.agentId
  return agent !== undefined && (made?.residentId === agent || rule.authorizer === agent || rule.actions.some(action =>
    (action.kind === 'ask-resident' && action.resident === agent) || (action.kind === 'a2a-call' && action.actor === agent)))
}

function byCreation(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).toSorted(([a], [b]) => a.localeCompare(b)))
      : part)
}

function isOutsideTriggerEvent(event: Pick<AutomationEvent, 'kind' | 'trust'>): boolean {
  return event.trust === 'untrusted' || event.kind === 'integration' || event.kind === 'webhook' || event.kind === 'chat.message'
}

/** Stores rules and runs, dispatches events, and recovers interrupted runs after a restart. */
export class AutomationsEngine implements AutomationsService {
  private closed = false
  private timer: TimerHandle | undefined
  private lastDueScan = 0
  private unsubscribeInbox: (() => void) | undefined
  private unregisterRouter: (() => void) | undefined
  private unregisterOwner: (() => void) | undefined
  /** Approved requests from before a restart whose service or target has not connected yet. */
  private readonly unconnected = new Set<string>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly inflight = new Set<Promise<unknown>>()
  private readonly controllers = new Set<AbortController>()
  /** Ends each pause of a run that waits for its agent. */
  private readonly sleepers = new Set<() => void>()
  private readonly executors = new Map<string, ExternalExecutor>()
  private readonly listeners = new Set<AutomationRunListener>()
  private readonly draftListeners = new Set<(change: DraftChange) => void>()
  private readonly fires = new Map<string, number[]>()
  private readonly outsideFires = new Map<string, number[]>()
  /** Runs whose actions are being dispatched now. */
  private readonly dispatching = new Set<AutomationRunId>()
  private attachedAgentLog: AutomationsEngineOptions['agentLog']
  private readonly active = new Map<AutomationId, Set<ActiveRun>>()
  private lastTick = 0
  private apps: IntegrationsService | undefined
  /** Connection each enabled rule holds a watch on. */
  private readonly watches = new Map<AutomationId, { readonly connection: string; readonly release: () => void }>()
  private readonly options: AutomationsEngineOptions
  private readonly sources = new Set<RecordSource>()
  /** Created page id to the page whose loop budget the cascade shares. */
  private readonly pageRoot = new Map<string, string>()

  /**
   * @param ruleDomain - open rule domain.
   * @param runDomain - open run domain.
   * @param options - tunables and collaborators.
   */
  constructor(
    private readonly ruleDomain: RuleDomain,
    private readonly runDomain: RunDomain,
    options: AutomationsEngineOptions,
  ) {
    this.options = { ...options, space: withRecordSources(options.space, this.sources) }
    this.executors.set('app-call', {
      // A repeated idempotency key returns the stored receipt and sends nothing.
      idempotent: true,
      missingService: () => this.apps === undefined ? 'integrations' : undefined,
      run: async (action, context) => {
        const rule = this.ruleDomain.table('rules').get(context.ruleId)
        if (rule === undefined || action.kind !== 'app-call') throw new AutomationNotFound(context.ruleId)
        return await runAppCall(this.requireApps(), this.actorOf(rule), action, context)
      },
    })
  }

  /**
   * Use the connected apps while their service is mounted: enabled rules watch their connections and reported changes
   * start rules.
   * @param apps - the integrations service.
   * @returns a disposer that releases the watches and the listener.
   */
  attachApps(apps: IntegrationsService): () => void {
    this.apps = apps
    const unsubscribe = apps.onEvent(async (change) => { await this.ingest(fromIntegrationEvent(change)) })
    this.syncWatches()
    this.track(this.resumeApprovals())
    return () => {
      unsubscribe()
      this.releaseWatches()
      this.apps = undefined
    }
  }

  private requireApps(): IntegrationsService {
    if (this.apps === undefined) throw new AutomationServiceUnavailable('app-call', 'integrations')
    return this.apps
  }

  private actorOf(rule: { readonly authorizer: string; readonly scopePage: string }) {
    return {
      kind: this.options.isAgent?.(rule.authorizer) === true ? 'agent' as const : 'human' as const,
      id: rule.authorizer,
      spaceId: this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage,
    }
  }

  private unavailable(rule: AutomationRule): string | undefined {
    return usesApps(rule) ? appCallProblem(this.apps, this.actorOf(rule), rule) : undefined
  }

  private assertApps(rule: AutomationRule, editor?: AutomationEditor): void {
    const problem = this.unavailable(rule)
    if (problem !== undefined) {
      if (this.apps === undefined) throw new AutomationServiceUnavailable('app-call', 'integrations')
      throw new AutomationInvalid(problem)
    }
    if (editor?.byAgent === true && (rule.enabled || rule.trigger.kind === 'integration') && usesApps(rule)
      && (editor.sessionId !== undefined || editor.residentId !== undefined)) {
      const spaceId = this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage
      const windowActor = editor.residentId !== undefined
        ? { kind: 'agent' as const, id: editor.residentId, spaceId }
        : this.actorOf(rule)
      const windowProblem = appCallProblem(this.apps, windowActor, rule, editor.sessionId)
      if (windowProblem !== undefined) throw new AutomationForbidden(editor.principal, windowProblem)
    }
  }

  private assertActionsInSpace(rule: Pick<AutomationRule, 'scopePage' | 'actions'>, principal: PrincipalId): void {
    if (this.options.residentSpace === undefined) return
    const ruleSpace = this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage
    for (const action of rule.actions) {
      if (action.kind === 'ask-resident') {
        const residentSpace = this.options.residentSpace(action.resident)
        if (residentSpace !== undefined && residentSpace !== ruleSpace) {
          throw new AutomationForbidden(principal, automationMessage('space.residentOutside'))
        }
      } else if (action.kind === 'a2a-call') {
        const actorSpace = this.options.residentSpace(action.actor)
        if (typeof actorSpace === 'string' && actorSpace !== ruleSpace) {
          throw new AutomationForbidden(principal, automationMessage('space.residentOutside'))
        }
      }
    }
  }

  private releaseWatches(): void {
    for (const watch of this.watches.values()) watch.release()
    this.watches.clear()
  }

  private syncWatches(): void {
    if (this.apps === undefined || this.isClosed()) return
    const wanted = new Map<AutomationId, string>()
    for (const [, rule] of this.ruleDomain.table('rules').entries()) {
      if (!rule.enabled || rule.trigger.kind !== 'integration') continue
      if (appConnection(this.apps, this.actorOf(rule), rule.trigger.connection) !== undefined) wanted.set(rule.id, rule.trigger.connection)
    }
    for (const [id, watch] of this.watches) {
      if (wanted.get(id) === watch.connection) continue
      watch.release()
      this.watches.delete(id)
    }
    for (const [id, connection] of wanted) {
      if (!this.watches.has(id)) this.watches.set(id, { connection, release: this.apps.watch(brandString<ConnectionId>(connection)) })
    }
  }

  /**
   * Complete a wall-clock timing as it is stored. A timing that states neither a zone nor a UTC offset takes the zone
   * of the rule it replaces, else the configured zone; every other stated value is kept.
   */
  private zoned(trigger: AutomationTriggerInput, prior?: AutomationTrigger): AutomationTrigger {
    if (trigger.kind !== 'schedule' || 'everyMinutes' in trigger) return trigger
    const { utcOffsetMinutes } = trigger
    if (utcOffsetMinutes !== undefined) return { ...trigger, utcOffsetMinutes }
    const kept = prior?.kind === 'schedule' && !('everyMinutes' in prior) ? prior.timeZone : undefined
    return { ...trigger, utcOffsetMinutes: 0, timeZone: trigger.timeZone ?? kept ?? this.options.scheduleTimeZone }
  }

  /** Start the timers and the approval listener. Call after {@link AutomationsEngine.recover}. */
  arm(): void {
    this.lastTick = this.now()
    this.timer = this.options.clock.setInterval(() => { this.track(this.tick()) }, this.options.scheduleTickSeconds * SECOND_MS)
    this.watchApprovals()
  }

  private watchApprovals(): void {
    if (!this.isClosed() && this.unsubscribeInbox === undefined) {
      this.unsubscribeInbox = this.options.inbox.onChange((change) => { this.track(this.onInbox(change)) })
      // A pending approval also reaches the rule page's Space owners, so one can reject it when the authorizer cannot.
      this.unregisterRouter = this.options.inbox.registerRecipientRouter((item) => {
        const row = this.runDomain.table('pending_external').get(item.id)
        const rule = row === undefined ? undefined : this.ruleDomain.table('rules').get(row.ruleId)
        return rule === undefined ? [] : this.options.space.owners(rule.scopePage)
      })
      // An action runs with the authorizer's own accounts, so only the authorizer may allow it.
      this.unregisterOwner = this.options.inbox.registerApprovalOwner(item => this.approvalAuthority(item.id)?.authorizer)
    }
  }

  /**
   * Mark runs that were interrupted by a restart as failed, then settle approvals decided while the Host was down.
   * An action that may have started is not repeated. An approved action whose service has not started yet waits for it.
   */
  async recover(): Promise<void> {
    const now = this.now()
    const today = localDayOf(now)
    for (const [, run] of [...this.runDomain.table('runs').entries()]) {
      if (run.outcome !== 'running' && !(run.outcome === 'pending-approval' && run.receipts.some(withAgent))) continue
      const receipts = run.receipts.map((receipt): ActionReceipt => {
        if (waitsForAgent(receipt)) return { ...receipt, status: 'dropped', detail: 'concurrency-limit' }
        if (withAgent(receipt)) {
          if (run.outcome === 'pending-approval' && receipt.status === 'pending-approval') {
            const item = receipt.inboxItem === undefined
              ? undefined
              : this.options.inbox.get(receipt.inboxItem as Parameters<HumanInboxService['get']>[0])
            if (item !== undefined && item.state === 'open' && item.continuation !== undefined) return receipt
            const detail = item?.state === 'rejected'
              ? 'declined'
              : item?.state === 'expired' && item.continuation !== undefined ? 'request-expired' : 'interrupted'
            return stripped({ ...receipt, status: 'failed', detail, inboxItem: undefined })
          }
          // The turn that served the step ended with the process.
          return stripped({ ...receipt, status: 'failed', detail: 'interrupted', inboxItem: undefined })
        }
        // So did the timer that would have delivered a held request.
        if (heldByDuty(receipt)) return { ...receipt, status: 'failed', detail: 'interrupted' }
        return receipt
      })
      if (run.outcome === 'pending-approval' && receipts.every((receipt, at) => receipt === run.receipts[at])) continue
      const repaired: AutomationRun = {
        ...run, receipts,
        outcome: receipts.length === 0 ? 'failed' : outcomeOf(receipts),
        ...(receipts.some(receipt => receipt.status === 'pending-approval') ? {} : { finishedAt: now }),
        reason: 'interrupted by a restart before the run finished',
      }
      await this.runDomain.transaction((tx) => {
        const stored = tx.table('rule_stats').get(run.ruleId)
        tx.table('rule_stats').put(run.ruleId, {
          ...countRun(stored ?? this.statsFromRuns(run.ruleId, today), repaired, false, today),
          runRevision: (stored?.runRevision ?? 0) + 1,
        })
        tx.table('runs').put(run.id, repaired)
      })
      await this.alertFailure(repaired)
    }
    // Decisions made while interrupted runs were being repaired are visible to the scan.
    this.watchApprovals()
    for (const [itemId, row] of [...this.runDomain.table('pending_external').entries()]) {
      if (this.options.inbox.get(itemId as Parameters<HumanInboxService['get']>[0]) === undefined) await this.dropUnposted(itemId, row)
      else if (this.awaitsConnection(itemId, row)) this.unconnected.add(itemId)
      else await this.reconcileSafely(itemId)
    }
  }

  /** Settle one stored approval. A failure is reported and leaves the other approvals and the service working. */
  private async reconcileSafely(itemId: string): Promise<void> {
    try {
      await this.reconcileApproval(itemId)
    } catch (error) {
      this.options.report(error)
    }
  }

  /** Whether an approved action still waits for its service or target; an approval past its expiry waits no longer. */
  private awaitsConnection(itemId: string, row: PendingExternal): boolean {
    const item = this.options.inbox.get(itemId as Parameters<HumanInboxService['get']>[0])
    if (item?.state !== 'approved' || (item.expiresAt !== undefined && item.expiresAt <= this.now())) return false
    return this.unavailableService(row.action.kind) !== undefined
      || (row.action.kind !== 'app-call' && this.options.autonomy.ready?.() === false)
      || this.executors.get(row.action.kind)?.connected?.(row.action) === false
  }

  /** Settle the approvals left from before the restart whose service and target have connected meanwhile. */
  private async resumeApprovals(): Promise<void> {
    for (const itemId of [...this.unconnected]) {
      const row = this.runDomain.table('pending_external').get(itemId)
      if (row !== undefined && this.awaitsConnection(itemId, row)) continue
      this.unconnected.delete(itemId)
      if (row !== undefined) await this.reconcileSafely(itemId)
    }
  }

  /** Close a request whose record was stored before a restart that prevented its Inbox item. */
  private async dropUnposted(itemId: string, row: PendingExternal): Promise<void> {
    const run = this.runDomain.table('runs').get(row.runId)
    if (run === undefined) {
      await this.runDomain.table('pending_external').delete(itemId)
      return
    }
    const receipt: ActionReceipt = {
      index: row.index, kind: row.action.kind, status: 'failed', detail: 'the approval request was not posted before a restart',
    }
    await this.saveRun(this.settledRun(run, receipt), [itemId])
  }

  private validateNewRule(input: NewAutomationRule, editor: AutomationEditor): ReturnType<typeof validateBody> {
    this.assertOpen()
    const body = validateBody({
      name: input.name,
      trigger: this.zoned(input.trigger),
      conditions: input.conditions ?? { kind: 'all', of: [] },
      actions: input.actions,
    }, this.options.limits)
    this.assertEditor(editor, input.authorizer, input.scopePage)
    return body
  }

  /** @inheritDoc */
  async create(input: NewAutomationRule, editor: AutomationEditor, proposalId?: AutomationProposalId): Promise<AutomationRule> {
    if (editor.byAgent === true && (input.enabled === true || editor.approveExternal === true || proposalId !== undefined)) {
      throw new AutomationForbidden(editor.principal, automationMessage('tool.activate'))
    }
    const body = this.validateNewRule(input, editor)
    this.assertMayGrantFull(input.scopePage, body.actions, editor)
    if (this.options.space.record(input.scopePage) === undefined) {
      throw new AutomationInvalid(`scope page '${input.scopePage}' does not exist`)
    }
    const digest = externalDigest(body.actions)
    if (editor.approveExternal === true && digest === undefined) throw new AutomationInvalid('approveExternal needs an external action')
    const now = this.now()
    const rule: AutomationRule = {
      id: AutomationId(this.mint()),
      scopePage: input.scopePage,
      authorizer: input.authorizer,
      ...body,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...bindingField(input.binding),
      ...overlapField(input.overlap),
      ...projectField(input.project),
      ...notifyField(input.notify),
      enabled: input.enabled ?? false,
      revision: 1,
      ...(editor.approveExternal === true && digest !== undefined ? { externalApproval: { digest, by: editor.principal, at: now } } : {}),
      createdAt: now,
      updatedAt: now,
    }
    const proposalKey = proposalId === undefined ? undefined : JSON.stringify([editor.principal, proposalId])
    const created = await this.ruleDomain.transaction((tx) => {
      this.assertEditor(editor, rule.authorizer, rule.scopePage)
      if (proposalKey !== undefined) {
        const prior = tx.table('proposal_decisions').get(proposalKey)
        if (prior?.kind === 'discarded') throw new AutomationRevisionConflict()
        if (prior?.kind === 'enabled') {
          const existing = tx.table('rules').get(prior.ruleId)
          if (existing === undefined) throw new AutomationNotFound(prior.ruleId)
          this.assertEditor(editor, existing.authorizer, existing.scopePage)
          return existing
        }
      }
      this.assertActionServices(rule.actions)
      this.assertActionsInSpace(rule, editor.principal)
      this.assertApps(rule, editor)
      const rules = [...tx.table('rules').entries()].map(([, row]) => row)
      if (rules.length >= this.options.maxRules) throw new AutomationLimitExceeded('automation rules', this.options.maxRules)
      if (rules.filter(row => row.scopePage === rule.scopePage).length >= this.options.maxRulesPerScope) {
        throw new AutomationLimitExceeded(`automation rules of page '${rule.scopePage}'`, this.options.maxRulesPerScope)
      }
      tx.table('rules').put(rule.id, rule)
      tx.table('revisions').put(JSON.stringify([rule.id, rule.revision]), { rule, savedBy: editor.principal })
      if (proposalKey !== undefined) tx.table('proposal_decisions').put(proposalKey, { kind: 'enabled', ruleId: rule.id })
      return rule
    })
    this.publishDraft(editor, created, false)
    this.syncWatches()
    return created
  }

  /** @inheritDoc */
  proposalDecision(proposalId: AutomationProposalId, principal: PrincipalId): AutomationProposalDecision | undefined {
    return this.ruleDomain.table('proposal_decisions').get(JSON.stringify([principal, proposalId]))
  }

  /** @inheritDoc */
  approvalAuthority(itemId: string): AutomationApprovalAuthority | undefined {
    const row = this.runDomain.table('pending_external').get(itemId)
    if (row === undefined) return undefined
    const rule = this.ruleDomain.table('rules').get(row.ruleId)
    if (rule === undefined || rule.authorizer !== row.approver) return undefined
    return { authorizer: rule.authorizer, scopePage: rule.scopePage }
  }

  /** @inheritDoc */
  async discardProposal(proposalId: AutomationProposalId, principal: PrincipalId): Promise<AutomationProposalDecision> {
    this.assertOpen()
    const key = JSON.stringify([principal, proposalId])
    return this.ruleDomain.transaction((tx): AutomationProposalDecision => {
      const decisions = tx.table('proposal_decisions')
      const previous = decisions.get(key)
      if (previous !== undefined) return previous
      const decision = { kind: 'discarded' } as const
      decisions.put(key, decision)
      return decision
    })
  }

  /** @inheritDoc */
  async update(id: AutomationId, patch: AutomationRulePatch, editor: AutomationEditor, expectedRevision?: number): Promise<AutomationRule> {
    this.assertOpen()
    const current = this.stored(id)
    this.assertEditor(editor, current.authorizer, current.scopePage)
    const revision = expectedRevision ?? current.revision
    if (current.revision !== revision) throw new AutomationRevisionConflict()
    if (editor.byAgent === true && (patch.enabled === true || editor.approveExternal === true)) {
      throw new AutomationForbidden(editor.principal, automationMessage('tool.activate'))
    }
    const body = validateBody({
      name: patch.name ?? current.name,
      trigger: patch.trigger === undefined ? current.trigger : this.zoned(patch.trigger, current.trigger),
      conditions: patch.conditions ?? current.conditions,
      actions: patch.actions ?? current.actions,
    }, this.options.limits)
    if (patch.actions !== undefined) this.assertMayGrantFull(current.scopePage, body.actions, editor)
    const digest = externalDigest(body.actions)
    if (editor.approveExternal === true && digest === undefined) throw new AutomationInvalid('approveExternal needs an external action')
    const now = this.now()
    // A standing approval covers what the rule was when it was given: any change of trigger, conditions, or actions drops it.
    const changed = canonicalJson([body.trigger, body.conditions, body.actions])
      !== canonicalJson([current.trigger, current.conditions, current.actions])
    const previous = current.externalApproval
    const kept = !changed && previous !== undefined && previous.digest === digest ? previous : undefined
    const approval = editor.approveExternal === true && digest !== undefined ? { digest, by: editor.principal, at: now } : kept
    const { externalApproval: _dropped, disabledReason, binding, overlap, project, notify, ...rest } = current
    const nextEnabled = patch.enabled ?? current.enabled
    const keptDisabledReason = patch.enabled === undefined && !nextEnabled ? disabledReason : undefined
    const next: AutomationRule = {
      ...bindingField(patch.binding, binding),
      ...overlapField(patch.overlap, overlap),
      ...projectField(patch.project, project),
      ...notifyField(patch.notify, notify),
      ...rest, ...body, enabled: nextEnabled, revision: current.revision + 1, updatedAt: now,
      ...(approval === undefined ? {} : { externalApproval: approval }),
      ...(keptDisabledReason === undefined ? {} : { disabledReason: keptDisabledReason }),
    }
    await this.ruleDomain.transaction((tx) => {
      const rules = tx.table('rules')
      const latest = this.editableAt(rules.get(id), id, editor, revision)
      if (patch.actions !== undefined || next.enabled) this.assertActionsInSpace(next, editor.principal)
      // Switching a rule off never depends on the services its actions call.
      if (next.enabled || (patch.actions !== undefined && patch.enabled !== false)) this.assertActionServices(next.actions)
      if (next.enabled || ((patch.actions !== undefined || patch.trigger !== undefined) && patch.enabled !== false)) {
        this.assertApps(next, editor)
      }
      rules.put(id, next)
      const revisions = tx.table('revisions')
      const previousKey = JSON.stringify([id, latest.revision])
      if (revisions.get(previousKey) === undefined) revisions.put(previousKey, { rule: latest, savedBy: latest.authorizer })
      revisions.put(JSON.stringify([id, next.revision]), { rule: next, savedBy: editor.principal })
    })
    if ((current.trigger.kind === 'schedule') !== (next.trigger.kind === 'schedule')) this.publishDraft(editor, current, true)
    this.publishDraft(editor, next, false)
    if (patch.enabled === true) this.clearExternalFires(id)
    this.syncWatches()
    return next
  }

  /** @inheritDoc */
  async remove(id: AutomationId, editor: AutomationEditor, expectedRevision?: number): Promise<void> {
    this.assertOpen()
    const current = this.stored(id)
    this.assertEditor(editor, current.authorizer, current.scopePage)
    const revision = expectedRevision ?? current.revision
    await this.ruleDomain.transaction((tx) => {
      const rules = tx.table('rules')
      this.editableAt(rules.get(id), id, editor, revision)
      rules.delete(id)
      const revisions = tx.table('revisions')
      for (const [key, snapshot] of revisions.entries()) if (snapshot.rule.id === id) revisions.delete(key)
    })
    this.publishDraft(editor, current, true)
    this.syncWatches()
  }

  private assertMayGrantFull(scopePage: string, actions: readonly AutomationAction[], editor: AutomationEditor): void {
    if (actions.some(action => action.kind === 'ask-resident' && action.permission === 'full')
      && !this.options.space.mayGrantFullAccess(scopePage, editor.principal)) {
      throw new AutomationForbidden(editor.principal, automationMessage('permission.fullNotAllowed'))
    }
  }

  /** Recheck, inside a transaction, that the rule still exists at `revision` and `editor` may change it. */
  private editableAt(latest: AutomationRule | undefined, id: AutomationId, editor: AutomationEditor, revision: number): AutomationRule {
    if (latest === undefined) throw new AutomationNotFound(id)
    this.assertEditor(editor, latest.authorizer, latest.scopePage)
    if (latest.revision !== revision) throw new AutomationRevisionConflict()
    if (editor.byAgent === true && latest.enabled) throw new AutomationForbidden(editor.principal, automationMessage('tool.pause'))
    return latest
  }

  /** @inheritDoc */
  revisions(id: AutomationId): readonly { rule: AutomationRule; savedBy: string }[] {
    const rule = this.ruleDomain.table('rules').get(id)
    if (rule === undefined) return []
    const history = [...this.ruleDomain.table('revisions').entries()].map(([, entry]) => entry)
      .filter(entry => entry.rule.id === id).sort((left, right) => right.rule.revision - left.rule.revision)
    return history.length > 0 ? history : [{ rule, savedBy: rule.authorizer }]
  }

  /** @inheritDoc */
  get(id: AutomationId): AutomationRuleView | undefined {
    if (isLegacyId(id)) return this.legacyViews().find(view => view.id === id)
    const rule = this.ruleDomain.table('rules').get(id)
    return rule === undefined ? undefined : this.view(rule)
  }

  private view(rule: AutomationRule): AutomationRuleView {
    const unavailable = this.unavailable(rule) ?? (!rule.enabled ? rule.disabledReason : undefined)
    const spaceId = this.options.space.record(rule.scopePage)?.spaceId
    return {
      ...rule, origin: { kind: 'native', ...rule.origin },
      ...(spaceId === undefined || spaceId === rule.scopePage ? {} : { spaceId }),
      ...(unavailable === undefined ? {} : { unavailable }),
      ...this.agentFacts(rule),
    }
  }

  /** What holds the rule's agent step for the person, and how much of today's run limit its agent has used. */
  private agentFacts(rule: AutomationRule): Pick<AutomationRuleView, 'holds' | 'today'> {
    const step = rule.actions.find(action => action.kind === 'ask-resident')
    if (step?.kind !== 'ask-resident') return {}
    const holds = step.permission === 'ask' ? 'rule' : undefined
    const today = this.options.duties.automationUseToday?.(step.resident)
    return { ...(holds === undefined ? {} : { holds }), ...(today === undefined ? {} : { today }) }
  }

  /**
   * Follow agent turns from now on.
   * @param agentLog - reads what a work Session says about delivered requests.
   * @returns a disposer that stops following.
   */
  attachAgentLog(agentLog: NonNullable<AutomationsEngineOptions['agentLog']>): () => void {
    this.attachedAgentLog = agentLog
    return () => { this.attachedAgentLog = undefined }
  }

  private get agentLog(): AutomationsEngineOptions['agentLog'] {
    return this.attachedAgentLog ?? this.options.agentLog
  }

  /**
   * A Session changed; judge the runs whose agent works in it.
   * @param sessionId - the Session.
   */
  observe(sessionId: string): void {
    if (this.agentLog === undefined || this.isClosed()) return
    this.track(this.followRuns(run => run.receipts.some(receipt => receipt.sessionId === sessionId)))
  }

  /**
   * A delivered request reached a Session. A step held for quiet hours learns its Session only now.
   * @param sessionId - the Session.
   * @param trigger - the trigger event id of the request.
   */
  delivered(sessionId: string, trigger: string): void {
    if (this.agentLog === undefined || this.isClosed()) return
    for (const [, run] of this.runDomain.table('runs').entries()) {
      const held = run.receipts.find(receipt => heldByDuty(receipt) && `${run.ruleId}:${run.eventId}:${String(receipt.index)}` === trigger)
      if (held !== undefined) this.track(this.adopt(run.id, held.index, sessionId))
    }
  }

  private async adopt(id: AutomationRunId, index: number, sessionId: string): Promise<void> {
    const found = this.runDomain.table('runs').get(id)
    const rule = found === undefined ? undefined : this.ruleDomain.table('rules').get(found.ruleId)
    if (rule === undefined) return
    await this.enqueue(rule.scopePage, async () => {
      const run = this.runDomain.table('runs').get(id)
      if (run === undefined || !unfinished(run)) return
      const receipts = run.receipts.map((receipt): ActionReceipt => receipt.index === index && heldByDuty(receipt)
        ? { index, kind: receipt.kind, status: 'delivered', sessionId }
        : receipt)
      await this.saveRun({ ...run, receipts })
    })
    await this.options.ownSession?.(sessionId, {
      ruleId: rule.id, spaceId: this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage,
      member: rule.authorizer, title: rule.name,
    })
  }

  private async followRuns(of: (run: AutomationRun) => boolean = () => true): Promise<void> {
    if (this.agentLog === undefined) return
    const ids = [...this.runDomain.table('runs').entries()].map(([, run]) => run)
      .filter(run => unfinished(run) && run.receipts.some(receipt => withAgent(receipt) || heldByDuty(receipt)) && of(run))
      .map(run => run.id)
    for (const id of ids) await this.follow(id)
  }

  /** Judge the agent steps of one run and store what changed. */
  private async follow(id: AutomationRunId): Promise<void> {
    const found = this.runDomain.table('runs').get(id)
    if (found === undefined) return
    const scope = this.ruleDomain.table('rules').get(found.ruleId)?.scopePage ?? found.ruleId
    await this.enqueue(scope, async () => {
      const run = this.runDomain.table('runs').get(id)
      // A run that still dispatches or waits for a free agent stores its own result.
      if (run === undefined || !unfinished(run) || this.dispatching.has(id) || run.receipts.some(waitsForAgent)) return
      const lapsed = this.now() - run.startedAt > DUTY_HOLD_MS
      const receipts = run.receipts.map((receipt): ActionReceipt => {
        if (withAgent(receipt)) return this.judged(run, receipt)
        return lapsed && heldByDuty(receipt) ? { ...receipt, status: 'failed', detail: 'not-started' } : receipt
      })
      if (receipts.every((receipt, at) => receipt === run.receipts[at])) return
      const outcome = this.outcomeFor(receipts)
      const open = outcome === 'running' || outcome === 'pending-approval'
      await this.saveRun({ ...run, receipts, outcome, ...(open ? {} : { finishedAt: this.now() }) })
    })
  }

  /** The receipt as the agent's Session shows it now; the same object when nothing changed. */
  private judged(run: AutomationRun, receipt: ActionReceipt): ActionReceipt {
    const sessionId = receipt.sessionId ?? ''
    const rule = this.ruleDomain.table('rules').get(run.ruleId)
    const action = rule?.actions[receipt.index]
    const item = receipt.inboxItem === undefined
      ? undefined
      : this.options.inbox.get(receipt.inboxItem as Parameters<HumanInboxService['get']>[0])
    const open = rule === undefined ? undefined : this.options.inbox
      .list(rule.authorizer, undefined, { limit: 100, states: ['open'] }).items
      .find(entry => entry.toolCall?.sessionId === sessionId && entry.createdAt >= run.startedAt
        && (entry.kind === 'approval' || entry.kind === 'question' || entry.kind === 'draft'))
    const verdict = judgeAgentWork({
      log: this.agentLog?.(sessionId),
      trigger: `${run.ruleId}:${run.eventId}:${String(receipt.index)}`,
      openRequest: open?.id,
      held: item === undefined || item.state === 'open'
        ? undefined
        : { id: item.id, state: item.state, decidedAt: item.decision?.at },
      now: this.now(),
      startedAt: run.startedAt,
      graceMs: 2 * this.options.scheduleTickSeconds * SECOND_MS,
      resultMissing: () => {
        if (rule === undefined || action?.kind !== 'ask-resident' || action.page === undefined || action.page === '') return false
        return this.options.space.pageChanged?.(rule.scopePage, action.page, run.startedAt, action.resident) === false
      },
    })
    const base = { ...receipt, inboxItem: undefined, detail: undefined }
    const next: ActionReceipt = verdict.state === 'working' ? { ...base, status: 'delivered', inboxItem: item?.id }
      : verdict.state === 'waiting' ? { ...base, status: 'pending-approval', inboxItem: verdict.inboxItem }
        : verdict.state === 'done' ? { ...base, status: 'done', detail: verdict.detail }
          : { ...base, status: 'failed', detail: verdict.detail }
    return next.status === receipt.status && next.inboxItem === receipt.inboxItem ? receipt : stripped(next)
  }

  /** A run waits while a step waits for the person, and runs until its agent steps are judged. */
  private outcomeFor(receipts: readonly ActionReceipt[]): RunOutcome {
    if (this.agentLog !== undefined && receipts.some(receipt => withAgent(receipt) || heldByDuty(receipt))) {
      return receipts.some(receipt => receipt.status === 'pending-approval') ? 'pending-approval' : 'running'
    }
    return outcomeOf(receipts)
  }

  /** @inheritDoc */
  list(scopePage?: string, filter?: RuleListFilter): readonly AutomationRuleView[] {
    const native = [...this.ruleDomain.table('rules').entries()].map(([, rule]) => rule).sort(byCreation)
      .map((rule): AutomationRuleView => this.view(rule))
    return [...native, ...this.legacyViews()].filter(
      rule => (scopePage === undefined
        || rule.scopePage === scopePage
        || this.options.space.record(rule.scopePage)?.spaceId === scopePage)
        && (filter === undefined || ofWindow(rule, filter)),
    )
  }

  /** @inheritDoc */
  attachRecords(source: RecordSource): () => void {
    this.sources.add(source)
    return () => { this.sources.delete(source) }
  }

  /** @inheritDoc */
  async webhookSecret(space: string, editor: AutomationEditor, renew = false): Promise<string | undefined> {
    this.assertOpen()
    if (this.options.secrets === undefined) throw new AutomationInvalid('webhook secrets are not available')
    return await this.options.secrets.prepare(space, editor.principal, renew)
  }

  /**
   * Validate a candidate rule, optionally test it against an event, and preview each action's outcome without saving or running it.
   * Rejects when the engine is closed, the rule body is invalid, or the editor lacks permission for the authorizer and scope.
   * @param input - candidate rule to validate and preview.
   * @param editor - actor requesting the preview.
   * @param event - optional event to test trigger and condition matching against.
   * @returns match results (when `event` is given) and the simulated outcome of each action.
   */
  dryRun(input: NewAutomationRule, editor: AutomationEditor, event?: AutomationEvent): Promise<AutomationDryRun> {
    return Promise.resolve().then(() => this.describeDryRun(input, editor, event))
  }

  private describeDryRun(input: NewAutomationRule, editor: AutomationEditor, event?: AutomationEvent): AutomationDryRun {
    const body = this.validateNewRule(input, editor)
    const rule = { scopePage: input.scopePage, authorizer: input.authorizer, ...body }
    const actor = this.actorOf(rule)
    let tested: { matched: boolean; conditionsPassed: boolean } | undefined
    if (event !== undefined) {
      const matched = triggerMatches(rule.trigger, event, 'dry-run') && this.inScope(rule, event)
      const record = event.pageId === undefined ? undefined : this.options.space.record(event.pageId)
      tested = { matched, conditionsPassed: matched && evaluateCondition(rule.conditions, { record, event, now: this.now() }) }
    }
    const actions = rule.actions.map((action, index): ActionDryRun => {
      const base = { index, kind: action.kind, description: describeAction(action) }
      if (!isExternal(action)) return { ...base, outcome: 'run' }
      const failure = this.unavailableService(action.kind)
      if (failure !== undefined) return { ...base, outcome: 'deny', detail: failure.message }
      if (action.kind !== 'app-call') return { ...base, outcome: 'approval' }
      if (this.apps === undefined) return { ...base, outcome: 'deny', detail: new AutomationServiceUnavailable('app-call', 'integrations').message }
      if (appConnection(this.apps, actor, action.connection) === undefined) {
        return { ...base, outcome: 'deny', detail: 'the authorizer may not use the connection' }
      }
      try {
        const prepared = this.apps.prepare(appRequest(actor, event === undefined ? action : renderAppCall(action, event.data)))
        const outcome = prepared.rule === 'block' ? 'deny' : prepared.rule === 'allow' ? 'run' : 'approval'
        return { ...base, outcome, preview: prepared.preview, ...(outcome === 'deny' ? { detail: 'the connection blocks this operation' } : {}) }
      } catch (error: unknown) {
        return { ...base, outcome: 'deny', detail: describe(error) }
      }
    })
    return { ...tested, actions }
  }

  /** @inheritDoc */
  async ingest(
    event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean,
  ): Promise<readonly AutomationRun[]> {
    return this.receive(event, only, authorize)
  }

  /**
   * Admit group drafts only through the human-message listener, with membership kept outside the agent payload.
   * @param posted - the committed message and group members when posted.
   * @returns runs visible to the authorizing members.
   */
  ingestGroupMessage(posted: GroupMessagePosted): Promise<readonly AutomationRun[]> {
    return this.receive(fromGroupMessage(posted), undefined, undefined, posted.memberIds)
  }

  private async receive(
    event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean, members?: readonly string[],
  ): Promise<readonly AutomationRun[]> {
    this.assertOpen()
    const parsed = eventSchema.safeParse(event)
    if (!parsed.success) throw new AutomationInvalid(`event: ${parsed.error.issues.map(issue => issue.message).join('; ')}`)
    const work = this.finishIngest(parsed.data, only, (id) => {
      if (authorize?.(id) === false) return false
      const rule = this.ruleDomain.table('rules').get(id)
      if (rule === undefined || (members !== undefined && !members.includes(rule.authorizer))) return false
      if (rule.trigger.kind !== 'chat.message' || rule.trigger.channel?.startsWith(REPLY_DRAFT_CHANNEL) !== true) return true
      const step = rule.actions[0]
      return step?.kind === 'ask-resident' && members?.includes(step.resident) === true
    })
    this.inflight.add(work)
    try {
      return await work
    } finally {
      this.inflight.delete(work)
    }
  }

  private async finishIngest(
    event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean,
  ): Promise<readonly AutomationRun[]> {
    const candidates = [...this.ruleDomain.table('rules').entries()].map(([, rule]) => rule)
      .filter(rule => (only === undefined || only.includes(rule.id)) && rule.enabled && rule.trigger.kind === event.kind
        && triggerMatches(rule.trigger, event, rule.id) && this.inScope(rule, event))
      .sort(byCreation)
    const runs = await Promise.allSettled(candidates.map(rule => this.admit(rule, event, authorize)))
    return runs.flatMap((result) => {
      if (result.status === 'rejected') throw result.reason
      return result.value === undefined ? [] : [result.value]
    })
  }

  /**
   * Apply the rule's overlap policy, then run it in its queue. Runs of one scope start in arrival order, except
   * under `allow`, which gives each run its own queue.
   */
  private async admit(
    rule: AutomationRule, event: AutomationEvent, authorize?: (ruleId: AutomationId) => boolean, manualBy?: PrincipalId,
  ): Promise<AutomationRun | undefined> {
    // A timed rule that names no policy drops a due time that arrives while the last run still works; nothing piles up.
    const policy = rule.overlap ?? (rule.trigger.kind === 'schedule' ? 'skip' : 'queue')
    const peers = this.active.get(rule.id) ?? new Set<ActiveRun>()
    const waiting = this.openApprovalRuns(rule.id).length > 0
    const busy = peers.size > 0 || waiting
      || (policy === 'skip' && (this.unjudgedRuns(rule.id) || this.agentStillWorks(rule.id)))
    // A scheduled run does not pile a second request on one that already waits for the person.
    const held = rule.trigger.kind === 'schedule' && waiting && policy !== 'cancel' && manualBy === undefined
    const handle: ActiveRun = { cancelled: false }
    if (policy === 'cancel') for (const peer of peers) peer.cancelled = true
    // A skipped run touches no Space data, so it is recorded at once instead of waiting behind the active run.
    if (held || (policy === 'skip' && busy)) {
      if (authorize?.(rule.id) === false) return undefined
      return await this.recordOverlap(
        rule, event, 'skipped', waiting ? 'waiting-for-you' : 'overlap policy skip: an earlier run is still active', manualBy,
      )
    }
    peers.add(handle)
    this.active.set(rule.id, peers)
    const leave = () => {
      peers.delete(handle)
      if (peers.size === 0 && this.active.get(rule.id) === peers) this.active.delete(rule.id)
    }
    const key = policy === 'allow' ? `${rule.scopePage}\0${event.id}\0${rule.id}` : rule.scopePage
    let run: AutomationRun | undefined
    try {
      run = await this.enqueue(key, async () => {
        if (authorize?.(rule.id) === false) return undefined
        if (policy === 'cancel') await this.cancelOpenApprovals(rule)
        return await this.runRule(rule.id, event, handle, manualBy)
      })
    } catch (error) {
      leave()
      throw error
    }
    // The queue goes on with other rules while this run waits for its agent.
    if (run?.receipts.some(waitsForAgent) === true) this.track(this.handOverWhenFree(run, event, handle).finally(leave))
    else leave()
    return run
  }

  private unjudgedRuns(ruleId: AutomationId): boolean {
    return this.agentLog !== undefined && [...this.runDomain.table('runs').entries()]
      .some(([, run]) => run.ruleId === ruleId && run.outcome === 'running' && run.receipts.some(withAgent))
  }

  /** Whether the agent that the rule's newest run handed work to is still at it. */
  private agentStillWorks(ruleId: AutomationId): boolean {
    const working = this.options.sessionWorking
    if (working === undefined) return false
    let newest: AutomationRun | undefined
    for (const [, run] of this.runDomain.table('runs').entries()) {
      if (run.ruleId !== ruleId || !run.receipts.some(receipt => receipt.sessionId !== undefined)) continue
      if (newest === undefined || run.startedAt > newest.startedAt) newest = run
    }
    return newest?.receipts.some(receipt => receipt.sessionId !== undefined && working(receipt.sessionId)) === true
  }

  /** Offer each request a busy agent did not take again, until it takes it or the wait ends, and store the outcome. */
  private async handOverWhenFree(run: AutomationRun, event: AutomationEvent, handle: ActiveRun): Promise<void> {
    const until = run.startedAt + this.options.agentWaitMinutes * MINUTE_MS
    const receipts = [...run.receipts]
    const manual = run.manualBy !== undefined
    let ended: string | undefined
    for (const [position, waiting] of receipts.entries()) {
      let receipt = waiting
      while (waitsForAgent(receipt)) {
        await this.sleep(this.options.agentRetrySeconds * SECOND_MS)
        // The restart that follows closes this run like every other one it interrupted.
        if (this.isClosed()) return
        const rule = this.ruleDomain.table('rules').get(run.ruleId)
        const action = rule?.actions[waiting.index]
        if (handle.cancelled) {
          ended = 'cancelled by a newer run (overlap policy)'
          receipt = { index: waiting.index, kind: waiting.kind, status: 'skipped', detail: ended }
        } else if (rule === undefined || rule.revision !== run.ruleRevision || (!manual && !rule.enabled) || action?.kind !== 'ask-resident') {
          ended = 'the rule changed while the agent was busy'
          receipt = { index: waiting.index, kind: waiting.kind, status: 'skipped', detail: ended }
        } else {
          receipt = await this.dispatch(rule, event, action, waiting.index, run.id, noApproval, manual)
          if (waitsForAgent(receipt) && this.now() >= until) receipt = { ...receipt, status: 'dropped', detail: 'concurrency-limit' }
        }
      }
      receipts[position] = receipt
    }
    if (this.isClosed()) return
    const pending = receipts.some(receipt => receipt.status === 'pending-approval')
    await this.saveRun({
      ...run, receipts, outcome: ended === undefined ? this.outcomeFor(receipts) : 'cancelled',
      ...(pending || (ended === undefined && this.outcomeFor(receipts) === 'running') ? {} : { finishedAt: this.now() }),
      ...(ended === undefined ? {} : { reason: ended }),
    })
    this.track(this.follow(run.id))
    // Decisions made while the run waited were left for this moment.
    for (const [itemId, row] of [...this.runDomain.table('pending_external').entries()]) {
      if (row.runId === run.id) this.track(this.reconcileApproval(itemId))
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        this.sleepers.delete(wake)
        this.options.clock.clearTimeout(timer)
        resolve()
      }
      const timer = this.options.clock.setTimeout(wake, ms)
      this.sleepers.add(wake)
    })
  }

  private openApprovalRuns(ruleId: AutomationId): AutomationRun[] {
    return [...this.runDomain.table('runs').entries()].map(([, run]) => run)
      .filter(run => run.ruleId === ruleId && run.outcome === 'pending-approval')
  }

  private async recordOverlap(
    rule: AutomationRule, event: AutomationEvent, outcome: 'skipped' | 'cancelled', reason: string, manualBy?: PrincipalId,
  ): Promise<AutomationRun | undefined> {
    const id = AutomationRunId(`${rule.id}:${event.id}`)
    if (this.runDomain.table('runs').get(id) !== undefined) return undefined
    const at = this.now()
    const run: AutomationRun = {
      id, ruleId: rule.id, ruleRevision: rule.revision, eventId: event.id, eventKind: event.kind, startedAt: at, finishedAt: at,
      outcome, reason, receipts: [], ...(event.pageId === undefined ? {} : { pageId: event.pageId }),
      ...(manualBy === undefined ? {} : { manualBy }),
    }
    await this.saveRun(run)
    return run
  }

  /** End the rule's runs that wait for approval: their requests are withdrawn and their receipts say why. */
  private async cancelOpenApprovals(rule: AutomationRule): Promise<void> {
    for (const run of this.openApprovalRuns(rule.id)) {
      const itemIds = [...this.runDomain.table('pending_external').entries()].filter(([, row]) => row.runId === run.id).map(([itemId]) => itemId)
      const receipts = run.receipts.map((receipt): ActionReceipt => receipt.status === 'pending-approval'
        ? { index: receipt.index, kind: receipt.kind, status: 'skipped', detail: 'cancelled by a newer run (overlap policy)' }
        : receipt)
      await this.saveRun({
        ...run, receipts, outcome: 'cancelled', finishedAt: this.now(), reason: 'cancelled by a newer run (overlap policy)',
      }, itemIds)
      try {
        await this.options.inbox.expireRetiredRequests(`${run.eventKind}:${run.eventId}@${rule.id}`, 'cancelled by a newer run')
      } catch (error) {
        this.options.report(error)
      }
    }
  }

  /** @inheritDoc */
  previewRunNow(id: AutomationId): RunNowPreview {
    const rule = this.stored(id)
    const digest = externalDigest(rule.actions)
    return {
      revision: rule.revision,
      wouldRun: rule.actions.map(action => action.kind),
      needsApproval: digest !== undefined && rule.externalApproval?.digest !== digest,
      disabled: !rule.enabled,
    }
  }

  /** @inheritDoc */
  async runNow(id: AutomationId, editor: AutomationEditor, confirmedRevision: number, pageId?: string): Promise<AutomationRun> {
    this.assertOpen()
    const rule = this.stored(id)
    this.assertEditor(editor, rule.authorizer, rule.scopePage)
    if (rule.revision !== confirmedRevision) throw new AutomationRevisionConflict()
    if (rule.trigger.kind === 'chat.message' && rule.trigger.channel?.startsWith(REPLY_DRAFT_CHANNEL) === true) {
      throw new AutomationInvalid(automationMessage('reply.manual'))
    }
    if (editor.byAgent === true) {
      if (!rule.enabled) throw new AutomationForbidden(editor.principal, automationMessage('tool.runDisabled'))
      if (rule.actions.some(isExternal)) throw new AutomationForbidden(editor.principal, automationMessage('tool.runOutside'))
      this.assertApps(rule, editor)
    }
    const event: AutomationEvent = {
      id: `manual:${this.mint()}`, kind: rule.trigger.kind, actor: editor.principal, at: this.now(), trust: 'internal',
      data: { manual: true }, ...(pageId === undefined ? {} : { pageId }),
      ...(pageId === undefined && rule.trigger.kind === 'schedule' ? { scopePage: rule.scopePage } : {}),
    }
    const work = this.admit(rule, event, undefined, editor.principal)
    this.inflight.add(work)
    try {
      const run = await work
      if (run === undefined) throw new AutomationInvalid('the run was not started: the record or its access changed')
      return run
    } finally {
      this.inflight.delete(work)
    }
  }

  /** @inheritDoc */
  creatingRun(pageId: string): AutomationCreatingRun | undefined {
    const created = [...this.runDomain.table('runs').entries()].map(([, run]) => run)
      .filter(run => run.receipts.some(receipt => receipt.kind === 'create-record' && receipt.status === 'done'
        && (receipt.createdPageId ?? receipt.detail) === pageId))
      .sort((a, b) => b.startedAt - a.startedAt)[0]
    return created === undefined ? undefined : { ruleId: created.ruleId, runId: created.id, at: created.startedAt }
  }

  /** @inheritDoc */
  test(id: AutomationId, event: AutomationEvent): AutomationTestResult {
    const view = this.get(id)
    if (view === undefined) throw new AutomationNotFound(id)
    const matched = triggerMatches(view.trigger, event, view.id) && this.inScope(view, event)
    const record = event.pageId === undefined ? undefined : this.options.space.record(event.pageId)
    const conditionsPassed = matched && evaluateCondition(view.conditions, { record, event, now: this.now() })
    const digest = externalDigest(view.actions)
    return {
      matched,
      conditionsPassed,
      wouldRun: conditionsPassed ? view.actions.map(action => action.kind) : [],
      needsApproval: conditionsPassed && digest !== undefined && view.externalApproval?.digest !== digest,
    }
  }

  /** @inheritDoc */
  runs(query: RunQuery = {}): readonly AutomationRun[] {
    const at = query.cursor === undefined ? -1 : query.cursor.indexOf(':')
    const after = at < 0 ? undefined : { startedAt: Number(query.cursor?.slice(0, at)), id: query.cursor?.slice(at + 1) ?? '' }
    if (query.cursor !== undefined && (after === undefined || !Number.isFinite(after.startedAt))) {
      throw new AutomationInvalid('the run cursor is not one that this service issued')
    }
    return [...this.runDomain.table('runs').entries()].map(([, run]) => run)
      .filter(run => (query.ruleId === undefined || run.ruleId === query.ruleId)
        && (query.since === undefined || run.startedAt >= query.since)
        && (query.until === undefined || run.startedAt < query.until)
        && (query.status === undefined || run.outcome === query.status)
        && (after === undefined || newestFirst(after, run) < 0))
      .sort(newestFirst)
      .slice(0, query.limit ?? DEFAULT_RUN_LIMIT)
  }

  /** @inheritDoc */
  stats(id: AutomationId): AutomationRuleStats {
    const today = localDayOf(this.now())
    const row = this.runDomain.table('rule_stats').get(id) ?? this.statsFromRuns(id, today)
    const days = Object.fromEntries(Object.entries(row.days).filter(([day]) => Number(day) > today - STATS_DAYS))
    const runs30d = Object.values(days).reduce((sum, count) => sum + count, 0)
    return {
      runRevision: row.runRevision ?? 0,
      runs30d,
      ...(Object.keys(days).length === 0 ? {} : { days }),
      ...(row.lastRun === undefined ? {} : { lastRun: row.lastRun }),
    }
  }

  /** Counters of a rule that has none stored yet, such as one that ran before they existed. */
  private statsFromRuns(id: AutomationId, today: number): RuleStatsRow {
    let row: RuleStatsRow = { days: {} }
    for (const [, run] of this.runDomain.table('runs').entries()) if (run.ruleId === id) row = countRun(row, run, true, today)
    return row
  }

  /** @inheritDoc */
  registerExecutor(kind: (typeof EXTERNAL_ACTION_KINDS)[number], executor: ExternalExecutor): () => void {
    if (this.executors.has(kind)) throw new AutomationInvalid(`an executor for '${kind}' is already registered`)
    this.executors.set(kind, executor)
    return () => {
      if (this.executors.get(kind) === executor) this.executors.delete(kind)
    }
  }

  private unavailableService(kind: ExternalAction['kind']): AutomationServiceUnavailable | undefined {
    const service = this.executors.get(kind)?.missingService?.()
    return service === undefined ? undefined : new AutomationServiceUnavailable(kind, service)
  }

  private assertActionServices(actions: readonly AutomationAction[]): void {
    for (const action of actions) {
      if (!isExternal(action)) continue
      const failure = this.unavailableService(action.kind)
      if (failure !== undefined) throw failure
    }
  }

  /**
   * Subscribe to committed Session tool changes that have no workspace action or run.
   * @param listener - receives only the affected Space, rule and list metadata.
   * @returns a disposer.
   */
  onDraftChange(listener: (change: DraftChange) => void): () => void {
    this.draftListeners.add(listener)
    return () => { this.draftListeners.delete(listener) }
  }

  private publishDraft(editor: AutomationEditor, rule: AutomationRule, removed: boolean): void {
    if (editor.byAgent !== true || editor.sessionId === undefined || editor.spaceId === undefined) return
    const change = {
      spaceId: editor.spaceId, id: rule.id, revision: rule.revision, schedule: rule.trigger.kind === 'schedule', removed,
    }
    for (const listener of this.draftListeners) {
      try {
        listener(change)
      } catch (error) {
        this.options.report(error)
      }
    }
  }

  /** @inheritDoc */
  onRun(listener: AutomationRunListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Stop timers, abort external calls, and wait for work in progress. The caller closes the domains afterwards. */
  async close(): Promise<void> {
    this.releaseWatches()
    this.closed = true
    this.draftListeners.clear()
    if (this.timer !== undefined) this.options.clock.clearInterval(this.timer)
    this.timer = undefined
    this.unsubscribeInbox?.()
    this.unsubscribeInbox = undefined
    this.unregisterRouter?.()
    this.unregisterRouter = undefined
    this.unregisterOwner?.()
    this.unregisterOwner = undefined
    /* jscpd:ignore-start -- own typed closed error; sharing needs a new package dependency. */
    for (const controller of this.controllers) controller.abort()
    for (const wake of this.sleepers) wake()
    await Promise.allSettled([...this.inflight])
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private assertOpen(): void {
    if (this.isClosed()) throw new AutomationClosed()
  }
  /* jscpd:ignore-end */

  /** Whether {@link AutomationsEngine.close} has started. Re-read after every await. */
  private isClosed(): boolean {
    return this.closed
  }

  private mint(): string {
    const raw = this.options.ids()
    if (raw.trim().length === 0) throw new AutomationInvalid('the id source returned blank text')
    return raw
  }

  private stored(id: AutomationId): AutomationRule {
    const rule = isLegacyId(id) ? undefined : this.ruleDomain.table('rules').get(id)
    if (rule === undefined) throw new AutomationNotFound(id)
    return rule
  }

  private pageInSpace(pageId: string, spaceId: string): boolean {
    const record = this.options.space.record(pageId)
    if (record === undefined) return false
    return record.spaceId === spaceId || pageId === spaceId
  }

  private assertEditor(editor: AutomationEditor, authorizer: string, scopePage: string): void {
    if (editor.principal !== authorizer) throw new AutomationForbidden(editor.principal, 'only the authorizer may change it')
    if (editor.spaceId !== undefined && !this.pageInSpace(scopePage, editor.spaceId)) {
      throw new AutomationForbidden(editor.principal, automationMessage('space.outside', { page: scopePage }))
    }
    if (!this.options.space.canAct(editor.principal, scopePage, 'write')) {
      throw new AutomationForbidden(editor.principal, `no write access to page '${scopePage}'`)
    }
  }

  private legacyViews(): AutomationRuleView[] {
    return this.options.space.legacyTriggers().map(adaptLegacyTrigger)
  }

  private inScope(rule: { readonly scopePage: string }, event: Pick<AutomationEvent, 'pageId' | 'scopePage'> & { readonly kind?: string }): boolean {
    if (event.pageId === undefined) {
      if (event.scopePage === undefined || event.scopePage === rule.scopePage) return true
      // Deliveries from outside name the Space they belong to and reach the rules of its pages.
      if (event.kind !== 'webhook' && event.kind !== 'integration' && event.kind !== 'chat.message') return false
      return this.options.space.record(rule.scopePage)?.spaceId === event.scopePage
    }
    const seen = new Set<string>()
    let cursor: string | null = event.pageId
    for (let depth = 0; cursor !== null && depth <= this.options.maxScopeDepth && !seen.has(cursor); depth += 1) {
      if (cursor === rule.scopePage) return true
      seen.add(cursor)
      const snap = this.options.space.record(cursor)
      if (snap?.spaceId === rule.scopePage) return true
      cursor = snap?.parentId ?? null
    }
    return false
  }

  private track<T>(work: Promise<T>): void {
    const guarded = work.catch((error: unknown) => { this.options.report(error) })
    this.inflight.add(guarded)
    void guarded.finally(() => { this.inflight.delete(guarded) })
  }

  private enqueue<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const result = previous.then(work)
    const tail = result.then(() => undefined, () => undefined)
    this.queues.set(key, tail)
    void tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key) })
    return result
  }

  private async saveRun(run: AutomationRun, settled: readonly string[] = []): Promise<void> {
    const today = localDayOf(this.now())
    await this.runDomain.transaction((tx) => {
      const stored = tx.table('rule_stats').get(run.ruleId)
      const isNew = tx.table('runs').get(run.id) === undefined
      tx.table('rule_stats').put(run.ruleId, {
        ...countRun(stored ?? this.statsFromRuns(run.ruleId, today), run, isNew, today),
        runRevision: (stored?.runRevision ?? 0) + 1,
      })
      tx.table('runs').put(run.id, run)
      for (const itemId of settled) tx.table('pending_external').delete(itemId)
      const rows = [...tx.table('runs').entries()].map(([, row]) => row)
      const removable = rows
        .filter(row => row.outcome !== 'running' && !row.receipts.some(receipt => receipt.status === 'pending-approval'))
        .sort((a, b) => a.startedAt - b.startedAt)
      const overflow = Math.max(0, rows.length - this.options.maxRunsRetained)
      for (const old of removable.slice(0, overflow)) tx.table('runs').delete(old.id)
    })
    const change: AutomationRunChange = { runId: run.id, ruleId: run.ruleId }
    for (const listener of this.listeners) {
      try {
        listener(change)
      } catch (error) {
        this.options.report(error)
      }
    }
    await this.alertFailure(run)
  }

  /**
   * Tell the rule's authorizer about a run with a failed action unless `rule.notify === false`. Failures share an alert
   * only while it is open and they have the same rule revision, start window and cause. A failure after the member
   * resolved that alert posts the next generation. The alert carries the rule name as its title and the first run's
   * recorded diagnostics as its body; the run history keeps every later run. A refused alert is reported and leaves
   * the stored run unchanged.
   */
  private async alertFailure(run: AutomationRun): Promise<void> {
    const failed = run.receipts.filter(receipt => receipt.status === 'failed' || receipt.status === 'dropped')
    if (run.outcome === 'running' || (run.outcome !== 'failed' && failed.length === 0)) return
    const rule = this.ruleDomain.table('rules').get(run.ruleId)
    if (rule === undefined || rule.notify === false) return
    const detail = [run.reason, ...failed.map(receipt => receipt.detail === undefined
      ? receipt.kind
      : `${receipt.kind}: ${AGENT_FAILURES[receipt.detail] ?? receipt.detail}`)]
      .filter(line => line !== undefined).join('\n')
    const window = Math.floor(run.startedAt / (this.options.failureAlertWindowMinutes * MINUTE_MS))
    const incident = `${rule.id}:${String(run.ruleRevision)}:${String(window)}:${alertCause(detail)}`
    try {
      for (let generation = 0; ; generation += 1) {
        const { item, created } = await this.options.inbox.postSystemAlert({
          source: 'automations', incidentId: `${incident}:${String(generation)}`, to: [rule.authorizer],
          title: rule.name.slice(0, 200), body: detail, basis: { trigger: run.eventKind },
        })
        if (created || item.state === 'open') return
      }
    } catch (error) {
      this.options.report(error)
    }
  }

  private cascadePage(pageId: string): string {
    const parent = this.pageRoot.get(pageId)
    return parent === undefined ? pageId : this.cascadePage(parent)
  }

  private clearExternalFires(ruleId: AutomationId): void {
    const suffix = `\0${ruleId}`
    for (const key of this.outsideFires.keys()) {
      if (key === ruleId || key.endsWith(suffix)) this.outsideFires.delete(key)
    }
  }

  private externalLoopGuarded(rule: AutomationRule, event: AutomationEvent): string | undefined {
    if (!isOutsideTriggerEvent(event)) return undefined
    const limit = this.options.maxExternalFiresInWindow ?? DEFAULT_MAX_EXTERNAL_FIRES
    const cutoff = this.now() - this.options.loopWindowSeconds * SECOND_MS
    const keys = [
      String(rule.id),
      ...(event.kind === 'integration' && typeof event.data.connection === 'string' && event.data.connection !== ''
        ? [`conn:${event.data.connection}\0${rule.id}`]
        : []),
    ]
    const windows = keys.map(key => [key, (this.outsideFires.get(key) ?? []).filter(at => at > cutoff)] as const)
    if (windows.some(([, recent]) => recent.length >= limit)) {
      for (const [key, recent] of windows) this.outsideFires.set(key, recent)
      return automationMessage('loop.externalPaused', {
        limit: String(limit),
        seconds: String(this.options.loopWindowSeconds),
      })
    }
    const at = this.now()
    for (const [key, recent] of windows) this.outsideFires.set(key, [...recent, at])
    return undefined
  }

  private async pauseRule(ruleId: AutomationId, reason: string): Promise<void> {
    const now = this.now()
    await this.ruleDomain.transaction((tx) => {
      const rules = tx.table('rules')
      const current = rules.get(ruleId)
      if (current?.enabled !== true) return
      const next: AutomationRule = {
        ...current,
        enabled: false,
        disabledReason: reason,
        revision: current.revision + 1,
        updatedAt: now,
      }
      rules.put(ruleId, next)
      tx.table('revisions').put(JSON.stringify([ruleId, next.revision]), { rule: next, savedBy: 'system' })
    })
    this.syncWatches()
  }

  private loopGuarded(rule: AutomationRule, event: AutomationEvent): boolean {
    const subject = event.kind === 'integration' ? `${String(event.data.connection)}\0${String(event.data.subject)}` : undefined
    if (event.pageId === undefined && subject === undefined) return false
    const key = `${rule.id}\0${event.pageId === undefined ? subject ?? '' : this.cascadePage(event.pageId)}`
    const cutoff = this.now() - this.options.loopWindowSeconds * SECOND_MS
    const recent = (this.fires.get(key) ?? []).filter(at => at > cutoff)
    if (recent.length >= this.options.maxFiresPerRecordInWindow) {
      this.fires.set(key, recent)
      return true
    }
    this.fires.set(key, [...recent, this.now()])
    return false
  }

  private async runRule(
    ruleId: AutomationId, event: AutomationEvent, handle: ActiveRun, manualBy?: PrincipalId,
  ): Promise<AutomationRun | undefined> {
    const rule = this.ruleDomain.table('rules').get(ruleId)
    const manual = manualBy !== undefined
    if (manual && rule?.trigger.kind === 'chat.message' && rule.trigger.channel?.startsWith(REPLY_DRAFT_CHANNEL) === true) {
      throw new AutomationInvalid(automationMessage('reply.manual'))
    }
    if (this.isClosed() || rule === undefined || (!manual && (!rule.enabled || !triggerMatches(rule.trigger, event, rule.id)))
      || !this.inScope(rule, event)) return undefined
    const runId = AutomationRunId(`${rule.id}:${event.id}`)
    if (this.runDomain.table('runs').get(runId) !== undefined) return undefined
    const startedAt = this.now()
    const base = {
      id: runId, ruleId: rule.id, ruleRevision: rule.revision, eventId: event.id, eventKind: event.kind, startedAt,
      ...(event.pageId === undefined ? {} : { pageId: event.pageId }),
      ...(manualBy === undefined ? {} : { manualBy }),
    }
    const record = event.pageId === undefined ? undefined : this.options.space.record(event.pageId)
    let connectionDenied = false
    if (event.kind === 'integration' && rule.trigger.kind === 'integration' && !manual) {
      const connection = this.apps === undefined ? undefined : appConnection(this.apps, this.actorOf(rule), rule.trigger.connection)
      connectionDenied = connection === undefined
      // What the connected account did itself, such as the comment an earlier run wrote, starts nothing.
      const actor = event.data.actor
      if (connection !== undefined && connection.account !== '' && typeof actor === 'string'
        && actor.toLowerCase() === connection.account.toLowerCase()) return undefined
    }
    if (connectionDenied) {
      const denied: AutomationRun = {
        ...base, outcome: 'denied', reason: 'the authorizer may not use the connection', receipts: [], finishedAt: startedAt,
      }
      await this.saveRun(denied)
      return denied
    }
    if (!manual) {
      const pausedReason = this.externalLoopGuarded(rule, event)
      if (pausedReason !== undefined) {
        await this.pauseRule(rule.id, pausedReason)
        const paused: AutomationRun = {
          ...base, outcome: 'skipped', reason: `loop guard: ${pausedReason}`, receipts: [], finishedAt: startedAt,
        }
        await this.saveRun(paused)
        return paused
      }
      if (this.loopGuarded(rule, event)) {
        const skipped: AutomationRun = {
          ...base, outcome: 'skipped', reason: 'loop guard: the rule fired too often for this record', receipts: [], finishedAt: startedAt,
        }
        await this.saveRun(skipped)
        return skipped
      }
    }
    const readTarget = event.pageId ?? rule.scopePage
    if (!this.options.space.canAct(rule.authorizer, readTarget, 'read')) {
      const denied: AutomationRun = {
        ...base, outcome: 'denied', reason: 'the authorizer no longer has access', receipts: [], finishedAt: startedAt,
      }
      await this.saveRun(denied)
      return denied
    }
    if (!manual && !evaluateCondition(rule.conditions, { record, event, now: startedAt })) return undefined
    this.dispatching.add(runId)
    try {
      await this.saveRun({ ...base, outcome: 'running', receipts: [] })
    } catch (error) {
      this.dispatching.delete(runId)
      throw error
    }
    const receipts: ActionReceipt[] = []
    const pending: string[] = []
    // Stores one request with its waiting receipt before the Inbox item exists, so the authorizer is known as soon as
    // anyone can decide it, and a restart finds the run waiting on that item.
    const admit: AdmitPending = async (itemId, row, waiting) => {
      await this.runDomain.transaction((tx) => {
        tx.table('runs').put(runId, { ...base, outcome: 'running', receipts: [...receipts, waiting] })
        tx.table('pending_external').put(itemId, row)
      })
      pending.push(itemId)
    }
    let stopped = false
    let cancelled = false
    for (const [index, action] of rule.actions.entries()) {
      cancelled ||= handle.cancelled
      if (stopped || cancelled || this.isClosed()) {
        receipts.push({
          index, kind: action.kind, status: 'skipped',
          detail: this.isClosed() ? 'the service closed' : cancelled ? 'cancelled by a newer run (overlap policy)' : 'an earlier action did not complete',
        })
        continue
      }
      const began = this.now()
      const receipt = await this.dispatch(rule, event, action, index, base.id, admit, manual)
      receipts.push({ ...receipt, durationMs: Math.max(0, this.now() - began) })
      stopped = receipt.status === 'failed' || receipt.status === 'denied'
    }
    const waits = receipts.some(waitsForAgent)
    const outcome = cancelled ? 'cancelled' : waits ? 'running' : this.outcomeFor(receipts)
    const finished: AutomationRun = {
      ...base, outcome, receipts,
      ...(cancelled ? { reason: 'cancelled by a newer run (overlap policy)' } : {}),
      ...(outcome === 'running' || receipts.some(receipt => receipt.status === 'pending-approval') ? {} : { finishedAt: this.now() }),
    }
    await this.storeDispatched(finished, () => {
      this.dispatching.delete(runId)
      if (!waits && receipts.some(withAgent) && !this.isClosed()) this.track(this.follow(runId))
      for (const itemId of pending) {
        if (!this.isClosed()) this.track(this.reconcileApproval(itemId))
      }
    })
    return finished
  }

  /**
   * Store what a dispatch ended with, then continue. A write that fails is tried again until it succeeds or the
   * service closes, so a run does not stay `running` until a restart.
   */
  private async storeDispatched(run: AutomationRun, stored: () => void): Promise<void> {
    const attempt = async (): Promise<boolean> => {
      try {
        await this.saveRun(run)
      } catch (error) {
        this.options.report(error)
        return false
      }
      stored()
      return true
    }
    if (await attempt()) return
    const again = async (): Promise<void> => {
      do {
        await this.sleep(this.options.agentRetrySeconds * SECOND_MS)
      } while (!this.isClosed() && !await attempt())
    }
    this.track(again())
  }

  private async dispatch(
    rule: AutomationRule,
    event: AutomationEvent,
    action: AutomationAction,
    index: number,
    runId: AutomationRunId,
    admit: AdmitPending,
    manual: boolean,
  ): Promise<ActionReceipt> {
    const kind = action.kind
    try {
      const denial = this.dispatchDenial(rule, event.pageId, manual)
      if (denial !== undefined) return { index, kind, status: 'denied', detail: denial }
      if (isExternal(action)) return await this.dispatchExternal(rule, event, action, index, runId, admit, manual)
      const record = event.pageId === undefined ? undefined : this.options.space.record(event.pageId)
      if (action.kind === 'ask-resident') return await this.dispatchAgent(rule, event, record, action, index)
      if (action.kind === 'notify') return await this.dispatchNotify(rule, event, record, action, index)
      return await this.dispatchData(rule, event, record, action, index)
    } catch (error) {
      return { index, kind, status: 'failed', detail: describe(error) }
    }
  }

  private async dispatchData(
    rule: AutomationRule,
    event: AutomationEvent,
    record: RecordSnapshot | undefined,
    action: Extract<AutomationAction, { kind: 'set-property' | 'move' | 'create-record' | 'assign' }>,
    index: number,
  ): Promise<ActionReceipt> {
    const space = this.options.space
    const target = action.kind === 'create-record' ? (action.parentId ?? rule.scopePage) : event.pageId
    if (target === undefined) return { index, kind: action.kind, status: 'failed', detail: 'the event has no record' }
    if (!space.canAct(rule.authorizer, target, 'write')) {
      return { index, kind: action.kind, status: 'denied', detail: 'the authorizer no longer has write access' }
    }
    if (action.kind === 'create-record') {
      const spaceId = space.record(rule.scopePage)?.spaceId
      if (spaceId === undefined) return { index, kind: action.kind, status: 'failed', detail: 'the scope page no longer exists' }
      const source = event.pageId ?? target
      const root = this.cascadePage(source)
      const done = await space.execute(rule.authorizer, {
        kind: 'create-record', spaceId, title: action.title, recordKind: action.recordKind, parentId: action.parentId ?? rule.scopePage,
      })
      if (done.detail !== undefined && done.detail !== root) this.pageRoot.set(done.detail, root)
      return {
        index, kind: action.kind, status: 'done',
        ...(done.detail === undefined ? {} : { detail: done.detail, createdPageId: done.detail }),
      }
    }
    if (record === undefined) return { index, kind: action.kind, status: 'failed', detail: 'the record no longer exists' }
    const pageId = record.id
    if ([...this.sources].some(source => source.record(pageId) !== undefined)) {
      return { index, kind: action.kind, status: 'skipped', detail: 'the record is not a page, and this action changes pages only' }
    }
    if (action.kind === 'set-property') {
      await space.execute(rule.authorizer, { kind: 'set-property', pageId, propertyId: action.propertyId, value: action.value })
    }
    else if (action.kind === 'move') await space.execute(rule.authorizer, { kind: 'move', pageId, parentId: action.parentId })
    else await space.execute(rule.authorizer, { kind: 'assign', pageId, agentId: action.agentId })
    return { index, kind: action.kind, status: 'done' }
  }

  private async dispatchNotify(
    rule: AutomationRule,
    event: AutomationEvent,
    record: RecordSnapshot | undefined,
    action: Extract<AutomationAction, { kind: 'notify' }>,
    index: number,
  ): Promise<ActionReceipt> {
    if (!this.authorizerCanWrite(rule, event.pageId)) {
      return { index, kind: 'notify', status: 'denied', detail: 'the authorizer no longer has write access' }
    }
    const item = await this.options.inbox.post({
      kind: 'reminder',
      to: action.to,
      from: { kind: 'human', principal: rule.authorizer },
      title: `Automation "${rule.name}"`.slice(0, 200),
      wording: { title: { key: 'automation.notify', params: { name: rule.name.slice(0, 180) } } },
      body: action.text,
      basis: { trigger: `${event.kind}:${event.id}` },
    })
    return { index, kind: 'notify', status: 'done', detail: `${item.id}${record === undefined ? '' : ` for ${record.id}`}` }
  }

  private async dispatchAgent(
    rule: AutomationRule,
    event: AutomationEvent,
    record: RecordSnapshot | undefined,
    action: Extract<AutomationAction, { kind: 'ask-resident' }>,
    index: number,
  ): Promise<ActionReceipt> {
    if (!this.authorizerCanWrite(rule, event.pageId)) {
      return { index, kind: 'ask-resident', status: 'denied', detail: 'the authorizer no longer has write access' }
    }
    if (this.options.residentSpace !== undefined) {
      const ruleSpace = this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage
      const residentSpace = this.options.residentSpace(action.resident)
      if (residentSpace !== undefined && residentSpace !== ruleSpace) {
        return { index, kind: 'ask-resident', status: 'denied', detail: automationMessage('space.residentOutside') }
      }
    }
    if (!(action.budgetCap > 0)) {
      return { index, kind: 'ask-resident', status: 'dropped', detail: 'the budget cap allows no spend' }
    }
    const replyDraft = rule.trigger.kind === 'chat.message' && rule.trigger.channel?.startsWith(REPLY_DRAFT_CHANNEL) === true
    const stated = replyDraft ? 'ask' : action.permission ?? 'auto'
    const fullAccessRefused = stated === 'full' && !this.options.space.mayGrantFullAccess(rule.scopePage, rule.authorizer)
    const permission = fullAccessRefused ? 'auto' : stated
    const decision = await this.options.duties.deliver({
      id: TriggerEventId(`${rule.id}:${event.id}:${String(index)}`),
      kind: 'automation',
      origin: { source: 'automations', ref: rule.id },
      trust: event.trust,
      dedupeKey: `automation:${rule.id}:${event.id}:${String(index)}`,
      occurredAt: new Date(event.at),
      payload: [{ type: 'text', text: agentPayload(rule, event, record, action.instruction, permission, PAYLOAD_CHARS, action.page) }],
      targets: [action.resident],
      // The level stays open: the permission decides, and a reply draft works under "Ask for approval".
      limits: { autonomyCap: 4, budgetCap: runTokensOf(action.budgetCap), permission },
    })
    if (decision.decision === 'activated' || decision.decision === 'coalesced') {
      // The work Session of the rule carries the member who authorized it, and shows under the rule's name.
      await this.options.ownSession?.(decision.sessionId, {
        ruleId: rule.id, spaceId: this.options.space.record(rule.scopePage)?.spaceId ?? rule.scopePage,
        member: rule.authorizer, title: rule.name,
      })
      return {
        index, kind: 'ask-resident', status: 'delivered', detail: decision.decision, sessionId: decision.sessionId,
        ...(fullAccessRefused ? { fullAccessRefused } : {}),
      }
    }
    if (decision.decision === 'deferred') return { index, kind: 'ask-resident', status: 'deferred', detail: decision.reason }
    // Every later run would be refused the same way, so the rule stops and says why.
    if (decision.reason === 'daily-cap') await this.pauseRule(rule.id, 'daily-limit')
    if (decision.reason === 'concurrency-limit' && this.options.agentWaitMinutes > 0) {
      return { index, kind: 'ask-resident', status: 'deferred', detail: AGENT_BUSY }
    }
    return { index, kind: 'ask-resident', status: 'dropped', detail: decision.reason }
  }

  private async dispatchExternal(
    rule: AutomationRule,
    event: AutomationEvent,
    action: ExternalAction,
    index: number,
    runId: AutomationRunId,
    admit: AdmitPending,
    manual: boolean,
  ): Promise<ActionReceipt> {
    const failure = this.unavailableService(action.kind)
    if (failure !== undefined) return { index, kind: action.kind, status: 'failed', detail: failure.message }
    const standing = rule.externalApproval !== undefined && rule.externalApproval.by === rule.authorizer
      && rule.externalApproval.digest === externalDigest(rule.actions)
    let preview: string | undefined
    let decision: ExternalAutonomyDecision
    if (action.kind === 'app-call') {
      // The values of this event are inserted now, so an approval shows and covers the exact call.
      action = renderAppCall(action, event.data)
      const gate = this.decideAppCall(rule, action, standing)
      decision = gate.decision
      preview = gate.preview
    } else {
      decision = await this.decideExternal(rule.authorizer, action, event.trust, standing, false)
    }
    if (decision.outcome === 'deny') return this.autonomyDenied(action.kind, index, decision)
    if (decision.outcome === 'approval') {
      const maxApprovalChars = this.options.maxApprovalChars ?? APPROVAL_CHARS
      const exactBody = preview ?? describeExternal(action)
      if (exactBody.length > maxApprovalChars) {
        return {
          index,
          kind: action.kind,
          status: 'denied',
          detail: automationMessage('approval.bodyTooLarge', { kind: action.kind, limit: String(maxApprovalChars) }),
        }
      }
      const expiresAt = this.now() + this.options.approvalExpiryHours * HOUR_MS
      let admitted: string | undefined
      const waiting = (inboxItem: string): ActionReceipt => ({ index, kind: action.kind, status: 'pending-approval', inboxItem })
      try {
        const spaceId = this.options.space.record(rule.scopePage)?.spaceId
        const request = approvalRequest(rule, event, action, expiresAt, undefined, exactBody, spaceId)
        const item = await this.options.inbox.post(request, async (posting) => {
          await admit(posting.id, {
            runId, ruleId: rule.id, index, approver: rule.authorizer, action, at: this.now(), trust: event.trust,
            ...(event.pageId === undefined ? {} : { pageId: event.pageId }),
          }, waiting(posting.id))
          admitted = posting.id
        })
        return waiting(item.id)
      } catch (error) {
        // The request was recorded but its item was not stored, so nothing can ever decide it.
        if (admitted !== undefined) await this.runDomain.table('pending_external').delete(admitted)
        throw error
      }
    }
    const key = action.kind === 'app-call' ? `${runId}:${String(index)}` : this.mint()
    return await this.runExternal(rule, action, index, runId, event.pageId, key, manual, standing)
  }

  /**
   * Decide a call to a connected app by the connection's own rule for the authorizer: block refuses, allow runs, and
   * ask accepts a saved approval only when the operation permits standing approval.
   */
  private decideAppCall(
    rule: AutomationRule, action: AppCallAction, standing: boolean, item?: HumanInboxItem,
  ): { readonly decision: ExternalAutonomyDecision; readonly preview: string; readonly freshAppDigest?: string } {
    const apps = this.requireApps()
    const actor = this.actorOf(rule)
    if (appConnection(apps, actor, action.connection) === undefined) {
      return { decision: { outcome: 'deny', detail: 'the authorizer may not use the connection' }, preview: '' }
    }
    const prepared = apps.prepare(appRequest(actor, action))
    if (prepared.rule === 'block') return { decision: { outcome: 'deny', detail: 'the connection blocks this operation' }, preview: '' }
    if (prepared.operation.requireApproval === true) {
      const preview = [prepared.preview, describeExternal(action)].filter(Boolean).join('\n\n')
      if (item === undefined) return { decision: { outcome: 'approval' }, preview }
      if (item.decision?.scope !== 'once' || item.decision.storedAllowance === true || item.body !== preview) {
        return { decision: { outcome: 'deny', detail: automationMessage('approval.freshRequired') }, preview }
      }
      return { decision: { outcome: 'allow' }, preview, freshAppDigest: prepared.digest }
    }
    const approved = prepared.rule === 'allow' || (standing && actor.kind === 'human')
    return { decision: { outcome: approved ? 'allow' : 'approval' }, preview: prepared.preview }
  }

  private dispatchDenial(rule: AutomationRule, pageId: string | undefined, manual: boolean): string | undefined {
    const current = this.ruleDomain.table('rules').get(rule.id)
    const runnable = current?.enabled === true || (manual && current !== undefined)
    if (!runnable || current.revision !== rule.revision || current.authorizer !== rule.authorizer) {
      return 'the rule changed after dispatch was authorized'
    }
    const target = pageId ?? rule.scopePage
    if (!this.inScope(rule, { pageId }) || !this.options.space.canAct(rule.authorizer, target, 'read')
      || !this.options.space.canAct(rule.authorizer, rule.scopePage, 'write')) {
      return 'the authorizer no longer has access'
    }
  }

  private async runExternal(
    rule: AutomationRule,
    action: ExternalAction,
    index: number,
    runId: AutomationRunId,
    pageId: string | undefined,
    idempotencyKey: string,
    manual: boolean,
    approved: boolean,
    freshAppDigest?: string,
  ): Promise<ActionReceipt> {
    const denial = this.authorizerCanWrite(rule, pageId) ? this.dispatchDenial(rule, pageId, manual) : 'the authorizer no longer has write access'
    if (denial !== undefined) {
      return { index, kind: action.kind, status: 'denied', detail: denial }
    }
    if (this.isClosed()) return { index, kind: action.kind, status: 'failed', detail: 'the service closed before the action ran' }
    const executor = this.executors.get(action.kind)
    if (executor === undefined) return { index, kind: action.kind, status: 'failed', detail: new AutomationNoExecutor(action.kind).message }
    const controller = new AbortController()
    this.controllers.add(controller)
    const execution = (async () => await executor.run(action, {
      ruleId: rule.id,
      runId,
      approver: rule.authorizer,
      signal: controller.signal,
      idempotencyKey,
      approved,
      ...(freshAppDigest === undefined ? {} : { freshAppDigest }),
      ...(action.kind === 'a2a-call' ? { actor: action.actor } : {}),
    }))()
    // The executor keeps its slot in the drain set and its controller until it really settles, even after a timeout.
    const settled = execution.then(() => undefined, () => undefined)
    this.inflight.add(settled)
    void settled.finally(() => {
      this.inflight.delete(settled)
      this.controllers.delete(controller)
    })
    const { promise: limit, reject } = Promise.withResolvers<never>()
    const timer = this.options.clock.setTimeout(() => {
      controller.abort()
      const seconds = String(this.options.externalTimeoutSeconds)
      reject(new AutomationExternalFailed(action.kind, `timed out after ${seconds} seconds; the remote outcome is uncertain`))
    }, this.options.externalTimeoutSeconds * SECOND_MS)
    try {
      const detail = await Promise.race([execution, limit])
      if (controller.signal.aborted) {
        return { index, kind: action.kind, status: 'failed', detail: 'the call was aborted; the remote outcome is uncertain' }
      }
      return { index, kind: action.kind, status: 'done', ...(detail === undefined ? {} : { detail: detail.slice(0, 500) }) }
    } catch (error) {
      return { index, kind: action.kind, status: 'failed', detail: describe(error) }
    } finally {
      this.options.clock.clearTimeout(timer)
    }
  }

  private async onInbox(change: InboxChange): Promise<void> {
    const sessionId = change.item.toolCall?.sessionId
    if (sessionId !== undefined) this.observe(sessionId)
    if (change.type === 'posted') return
    await this.reconcileApproval(change.item.id)
  }

  private async reconcileApproval(itemId: string): Promise<void> {
    const item = this.options.inbox.get(itemId as Parameters<HumanInboxService['get']>[0])
    if (item === undefined || item.state === 'open') return
    const row = this.runDomain.table('pending_external').get(itemId)
    if (row === undefined) return
    const scope = this.ruleDomain.table('rules').get(row.ruleId)?.scopePage ?? row.ruleId
    await this.enqueue(scope, async () => {
      const latest = this.runDomain.table('pending_external').get(itemId)
      if (latest === undefined) return
      const run = this.runDomain.table('runs').get(latest.runId)
      // A run that is still dispatching reconciles its requests after it stores its final receipts.
      if (run?.outcome === 'running') return
      if (run === undefined) {
        await this.runDomain.table('pending_external').delete(itemId)
        return
      }
      const currentItem = this.options.inbox.get(itemId as Parameters<HumanInboxService['get']>[0]) ?? item
      const receipt = await this.settle(itemId, latest, currentItem, run)
      await this.saveRun(this.settledRun(run, receipt), [itemId])
    })
  }

  private async settle(itemId: string, row: PendingExternal, item: HumanInboxItem, run: AutomationRun): Promise<ActionReceipt> {
    const base = { index: row.index, kind: row.action.kind }
    if (item.state === 'rejected') return { ...base, status: 'denied', detail: 'the authorizer rejected the action' }
    if (item.state !== 'approved') return { ...base, status: 'denied', detail: 'the approval request lapsed' }
    if (item.decision?.by.kind !== 'human' || item.decision.by.principal !== row.approver) {
      return { ...base, status: 'denied', detail: automationMessage('approval.wrongApprover') }
    }
    const rule = this.ruleDomain.table('rules').get(row.ruleId)
    if (rule === undefined || (!rule.enabled && run.manualBy === undefined) || rule.authorizer !== row.approver
      || rule.revision !== run.ruleRevision) {
      return { ...base, status: 'denied', detail: 'the rule was disabled, removed, reassigned, or edited after the request' }
    }
    if (this.isClosed()) return { ...base, status: 'failed', detail: 'the service closed before the action ran' }
    const missing = this.unavailableService(row.action.kind)
    if (missing !== undefined && row.action.kind === 'app-call') return { ...base, status: 'failed', detail: missing.message }
    const gate = row.action.kind === 'app-call'
      ? this.decideAppCall(rule, row.action, true, item)
      : { decision: await this.decideExternal(row.approver, row.action, row.trust ?? 'internal', false, true), freshAppDigest: undefined }
    const { decision } = gate
    if (this.isClosed()) return { ...base, status: 'failed', detail: 'the service closed before the action ran' }
    if (decision.outcome === 'deny') return this.autonomyDenied(row.action.kind, row.index, decision)
    if (decision.outcome === 'approval' && row.action.kind !== 'app-call') {
      return { ...base, status: 'denied', detail: decision.detail ?? 'ctx.autonomy still requires approval' }
    }
    const executor = this.executors.get(row.action.kind)
    if (row.claim !== undefined && executor?.idempotent !== true) {
      return {
        ...base, status: 'failed',
        detail: 'an earlier attempt may have completed; the remote outcome is uncertain and was not repeated',
      }
    }
    const failure = this.unavailableService(row.action.kind)
    if (failure !== undefined) return { ...base, status: 'failed', detail: failure.message }
    const claim = await this.storeClaim(itemId, row)
    const idempotencyKey = row.action.kind === 'app-call' ? `${row.runId}:${String(row.index)}` : claim
    return await this.runExternal(
      rule, row.action, row.index, row.runId, row.pageId, idempotencyKey, run.manualBy !== undefined, true, gate.freshAppDigest,
    )
  }

  private authorizerCanWrite(rule: AutomationRule, pageId: string | undefined): boolean {
    return this.options.space.canAct(rule.authorizer, pageId ?? rule.scopePage, 'write')
  }

  private autonomyDenied(kind: ExternalAction['kind'], index: number, decision: ExternalAutonomyDecision): ActionReceipt {
    return { index, kind, status: 'denied', detail: decision.detail ?? 'ctx.autonomy denied the external action' }
  }

  private async decideExternal(
    authorizer: string,
    action: ExternalAction,
    trust: 'verified' | 'internal' | 'untrusted',
    standingApproval: boolean,
    freshApproval: boolean,
  ): Promise<ExternalAutonomyDecision> {
    return await this.options.autonomy.decide({ authorizer, action, trust, standingApproval, freshApproval })
  }

  private async storeClaim(itemId: string, row: PendingExternal): Promise<string> {
    if (row.claim !== undefined) return row.claim.id
    const id = this.mint()
    const next: PendingExternal = { ...row, claim: { id, at: this.now() } }
    await this.runDomain.transaction((tx) => {
      tx.table('pending_external').put(itemId, next)
    })
    return id
  }

  private settledRun(run: AutomationRun, receipt: ActionReceipt): AutomationRun {
    const receipts = run.receipts.map(existing => existing.index === receipt.index ? receipt : existing)
    const waiting = receipts.some(item => item.status === 'pending-approval')
    const outcome = this.outcomeFor(receipts)
    return { ...run, receipts, outcome, ...(waiting || outcome === 'running' ? {} : { finishedAt: this.now() }) }
  }

  private async safeIngest(event: AutomationEvent): Promise<void> {
    try {
      await this.ingest(event)
    } catch (error) {
      this.options.report(error)
    }
  }

  private fireSchedule(rule: AutomationRule, id: string, at: number): Promise<void> {
    return this.safeIngest({
      id, kind: 'schedule', scopePage: rule.scopePage, actor: 'system', at, trust: 'internal', data: { rule: rule.id },
    })
  }

  private async tick(): Promise<void> {
    await this.resumeApprovals()
    await this.followRuns()
    const now = this.now()
    const rules = [...this.ruleDomain.table('rules').entries()].map(([, rule]) => rule).filter(rule => rule.enabled)
    const since = this.lastTick
    this.lastTick = now
    for (const rule of rules) {
      if (rule.trigger.kind !== 'schedule') continue
      const timing = rule.trigger
      if ('everyMinutes' in timing) {
        const slot = Math.floor(now / (timing.everyMinutes * MINUTE_MS))
        await this.fireSchedule(rule, `schedule:${rule.id}:${String(slot)}`, now)
        continue
      }
      // Occurrences before the last tick or before the rule's last edit are not replayed.
      const from = Math.max(since, rule.updatedAt)
      for (const occurrence of firesBetween(timing, from, now, MAX_FIRES_PER_TICK)) {
        await this.fireSchedule(rule, `schedule:${rule.id}:${String(occurrence)}`, occurrence)
      }
    }
    if (now - this.lastDueScan < this.options.dueScanMinutes * MINUTE_MS) return
    this.lastDueScan = now
    for (const rule of rules) {
      if (rule.trigger.kind !== 'record.due') continue
      const lead = rule.trigger.leadMinutes
      const due = this.options.space.dueRecords(rule.scopePage, now + lead * MINUTE_MS).slice(0, this.options.maxDueRecordsPerScan)
      for (const record of due) {
        if (record.dueAt === null) continue
        await this.safeIngest({
          id: `due:${record.id}:${String(record.dueAt)}:${String(lead)}`, kind: 'record.due', pageId: record.id, actor: 'system', at: now,
          trust: 'internal', data: { leadMinutes: lead, dueAt: record.dueAt },
        })
      }
    }
  }
}
