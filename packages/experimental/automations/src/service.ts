/**
 * Provider of `ctx.automations`: stores rules, matches events to them, rechecks the authorizer's access before
 * each action, and records every dispatch as a run.
 * @module @moonweaveai/orsus-experimental-automations/service
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { DutyService } from '@moonweaveai/orsus-experimental-duty'
import { TriggerEventId } from '@moonweaveai/orsus-experimental-duty'
import type { HumanInboxService, InboxChange } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { ExternalAutonomy, ExternalAutonomyDecision } from './autonomy-gate.ts'
import { evaluateCondition, triggerMatches } from './conditions.ts'
import { agentPayload, approvalRequest, outcomeOf } from './dispatch.ts'
import {
  AutomationClosed, AutomationExternalFailed, AutomationForbidden, AutomationInvalid, AutomationRevisionConflict, AutomationLimitExceeded,
  AutomationNoExecutor, AutomationNotFound,
} from './errors.ts'
import { adaptLegacyTrigger, isLegacyId } from './legacy.ts'
import type { PendingExternal, ruleDomainSpec, runDomainSpec } from './schema.ts'
import { firesBetween } from './next-fire.ts'
import { AutomationId, AutomationRunId, EXTERNAL_ACTION_KINDS, MAX_NAME_CHARS, OVERLAP_POLICIES, TRIGGER_KINDS } from './types.ts'
import type {
  ActionReceipt, AutomationAction, AutomationApprovalAuthority,
  AutomationEditor, AutomationEvent, AutomationProposalDecision, AutomationProposalId,
  AutomationCreatingRun, AutomationRule, AutomationRulePatch, OverlapPolicy, RunNowPreview,
  AutomationRuleView, AutomationRun, AutomationRunChange, AutomationRunListener, AutomationSpacePort, AutomationsService,
  AutomationTestResult, ExternalAction, ExternalExecutor, NewAutomationRule, PrincipalId, RecordSnapshot, RunQuery,
} from './types.ts'
import { bindingField } from './binding.ts'
import { externalDigest, isExternal, validateBody } from './validate.ts'
import type { RuleLimits } from './validate.ts'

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
  readonly duties: Pick<DutyService, 'deliver'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'postSystemAlert' | 'get' | 'onChange' | 'registerRecipientRouter' | 'expireRetiredRequests'>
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
  /** Seconds between checks for schedule rules. */
  readonly scheduleTickSeconds: number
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
}

type AdmitPending = (itemId: string, row: PendingExternal, waiting: ActionReceipt) => Promise<void>

const MINUTE_MS = 60_000
const SECOND_MS = 1000
const HOUR_MS = 3_600_000
const DEFAULT_RUN_LIMIT = 50
const PREVIEW_CHARS = 500
const PAYLOAD_CHARS = 2000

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

function byCreation(
  a: { readonly createdAt: number; readonly id: string },
  b: { readonly createdAt: number; readonly id: string },
): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/** Stores rules and runs, dispatches events, and recovers interrupted runs after a restart. */
export class AutomationsEngine implements AutomationsService {
  private closed = false
  private timer: TimerHandle | undefined
  private lastDueScan = 0
  private unsubscribeInbox: (() => void) | undefined
  private unregisterRouter: (() => void) | undefined
  private readonly queues = new Map<string, Promise<void>>()
  private readonly inflight = new Set<Promise<unknown>>()
  private readonly controllers = new Set<AbortController>()
  private readonly executors = new Map<string, ExternalExecutor>()
  private readonly listeners = new Set<AutomationRunListener>()
  private readonly fires = new Map<string, number[]>()
  private readonly active = new Map<AutomationId, Set<ActiveRun>>()
  private lastTick = 0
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
    private readonly options: AutomationsEngineOptions,
  ) {}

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
    }
  }

  /**
   * Mark runs that were interrupted by a restart as failed, then settle approvals decided while the Host was down.
   * An action that may have started is not repeated.
   */
  async recover(): Promise<void> {
    const now = this.now()
    for (const [, run] of [...this.runDomain.table('runs').entries()]) {
      if (run.outcome !== 'running') continue
      const repaired: AutomationRun = {
        ...run,
        outcome: run.receipts.length === 0 ? 'failed' : outcomeOf(run.receipts),
        ...(run.receipts.some(receipt => receipt.status === 'pending-approval') ? {} : { finishedAt: now }),
        reason: 'interrupted by a restart before the run finished',
      }
      await this.runDomain.table('runs').put(run.id, repaired)
      await this.alertFailure(repaired)
    }
    // Decisions made while interrupted runs were being repaired are visible to the scan.
    this.watchApprovals()
    for (const [itemId, row] of [...this.runDomain.table('pending_external').entries()]) {
      if (this.options.inbox.get(itemId as Parameters<HumanInboxService['get']>[0]) === undefined) await this.dropUnposted(itemId, row)
      else await this.reconcileApproval(itemId)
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

  /** @inheritDoc */
  async create(input: NewAutomationRule, editor: AutomationEditor, proposalId?: AutomationProposalId): Promise<AutomationRule> {
    this.assertOpen()
    const body = validateBody({
      name: input.name, trigger: input.trigger, conditions: input.conditions ?? { kind: 'all', of: [] }, actions: input.actions,
    }, this.options.limits)
    this.assertEditor(editor, input.authorizer, input.scopePage)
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
    return this.ruleDomain.transaction((tx) => {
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
    const body = validateBody({
      name: patch.name ?? current.name,
      trigger: patch.trigger ?? current.trigger,
      conditions: patch.conditions ?? current.conditions,
      actions: patch.actions ?? current.actions,
    }, this.options.limits)
    const digest = externalDigest(body.actions)
    if (editor.approveExternal === true && digest === undefined) throw new AutomationInvalid('approveExternal needs an external action')
    const now = this.now()
    const kept = current.externalApproval !== undefined && current.externalApproval.digest === digest ? current.externalApproval : undefined
    const approval = editor.approveExternal === true && digest !== undefined ? { digest, by: editor.principal, at: now } : kept
    const { externalApproval: _dropped, binding, overlap, project, notify, ...rest } = current
    const next: AutomationRule = {
      ...bindingField(patch.binding, binding),
      ...overlapField(patch.overlap, overlap),
      ...projectField(patch.project, project),
      ...notifyField(patch.notify, notify),
      ...rest, ...body, enabled: patch.enabled ?? current.enabled, revision: current.revision + 1, updatedAt: now,
      ...(approval === undefined ? {} : { externalApproval: approval }),
    }
    await this.ruleDomain.transaction((tx) => {
      const rules = tx.table('rules')
      const latest = this.editableAt(rules.get(id), id, editor, revision)
      rules.put(id, next)
      const revisions = tx.table('revisions')
      const previousKey = JSON.stringify([id, latest.revision])
      if (revisions.get(previousKey) === undefined) revisions.put(previousKey, { rule: latest, savedBy: latest.authorizer })
      revisions.put(JSON.stringify([id, next.revision]), { rule: next, savedBy: editor.principal })
    })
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
  }

  /** Recheck, inside a transaction, that the rule still exists at `revision` and `editor` may change it. */
  private editableAt(latest: AutomationRule | undefined, id: AutomationId, editor: AutomationEditor, revision: number): AutomationRule {
    if (latest === undefined) throw new AutomationNotFound(id)
    this.assertEditor(editor, latest.authorizer, latest.scopePage)
    if (latest.revision !== revision) throw new AutomationRevisionConflict()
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
    return rule === undefined ? undefined : { ...rule, origin: { kind: 'native' } }
  }

  /** @inheritDoc */
  list(scopePage?: string): readonly AutomationRuleView[] {
    const native = [...this.ruleDomain.table('rules').entries()].map(([, rule]) => rule).sort(byCreation)
      .map((rule): AutomationRuleView => ({ ...rule, origin: { kind: 'native' } }))
    return [...native, ...this.legacyViews()].filter(
      rule => scopePage === undefined
        || rule.scopePage === scopePage
        || this.options.space.record(rule.scopePage)?.spaceId === scopePage,
    )
  }

  /** @inheritDoc */
  async ingest(
    event: AutomationEvent, only?: readonly AutomationId[], authorize?: (ruleId: AutomationId) => boolean,
  ): Promise<readonly AutomationRun[]> {
    this.assertOpen()
    const parsed = eventSchema.safeParse(event)
    if (!parsed.success) throw new AutomationInvalid(`event: ${parsed.error.issues.map(issue => issue.message).join('; ')}`)
    const work = this.finishIngest(parsed.data, only, authorize)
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
    const policy = rule.overlap ?? 'queue'
    const peers = this.active.get(rule.id) ?? new Set<ActiveRun>()
    const busy = peers.size > 0 || this.openApprovalRuns(rule.id).length > 0
    const handle: ActiveRun = { cancelled: false }
    if (policy === 'cancel') for (const peer of peers) peer.cancelled = true
    // A skipped run touches no Space data, so it is recorded at once instead of waiting behind the active run.
    if (policy === 'skip' && busy) {
      if (authorize?.(rule.id) === false) return undefined
      return await this.recordOverlap(rule, event, 'skipped', 'overlap policy skip: an earlier run is still active', manualBy)
    }
    peers.add(handle)
    this.active.set(rule.id, peers)
    const key = policy === 'allow' ? `${rule.scopePage}\0${event.id}\0${rule.id}` : rule.scopePage
    try {
      return await this.enqueue(key, async () => {
        if (authorize?.(rule.id) === false) return undefined
        if (policy === 'cancel') await this.cancelOpenApprovals(rule)
        return await this.runRule(rule.id, event, handle, manualBy)
      })
    } finally {
      peers.delete(handle)
      if (peers.size === 0) this.active.delete(rule.id)
    }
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
    return [...this.runDomain.table('runs').entries()].map(([, run]) => run)
      .filter(run => query.ruleId === undefined || run.ruleId === query.ruleId)
      .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
      .slice(0, query.limit ?? DEFAULT_RUN_LIMIT)
  }

  /** @inheritDoc */
  registerExecutor(kind: (typeof EXTERNAL_ACTION_KINDS)[number], executor: ExternalExecutor): () => void {
    if (this.executors.has(kind)) throw new AutomationInvalid(`an executor for '${kind}' is already registered`)
    this.executors.set(kind, executor)
    return () => {
      if (this.executors.get(kind) === executor) this.executors.delete(kind)
    }
  }

  /** @inheritDoc */
  onRun(listener: AutomationRunListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Stop timers, abort external calls, and wait for work in progress. The caller closes the domains afterwards. */
  async close(): Promise<void> {
    this.closed = true
    if (this.timer !== undefined) this.options.clock.clearInterval(this.timer)
    this.timer = undefined
    this.unsubscribeInbox?.()
    this.unsubscribeInbox = undefined
    this.unregisterRouter?.()
    this.unregisterRouter = undefined
    /* jscpd:ignore-start -- own typed closed error; sharing needs a new package dependency. */
    for (const controller of this.controllers) controller.abort()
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

  private assertEditor(editor: AutomationEditor, authorizer: string, scopePage: string): void {
    if (editor.principal !== authorizer) throw new AutomationForbidden(editor.principal, 'only the authorizer may change it')
    if (!this.options.space.canAct(editor.principal, scopePage, 'write')) {
      throw new AutomationForbidden(editor.principal, `no write access to page '${scopePage}'`)
    }
  }

  private legacyViews(): AutomationRuleView[] {
    return this.options.space.legacyTriggers().map(adaptLegacyTrigger)
  }

  private inScope(rule: { readonly scopePage: string }, event: Pick<AutomationEvent, 'pageId' | 'scopePage'>): boolean {
    if (event.pageId === undefined) return event.scopePage === undefined || event.scopePage === rule.scopePage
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
    await this.runDomain.transaction((tx) => {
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
    const failed = run.receipts.filter(receipt => receipt.status === 'failed')
    if (run.outcome === 'running' || (run.outcome !== 'failed' && failed.length === 0)) return
    const rule = this.ruleDomain.table('rules').get(run.ruleId)
    if (rule === undefined || rule.notify === false) return
    const detail = [run.reason, ...failed.map(receipt => receipt.detail === undefined ? receipt.kind : `${receipt.kind}: ${receipt.detail}`)]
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

  private loopGuarded(rule: AutomationRule, event: AutomationEvent): boolean {
    if (event.pageId === undefined) return false
    const key = `${rule.id}\0${this.cascadePage(event.pageId)}`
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
    if (!manual && this.loopGuarded(rule, event)) {
      const skipped: AutomationRun = {
        ...base, outcome: 'skipped', reason: 'loop guard: the rule fired too often for this record', receipts: [], finishedAt: startedAt,
      }
      await this.saveRun(skipped)
      return skipped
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
    await this.saveRun({ ...base, outcome: 'running', receipts: [] })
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
    const finished: AutomationRun = {
      ...base, outcome: cancelled ? 'cancelled' : outcomeOf(receipts), receipts,
      ...(cancelled ? { reason: 'cancelled by a newer run (overlap policy)' } : {}),
      ...(receipts.some(receipt => receipt.status === 'pending-approval') ? {} : { finishedAt: this.now() }),
    }
    await this.saveRun(finished)
    for (const itemId of pending) {
      if (!this.isClosed()) this.track(this.reconcileApproval(itemId))
    }
    return finished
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
    if (!(action.budgetCap > 0)) {
      return { index, kind: 'ask-resident', status: 'dropped', detail: 'the budget cap allows no spend' }
    }
    const decision = await this.options.duties.deliver({
      id: TriggerEventId(`${rule.id}:${event.id}:${String(index)}`),
      kind: 'automation',
      origin: { source: 'automations', ref: rule.id },
      trust: event.trust,
      dedupeKey: `automation:${rule.id}:${event.id}:${String(index)}`,
      occurredAt: new Date(event.at),
      payload: [{ type: 'text', text: agentPayload(rule, event, record, action.instruction, action, PAYLOAD_CHARS) }],
      targets: [action.resident],
      limits: { autonomyCap: action.autonomyCap, budgetCap: action.budgetCap },
    })
    if (decision.decision === 'activated' || decision.decision === 'coalesced') {
      return { index, kind: 'ask-resident', status: 'delivered', detail: decision.decision, sessionId: decision.sessionId }
    }
    if (decision.decision === 'deferred') return { index, kind: 'ask-resident', status: 'deferred', detail: decision.reason }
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
    const standing = rule.externalApproval !== undefined && rule.externalApproval.by === rule.authorizer
      && rule.externalApproval.digest === externalDigest(rule.actions)
    const decision = await this.decideExternal(rule.authorizer, action, event.trust, standing, false)
    if (decision.outcome === 'deny') return this.autonomyDenied(action.kind, index, decision)
    if (decision.outcome === 'approval') {
      const expiresAt = this.now() + this.options.approvalExpiryHours * HOUR_MS
      let admitted: string | undefined
      const waiting = (inboxItem: string): ActionReceipt => ({ index, kind: action.kind, status: 'pending-approval', inboxItem })
      try {
        const item = await this.options.inbox.post(approvalRequest(rule, event, action, expiresAt, PREVIEW_CHARS), async (posting) => {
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
    return await this.runExternal(rule, action, index, runId, event.pageId, this.mint(), manual)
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
      const receipt = await this.settle(itemId, latest, item.state, run)
      await this.saveRun(this.settledRun(run, receipt), [itemId])
    })
  }

  private async settle(itemId: string, row: PendingExternal, state: string, run: AutomationRun): Promise<ActionReceipt> {
    const base = { index: row.index, kind: row.action.kind }
    if (state === 'rejected') return { ...base, status: 'denied', detail: 'the authorizer rejected the action' }
    if (state !== 'approved') return { ...base, status: 'denied', detail: 'the approval request lapsed' }
    const rule = this.ruleDomain.table('rules').get(row.ruleId)
    if (rule === undefined || (!rule.enabled && run.manualBy === undefined) || rule.authorizer !== row.approver
      || rule.revision !== run.ruleRevision) {
      return { ...base, status: 'denied', detail: 'the rule was disabled, removed, reassigned, or edited after the request' }
    }
    if (this.isClosed()) return { ...base, status: 'failed', detail: 'the service closed before the action ran' }
    const decision = await this.decideExternal(row.approver, row.action, row.trust ?? 'internal', false, true)
    if (this.isClosed()) return { ...base, status: 'failed', detail: 'the service closed before the action ran' }
    if (decision.outcome === 'deny') return this.autonomyDenied(row.action.kind, row.index, decision)
    if (decision.outcome === 'approval') {
      return { ...base, status: 'denied', detail: decision.detail ?? 'ctx.autonomy still requires approval' }
    }
    const executor = this.executors.get(row.action.kind)
    if (row.claim !== undefined && executor?.idempotent !== true) {
      return {
        ...base, status: 'failed',
        detail: 'an earlier attempt may have completed; the remote outcome is uncertain and was not repeated',
      }
    }
    const idempotencyKey = await this.storeClaim(itemId, row)
    return await this.runExternal(rule, row.action, row.index, row.runId, row.pageId, idempotencyKey, run.manualBy !== undefined)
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
    return { ...run, receipts, outcome: outcomeOf(receipts), ...(waiting ? {} : { finishedAt: this.now() }) }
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
