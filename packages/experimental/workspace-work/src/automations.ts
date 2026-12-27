/**
 * The `schedule` and `automation` entity kinds and their actions (`createSchedule`, `updateSchedule`,
 * `setSchedulePaused`, `deleteSchedule`, `createAutomation`, `updateAutomation`, `setAutomationOn`,
 * `deleteAutomation`, `runNow`, `testAutomation`, and `dryRunAutomation`).
 *
 * Bridges directly to Host `ctx.automations` when mounted, subscribing to `onRun()` for live SSE patches.
 * `rule-meta.ts` keeps the owner, instruction, and schedule or event text of each rule.
 * Fails closed when `ctx.automations` is unmounted: list/get return empty and every action throws
 * `WorkspaceActionInvalid({ key: 'automation.engine-unavailable' })` without writing local tables.
 * @module @moonweaveai/orsus-experimental-workspace-work/automations
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  EntityId, WorkspaceActionInvalid,
  type EntityFilter, type EntityPage, type EntityPatch, type EntitySummary, type SemanticField,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { opaqueId, slug } from './ids.ts'
import { toJson, type WorkDomain } from './kernel.ts'
import { cleanHumanTitle, isOpaqueId, parseUuidPrefixedTitle, type ResolveRunTitlePort } from './runs.ts'
import { parseScheduleCadence } from './cadence.ts'
import { ruleMetaStore } from './rule-meta.ts'
import { OVERLAP_POLICY, type RuleMetaRecord, type RunLogRecord } from './schema.ts'

/** Kind name of recurring schedules. */
export const SCHEDULE_KIND = 'schedule'

/** Kind name of event-driven automations. */
export const AUTOMATION_KIND = 'automation'

/** Structural view of one stored rule from `ctx.automations`. */
export interface HostAutomationRuleView {
  readonly id: string
  readonly scopePage: string
  /** The Space that holds the page `scopePage`; absent when `scopePage` is the Space itself and on older page triggers. */
  readonly spaceId?: string | undefined
  readonly authorizer: string
  readonly name: string
  readonly trigger: Record<string, unknown>
  readonly conditions: Record<string, unknown>
  readonly actions: readonly Record<string, unknown>[]
  readonly enabled: boolean
  readonly revision: number
  readonly overlap?: string | undefined
  readonly project?: string | undefined
  readonly notify?: boolean | undefined
  readonly createdAt: number
  readonly updatedAt: number
  /** Why a rule that uses a connected app cannot run now. */
  readonly unavailable?: string | undefined
  /** The agent step asks the person first, because of the rule or the agent. */
  readonly holds?: 'rule' | 'agent' | undefined
  /** Runs the agent of the rule took today and its daily limit. */
  readonly today?: { readonly used: number; readonly limit: number } | undefined
  /** Where the rule came from; may name the Session and resident that made it. */
  readonly origin?: object | undefined
}

/** Structural view of one run record from `ctx.automations`. */
export interface HostAutomationRun {
  readonly id: string
  readonly ruleId: string
  readonly ruleRevision: number
  readonly eventId: string
  readonly eventKind: string
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly outcome: string
  readonly reason?: string | undefined
  readonly manualBy?: string | undefined
  readonly receipts: readonly {
    readonly index: number
    readonly kind: string
    readonly status: string
    readonly detail?: string | undefined
    readonly inboxItem?: string | undefined
    readonly durationMs?: number | undefined
    readonly sessionId?: string | undefined
    readonly createdPageId?: string | undefined
  }[]
}

interface RuleEditor {
  readonly principal: string
  readonly byAgent?: boolean | undefined
  readonly approveExternal?: boolean | undefined
}

/** Structural view of `ctx.automations` bridged by workspace-work. */
export interface AutomationsServicePort {
  create(
    input: {
      readonly scopePage: string
      readonly authorizer: string
      readonly name: string
      readonly trigger: Record<string, unknown>
      readonly conditions?: Record<string, unknown> | undefined
      readonly actions: readonly Record<string, unknown>[]
      readonly enabled?: boolean | undefined
      readonly overlap?: string | undefined
      readonly project?: string | undefined
      readonly notify?: boolean | undefined
    },
    editor: RuleEditor,
  ): Promise<HostAutomationRuleView>
  update(
    id: string,
    patch: {
      readonly name?: string | undefined
      readonly trigger?: Record<string, unknown> | undefined
      readonly conditions?: Record<string, unknown> | undefined
      readonly actions?: readonly Record<string, unknown>[] | undefined
      readonly enabled?: boolean | undefined
      readonly overlap?: string | undefined
      readonly project?: string | null | undefined
      readonly notify?: boolean | null | undefined
    },
    editor: RuleEditor,
    expectedRevision?: number,
  ): Promise<HostAutomationRuleView>
  remove(id: string, editor: RuleEditor, expectedRevision?: number): Promise<void>
  get(id: string): HostAutomationRuleView | undefined
  list(scopePage?: string): readonly HostAutomationRuleView[]
  previewRunNow(id: string): {
    readonly revision: number
    readonly wouldRun: readonly string[]
    readonly needsApproval: boolean
    readonly disabled: boolean
  }
  runNow(
    id: string,
    editor: RuleEditor,
    confirmedRevision: number,
    pageId?: string,
  ): Promise<HostAutomationRun>
  test(id: string, event: {
    readonly id: string
    readonly kind: string
    readonly scopePage?: string | undefined
    readonly actor: string
    readonly at: number
    readonly trust: 'verified' | 'internal' | 'untrusted'
    readonly data: Record<string, string | number | boolean | undefined>
  }): {
    readonly matched: boolean
    readonly conditionsPassed: boolean
    readonly wouldRun: readonly string[]
    readonly needsApproval: boolean
  }
  /** Create or replace the secret of a Space's webhook rules; the answer is the secret only when it was created. */
  webhookSecret(space: string, editor: { readonly principal: string }, renew?: boolean): Promise<string | undefined>
  /** Check a rule that is not stored; nothing is written, delivered, or sent. */
  dryRun(
    rule: Record<string, unknown>,
    editor: { readonly principal: string },
    event?: Record<string, unknown>,
  ): Promise<{
    readonly conditionsPassed?: boolean | undefined
    readonly actions: readonly { readonly kind: string; readonly outcome: string; readonly detail?: string | undefined }[]
  }>
  runs(query?: { readonly ruleId?: string | undefined; readonly limit?: number | undefined }): readonly HostAutomationRun[]
  /** Facts about a rule's runs that survive pruning; an engine without them answers nothing. */
  stats?(id: string): {
    readonly lastRun?: { readonly id: string; readonly at: number; readonly outcome: string } | undefined
    readonly runRevision?: number | undefined
    readonly runs30d: number
    readonly days?: Readonly<Record<string, number>> | undefined
  }
  onRun(listener: (change: { readonly runId: string; readonly ruleId: string }) => void): () => void
  /** Changes from Session tools that bypass workspace actions and do not start runs. */
  onDraftChange?(listener: (change: {
    readonly spaceId: string
    readonly id: string
    readonly revision: number
    readonly schedule: boolean
    readonly removed: boolean
  }) => void): () => void
}

function summarizeSchedule(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Scheduled rule'
  const every = typeof entity['every'] === 'string' ? entity['every'] : undefined
  const paused = entity['paused'] === true
  return {
    title,
    ...(every === undefined ? {} : { subtitle: every }),
    badge: paused ? 'paused' : 'active',
    icon: SCHEDULE_KIND,
    statusTone: paused ? 'neutral' : 'success',
    href: `orsus://${SCHEDULE_KIND}/${String(entity.id)}`,
  }
}

function summarizeAutomation(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Automation rule'
  const trigger = typeof entity['trigger'] === 'string' ? entity['trigger'] : undefined
  const enabled = entity['on'] !== false
  return {
    title,
    ...(trigger === undefined ? {} : { subtitle: trigger }),
    badge: enabled ? 'on' : 'off',
    icon: AUTOMATION_KIND,
    statusTone: enabled ? 'success' : 'neutral',
    href: `orsus://${AUTOMATION_KIND}/${String(entity.id)}`,
  }
}

interface CommonCreate {
  readonly id?: string
  readonly title: string
  readonly owner?: string
  readonly project?: string
  readonly instruction?: string
  readonly overlap?: (typeof OVERLAP_POLICY)[number]
  readonly notify?: boolean
  readonly triggerSpec?: Record<string, JsonValue>
  readonly actions?: readonly Record<string, JsonValue>[]
  readonly conditions?: Record<string, JsonValue>
  readonly approveExternal?: boolean
  readonly rev?: number
}

interface CommonPatch {
  readonly title?: string
  readonly owner?: string
  readonly project?: string | null
  readonly instruction?: string | null
  readonly overlap?: (typeof OVERLAP_POLICY)[number] | null
  readonly notify?: boolean | null
  readonly triggerSpec?: Record<string, JsonValue>
  readonly actions?: readonly Record<string, JsonValue>[]
  readonly conditions?: Record<string, JsonValue>
  readonly approveExternal?: boolean
}

const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function normalizeScheduleSpec(spec: Record<string, unknown>): Record<string, unknown> {
  if (typeof spec['everyMinutes'] === 'number') {
    return { kind: 'schedule', everyMinutes: Math.max(1, Math.min(525_600, Math.trunc(spec['everyMinutes']))) }
  }
  // An offset the writer left out stays out, so the engine can read the time in a zone; a stated 0 is UTC.
  const offset = typeof spec['utcOffsetMinutes'] === 'number'
    ? { utcOffsetMinutes: Math.max(-840, Math.min(840, Math.trunc(spec['utcOffsetMinutes']))) }
    : {}
  const zone = typeof spec['timeZone'] === 'string' ? { timeZone: spec['timeZone'] } : {}
  if (typeof spec['cron'] === 'string') {
    return { kind: 'schedule', cron: spec['cron'], ...offset, ...zone }
  }
  const weekly = spec['weekly']
  if (typeof weekly === 'object' && weekly !== null && !Array.isArray(weekly)) {
    const record = weekly as Record<string, unknown>
    const days = Array.isArray(record['days']) ? record['days'].filter((d): d is number => typeof d === 'number') : [1]
    const minute = typeof record['minute'] === 'number' ? Math.max(0, Math.min(1439, Math.trunc(record['minute']))) : 540
    return { kind: 'schedule', weekly: { days: days.length > 0 ? days : [1], minute }, ...offset, ...zone }
  }
  const days = Array.isArray(spec['days']) ? spec['days'].filter((d): d is number => typeof d === 'number') : [1]
  const hour = typeof spec['hour'] === 'number' ? Math.max(0, Math.min(23, Math.trunc(spec['hour']))) : 9
  const minute = typeof spec['minute'] === 'number' ? Math.max(0, Math.min(59, Math.trunc(spec['minute']))) : 0
  return {
    kind: 'schedule',
    weekly: { days: days.length > 0 ? days : [1], minute: hour * 60 + minute },
    ...offset,
    ...zone,
  }
}

/**
 * Read a weekly or cron timing in the editor's zone. A timing that already names a zone or a UTC offset keeps it.
 */
function inZone(timing: Readonly<Record<string, unknown>>, timeZone: string | undefined): Record<string, unknown> {
  const wallClock = timing['weekly'] !== undefined || timing['cron'] !== undefined
  return timeZone === undefined || !wallClock || timing['timeZone'] !== undefined || timing['utcOffsetMinutes'] !== undefined
    ? { ...timing }
    : { ...timing, utcOffsetMinutes: 0, timeZone }
}

function parseScheduleTrigger(every: string, explicit?: Record<string, unknown>, timeZone?: string): Record<string, unknown> {
  if (explicit !== undefined && explicit['kind'] === 'schedule') return inZone(normalizeScheduleSpec(explicit), timeZone)
  const timing = parseScheduleCadence(every)
  if (timing === undefined) {
    throw new WorkspaceActionInvalid({
      key: 'automation.schedule-unparsed',
      params: { detail: `unrecognized schedule '${every}'; use daily, weekdays, weekly days, a day of the month, an interval, or a cron expression` },
    })
  }
  return inZone(timing, timeZone)
}

function parseEventTrigger(trigger: string, explicit?: Record<string, unknown>): Record<string, unknown> {
  if (explicit !== undefined && typeof explicit['kind'] === 'string' && explicit['kind'] !== 'schedule') return explicit
  const trimmed = trigger.trim()
  if (trimmed.startsWith('webhook:')) {
    const hook = trimmed.slice('webhook:'.length).trim() || 'default'
    return { kind: 'webhook', hook }
  }
  if (trimmed === 'chat.message' || trimmed.startsWith('chat.message:')) {
    const channel = trimmed.includes(':') ? trimmed.slice(trimmed.indexOf(':') + 1).trim() : ''
    return channel === '' ? { kind: 'chat.message' } : { kind: 'chat.message', channel }
  }
  if (trimmed === 'record.created' || trimmed === 'comment.created' || trimmed === 'mention') {
    return { kind: trimmed }
  }
  if (trimmed === 'record.status.changed') {
    return { kind: 'record.status.changed' }
  }
  if (trimmed === 'record.due') {
    return { kind: 'record.due', leadMinutes: 60 }
  }
  return { kind: 'webhook', hook: slug(trimmed) || 'event' }
}

function formatTriggerSummary(trigger: Record<string, unknown>): string {
  const kind = typeof trigger['kind'] === 'string' ? trigger['kind'] : 'webhook'
  if (kind === 'schedule') {
    if (typeof trigger['cron'] === 'string') return trigger['cron']
    if (typeof trigger['everyMinutes'] === 'number') {
      const mins = trigger['everyMinutes']
      return mins % 60 === 0 && mins >= 60 ? `Every ${String(mins / 60)}h` : `Every ${String(mins)}m`
    }
    const weekly = typeof trigger['weekly'] === 'object' && trigger['weekly'] !== null && !Array.isArray(trigger['weekly'])
      ? trigger['weekly'] as Record<string, unknown>
      : undefined
    const totalMinute = weekly !== undefined && typeof weekly['minute'] === 'number' ? weekly['minute'] : undefined
    const hourNum = totalMinute !== undefined
      ? Math.floor(totalMinute / 60)
      : typeof trigger['hour'] === 'number' ? trigger['hour'] : 9
    const minuteNum = totalMinute !== undefined
      ? totalMinute % 60
      : typeof trigger['minute'] === 'number' ? trigger['minute'] : 0
    const hour = String(hourNum).padStart(2, '0')
    const minute = String(minuteNum).padStart(2, '0')
    const rawDays = weekly !== undefined ? weekly['days'] : trigger['days']
    const days = Array.isArray(rawDays) ? rawDays.filter((d): d is number => typeof d === 'number') : []
    if (days.length === 7) return `Daily ${hour}:${minute}`
    if (days.length > 0) return `${days.map(d => DAY_NAME[d] ?? 'Mon').join(', ')} ${hour}:${minute}`
    return `Daily ${hour}:${minute}`
  }
  if (kind === 'webhook' && typeof trigger['hook'] === 'string') return `webhook:${trigger['hook']}`
  if (kind === 'integration' && typeof trigger['trigger'] === 'string') return `app:${trigger['trigger']}`
  if (kind === 'chat.message') {
    return typeof trigger['channel'] === 'string' && trigger['channel'] !== '' ? `chat.message:${trigger['channel']}` : 'chat.message'
  }
  return kind
}

function hasExternalAction(actions: readonly Record<string, unknown>[] | undefined): boolean {
  return actions !== undefined && actions.some(a => a['kind'] === 'http' || a['kind'] === 'mcp-call' || a['kind'] === 'a2a-call'
    || a['kind'] === 'app-call')
}

function agentWrite(actor: WorkspaceActor): boolean {
  return actor.kind === 'agent' || actor.agentAuthored === true
}

/**
 * Carry the tool author through operations under a member principal, including project cascades.
 * @param actor - workspace caller.
 * @param actions - actions shown for approval.
 * @param approveExternal - whether the member gave standing approval.
 * @returns the editor passed to the automation engine.
 */
export function automationEditor(
  actor: WorkspaceActor,
  actions?: readonly Record<string, unknown>[],
  approveExternal?: boolean,
): RuleEditor {
  if (agentWrite(actor)) return { principal: actor.id, byAgent: true }
  return approveExternal === true && hasExternalAction(actions)
    ? { principal: actor.id, approveExternal: true }
    : { principal: actor.id }
}

const MAX_WORKSPACE_APPROVAL_CHARS = 8_000

/** Parameters included in workspace approval prompts so a human reviewer sees the full trigger, conditions, and action bodies. */
function ruleApprovalParams(
  actor: WorkspaceActor,
  title: string,
  trigger: Record<string, unknown>,
  conditions: Record<string, unknown> | undefined,
  actions: readonly Record<string, unknown>[],
): Readonly<Record<string, string>> {
  const triggerJson = JSON.stringify(trigger)
  const conditionsJson = conditions === undefined ? undefined : JSON.stringify(conditions)
  const actionsJson = JSON.stringify(actions)
  if (actor.kind === 'agent' && hasExternalAction(actions) && actionsJson.length > MAX_WORKSPACE_APPROVAL_CHARS) {
    throw new WorkspaceActionInvalid({
      key: 'automation.invalid',
      params: { detail: `external actions exceed the ${String(MAX_WORKSPACE_APPROVAL_CHARS)}-character approval limit` },
    })
  }
  return {
    title,
    trigger: triggerJson,
    ...(conditionsJson === undefined ? {} : { conditions: conditionsJson }),
    actions: actionsJson,
  }
}

function normalizeAction(action: Record<string, unknown>, actor: WorkspaceActor, fallbackText: string): Record<string, unknown> {
  if (action['kind'] === 'notify') {
    const rawTo = Array.isArray(action['to']) ? action['to'].filter((p): p is string => typeof p === 'string' && p.length > 0) : []
    const textVal = typeof action['text'] === 'string' && action['text'].trim() !== '' ? action['text'] : fallbackText
    return { kind: 'notify', to: rawTo.length > 0 ? rawTo : [actor.id], text: textVal }
  }
  return { ...action }
}

function synthesizeActions(
  explicit: readonly Record<string, unknown>[] | undefined,
  instruction: string | undefined,
  owner: string | undefined,
  actor: WorkspaceActor,
  title: string,
  tokenBudget: number,
): Record<string, unknown>[] {
  const textBody = (instruction ?? '').trim() || title
  if (explicit !== undefined && explicit.length > 0) {
    return explicit.map(a => normalizeAction(a, actor, textBody))
  }
  if (owner !== undefined && owner !== '' && owner !== actor.id && owner !== 'agent') {
    return [{
      kind: 'ask-resident',
      resident: owner,
      instruction: textBody,
      autonomyCap: 2,
      budgetCap: tokenBudget,
    }]
  }
  return [{
    kind: 'notify',
    to: [actor.id],
    text: textBody,
  }]
}

/** The Space whose members manage the rule; an older page trigger names only its page, which keeps it. */
const spaceOf = (rule: Pick<HostAutomationRuleView, 'scopePage' | 'spaceId'>): string => rule.spaceId ?? rule.scopePage

function ruleOwnerOf(rule: HostAutomationRuleView, metaOwner?: string): string {
  if (metaOwner !== undefined && metaOwner !== '') return metaOwner
  const ask = rule.actions.find(action => action['kind'] === 'ask-resident' && typeof action['resident'] === 'string')
  if (ask !== undefined) return ask['resident'] as string
  return rule.authorizer
}

function ruleInstructionOf(rule: HostAutomationRuleView, metaInstruction?: string): string | undefined {
  if (metaInstruction !== undefined) return metaInstruction
  const ask = rule.actions.find(action => action['kind'] === 'ask-resident' && typeof action['instruction'] === 'string')
  if (ask !== undefined) return ask['instruction'] as string
  const notify = rule.actions.find(action => action['kind'] === 'notify' && typeof action['text'] === 'string')
  if (notify !== undefined) return notify['text'] as string
  return undefined
}

function mapHostRuns(runs: readonly HostAutomationRun[]): (RunLogRecord & { readonly reason?: string })[] {
  return runs.map(run => ({
    id: run.id,
    at: run.startedAt,
    status: run.outcome === 'succeeded' || run.outcome === 'running' ? 'ok' : 'failed',
    outcome: run.outcome,
    by: run.manualBy ?? 'system',
    ...(run.reason === undefined ? {} : { reason: run.reason }),
    ...(run.manualBy === undefined ? {} : { manual: true }),
    ...(run.finishedAt === undefined ? {} : { durationMs: Math.max(0, run.finishedAt - run.startedAt) }),
    receipts: run.receipts.map(receipt => ({
      index: receipt.index,
      kind: receipt.kind,
      status: receipt.status,
      ...(receipt.detail === undefined ? {} : { detail: receipt.detail }),
      ...(receipt.inboxItem === undefined ? {} : { inboxItem: receipt.inboxItem }),
      ...(receipt.durationMs === undefined ? {} : { durationMs: receipt.durationMs }),
      ...(receipt.sessionId === undefined ? {} : { sessionId: receipt.sessionId }),
      ...(receipt.createdPageId === undefined ? {} : { createdPageId: receipt.createdPageId }),
    })),
  }))
}

type RuleUiMeta = Pick<RuleMetaRecord, 'owner' | 'instruction' | 'cadence' | 'cadenceTrigger'>

/* jscpd:ignore-start -- workspace-work and automations do not depend on each other in package.json, so each sorts JSON keys. */
/** JSON with object keys sorted, so equal triggers compare equal whatever order the engine stores them in. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'object' && part !== null && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).toSorted(([a], [b]) => a.localeCompare(b)))
      : part)
}
/* jscpd:ignore-end */

/** The text a rule's timing or event reads as: the stored wording while it still describes the trigger. */
function ruleLabel(rule: HostAutomationRuleView, meta: RuleUiMeta | undefined): string {
  return meta?.cadence !== undefined && meta.cadenceTrigger === canonicalJson(rule.trigger)
    ? meta.cadence
    : formatTriggerSummary(rule.trigger)
}

const HISTORY_LIMIT = 20

/** Start above every cached revision that included only the length of the history page. */
function ruleRev(rule: Pick<HostAutomationRuleView, 'revision'>, runRevision: number): number {
  return rule.revision * 1000 + HISTORY_LIMIT + 1 + runRevision
}

function sanitizeAutomationTitle(
  spaceId: string,
  rawTitle: string,
  owner: string,
  kind: typeof SCHEDULE_KIND | typeof AUTOMATION_KIND,
  resolveRunTitle?: ResolveRunTitlePort,
): string {
  const clean = cleanHumanTitle(rawTitle)
  if (clean !== undefined) return clean
  const resolved = resolveRunTitle?.(spaceId, owner, undefined, undefined, rawTitle)
  if (resolved !== undefined && resolved.trim() !== '' && !isOpaqueId(resolved) && parseUuidPrefixedTitle(resolved) === undefined) {
    return resolved.trim()
  }
  const prefixed = parseUuidPrefixedTitle(rawTitle)
  if (prefixed !== undefined && prefixed.rest !== '' && !isOpaqueId(prefixed.rest) && prefixed.rest.toLowerCase() !== 'run') {
    return prefixed.rest
  }
  const displayOwner = owner.trim() !== '' && !isOpaqueId(owner) ? owner.trim() : 'Agent'
  return `${displayOwner}: ${kind}`
}

function ruleToEntity(
  rule: HostAutomationRuleView,
  runs: readonly HostAutomationRun[],
  meta: RuleUiMeta | undefined,
  resolveRunTitle: ResolveRunTitlePort | undefined,
  version: { rev: number; stats: ReturnType<NonNullable<AutomationsServicePort['stats']>> | undefined },
): WorkspaceEntity {
  const { rev, stats } = version
  const isSchedule = rule.trigger['kind'] === 'schedule'
  const summary = ruleLabel(rule, meta)
  const instruction = ruleInstructionOf(rule, meta?.instruction)
  const overlap = rule.overlap === 'skip' || rule.overlap === 'queue' || rule.overlap === 'allow' ? rule.overlap : 'queue'
  const owner = ruleOwnerOf(rule, meta?.owner)
  const title = sanitizeAutomationTitle(spaceOf(rule), rule.name, owner, isSchedule ? SCHEDULE_KIND : AUTOMATION_KIND, resolveRunTitle)
  const base: Record<string, JsonValue> = {
    id: EntityId(rule.id),
    rev,
    createdAt: rule.createdAt,
    title,
    owner,
    overlap,
    notify: rule.notify ?? true,
    triggerSpec: toJson(rule.trigger),
    actions: toJson(rule.actions),
    conditions: toJson(rule.conditions),
    authorizer: rule.authorizer,
    ...(rule.origin === undefined ? {} : { origin: toJson(rule.origin) }),
    history: toJson(mapHostRuns(runs)),
    ...(stats === undefined ? {} : { runs30d: stats.runs30d }),
    ...(stats?.days === undefined || Object.keys(stats.days).length === 0 ? {} : { runDays: toJson(stats.days) }),
    ...(stats?.lastRun === undefined ? {} : { lastRun: toJson(stats.lastRun) }),
    ...(rule.unavailable === undefined ? {} : { unavailable: rule.unavailable }),
    ...(rule.holds === undefined ? {} : { holds: rule.holds }),
    ...(rule.today === undefined ? {} : { today: toJson(rule.today) }),
    ...(rule.project === undefined ? {} : { project: rule.project }),
    ...(instruction === undefined ? {} : { instruction }),
    ...(isSchedule
      ? { every: summary, paused: !rule.enabled }
      : { trigger: summary, on: rule.enabled }),
  }
  return base as WorkspaceEntity
}

function pageEntities(items: readonly WorkspaceEntity[], filter: EntityFilter): EntityPage {
  const sorted = items.toSorted((a, b) => a.id.localeCompare(b.id))
  const after = filter.cursor
  const rest = after === undefined ? sorted : sorted.filter(row => row.id > after)
  const sliced = rest.slice(0, filter.limit ?? rest.length)
  const last = sliced.at(-1)
  return { items: sliced, nextCursor: last !== undefined && sliced.length < rest.length ? last.id : null }
}

/**
 * Structured error thrown when rolling back automation rule toggles fails after a primary action failure.
 */
export class AutomationCompensationError extends Error {
  /** Action whose cleanup failed (`deleteProject`, `restoreProject`, or `pauseAllAutomations`). */
  readonly action: string
  /** Rule ids left in an unconfirmed state that require manual reconciliation. */
  readonly unresolvedRuleIds: readonly string[]

  /**
   * @param action - failing action name.
   * @param unresolvedRuleIds - automation rule ids whose rollback update failed.
   * @param cause - primary error that triggered compensation.
   */
  constructor(action: string, unresolvedRuleIds: readonly string[], cause: unknown) {
    const primary = cause instanceof Error ? cause.message : String(cause)
    super(
      `${action} failed (${primary}); rollback failed for automation rule(s): ${unresolvedRuleIds.join(', ')}`,
      { cause },
    )
    this.name = 'AutomationCompensationError'
    this.action = action
    this.unresolvedRuleIds = [...unresolvedRuleIds]
  }
}

/** One automation rule toggle recorded for rollback on subsequent failure. */
export interface AutomationToggleEntry {
  /** Rule identifier. */
  readonly id: string
  /** Rule revision returned by the toggle that may need to be reverted. */
  readonly revision: number
}

/**
 * Restore previously toggled automation rules to `enabled`, attempting every entry in LIFO order
 * and collecting ids whose compensating update failed.
 * @param service - automation service managing the rules.
 * @param entries - toggles already committed before the failure.
 * @param enabled - target `enabled` flag to restore.
 * @param principal - acting principal recorded on each compensating update.
 * @returns rule ids whose rollback failed.
 */
export async function compensateAutomationEnabled(
  service: AutomationsServicePort,
  entries: readonly AutomationToggleEntry[],
  enabled: boolean,
  principal: string,
): Promise<string[]> {
  const failedIds: string[] = []
  for (const entry of entries.toReversed()) {
    try {
      await service.update(entry.id, { enabled }, { principal }, entry.revision)
    } catch (_rollbackError: unknown) {
      failedIds.push(entry.id)
    }
  }
  return failedIds
}

function translateHostError(error: unknown): never {
  if (error instanceof WorkspaceActionInvalid) throw error
  const message = error instanceof Error ? error.message : String(error)
  throw new WorkspaceActionInvalid({ key: 'automation.invalid', params: { detail: message } })
}

type RuleKind = typeof SCHEDULE_KIND | typeof AUTOMATION_KIND

const RULE_KEYS = {
  [SCHEDULE_KIND]: {
    notFound: 'schedule.not-found', created: 'schedule.created', updated: 'schedule.updated', deleted: 'schedule.deleted',
  },
  [AUTOMATION_KIND]: {
    notFound: 'automation.not-found', created: 'automation.created', updated: 'automation.updated', deleted: 'automation.deleted',
  },
} as const

/**
 * Register the `schedule` and `automation` kinds and their actions.
 * When `getAutomations` returns a live `ctx.automations` engine, rules and runs bridge directly to it and
 * live run updates are pushed over the workspace change stream via `onRun()`. Otherwise list/get return empty
 * and every action fails loud with `WorkspaceActionInvalid({ key: 'automation.engine-unavailable' })`.
 * @param workspace - workspace domain service.
 * @param domain - open work domain holding `rule_meta`; rules and runs stay in the engine.
 * @param now - clock in epoch milliseconds.
 * @param getAutomations - optional getter returning live `ctx.automations` when mounted.
 * @param resolveRunTitle - optional host port resolving human-readable titles for opaque or UUID-prefixed inputs.
 * @param tokenBudget - total tokens per generated agent action.
 * @returns one disposer that removes every registration.
 */
export function registerAutomations(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  now: () => number,
  getAutomations?: () => AutomationsServicePort | undefined,
  resolveRunTitle?: ResolveRunTitlePort,
  tokenBudget = 65_536,
): () => void {
  const { of: metaOf, save: saveMeta, forget: forgetMeta } = ruleMetaStore(domain)

  const liveEngine = (): AutomationsServicePort | undefined => getAutomations?.()

  // Optional engines without durable counters still deliver every transition while attached.
  const changes = new Map<string, number>()
  const versionOf = (rule: HostAutomationRuleView, engine: AutomationsServicePort | undefined, changed = false) => {
    const stats = engine?.stats?.(rule.id)
    const counter = stats?.runRevision ?? (changes.get(rule.id) ?? 0) + (changed ? 1 : 0)
    if (changed && stats?.runRevision === undefined) changes.set(rule.id, counter)
    return { rev: ruleRev(rule, counter), stats }
  }

  let runUnsubscribe: (() => void) | undefined
  let draftUnsubscribe: (() => void) | undefined
  let subscribedEngine: AutomationsServicePort | undefined
  const ensureRunSubscription = (): void => {
    const engine = liveEngine()
    if (engine === undefined || engine === subscribedEngine) return
    runUnsubscribe?.()
    draftUnsubscribe?.()
    subscribedEngine = engine
    draftUnsubscribe = engine.onDraftChange?.((change) => {
      const kind = change.schedule ? SCHEDULE_KIND : AUTOMATION_KIND
      const counter = engine.stats?.(change.id).runRevision ?? changes.get(change.id) ?? 0
      const rev = ruleRev(change, counter) + (change.removed ? 1 : 0)
      workspace.announce(change.spaceId, [{ kind, id: EntityId(change.id), rev, op: change.removed ? 'drop' : 'put' }])
    })
    runUnsubscribe = engine.onRun((change) => {
      const rule = engine.get(change.ruleId)
      if (rule === undefined) return
      const { rev } = versionOf(rule, engine, true)
      const kind = rule.trigger['kind'] === 'schedule' ? SCHEDULE_KIND : AUTOMATION_KIND
      workspace.announce(spaceOf(rule), [{ kind, id: EntityId(rule.id), rev, op: 'put' }])
    })
  }
  const requireEngine = (): AutomationsServicePort => {
    const engine = liveEngine()
    if (engine === undefined) throw new WorkspaceActionInvalid({ key: 'automation.engine-unavailable' })
    ensureRunSubscription()
    return engine
  }
  ensureRunSubscription()

  const listHostKind = (
    engine: AutomationsServicePort,
    kind: typeof SCHEDULE_KIND | typeof AUTOMATION_KIND,
    filter: EntityFilter,
    actor: WorkspaceActor,
  ): EntityPage => {
    ensureRunSubscription()
    const matching = engine.list(actor.spaceId)
      .filter(rule => (kind === SCHEDULE_KIND) === (rule.trigger['kind'] === 'schedule'))
      .map(rule => ruleToEntity(rule, hostRuns(engine, rule), metaOf(rule), resolveRunTitle, versionOf(rule, engine)))
    return pageEntities(matching, filter)
  }

  const getHostKind = (
    engine: AutomationsServicePort,
    kind: typeof SCHEDULE_KIND | typeof AUTOMATION_KIND,
    entityId: EntityId,
    actor: WorkspaceActor,
  ): WorkspaceEntity | undefined => {
    ensureRunSubscription()
    const rule = engine.get(entityId)
    if (rule === undefined || spaceOf(rule) !== actor.spaceId) return undefined
    if ((kind === SCHEDULE_KIND) !== (rule.trigger['kind'] === 'schedule')) return undefined
    return ruleToEntity(rule, hostRuns(engine, rule), metaOf(rule), resolveRunTitle, versionOf(rule, engine))
  }

  const hostRuns = (engine: AutomationsServicePort, rule: HostAutomationRuleView): readonly HostAutomationRun[] =>
    engine.runs({ ruleId: rule.id, limit: HISTORY_LIMIT })

  const putOutcome = (
    kind: RuleKind,
    rule: HostAutomationRuleView,
    runs: readonly HostAutomationRun[],
  ): { readonly value: WorkspaceEntity; readonly patches: EntityPatch[] } => {
    const entity = ruleToEntity(rule, runs, metaOf(rule), resolveRunTitle, versionOf(rule, liveEngine()))
    return { value: entity, patches: [{ kind, id: entity.id, rev: entity.rev, op: 'put' }] }
  }

  /** The live rule of `kind` in the actor's Space, or the kind's not-found failure. */
  const engineRule = (
    engine: AutomationsServicePort,
    kind: RuleKind,
    ruleId: string,
    actor: WorkspaceActor,
  ): HostAutomationRuleView => {
    ensureRunSubscription()
    const rule = engine.get(ruleId)
    if (rule === undefined || spaceOf(rule) !== actor.spaceId || (rule.trigger['kind'] === 'schedule') !== (kind === SCHEDULE_KIND)) {
      throw new WorkspaceActionInvalid({ key: RULE_KEYS[kind].notFound })
    }
    return rule
  }

  const newRule = (
    actor: WorkspaceActor,
    input: CommonCreate,
    spec: { readonly title: string; readonly trigger: Record<string, unknown>; readonly enabled: boolean },
  ) => ({
    scopePage: actor.spaceId,
    authorizer: actor.id,
    name: spec.title,
    trigger: spec.trigger,
    ...(input.conditions === undefined ? {} : { conditions: input.conditions }),
    actions: synthesizeActions(input.actions, input.instruction, input.owner, actor, spec.title, tokenBudget),
    enabled: !agentWrite(actor) && spec.enabled,
    overlap: input.overlap ?? 'skip',
    ...(input.project === undefined ? {} : { project: input.project }),
    notify: input.notify ?? true,
  })

  const planEngineCreate = (
    kind: RuleKind,
    engine: AutomationsServicePort,
    actor: WorkspaceActor,
    input: CommonCreate,
    spec: {
      readonly title: string
      readonly trigger: Record<string, unknown>
      readonly enabled: boolean
      readonly cadence: string
      readonly inverseAction: string
    },
  ) => {
    const wanted = newRule(actor, input, spec)
    const minted = { id: input.id ?? spec.title }
    const external = hasExternalAction(wanted.actions)
    return {
      get target() { return { kind, id: EntityId(minted.id), label: spec.title } },
      text: { key: RULE_KEYS[kind].created, params: { title: spec.title } },
      ...(external ? { sensitive: true } : {}),
      ask: {
        key: RULE_KEYS[kind].created,
        params: ruleApprovalParams(actor, spec.title, wanted.trigger, wanted.conditions, wanted.actions),
      },
      async apply() {
        let rule: HostAutomationRuleView
        try {
          rule = await engine.create(wanted, automationEditor(actor, wanted.actions, input.approveExternal))
        } catch (error: unknown) {
          translateHostError(error)
        }
        minted.id = rule.id
        await saveMeta(rule, {
          owner: input.owner, instruction: input.instruction,
          cadence: spec.cadence, cadenceTrigger: canonicalJson(rule.trigger),
        })
        return putOutcome(kind, rule, [])
      },
      inverse: () => ({ action: spec.inverseAction, input: { id: minted.id } }),
    }
  }

  const planEngineDuplicate = (
    kind: RuleKind,
    engine: AutomationsServicePort,
    actor: WorkspaceActor,
    ruleId: string,
    inverseAction: string,
  ) => {
    const source = engineRule(engine, kind, ruleId, actor)
    const priorMeta = metaOf(source)
    const copyTitle = `${source.name} (copy)`
    const minted = { id: copyTitle }
    return {
      get target() { return { kind, id: EntityId(minted.id), label: copyTitle } },
      text: { key: RULE_KEYS[kind].created, params: { title: copyTitle } },
      async apply() {
        let rule: HostAutomationRuleView
        try {
          rule = await engine.create({
            scopePage: source.scopePage,
            authorizer: actor.id,
            name: copyTitle,
            trigger: structuredClone(source.trigger),
            conditions: structuredClone(source.conditions),
            actions: structuredClone(source.actions),
            // Duplicates always start paused/disabled so cloning a live rule never double-fires unexpectedly.
            enabled: false,
            overlap: source.overlap ?? 'skip',
            ...(source.project === undefined ? {} : { project: source.project }),
            ...(source.notify === undefined ? {} : { notify: source.notify }),
          }, automationEditor(actor, source.actions, false))
        } catch (error: unknown) {
          translateHostError(error)
        }
        minted.id = rule.id
        if (priorMeta !== undefined) await saveMeta(rule, priorMeta)
        return putOutcome(kind, rule, [])
      },
      inverse: () => ({ action: inverseAction, input: { id: minted.id } }),
    }
  }

  const planEngineUpdate = (
    kind: RuleKind,
    engine: AutomationsServicePort,
    actor: WorkspaceActor,
    ruleId: string,
    patch: CommonPatch,
    trigger: {
      /** The patch's schedule cadence or event trigger text. */
      readonly input: string | undefined
      readonly parse: (trigger: string, explicit?: Record<string, unknown>) => Record<string, unknown>
      /** The editing member's zone, which a schedule saved without one takes on. */
      readonly timeZone?: string | undefined
    },
  ) => {
    const before = engineRule(engine, kind, ruleId, actor)
    const priorMeta = metaOf(before)
    const nextOwner = patch.owner ?? priorMeta?.owner ?? ruleOwnerOf(before)
    const cleanPatchTitle = patch.title === undefined
      ? undefined
      : sanitizeAutomationTitle(actor.spaceId, patch.title, nextOwner, kind, resolveRunTitle)
    const nextTitle = cleanPatchTitle ?? sanitizeAutomationTitle(actor.spaceId, before.name, nextOwner, kind, resolveRunTitle)
    // An editor sends the label it read back unchanged; parsing it again could not restore an offset or event filter.
    const rewritten = trigger.input !== undefined && trigger.input !== ruleLabel(before, priorMeta)
    const zoned = inZone(before.trigger, trigger.timeZone)
    const nextTrigger = patch.triggerSpec !== undefined || rewritten
      ? trigger.parse(trigger.input ?? ruleLabel(before, priorMeta), patch.triggerSpec)
      : canonicalJson(zoned) === canonicalJson(before.trigger) ? undefined : zoned
    const instruction = patch.instruction === undefined ? ruleInstructionOf(before, priorMeta?.instruction) : patch.instruction ?? undefined
    const actionOwner = nextOwner
    const previous = before.actions.find(action => action['kind'] === 'ask-resident')
    const budget = typeof previous?.['budgetCap'] === 'number' ? previous['budgetCap'] : tokenBudget
    const nextActions = patch.actions !== undefined
      ? synthesizeActions(patch.actions, instruction, actionOwner, actor, nextTitle, budget)
      : patch.instruction !== undefined || patch.owner !== undefined
        ? synthesizeActions(undefined, instruction, actionOwner, actor, nextTitle, budget)
        : undefined
    const effectiveActions = nextActions ?? before.actions
    const external = hasExternalAction(effectiveActions)
    return {
      target: { kind, id: EntityId(before.id), label: nextTitle },
      text: { key: RULE_KEYS[kind].updated, params: { title: nextTitle } },
      ...(external ? { sensitive: true } : {}),
      ask: {
        key: RULE_KEYS[kind].updated,
        params: ruleApprovalParams(
          actor,
          nextTitle,
          nextTrigger ?? before.trigger,
          patch.conditions ?? before.conditions,
          effectiveActions,
        ),
      },
      async apply() {
        let updated: HostAutomationRuleView
        try {
          updated = await engine.update(before.id, {
            ...(cleanPatchTitle === undefined ? {} : { name: cleanPatchTitle }),
            ...(nextTrigger === undefined ? {} : { trigger: nextTrigger }),
            ...(patch.conditions === undefined ? {} : { conditions: patch.conditions }),
            ...(nextActions === undefined ? {} : { actions: nextActions }),
            ...(patch.overlap === undefined || patch.overlap === null ? {} : { overlap: patch.overlap }),
            ...(patch.project === undefined ? {} : { project: patch.project }),
            ...(patch.notify === undefined ? {} : { notify: patch.notify }),
          }, automationEditor(actor, nextActions ?? before.actions, patch.approveExternal), before.revision)
        } catch (error: unknown) {
          translateHostError(error)
        }
        await saveMeta(updated, {
          ...priorMeta,
          ...(patch.owner === undefined ? {} : { owner: patch.owner }),
          ...(patch.instruction === undefined ? {} : { instruction: patch.instruction ?? undefined }),
          ...(trigger.input === undefined ? {} : { cadence: trigger.input, cadenceTrigger: canonicalJson(updated.trigger) }),
        })
        return putOutcome(kind, updated, hostRuns(engine, updated))
      },
    }
  }

  const planEngineToggle = (
    kind: RuleKind,
    engine: AutomationsServicePort,
    actor: WorkspaceActor,
    ruleId: string,
    enabled: boolean,
    textKey: string,
    inverse: (before: HostAutomationRuleView) => { readonly action: string; readonly input: Record<string, JsonValue> },
    approveExternal?: boolean,
  ) => {
    const before = engineRule(engine, kind, ruleId, actor)
    const cleanTitle = sanitizeAutomationTitle(
      actor.spaceId, before.name, ruleOwnerOf(before, metaOf(before)?.owner), kind, resolveRunTitle,
    )
    const external = enabled && hasExternalAction(before.actions)
    return {
      target: { kind, id: EntityId(before.id), label: cleanTitle },
      text: { key: textKey, params: { title: cleanTitle } },
      ...(external ? { sensitive: true } : {}),
      ...(enabled
        ? {
          ask: {
            key: textKey,
            params: ruleApprovalParams(actor, cleanTitle, before.trigger, before.conditions, before.actions),
          },
        }
        : {}),
      async apply() {
        try {
          // A member who switches a rule on may approve its outside actions with the same step.
          const editor = automationEditor(actor, before.actions, enabled ? approveExternal : undefined)
          const updated = await engine.update(before.id, { enabled }, editor, before.revision)
          return putOutcome(kind, updated, hostRuns(engine, updated))
        } catch (error: unknown) {
          translateHostError(error)
        }
      },
      inverse: () => inverse(before),
    }
  }

  const planEngineDelete = (kind: RuleKind, engine: AutomationsServicePort, actor: WorkspaceActor, ruleId: string) => {
    const before = engineRule(engine, kind, ruleId, actor)
    const snapshot = ruleToEntity(before, hostRuns(engine, before), metaOf(before), resolveRunTitle, versionOf(before, engine))
    return {
      target: { kind, id: EntityId(before.id), label: before.name },
      text: { key: RULE_KEYS[kind].deleted, params: { title: before.name } },
      async apply() {
        try {
          await engine.remove(before.id, automationEditor(actor), before.revision)
        } catch (error: unknown) {
          translateHostError(error)
        }
        await forgetMeta(before)
        const patches: EntityPatch[] = [{ kind, id: snapshot.id, rev: versionOf(before, engine).rev + 1, op: 'drop' }]
        return { value: snapshot, patches }
      },
    }
  }

  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const textField = sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] })
  const scheduleIdField = sk.entityRef(SCHEDULE_KIND, { aliases: ['scheduleId'] })
  const automationIdField = sk.entityRef(AUTOMATION_KIND, { aliases: ['automationId'] })
  const jsonRecordField = sk.record(sk.json())
  const ownerField = sk.string({ min: 1, max: 120, aliases: ['agent', 'ownerId'] })
  const projectField = sk.entityRef('project', { aliases: ['projectId'] })
  const instructionField = sk.string({ max: 4000, aliases: ['note', 'prompt', 'description'] })
  const overlapField = sk.enum(OVERLAP_POLICY)
  const everyField = sk.string({ trim: true, min: 1, max: 120, aliases: ['cadence', 'cron'] })
  const triggerTextField = sk.string({ trim: true, min: 1, max: 200 })
  const timeZoneField = sk.string({ trim: true, min: 1, max: 100 })

  const scalarDataField: SemanticField<string | number | boolean> = {
    meta: { type: 'string | number | boolean', required: true },
    parse(raw, fieldName) {
      if (typeof raw === 'string' || typeof raw === 'boolean') return { ok: true, value: raw }
      if (typeof raw === 'number' && Number.isFinite(raw)) return { ok: true, value: raw }
      return { ok: false, message: `Field '${fieldName}' must be a string, finite number, or boolean.` }
    },
  }

  const commonCreateFields = {
    id: sk.optional(idStr),
    title: textField,
    owner: sk.optional(ownerField),
    project: sk.optional(projectField),
    instruction: sk.optional(instructionField),
    overlap: sk.optional(overlapField),
    notify: sk.optional(sk.boolean()),
    triggerSpec: sk.optional(jsonRecordField),
    actions: sk.optional(sk.array(jsonRecordField, { max: 20 })),
    conditions: sk.optional(jsonRecordField),
    approveExternal: sk.optional(sk.boolean()),
    rev: sk.optional(sk.number({ int: true, min: 1 })),
  }

  const commonPatchFields = {
    title: sk.optional(textField),
    owner: sk.optional(ownerField),
    project: sk.optional(sk.nullable(projectField)),
    instruction: sk.optional(sk.nullable(instructionField)),
    overlap: sk.optional(sk.nullable(overlapField)),
    notify: sk.optional(sk.nullable(sk.boolean())),
    triggerSpec: sk.optional(jsonRecordField),
    actions: sk.optional(sk.array(jsonRecordField, { max: 20 })),
    conditions: sk.optional(jsonRecordField),
    approveExternal: sk.optional(sk.boolean()),
  }

  const createScheduleInput = sk.object({
    ...commonCreateFields,
    every: everyField,
    paused: sk.optional(sk.boolean()),
    timeZone: sk.optional(timeZoneField),
  }, { description: 'Create a recurring schedule.' })

  const updateScheduleInput = sk.patchEnvelope(
    { id: scheduleIdField },
    { ...commonPatchFields, every: sk.optional(everyField), timeZone: sk.optional(timeZoneField) },
    { description: 'Update fields on a recurring schedule.' },
  )

  const setSchedulePausedInput = sk.object({
    id: scheduleIdField,
    paused: sk.boolean(),
  }, { description: 'Pause or resume a recurring schedule.' })

  const deleteScheduleInput = sk.object({ id: scheduleIdField })

  const createAutomationInput = sk.object({
    ...commonCreateFields,
    trigger: triggerTextField,
    on: sk.optional(sk.boolean({ aliases: ['enabled'] })),
  }, { description: 'Create an event-driven automation rule.' })

  const updateAutomationInput = sk.patchEnvelope(
    { id: automationIdField },
    { ...commonPatchFields, trigger: sk.optional(triggerTextField) },
    { description: 'Update fields on an event-driven automation rule.' },
  )

  const setAutomationOnInput = sk.object({
    id: automationIdField,
    on: sk.boolean({ aliases: ['enabled'] }),
    approveExternal: sk.optional(sk.boolean()),
  }, { description: 'Enable or disable an event-driven automation rule.' })

  const deleteAutomationInput = sk.object({ id: automationIdField })
  const duplicateScheduleInput = sk.object({ id: scheduleIdField }, { description: 'Duplicate a recurring schedule as a paused copy.' })
  const duplicateAutomationInput = sk.object({ id: automationIdField }, { description: 'Duplicate an automation rule as a disabled copy.' })
  const pauseAllInput = sk.object({}, { description: 'Pause every enabled schedule and automation rule in this Space.' })

  const runNowInput = sk.object({
    kind: sk.enum([SCHEDULE_KIND, AUTOMATION_KIND] as const),
    id: sk.entityRef(undefined, { aliases: ['ruleId', 'scheduleId', 'automationId'] }),
    fail: sk.optional(sk.boolean()),
    durationMs: sk.optional(sk.number({ int: true, min: 0 })),
  }, { description: 'Trigger a schedule or automation immediately.' })

  const testAutomationInput = sk.object({
    id: sk.entityRef(AUTOMATION_KIND, { aliases: ['automationId', 'ruleId'] }),
    eventKind: sk.optional(sk.string({ min: 1 })),
    data: sk.optional(sk.record(scalarDataField)),
  }, { description: 'Dry-run an automation rule against a sample event.' })

  const webhookSecretInput = sk.object({ renew: sk.optional(sk.boolean()) }, { description: 'Create the webhook secret of this Space.' })

  const dryRunAutomationInput = sk.object({
    ...commonCreateFields,
    kind: sk.enum([SCHEDULE_KIND, AUTOMATION_KIND] as const),
    every: sk.optional(everyField),
    timeZone: sk.optional(timeZoneField),
    trigger: sk.optional(triggerTextField),
    data: sk.optional(sk.record(scalarDataField)),
  }, { description: 'Check a schedule or an automation that is not stored.' })

  const scheduleLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`schedule:${actor.spaceId}:${input.id}`]
  const automationLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`automation:${actor.spaceId}:${input.id}`]

  const disposers = [
    workspace.registerKind(SCHEDULE_KIND, {
      descriptor: {
        summary: 'Recurring scheduled rule executing prompts or actions on a cadence.',
        searchableFields: ['title', 'every', 'instruction', 'owner', 'project'],
        summarize: summarizeSchedule,
      },
      list: (filter, actor) => {
        const engine = liveEngine()
        return engine === undefined ? { items: [], nextCursor: null } : listHostKind(engine, SCHEDULE_KIND, filter, actor)
      },
      get: (entityId, actor) => {
        const engine = liveEngine()
        return engine === undefined ? undefined : getHostKind(engine, SCHEDULE_KIND, entityId, actor)
      },
    }),
    workspace.registerKind(AUTOMATION_KIND, {
      descriptor: {
        summary: 'Event-driven automation rule triggered by workspace or webhook events.',
        searchableFields: ['title', 'trigger', 'instruction', 'owner', 'project'],
        summarize: summarizeAutomation,
      },
      list: (filter, actor) => {
        const engine = liveEngine()
        return engine === undefined ? { items: [], nextCursor: null } : listHostKind(engine, AUTOMATION_KIND, filter, actor)
      },
      get: (entityId, actor) => {
        const engine = liveEngine()
        return engine === undefined ? undefined : getHostKind(engine, AUTOMATION_KIND, entityId, actor)
      },
    }),
    workspace.registerAction('createSchedule', {
      authority: 'routine',
      kind: SCHEDULE_KIND,
      area: 'work',
      summary: 'Create a recurring schedule.',
      input: createScheduleInput,
      plan(input, actor) {
        const engine = requireEngine()
        const owner = input.owner ?? actor.id
        const cleanTitle = sanitizeAutomationTitle(actor.spaceId, input.title, owner, SCHEDULE_KIND, resolveRunTitle)
        return planEngineCreate(SCHEDULE_KIND, engine, actor, input, {
          title: cleanTitle,
          trigger: parseScheduleTrigger(input.every, input.triggerSpec, input.timeZone),
          enabled: input.paused !== true,
          cadence: input.every,
          inverseAction: 'deleteSchedule',
        })
      },
    }),
    workspace.registerAction('updateSchedule', {
      authority: 'routine',
      kind: SCHEDULE_KIND,
      area: 'work',
      summary: 'Update fields on a recurring schedule.',
      lockKeys: scheduleLock,
      input: updateScheduleInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineUpdate(SCHEDULE_KIND, engine, actor, input.id, input.patch, {
          input: input.patch.every,
          parse: (every, explicit) => parseScheduleTrigger(every, explicit, input.patch.timeZone),
          timeZone: input.patch.timeZone,
        })
      },
    }),
    workspace.registerAction('setSchedulePaused', {
      authority: 'routine',
      kind: SCHEDULE_KIND,
      area: 'work',
      summary: 'Pause or resume a recurring schedule.',
      lockKeys: scheduleLock,
      input: setSchedulePausedInput,
      plan(input, actor) {
        const engine = requireEngine()
        const textKey = input.paused ? 'schedule.paused' : 'schedule.resumed'
        return planEngineToggle(SCHEDULE_KIND, engine, actor, input.id, !input.paused, textKey, before => ({
          action: 'setSchedulePaused', input: { id: before.id, paused: !before.enabled },
        }))
      },
    }),
    workspace.registerAction('deleteSchedule', {
      authority: 'routine',
      kind: SCHEDULE_KIND,
      area: 'work',
      summary: 'Delete a recurring schedule.',
      lockKeys: scheduleLock,
      input: deleteScheduleInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineDelete(SCHEDULE_KIND, engine, actor, input.id)
      },
    }),
    workspace.registerAction('duplicateSchedule', {
      authority: 'routine',
      kind: SCHEDULE_KIND,
      area: 'work',
      summary: 'Duplicate a recurring schedule as a paused copy.',
      lockKeys: scheduleLock,
      input: duplicateScheduleInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineDuplicate(SCHEDULE_KIND, engine, actor, input.id, 'deleteSchedule')
      },
    }),
    workspace.registerAction('createAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Create an event-driven automation rule.',
      input: createAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        const owner = input.owner ?? actor.id
        const cleanTitle = sanitizeAutomationTitle(actor.spaceId, input.title, owner, AUTOMATION_KIND, resolveRunTitle)
        return planEngineCreate(AUTOMATION_KIND, engine, actor, input, {
          title: cleanTitle,
          trigger: parseEventTrigger(input.trigger, input.triggerSpec),
          enabled: input.on ?? true,
          cadence: input.trigger,
          inverseAction: 'deleteAutomation',
        })
      },
    }),
    workspace.registerAction('updateAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Update fields on an event-driven automation rule.',
      lockKeys: automationLock,
      input: updateAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineUpdate(AUTOMATION_KIND, engine, actor, input.id, input.patch, {
          input: input.patch.trigger, parse: parseEventTrigger,
        })
      },
    }),
    workspace.registerAction('setAutomationOn', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Enable or disable an event-driven automation rule.',
      lockKeys: automationLock,
      input: setAutomationOnInput,
      plan(input, actor) {
        const engine = requireEngine()
        const textKey = input.on ? 'automation.enabled' : 'automation.disabled'
        return planEngineToggle(AUTOMATION_KIND, engine, actor, input.id, input.on, textKey, before => ({
          action: 'setAutomationOn', input: { id: before.id, on: before.enabled },
        }), input.approveExternal)
      },
    }),
    workspace.registerAction('deleteAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Delete an event-driven automation rule.',
      lockKeys: automationLock,
      input: deleteAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineDelete(AUTOMATION_KIND, engine, actor, input.id)
      },
    }),
    workspace.registerAction('duplicateAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Duplicate an event-driven automation rule as a disabled copy.',
      lockKeys: automationLock,
      input: duplicateAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        return planEngineDuplicate(AUTOMATION_KIND, engine, actor, input.id, 'deleteAutomation')
      },
    }),
    workspace.registerAction('pauseAllAutomations', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Pause every enabled schedule and automation rule in the current Space.',
      input: pauseAllInput,
      plan(_input, actor) {
        const engine = requireEngine()
        ensureRunSubscription()
        const enabled = engine.list(actor.spaceId).filter(rule => rule.enabled && spaceOf(rule) === actor.spaceId)
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(actor.spaceId), label: actor.spaceId },
          text: { key: 'automation.paused-all', params: { count: enabled.length } },
          async apply() {
            const paused: { readonly rule: HostAutomationRuleView; readonly next: HostAutomationRuleView }[] = []
            try {
              for (const rule of enabled) {
                const next = await engine.update(rule.id, { enabled: false }, automationEditor(actor), rule.revision)
                paused.push({ rule, next })
              }
            } catch (error: unknown) {
              const failedIds = await compensateAutomationEnabled(
                engine,
                paused.map(({ next }) => ({ id: next.id, revision: next.revision })),
                true,
                actor.id,
              )
              if (failedIds.length > 0) {
                throw new AutomationCompensationError('pauseAllAutomations', failedIds, error)
              }
              translateHostError(error)
            }
            const patches: EntityPatch[] = paused.map(({ next }) => {
              const kind = next.trigger['kind'] === 'schedule' ? SCHEDULE_KIND : AUTOMATION_KIND
              const entity = ruleToEntity(next, hostRuns(engine, next), metaOf(next), resolveRunTitle, versionOf(next, engine))
              return { kind, id: entity.id, rev: entity.rev, op: 'put' }
            })
            return { value: { pausedIds: paused.map(entry => entry.next.id), count: paused.length }, patches }
          },
        }
      },
    }),
    workspace.registerAction('runNow', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Manually trigger a schedule or automation immediately.',
      lockKeys: (input, actor) => [`${input.kind}:${actor.spaceId}:${input.id}`],
      input: runNowInput,
      plan(input, actor) {
        const engine = requireEngine()
        const rule = engineRule(engine, input.kind, input.id, actor)
        const cleanTitle = sanitizeAutomationTitle(
          actor.spaceId, rule.name, ruleOwnerOf(rule, metaOf(rule)?.owner), input.kind, resolveRunTitle,
        )
        const external = hasExternalAction(rule.actions)
        return {
          target: { kind: input.kind, id: EntityId(rule.id), label: cleanTitle },
          text: { key: 'run.manual', params: { title: cleanTitle } },
          ...(external ? { sensitive: true } : {}),
          ask: {
            key: 'run.manual',
            params: ruleApprovalParams(actor, cleanTitle, rule.trigger, rule.conditions, rule.actions),
          },
          async apply() {
            try {
              const preview = engine.previewRunNow(rule.id)
              await engine.runNow(rule.id, automationEditor(actor), preview.revision)
              const refreshed = engine.get(rule.id) ?? rule
              return putOutcome(input.kind, refreshed, hostRuns(engine, rule))
            } catch (error: unknown) {
              translateHostError(error)
            }
          },
        }
      },
    }),
    workspace.registerAction('testAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Dry-run an automation rule against a sample event.',
      input: testAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        const rule = engine.get(input.id)
        if (rule === undefined || spaceOf(rule) !== actor.spaceId) {
          throw new WorkspaceActionInvalid({ key: 'automation.not-found' })
        }
        const kind = rule.trigger['kind'] === 'schedule' ? SCHEDULE_KIND : AUTOMATION_KIND
        return {
          silent: true,
          target: { kind, id: EntityId(rule.id), label: rule.name },
          text: { key: 'automation.tested', params: { title: rule.name } },
          apply: () => {
            const sampleKind = input.eventKind ?? (typeof rule.trigger['kind'] === 'string' ? rule.trigger['kind'] : 'webhook')
            const result = engine.test(rule.id, {
              id: opaqueId('test'),
              kind: sampleKind,
              scopePage: rule.scopePage,
              actor: actor.id,
              at: now(),
              trust: 'internal',
              data: input.data ?? {},
            })
            return Promise.resolve({ value: toJson(result), patches: [] })
          },
        }
      },
    }),
    workspace.registerAction('createWebhookSecret', {
      authority: 'sensitive',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Create or replace the secret with which outside programs start webhook automations. People only.',
      input: webhookSecretInput,
      plan(input, actor) {
        const engine = requireEngine()
        // The answer carries the secret, which must reach neither a model nor a Session log.
        if (agentWrite(actor)) throw new WorkspaceActionInvalid({ key: 'automation.secret-people-only' })
        const renew = input.renew === true
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId('webhook-secret'), label: 'Webhook' },
          text: { key: renew ? 'automation.secret-replaced' : 'automation.secret-created' },
          async apply() {
            try {
              const secret = await engine.webhookSecret(actor.spaceId, { principal: actor.id }, renew)
              return { value: { created: secret !== undefined, ...(secret === undefined ? {} : { secret }) }, patches: [] }
            } catch (error: unknown) {
              if (error instanceof Error && 'code' in error && error.code === 'forbidden') throw new WorkspaceActionInvalid({ key: 'people.manager-only' })
              return translateHostError(error)
            }
          },
        }
      },
    }),
    workspace.registerAction('dryRunAutomation', {
      authority: 'routine',
      kind: AUTOMATION_KIND,
      area: 'work',
      summary: 'Check a schedule or an automation that is not stored: whether it would run, and which steps ask first.',
      input: dryRunAutomationInput,
      plan(input, actor) {
        const engine = requireEngine()
        const wanted = newRule(actor, input, {
          title: input.title,
          trigger: input.kind === SCHEDULE_KIND
            ? parseScheduleTrigger(input.every ?? '', input.triggerSpec, input.timeZone)
            : parseEventTrigger(input.trigger ?? '', input.triggerSpec),
          enabled: false,
        })
        return {
          silent: true,
          target: { kind: input.kind, id: EntityId(input.title), label: input.title },
          text: { key: 'automation.tested', params: { title: input.title } },
          async apply() {
            // A schedule starts with the clock, so there is no event to compare.
            const event = input.kind === SCHEDULE_KIND ? undefined : {
              id: opaqueId('test'), kind: wanted.trigger['kind'], scopePage: actor.spaceId, actor: actor.id, at: now(), trust: 'internal', data: input.data ?? {},
            }
            try {
              const tested = await engine.dryRun(wanted, { principal: actor.id }, event)
              const refused = tested.actions.find(action => action.outcome === 'deny')
              return {
                value: toJson({
                  conditionsPassed: tested.conditionsPassed ?? true,
                  wouldRun: tested.actions.filter(action => action.outcome !== 'deny').map(action => action.kind),
                  needsApproval: tested.actions.some(action => action.outcome === 'approval'),
                  ...(refused === undefined ? {} : { refused: refused.detail ?? refused.kind }),
                }),
                patches: [],
              }
            } catch (error: unknown) {
              return translateHostError(error)
            }
          },
        }
      },
    }),
  ]
  return () => {
    runUnsubscribe?.()
    draftUnsubscribe?.()
    for (const dispose of disposers.toReversed()) dispose()
  }
}
