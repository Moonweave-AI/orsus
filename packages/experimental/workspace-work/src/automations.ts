/**
 * The `schedule` and `automation` entity kinds and their actions (`createSchedule`, `updateSchedule`,
 * `setSchedulePaused`, `deleteSchedule`, `createAutomation`, `updateAutomation`, `setAutomationOn`,
 * `deleteAutomation`, `runNow`, and `testAutomation`).
 *
 * Bridges directly to Host `ctx.automations` when mounted, subscribing to `onRun()` for live SSE patches,
 * and falls back to the local work storage domain tables when `ctx.automations` is unmounted (unit tests).
 * @module @moonweaveai/dsh-experimental-workspace-work/automations
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import {
  EntityId, WorkspaceActionInvalid, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { opaqueId, slug } from './ids.ts'
import { ACCESS, Changes, adapterOf, applyPatch, entityOf, ownRow, toJson, undoPatch, type WorkDomain } from './kernel.ts'
import { cleanHumanTitle, isOpaqueId, parseUuidPrefixedTitle, type ResolveRunTitlePort } from './runs.ts'
import { OVERLAP_POLICY, jsonRecordSchema, type AutomationRecord, type RunLogRecord, type ScheduleRecord } from './schema.ts'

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

const id = z.string().min(1).max(120)
const text = z.string().trim().min(1).max(200)
const idInput = z.object({ id })

const triggerSpecSchema = jsonRecordSchema
const actionSpecSchema = jsonRecordSchema
const conditionSpecSchema = jsonRecordSchema

const commonCreateFields = {
  id: id.optional(),
  title: text,
  owner: id.optional(),
  project: id.optional(),
  instruction: z.string().max(4000).optional(),
  overlap: z.enum(OVERLAP_POLICY).optional(),
  notify: z.boolean().optional(),
  triggerSpec: triggerSpecSchema.optional(),
  actions: z.array(actionSpecSchema).max(20).optional(),
  conditions: conditionSpecSchema.optional(),
  approveExternal: z.boolean().optional(),
  rev: z.number().int().positive().optional(),
}

const commonPatchFields = {
  title: text.optional(),
  owner: id.optional(),
  project: id.nullable().optional(),
  instruction: z.string().max(4000).nullable().optional(),
  overlap: z.enum(OVERLAP_POLICY).nullable().optional(),
  notify: z.boolean().nullable().optional(),
  triggerSpec: triggerSpecSchema.optional(),
  actions: z.array(actionSpecSchema).max(20).optional(),
  conditions: conditionSpecSchema.optional(),
  approveExternal: z.boolean().optional(),
}

function optionalAutomationFields(source: {
  readonly project?: string | undefined
  readonly instruction?: string | undefined
  readonly overlap?: (typeof OVERLAP_POLICY)[number] | undefined
  readonly notify?: boolean | undefined
  readonly triggerSpec?: Record<string, JsonValue> | undefined
  readonly actions?: readonly Record<string, JsonValue>[] | undefined
}): {
  readonly project?: string
  readonly instruction?: string
  readonly overlap?: (typeof OVERLAP_POLICY)[number]
  readonly notify?: boolean
  readonly triggerSpec?: Record<string, JsonValue>
  readonly actions?: Record<string, JsonValue>[]
} {
  return {
    ...(source.project === undefined ? {} : { project: source.project }),
    ...(source.instruction === undefined ? {} : { instruction: source.instruction }),
    ...(source.overlap === undefined ? {} : { overlap: source.overlap }),
    ...(source.notify === undefined ? {} : { notify: source.notify }),
    ...(source.triggerSpec === undefined ? {} : { triggerSpec: source.triggerSpec }),
    ...(source.actions === undefined ? {} : { actions: [...source.actions] }),
  }
}

const createScheduleInput = z.object({
  ...commonCreateFields,
  every: z.string().trim().min(1).max(120),
  paused: z.boolean().optional(),
})
const updateScheduleInput = z.object({
  id,
  patch: z.object({ ...commonPatchFields, every: z.string().trim().min(1).max(120).optional() }),
})
const setSchedulePausedInput = z.object({ id, paused: z.boolean() })

const createAutomationInput = z.object({
  ...commonCreateFields,
  trigger: text,
  on: z.boolean().optional(),
})
const updateAutomationInput = z.object({
  id,
  patch: z.object({ ...commonPatchFields, trigger: text.optional() }),
})
const setAutomationOnInput = z.object({ id, on: z.boolean() })
const runNowInput = z.object({
  kind: z.enum([SCHEDULE_KIND, AUTOMATION_KIND]),
  id,
  fail: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})
const testAutomationInput = z.object({
  id,
  eventKind: z.string().min(1).optional(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})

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
  readonly project?: string | undefined
  readonly instruction?: string | undefined
  readonly notify?: boolean | undefined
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
    notify: meta?.notify ?? true,
    triggerSpec: toJson(rule.trigger),
    actions: toJson(rule.actions),
    history: toJson(mapHostRuns(runs)),
    ...(meta?.project === undefined ? {} : { project: meta.project }),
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

function translateHostError(error: unknown): never {
  if (error instanceof WorkspaceActionInvalid) throw error
  const message = error instanceof Error ? error.message : String(error)
  throw new WorkspaceActionInvalid({ key: 'automation.invalid', params: { detail: message } })
}

/**
 * Register the `schedule` and `automation` kinds and their actions.
 * When `getAutomations` returns a live `ctx.automations` engine, rules and runs bridge directly to it and
 * live run updates are pushed over the workspace change stream via `onRun()`. Otherwise falls back to
 * the local work storage domain tables.
 * @param workspace - workspace domain service.
 * @param domain - open work storage domain.
 * @param now - clock in epoch milliseconds.
 * @param getAutomations - optional getter returning live `ctx.automations` when mounted.
 * @param resolveRunTitle - optional host port resolving human-readable titles for opaque or UUID-prefixed inputs.
 * @returns one disposer that removes every registration.
 */
export function registerAutomations(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  now: () => number,
  getAutomations?: () => AutomationsServicePort | undefined,
  resolveRunTitle?: ResolveRunTitlePort,
): () => void {
  const metaByRule = new Map<string, RuleUiMeta>()
  const localScheduleAdapter = adapterOf(domain, ACCESS.schedule)
  const localAutomationAdapter = adapterOf(domain, ACCESS.automation)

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

  const disposers = [
    workspace.registerKind(SCHEDULE_KIND, {
      list: (filter, actor) => {
        const engine = liveEngine()
        return engine === undefined ? localScheduleAdapter.list(filter, actor) : listHostKind(engine, SCHEDULE_KIND, filter, actor)
      },
      get: (entityId, actor) => {
        const engine = liveEngine()
        return engine === undefined ? localScheduleAdapter.get(entityId, actor) : getHostKind(engine, SCHEDULE_KIND, entityId, actor)
      },
    }),
    workspace.registerKind(AUTOMATION_KIND, {
      list: (filter, actor) => {
        const engine = liveEngine()
        return engine === undefined ? localAutomationAdapter.list(filter, actor) : listHostKind(engine, AUTOMATION_KIND, filter, actor)
      },
      get: (entityId, actor) => {
        const engine = liveEngine()
        return engine === undefined ? localAutomationAdapter.get(entityId, actor) : getHostKind(engine, AUTOMATION_KIND, entityId, actor)
      },
    }),
    workspace.registerAction('createSchedule', {
      authority: 'routine',
      input: createScheduleInput,
      plan(input, actor) {
        const engine = liveEngine()
        const owner = input.owner ?? actor.id
        const cleanTitle = sanitizeAutomationTitle(actor.spaceId, input.title, owner, SCHEDULE_KIND, resolveRunTitle)
        if (engine !== undefined) {
          ensureRunSubscription()
          const trigger = parseScheduleTrigger(input.every, input.triggerSpec)
          const actions = synthesizeActions(input.actions, input.instruction, input.owner, actor, cleanTitle)
          const minted = { id: input.id ?? cleanTitle }
          return {
            get target() { return { kind: SCHEDULE_KIND, id: EntityId(minted.id), label: cleanTitle } },
            text: { key: 'schedule.created', params: { title: cleanTitle } },
            async apply() {
              try {
                const rule = await engine.create({
                  scopePage: actor.spaceId,
                  authorizer: actor.id,
                  name: cleanTitle,
                  trigger,
                  ...(input.conditions === undefined ? {} : { conditions: input.conditions }),
                  actions,
                  enabled: input.paused !== true,
                  overlap: input.overlap ?? 'skip',
                }, editorOptions(actor, actions, input.approveExternal))
                minted.id = rule.id
                metaByRule.set(rule.id, {
                  owner: input.owner, project: input.project, instruction: input.instruction,
                  notify: input.notify ?? true, cadence: input.every,
                })
                const entity = ruleToEntity(rule, [], metaByRule.get(rule.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: SCHEDULE_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
            inverse: () => ({ action: 'deleteSchedule', input: { id: minted.id } }),
          }
        }
        const schedId = input.id ?? opaqueId('sc')
        if (ACCESS.schedule.get(domain, schedId) !== undefined) throw new WorkspaceActionInvalid({ key: 'schedule.exists' })
        const row: ScheduleRecord = {
          id: schedId,
          spaceId: actor.spaceId,
          title: cleanTitle,
          owner,
          every: input.every,
          paused: input.paused ?? false,
          rev: input.rev ?? 1,
          ...optionalAutomationFields(input),
        }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(schedId), label: row.title },
          text: { key: 'schedule.created', params: { title: row.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, undefined, row).apply(entityOf(row)),
          inverse: () => ({ action: 'deleteSchedule', input: { id: schedId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createScheduleInput>, WorkspaceEntity>),
    workspace.registerAction('updateSchedule', {
      authority: 'routine',
      input: updateScheduleInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] !== 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'schedule.not-found' })
          }
          const priorMeta = metaByRule.get(before.id)
          const nextOwner = input.patch.owner ?? priorMeta?.owner ?? ruleOwnerOf(before)
          const cleanPatchTitle = input.patch.title === undefined
            ? undefined
            : sanitizeAutomationTitle(actor.spaceId, input.patch.title, nextOwner, SCHEDULE_KIND, resolveRunTitle)
          const nextTitle = cleanPatchTitle
            ?? sanitizeAutomationTitle(actor.spaceId, before.name, nextOwner, SCHEDULE_KIND, resolveRunTitle)
          const nextTrigger = input.patch.triggerSpec !== undefined || input.patch.every !== undefined
            ? parseScheduleTrigger(input.patch.every ?? priorMeta?.cadence ?? formatTriggerSummary(before.trigger), input.patch.triggerSpec)
            : undefined
          const nextActions = input.patch.actions !== undefined
            ? synthesizeActions(
              input.patch.actions, input.patch.instruction ?? undefined, input.patch.owner ?? priorMeta?.owner, actor, nextTitle,
            )
            : input.patch.instruction !== undefined || input.patch.owner !== undefined
              ? synthesizeActions(undefined, input.patch.instruction ?? undefined, input.patch.owner ?? priorMeta?.owner, actor, nextTitle)
              : undefined
          return {
            target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: nextTitle },
            text: { key: 'schedule.updated', params: { title: nextTitle } },
            async apply() {
              try {
                const updated = await engine.update(before.id, {
                  ...(cleanPatchTitle === undefined ? {} : { name: cleanPatchTitle }),
                  ...(nextTrigger === undefined ? {} : { trigger: nextTrigger }),
                  ...(input.patch.conditions === undefined ? {} : { conditions: input.patch.conditions }),
                  ...(nextActions === undefined ? {} : { actions: nextActions }),
                  ...(input.patch.overlap === undefined || input.patch.overlap === null ? {} : { overlap: input.patch.overlap }),
                }, editorOptions(actor, nextActions ?? before.actions, input.patch.approveExternal), before.revision)
                metaByRule.set(before.id, {
                  ...priorMeta,
                  ...(input.patch.owner === undefined ? {} : { owner: input.patch.owner }),
                  ...(input.patch.project === undefined ? {} : { project: input.patch.project ?? undefined }),
                  ...(input.patch.instruction === undefined ? {} : { instruction: input.patch.instruction ?? undefined }),
                  ...(input.patch.notify === undefined ? {} : { notify: input.patch.notify ?? undefined }),
                  ...(input.patch.every === undefined ? {} : { cadence: input.patch.every }),
                })
                const runs = engine.runs({ ruleId: updated.id, limit: 20 })
                const entity = ruleToEntity(updated, runs, metaByRule.get(updated.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: SCHEDULE_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
          }
        }
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        const nextOwner = input.patch.owner ?? before.owner
        const patch = input.patch.title === undefined
          ? input.patch
          : { ...input.patch, title: sanitizeAutomationTitle(actor.spaceId, input.patch.title, nextOwner, SCHEDULE_KIND, resolveRunTitle) }
        const after: ScheduleRecord = { ...applyPatch(before, patch), rev: before.rev + 1 }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: after.title },
          text: { key: 'schedule.updated', params: { title: after.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'updateSchedule', input: { id: before.id, patch: undoPatch(before, patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateScheduleInput>, WorkspaceEntity>),
    workspace.registerAction('setSchedulePaused', {
      authority: 'routine',
      input: setSchedulePausedInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] !== 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'schedule.not-found' })
          }
          const cleanTitle = sanitizeAutomationTitle(
            actor.spaceId, before.name, ruleOwnerOf(before, metaByRule.get(before.id)?.owner), SCHEDULE_KIND, resolveRunTitle,
          )
          return {
            target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: cleanTitle },
            text: { key: input.paused ? 'schedule.paused' : 'schedule.resumed', params: { title: cleanTitle } },
            async apply() {
              try {
                const updated = await engine.update(before.id, { enabled: !input.paused }, { principal: actor.id }, before.revision)
                const runs = engine.runs({ ruleId: updated.id, limit: 20 })
                const entity = ruleToEntity(updated, runs, metaByRule.get(updated.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: SCHEDULE_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
            inverse: () => ({ action: 'setSchedulePaused', input: { id: before.id, paused: !before.enabled } }),
          }
        }
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        const { pausedBy: _pausedBy, ...bare } = before
        const after: ScheduleRecord = {
          ...bare,
          paused: input.paused,
          ...(input.paused ? { pausedBy: 'user' as const } : {}),
          rev: before.rev + 1,
        }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.title },
          text: { key: input.paused ? 'schedule.paused' : 'schedule.resumed', params: { title: before.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'setSchedulePaused', input: { id: before.id, paused: before.paused } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setSchedulePausedInput>, WorkspaceEntity>),
    workspace.registerAction('deleteSchedule', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] !== 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'schedule.not-found' })
          }
          const runs = engine.runs({ ruleId: before.id, limit: 20 })
          const snapshot = ruleToEntity(before, runs, metaByRule.get(before.id), resolveRunTitle)
          return {
            target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.name },
            text: { key: 'schedule.deleted', params: { title: before.name } },
            async apply() {
              try {
                await engine.remove(before.id, { principal: actor.id }, before.revision)
                metaByRule.delete(before.id)
                return { value: snapshot, patches: [{ kind: SCHEDULE_KIND, id: snapshot.id, rev: snapshot.rev + 1, op: 'drop' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
          }
        }
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'schedule.deleted', params: { title: before.title } },
          apply: () => new Changes(domain).removing(SCHEDULE_KIND, ACCESS.schedule, before).apply(entityOf(before)),
          inverse: () => ({
            action: 'createSchedule',
            input: {
              id: before.id, title: before.title, owner: before.owner, every: before.every, paused: before.paused, rev: before.rev + 2,
              ...optionalAutomationFields(before),
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, WorkspaceEntity>),
    workspace.registerAction('createAutomation', {
      authority: 'routine',
      input: createAutomationInput,
      plan(input, actor) {
        const engine = liveEngine()
        const owner = input.owner ?? actor.id
        const cleanTitle = sanitizeAutomationTitle(actor.spaceId, input.title, owner, AUTOMATION_KIND, resolveRunTitle)
        if (engine !== undefined) {
          ensureRunSubscription()
          const trigger = parseEventTrigger(input.trigger, input.triggerSpec)
          const actions = synthesizeActions(input.actions, input.instruction, input.owner, actor, cleanTitle)
          const minted = { id: input.id ?? cleanTitle }
          return {
            get target() { return { kind: AUTOMATION_KIND, id: EntityId(minted.id), label: cleanTitle } },
            text: { key: 'automation.created', params: { title: cleanTitle } },
            async apply() {
              try {
                const rule = await engine.create({
                  scopePage: actor.spaceId,
                  authorizer: actor.id,
                  name: cleanTitle,
                  trigger,
                  ...(input.conditions === undefined ? {} : { conditions: input.conditions }),
                  actions,
                  enabled: input.on ?? true,
                  overlap: input.overlap ?? 'skip',
                }, editorOptions(actor, actions, input.approveExternal))
                minted.id = rule.id
                metaByRule.set(rule.id, {
                  owner: input.owner, project: input.project, instruction: input.instruction,
                  notify: input.notify ?? true, cadence: input.trigger,
                })
                const entity = ruleToEntity(rule, [], metaByRule.get(rule.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: AUTOMATION_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
            inverse: () => ({ action: 'deleteAutomation', input: { id: minted.id } }),
          }
        }
        const autoId = input.id ?? opaqueId('au')
        if (ACCESS.automation.get(domain, autoId) !== undefined) throw new WorkspaceActionInvalid({ key: 'automation.exists' })
        const row: AutomationRecord = {
          id: autoId,
          spaceId: actor.spaceId,
          title: cleanTitle,
          owner,
          trigger: input.trigger,
          on: input.on ?? true,
          rev: input.rev ?? 1,
          ...optionalAutomationFields(input),
        }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(autoId), label: row.title },
          text: { key: 'automation.created', params: { title: row.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, undefined, row).apply(entityOf(row)),
          inverse: () => ({ action: 'deleteAutomation', input: { id: autoId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createAutomationInput>, WorkspaceEntity>),
    workspace.registerAction('updateAutomation', {
      authority: 'routine',
      input: updateAutomationInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] === 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'automation.not-found' })
          }
          const priorMeta = metaByRule.get(before.id)
          const nextOwner = input.patch.owner ?? priorMeta?.owner ?? ruleOwnerOf(before)
          const cleanPatchTitle = input.patch.title === undefined
            ? undefined
            : sanitizeAutomationTitle(actor.spaceId, input.patch.title, nextOwner, AUTOMATION_KIND, resolveRunTitle)
          const nextTitle = cleanPatchTitle
            ?? sanitizeAutomationTitle(actor.spaceId, before.name, nextOwner, AUTOMATION_KIND, resolveRunTitle)
          const nextTrigger = input.patch.triggerSpec !== undefined || input.patch.trigger !== undefined
            ? parseEventTrigger(input.patch.trigger ?? priorMeta?.cadence ?? formatTriggerSummary(before.trigger), input.patch.triggerSpec)
            : undefined
          const nextActions = input.patch.actions !== undefined
            ? synthesizeActions(
              input.patch.actions, input.patch.instruction ?? undefined, input.patch.owner ?? priorMeta?.owner, actor, nextTitle,
            )
            : input.patch.instruction !== undefined || input.patch.owner !== undefined
              ? synthesizeActions(undefined, input.patch.instruction ?? undefined, input.patch.owner ?? priorMeta?.owner, actor, nextTitle)
              : undefined
          return {
            target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: nextTitle },
            text: { key: 'automation.updated', params: { title: nextTitle } },
            async apply() {
              try {
                const updated = await engine.update(before.id, {
                  ...(cleanPatchTitle === undefined ? {} : { name: cleanPatchTitle }),
                  ...(nextTrigger === undefined ? {} : { trigger: nextTrigger }),
                  ...(input.patch.conditions === undefined ? {} : { conditions: input.patch.conditions }),
                  ...(nextActions === undefined ? {} : { actions: nextActions }),
                  ...(input.patch.overlap === undefined || input.patch.overlap === null ? {} : { overlap: input.patch.overlap }),
                }, editorOptions(actor, nextActions ?? before.actions, input.patch.approveExternal), before.revision)
                metaByRule.set(before.id, {
                  ...priorMeta,
                  ...(input.patch.owner === undefined ? {} : { owner: input.patch.owner }),
                  ...(input.patch.project === undefined ? {} : { project: input.patch.project ?? undefined }),
                  ...(input.patch.instruction === undefined ? {} : { instruction: input.patch.instruction ?? undefined }),
                  ...(input.patch.notify === undefined ? {} : { notify: input.patch.notify ?? undefined }),
                  ...(input.patch.trigger === undefined ? {} : { cadence: input.patch.trigger }),
                })
                const runs = engine.runs({ ruleId: updated.id, limit: 20 })
                const entity = ruleToEntity(updated, runs, metaByRule.get(updated.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: AUTOMATION_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
          }
        }
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        const nextOwner = input.patch.owner ?? before.owner
        const patch = input.patch.title === undefined
          ? input.patch
          : {
            ...input.patch,
            title: sanitizeAutomationTitle(actor.spaceId, input.patch.title, nextOwner, AUTOMATION_KIND, resolveRunTitle),
          }
        const after: AutomationRecord = { ...applyPatch(before, patch), rev: before.rev + 1 }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: after.title },
          text: { key: 'automation.updated', params: { title: after.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'updateAutomation', input: { id: before.id, patch: undoPatch(before, patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateAutomationInput>, WorkspaceEntity>),
    workspace.registerAction('setAutomationOn', {
      authority: 'routine',
      input: setAutomationOnInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] === 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'automation.not-found' })
          }
          const cleanTitle = sanitizeAutomationTitle(
            actor.spaceId, before.name, ruleOwnerOf(before, metaByRule.get(before.id)?.owner), AUTOMATION_KIND, resolveRunTitle,
          )
          return {
            target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: cleanTitle },
            text: { key: input.on ? 'automation.enabled' : 'automation.disabled', params: { title: cleanTitle } },
            async apply() {
              try {
                const updated = await engine.update(before.id, { enabled: input.on }, { principal: actor.id }, before.revision)
                const runs = engine.runs({ ruleId: updated.id, limit: 20 })
                const entity = ruleToEntity(updated, runs, metaByRule.get(updated.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: AUTOMATION_KIND, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
            inverse: () => ({ action: 'setAutomationOn', input: { id: before.id, on: before.enabled } }),
          }
        }
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        const { pausedBy: _pausedBy, ...bare } = before
        const after: AutomationRecord = {
          ...bare,
          on: input.on,
          ...(input.on ? {} : { pausedBy: 'user' as const }),
          rev: before.rev + 1,
        }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.title },
          text: { key: input.on ? 'automation.enabled' : 'automation.disabled', params: { title: before.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'setAutomationOn', input: { id: before.id, on: before.on } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setAutomationOnInput>, WorkspaceEntity>),
    workspace.registerAction('deleteAutomation', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const before = engine.get(input.id)
          if (before === undefined || before.scopePage !== actor.spaceId || before.trigger['kind'] === 'schedule') {
            throw new WorkspaceActionInvalid({ key: 'automation.not-found' })
          }
          const runs = engine.runs({ ruleId: before.id, limit: 20 })
          const snapshot = ruleToEntity(before, runs, metaByRule.get(before.id), resolveRunTitle)
          return {
            target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.name },
            text: { key: 'automation.deleted', params: { title: before.name } },
            async apply() {
              try {
                await engine.remove(before.id, { principal: actor.id }, before.revision)
                metaByRule.delete(before.id)
                return { value: snapshot, patches: [{ kind: AUTOMATION_KIND, id: snapshot.id, rev: snapshot.rev + 1, op: 'drop' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
          }
        }
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'automation.deleted', params: { title: before.title } },
          apply: () => new Changes(domain).removing(AUTOMATION_KIND, ACCESS.automation, before).apply(entityOf(before)),
          inverse: () => ({
            action: 'createAutomation',
            input: {
              id: before.id, title: before.title, owner: before.owner, trigger: before.trigger, on: before.on, rev: before.rev + 2,
              ...optionalAutomationFields(before),
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, WorkspaceEntity>),
    workspace.registerAction('runNow', {
      authority: 'routine',
      input: runNowInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
          ensureRunSubscription()
          const rule = engine.get(input.id)
          const expectedSchedule = input.kind === SCHEDULE_KIND
          if (rule === undefined || rule.scopePage !== actor.spaceId || (rule.trigger['kind'] === 'schedule') !== expectedSchedule) {
            throw new WorkspaceActionInvalid({ key: expectedSchedule ? 'schedule.not-found' : 'automation.not-found' })
          }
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
                const runs = engine.runs({ ruleId: rule.id, limit: 20 })
                const entity = ruleToEntity(refreshed, runs, metaByRule.get(rule.id), resolveRunTitle)
                return { value: entity, patches: [{ kind: input.kind, id: entity.id, rev: entity.rev, op: 'put' }] }
              } catch (error: unknown) {
                translateHostError(error)
              }
            },
          }
        }
        const started = now()
        const entry: RunLogRecord = {
          id: opaqueId('rl'),
          at: started,
          status: input.fail === true ? 'failed' : 'ok',
          by: actor.id,
          manual: true,
          durationMs: input.durationMs ?? Math.max(0, now() - started),
        }
        if (input.kind === SCHEDULE_KIND) {
          const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
          const cleanTitle = sanitizeAutomationTitle(actor.spaceId, before.title, before.owner, SCHEDULE_KIND, resolveRunTitle)
          const after: ScheduleRecord = { ...before, title: cleanTitle, history: [entry, ...(before.history ?? [])], rev: before.rev + 1 }
          return {
            target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: cleanTitle },
            text: { key: 'run.manual', params: { title: cleanTitle } },
            apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          }
        }
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        const cleanTitle = sanitizeAutomationTitle(actor.spaceId, before.title, before.owner, AUTOMATION_KIND, resolveRunTitle)
        const after: AutomationRecord = { ...before, title: cleanTitle, history: [entry, ...(before.history ?? [])], rev: before.rev + 1 }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: cleanTitle },
          text: { key: 'run.manual', params: { title: cleanTitle } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof runNowInput>, WorkspaceEntity>),
    workspace.registerAction('testAutomation', {
      authority: 'routine',
      input: testAutomationInput,
      plan(input, actor) {
        const engine = liveEngine()
        if (engine !== undefined) {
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
        }
        const row = ACCESS.automation.get(domain, input.id) ?? ACCESS.schedule.get(domain, input.id)
        if (row === undefined || row.spaceId !== actor.spaceId) {
          throw new WorkspaceActionInvalid({ key: 'automation.not-found' })
        }
        return {
          silent: true,
          target: { kind: AUTOMATION_KIND, id: EntityId(row.id), label: row.title },
          text: { key: 'automation.tested', params: { title: row.title } },
          apply: () => Promise.resolve({
            value: { matched: true, conditionsPassed: true, wouldRun: [], needsApproval: false } as JsonValue,
            patches: [],
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof testAutomationInput>, JsonValue>),
  ]
  return () => {
    runUnsubscribe?.()
    for (const dispose of disposers.toReversed()) dispose()
  }
}
