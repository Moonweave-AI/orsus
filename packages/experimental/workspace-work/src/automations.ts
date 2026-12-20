/**
 * The `schedule` and `automation` entity kinds and their actions (`createSchedule`, `updateSchedule`,
 * `setSchedulePaused`, `deleteSchedule`, `createAutomation`, `updateAutomation`, `setAutomationOn`,
 * `deleteAutomation`, `runNow`, and `testAutomation`).
 *
 * Bridges directly to Host `ctx.automations` when mounted, subscribing to `onRun()` for live SSE patches.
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
import { OVERLAP_POLICY, type RunLogRecord } from './schema.ts'

/** Kind name of recurring schedules. */
export const SCHEDULE_KIND = 'schedule'

/** Kind name of event-driven automations. */
export const AUTOMATION_KIND = 'automation'

/** Structural view of one stored rule from `ctx.automations`. */
export interface HostAutomationRuleView {
  readonly id: string
  readonly scopePage: string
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
    editor: { readonly principal: string; readonly approveExternal?: boolean | undefined },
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
    editor: { readonly principal: string; readonly approveExternal?: boolean | undefined },
    expectedRevision?: number,
  ): Promise<HostAutomationRuleView>
  remove(id: string, editor: { readonly principal: string }, expectedRevision?: number): Promise<void>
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
    editor: { readonly principal: string; readonly approveExternal?: boolean | undefined },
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
  runs(query?: { readonly ruleId?: string | undefined; readonly limit?: number | undefined }): readonly HostAutomationRun[]
  onRun(listener: (change: { readonly runId: string; readonly ruleId: string }) => void): () => void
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

const DAY_INDEX: Readonly<Record<string, number>> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
}
const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function normalizeScheduleSpec(spec: Record<string, unknown>): Record<string, unknown> {
  if (typeof spec['everyMinutes'] === 'number') {
    return { kind: 'schedule', everyMinutes: Math.max(1, Math.min(525_600, Math.trunc(spec['everyMinutes']))) }
  }
  const utcOffsetMinutes = typeof spec['utcOffsetMinutes'] === 'number'
    ? Math.max(-840, Math.min(840, Math.trunc(spec['utcOffsetMinutes'])))
    : 0
  if (typeof spec['cron'] === 'string') {
    return { kind: 'schedule', cron: spec['cron'], utcOffsetMinutes }
  }
  const weekly = spec['weekly']
  if (typeof weekly === 'object' && weekly !== null && !Array.isArray(weekly)) {
    const record = weekly as Record<string, unknown>
    const days = Array.isArray(record['days']) ? record['days'].filter((d): d is number => typeof d === 'number') : [1]
    const minute = typeof record['minute'] === 'number' ? Math.max(0, Math.min(1439, Math.trunc(record['minute']))) : 540
    return { kind: 'schedule', weekly: { days: days.length > 0 ? days : [1], minute }, utcOffsetMinutes }
  }
  const days = Array.isArray(spec['days']) ? spec['days'].filter((d): d is number => typeof d === 'number') : [1]
  const hour = typeof spec['hour'] === 'number' ? Math.max(0, Math.min(23, Math.trunc(spec['hour']))) : 9
  const minute = typeof spec['minute'] === 'number' ? Math.max(0, Math.min(59, Math.trunc(spec['minute']))) : 0
  return {
    kind: 'schedule',
    weekly: { days: days.length > 0 ? days : [1], minute: hour * 60 + minute },
    utcOffsetMinutes,
  }
}

function parseScheduleTrigger(every: string, explicit?: Record<string, unknown>): Record<string, unknown> {
  if (explicit !== undefined && explicit['kind'] === 'schedule') return normalizeScheduleSpec(explicit)
  const trimmed = every.trim()
  const fields = trimmed.split(/\s+/u)
  if (fields.length === 5 && fields.every(part => /^[\d*/,-]+$/u.test(part))) {
    return { kind: 'schedule', cron: trimmed, utcOffsetMinutes: 0 }
  }
  const intervalMatch = /^every\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/iu.exec(trimmed)
  if (intervalMatch !== null) {
    const amount = Number(intervalMatch[1])
    const unit = (intervalMatch[2] ?? '').toLowerCase()
    const minutes = unit.startsWith('h') ? amount * 60 : amount
    return { kind: 'schedule', everyMinutes: Math.max(1, Math.min(525_600, minutes)) }
  }
  const timeMatch = /(\d{1,2}):(\d{2})/.exec(trimmed)
  const hour = timeMatch === null ? 9 : Math.min(23, Math.max(0, Number(timeMatch[1])))
  const minute = timeMatch === null ? 0 : Math.min(59, Math.max(0, Number(timeMatch[2])))
  const minuteOfDay = hour * 60 + minute
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('daily') || lower.includes('every day')) {
    return { kind: 'schedule', weekly: { days: [0, 1, 2, 3, 4, 5, 6], minute: minuteOfDay }, utcOffsetMinutes: 0 }
  }
  const days: number[] = []
  for (const [token, idx] of Object.entries(DAY_INDEX)) {
    if (new RegExp(`\\b${token}\\b`, 'i').test(trimmed)) days.push(idx)
  }
  return {
    kind: 'schedule',
    weekly: { days: days.length > 0 ? days.toSorted((a, b) => a - b) : [1], minute: minuteOfDay },
    utcOffsetMinutes: 0,
  }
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
  if (kind === 'chat.message') {
    return typeof trigger['channel'] === 'string' && trigger['channel'] !== '' ? `chat.message:${trigger['channel']}` : 'chat.message'
  }
  return kind
}

function hasExternalAction(actions: readonly Record<string, unknown>[] | undefined): boolean {
  return actions !== undefined && actions.some(a => a['kind'] === 'http' || a['kind'] === 'mcp-call' || a['kind'] === 'a2a-call')
}

function editorOptions(
  actor: WorkspaceActor,
  actions: readonly Record<string, unknown>[] | undefined,
  approveExternal: boolean | undefined,
): { readonly principal: string; readonly approveExternal?: boolean } {
  return (approveExternal ?? true) && hasExternalAction(actions)
    ? { principal: actor.id, approveExternal: true }
    : { principal: actor.id }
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
      budgetCap: 1,
    }]
  }
  return [{
    kind: 'notify',
    to: [actor.id],
    text: textBody,
  }]
}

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

function mapHostRuns(runs: readonly HostAutomationRun[]): RunLogRecord[] {
  return runs.map(run => ({
    id: run.id,
    at: run.startedAt,
    status: run.outcome === 'succeeded' || run.outcome === 'running' ? 'ok' : 'failed',
    outcome: run.outcome,
    by: run.manualBy ?? 'system',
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

interface RuleUiMeta {
  readonly owner?: string | undefined
  readonly instruction?: string | undefined
  readonly cadence?: string | undefined
}

function ruleRev(rule: HostAutomationRuleView, runCount: number): number {
  return rule.revision * 1000 + runCount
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
  resolveRunTitle?: ResolveRunTitlePort,
): WorkspaceEntity {
  const isSchedule = rule.trigger['kind'] === 'schedule'
  const summary = meta?.cadence ?? formatTriggerSummary(rule.trigger)
  const instruction = ruleInstructionOf(rule, meta?.instruction)
  const overlap = rule.overlap === 'skip' || rule.overlap === 'queue' || rule.overlap === 'allow' ? rule.overlap : 'queue'
  const owner = ruleOwnerOf(rule, meta?.owner)
  const title = sanitizeAutomationTitle(rule.scopePage, rule.name, owner, isSchedule ? SCHEDULE_KIND : AUTOMATION_KIND, resolveRunTitle)
  const base: Record<string, JsonValue> = {
    id: EntityId(rule.id),
    rev: ruleRev(rule, runs.length),
    title,
    owner,
    overlap,
    notify: rule.notify ?? true,
    triggerSpec: toJson(rule.trigger),
    actions: toJson(rule.actions),
    history: toJson(mapHostRuns(runs)),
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
 * @param _domain - retained for caller compatibility; this bridge never reads or writes local rule tables.
 * @param now - clock in epoch milliseconds.
 * @param getAutomations - optional getter returning live `ctx.automations` when mounted.
 * @param resolveRunTitle - optional host port resolving human-readable titles for opaque or UUID-prefixed inputs.
 * @returns one disposer that removes every registration.
 */
export function registerAutomations(
  workspace: WorkspaceDomainService,
  _domain: WorkDomain,
  now: () => number,
  getAutomations?: () => AutomationsServicePort | undefined,
  resolveRunTitle?: ResolveRunTitlePort,
): () => void {
  const metaByRule = new Map<string, RuleUiMeta>()

  const liveEngine = (): AutomationsServicePort | undefined => getAutomations?.()

  let runUnsubscribe: (() => void) | undefined
  let subscribedEngine: AutomationsServicePort | undefined
  const ensureRunSubscription = (): void => {
    const engine = liveEngine()
    if (engine === undefined || engine === subscribedEngine) return
    runUnsubscribe?.()
    subscribedEngine = engine
    runUnsubscribe = engine.onRun((change) => {
      const rule = engine.get(change.ruleId)
      if (rule === undefined) return
      const runs = engine.runs({ ruleId: rule.id, limit: 20 })
      const kind = rule.trigger['kind'] === 'schedule' ? SCHEDULE_KIND : AUTOMATION_KIND
      workspace.announce(rule.scopePage, [{ kind, id: EntityId(rule.id), rev: ruleRev(rule, runs.length), op: 'put' }])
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
      .map(rule => ruleToEntity(rule, engine.runs({ ruleId: rule.id, limit: 20 }), metaByRule.get(rule.id), resolveRunTitle))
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
    if (rule === undefined || rule.scopePage !== actor.spaceId) return undefined
    if ((kind === SCHEDULE_KIND) !== (rule.trigger['kind'] === 'schedule')) return undefined
    return ruleToEntity(rule, engine.runs({ ruleId: rule.id, limit: 20 }), metaByRule.get(rule.id), resolveRunTitle)
  }

  const hostRuns = (engine: AutomationsServicePort, rule: HostAutomationRuleView): readonly HostAutomationRun[] =>
    engine.runs({ ruleId: rule.id, limit: 20 })

  const putOutcome = (
    kind: RuleKind,
    rule: HostAutomationRuleView,
    runs: readonly HostAutomationRun[],
  ): { readonly value: WorkspaceEntity; readonly patches: EntityPatch[] } => {
    const entity = ruleToEntity(rule, runs, metaByRule.get(rule.id), resolveRunTitle)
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
    if (rule === undefined || rule.scopePage !== actor.spaceId || (rule.trigger['kind'] === 'schedule') !== (kind === SCHEDULE_KIND)) {
      throw new WorkspaceActionInvalid({ key: RULE_KEYS[kind].notFound })
    }
    return rule
  }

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
    const actions = synthesizeActions(input.actions, input.instruction, input.owner, actor, spec.title)
    const minted = { id: input.id ?? spec.title }
    return {
      get target() { return { kind, id: EntityId(minted.id), label: spec.title } },
      text: { key: RULE_KEYS[kind].created, params: { title: spec.title } },
      async apply() {
        try {
          const rule = await engine.create({
            scopePage: actor.spaceId,
            authorizer: actor.id,
            name: spec.title,
            trigger: spec.trigger,
            ...(input.conditions === undefined ? {} : { conditions: input.conditions }),
            actions,
            enabled: spec.enabled,
            overlap: input.overlap ?? 'skip',
            ...(input.project === undefined ? {} : { project: input.project }),
            notify: input.notify ?? true,
          }, editorOptions(actor, actions, input.approveExternal))
          minted.id = rule.id
          metaByRule.set(rule.id, {
            owner: input.owner, instruction: input.instruction, cadence: spec.cadence,
          })
          return putOutcome(kind, rule, [])
        } catch (error: unknown) {
          translateHostError(error)
        }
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
    const priorMeta = metaByRule.get(source.id)
    const copyTitle = `${source.name} (copy)`
    const minted = { id: copyTitle }
    return {
      get target() { return { kind, id: EntityId(minted.id), label: copyTitle } },
      text: { key: RULE_KEYS[kind].created, params: { title: copyTitle } },
      async apply() {
        try {
          const rule = await engine.create({
            scopePage: actor.spaceId,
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
          }, editorOptions(actor, source.actions, true))
          minted.id = rule.id
          if (priorMeta !== undefined) metaByRule.set(rule.id, { ...priorMeta })
          return putOutcome(kind, rule, [])
        } catch (error: unknown) {
          translateHostError(error)
        }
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
    },
  ) => {
    const before = engineRule(engine, kind, ruleId, actor)
    const priorMeta = metaByRule.get(before.id)
    const nextOwner = patch.owner ?? priorMeta?.owner ?? ruleOwnerOf(before)
    const cleanPatchTitle = patch.title === undefined
      ? undefined
      : sanitizeAutomationTitle(actor.spaceId, patch.title, nextOwner, kind, resolveRunTitle)
    const nextTitle = cleanPatchTitle ?? sanitizeAutomationTitle(actor.spaceId, before.name, nextOwner, kind, resolveRunTitle)
    const nextTrigger = patch.triggerSpec !== undefined || trigger.input !== undefined
      ? trigger.parse(trigger.input ?? priorMeta?.cadence ?? formatTriggerSummary(before.trigger), patch.triggerSpec)
      : undefined
    const instruction = patch.instruction ?? undefined
    const actionOwner = patch.owner ?? priorMeta?.owner
    const nextActions = patch.actions !== undefined
      ? synthesizeActions(patch.actions, instruction, actionOwner, actor, nextTitle)
      : patch.instruction !== undefined || patch.owner !== undefined
        ? synthesizeActions(undefined, instruction, actionOwner, actor, nextTitle)
        : undefined
    return {
      target: { kind, id: EntityId(before.id), label: nextTitle },
      text: { key: RULE_KEYS[kind].updated, params: { title: nextTitle } },
      async apply() {
        try {
          const updated = await engine.update(before.id, {
            ...(cleanPatchTitle === undefined ? {} : { name: cleanPatchTitle }),
            ...(nextTrigger === undefined ? {} : { trigger: nextTrigger }),
            ...(patch.conditions === undefined ? {} : { conditions: patch.conditions }),
            ...(nextActions === undefined ? {} : { actions: nextActions }),
            ...(patch.overlap === undefined || patch.overlap === null ? {} : { overlap: patch.overlap }),
            ...(patch.project === undefined ? {} : { project: patch.project }),
            ...(patch.notify === undefined ? {} : { notify: patch.notify }),
          }, editorOptions(actor, nextActions ?? before.actions, patch.approveExternal), before.revision)
          metaByRule.set(before.id, {
            ...priorMeta,
            ...(patch.owner === undefined ? {} : { owner: patch.owner }),
            ...(patch.instruction === undefined ? {} : { instruction: patch.instruction ?? undefined }),
            ...(trigger.input === undefined ? {} : { cadence: trigger.input }),
          })
          return putOutcome(kind, updated, hostRuns(engine, updated))
        } catch (error: unknown) {
          translateHostError(error)
        }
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
  ) => {
    const before = engineRule(engine, kind, ruleId, actor)
    const cleanTitle = sanitizeAutomationTitle(
      actor.spaceId, before.name, ruleOwnerOf(before, metaByRule.get(before.id)?.owner), kind, resolveRunTitle,
    )
    return {
      target: { kind, id: EntityId(before.id), label: cleanTitle },
      text: { key: textKey, params: { title: cleanTitle } },
      async apply() {
        try {
          const updated = await engine.update(before.id, { enabled }, { principal: actor.id }, before.revision)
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
    const snapshot = ruleToEntity(before, hostRuns(engine, before), metaByRule.get(before.id), resolveRunTitle)
    return {
      target: { kind, id: EntityId(before.id), label: before.name },
      text: { key: RULE_KEYS[kind].deleted, params: { title: before.name } },
      async apply() {
        try {
          await engine.remove(before.id, { principal: actor.id }, before.revision)
          metaByRule.delete(before.id)
          const patches: EntityPatch[] = [{ kind, id: snapshot.id, rev: snapshot.rev + 1, op: 'drop' }]
          return { value: snapshot, patches }
        } catch (error: unknown) {
          translateHostError(error)
        }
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
  }, { description: 'Create a recurring schedule.' })

  const updateScheduleInput = sk.patchEnvelope(
    { id: scheduleIdField },
    { ...commonPatchFields, every: sk.optional(everyField) },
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
          trigger: parseScheduleTrigger(input.every, input.triggerSpec),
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
          input: input.patch.every, parse: parseScheduleTrigger,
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
        }))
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
        const enabled = engine.list(actor.spaceId).filter(rule => rule.scopePage === actor.spaceId && rule.enabled)
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(actor.spaceId), label: actor.spaceId },
          text: { key: 'automation.paused-all', params: { count: enabled.length } },
          async apply() {
            const paused: { readonly rule: HostAutomationRuleView; readonly next: HostAutomationRuleView }[] = []
            try {
              for (const rule of enabled) {
                const next = await engine.update(rule.id, { enabled: false }, { principal: actor.id }, rule.revision)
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
              const entity = ruleToEntity(next, hostRuns(engine, next), metaByRule.get(next.id), resolveRunTitle)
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
          actor.spaceId, rule.name, ruleOwnerOf(rule, metaByRule.get(rule.id)?.owner), input.kind, resolveRunTitle,
        )
        return {
          target: { kind: input.kind, id: EntityId(rule.id), label: cleanTitle },
          text: { key: 'run.manual', params: { title: cleanTitle } },
          async apply() {
            try {
              const preview = engine.previewRunNow(rule.id)
              await engine.runNow(rule.id, { principal: actor.id, approveExternal: true }, preview.revision)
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
        if (rule === undefined || rule.scopePage !== actor.spaceId) {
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
              scopePage: actor.spaceId,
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
  ]
  return () => {
    runUnsubscribe?.()
    for (const dispose of disposers.toReversed()) dispose()
  }
}
