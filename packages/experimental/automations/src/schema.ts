/**
 * Stored-record schemas and the automation storage domains. Rules and runs live in separate domains,
 * and every table a run update touches shares the run domain so the update commits together.
 * @module @moonweaveai/orsus-experimental-automations/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type Domain, type DomainFacility, type DomainSpec } from '@moonweaveai/orsus-storage-domain'
import { StorageError } from '@moonweaveai/orsus-storage'
import { bindingSchema } from './binding.ts'
import { cronProblem, isTimeZone } from './next-fire.ts'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ACTION_KINDS, AutomationId, AutomationRunId, EVENT_OPS, HTTP_METHODS, MAX_NAME_CHARS, MEMBER_FIELDS, OVERLAP_POLICIES, PROPERTY_OPS,
  TRIGGER_KINDS,
} from './types.ts'
import type {
  AutomationAction, AutomationCondition, AutomationProposalDecision, AutomationRule, AutomationRuleStats, AutomationRun, AutomationTrigger,
  ExternalAction, JsonValue,
} from './types.ts'

/** Hard upper bound on any free text in a stored rule. Configured limits are lower or equal. */
export const MAX_STORED_TEXT_CHARS = 100_000

const epochMs = z.number().int().nonnegative()
const name = z.string().min(1).max(MAX_NAME_CHARS)
const text = z.string().max(MAX_STORED_TEXT_CHARS)
const principal = z.string().min(1).max(MAX_NAME_CHARS)

const jsonValue: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(), z.number(), z.boolean(), z.null(), z.array(jsonValue), z.record(z.string(), jsonValue),
]))

const utcOffset = z.number().int().min(-840).max(840)

const zone = z.string().min(1).max(100).refine(isTimeZone, 'not a known time zone')

/** Schema of the three `schedule` timings: interval, weekly, and cron. */
export const scheduleTriggerSchema = z.union([
  z.object({ kind: z.literal('schedule'), everyMinutes: z.number().int().min(1).max(525_600) }).strict(),
  z.object({
    kind: z.literal('schedule'),
    weekly: z.object({
      days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      minute: z.number().int().min(0).max(1439),
    }).strict(),
    utcOffsetMinutes: utcOffset,
    timeZone: zone.optional(),
  }).strict(),
  z.object({
    kind: z.literal('schedule'),
    cron: z.string().min(1).max(200).refine(expression => cronProblem(expression) === undefined, 'not a valid five-field cron expression'),
    utcOffsetMinutes: utcOffset,
    timeZone: zone.optional(),
  }).strict(),
])

const eventTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('record.created') }).strict(),
  z.object({ kind: z.literal('record.status.changed'), from: name.optional(), to: name.optional() }).strict(),
  z.object({ kind: z.literal('record.property.changed'), propertyId: name }).strict(),
  z.object({ kind: z.literal('record.due'), leadMinutes: z.number().int().min(0).max(525_600) }).strict(),
  z.object({ kind: z.literal('record.button'), propertyId: name }).strict(),
  z.object({ kind: z.literal('comment.created') }).strict(),
  z.object({ kind: z.literal('mention') }).strict(),
  z.object({ kind: z.literal('chat.message'), channel: name.optional() }).strict(),
  z.object({ kind: z.literal('form.submitted'), formPageId: name.optional() }).strict(),
  z.object({ kind: z.literal('signal'), entity: name.optional() }).strict(),
  z.object({ kind: z.literal('webhook'), hook: name }).strict(),
  z.object({ kind: z.literal('integration'), connection: name, trigger: name }).strict(),
])

/** Schema of a trigger. Interval and lead values are positive integers. */
export const triggerSchema: z.ZodType<AutomationTrigger> = z.union([eventTriggerSchema, scheduleTriggerSchema])

/** Schema of a condition tree. Depth and node count are checked against configured limits by the service. */
export const conditionSchema: z.ZodType<AutomationCondition> = z.lazy(() => z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('property'),
    propertyId: name,
    op: z.enum(PROPERTY_OPS),
    value: z.union([z.string().max(MAX_NAME_CHARS * 5), z.number()]).optional(),
  }).strict(),
  z.object({
    kind: z.literal('event'),
    field: z.string().min(1).max(100),
    op: z.enum(EVENT_OPS),
    value: z.union([z.string().max(MAX_NAME_CHARS * 5), z.number(), z.boolean()]),
  }).strict(),
  z.object({ kind: z.literal('member'), field: z.enum(MEMBER_FIELDS), in: z.array(principal).max(1000) }).strict(),
  z.object({ kind: z.literal('label'), mode: z.enum(['any', 'all', 'none']), labels: z.array(name).min(1).max(100) }).strict(),
  z.object({
    kind: z.literal('time-window'),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    fromMinute: z.number().int().min(0).max(1440),
    toMinute: z.number().int().min(0).max(1440),
    utcOffsetMinutes: z.number().int().min(-840).max(840),
  }).strict(),
  z.object({ kind: z.literal('all'), of: z.array(conditionSchema) }).strict(),
  z.object({ kind: z.literal('any'), of: z.array(conditionSchema) }).strict(),
]))

const mcpCallSchema = z.object({ kind: z.literal('mcp-call'), server: name, tool: name, args: z.record(z.string(), jsonValue) }).strict()
const httpSchema = z.object({
  kind: z.literal('http'), method: z.enum(HTTP_METHODS), url: z.string().min(1).max(2000), body: text.optional(),
}).strict()
const a2aCallSchema = z.object({
  kind: z.literal('a2a-call'),
  peer: name,
  text,
  actor: name.transform(value => ResidentId(value)),
  taskId: name.optional(),
  contextId: name.optional(),
}).strict()

const appCallSchema = z.object({
  kind: z.literal('app-call'), connection: name, operation: name, input: z.record(z.string(), jsonValue),
}).strict()

/** Schema of an external action. */
export const externalActionSchema: z.ZodType<ExternalAction> = z.discriminatedUnion('kind', [
  mcpCallSchema, httpSchema, a2aCallSchema, appCallSchema,
])

/** Schema of an action. */
export const actionSchema: z.ZodType<AutomationAction> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('set-property'), propertyId: name, value: text }).strict(),
  z.object({ kind: z.literal('move'), parentId: name.nullable() }).strict(),
  z.object({
    kind: z.literal('create-record'), title: z.string().min(1).max(300), recordKind: z.enum(['content', 'task']), parentId: name.optional(),
  }).strict(),
  z.object({ kind: z.literal('assign'), agentId: name.nullable() }).strict(),
  z.object({ kind: z.literal('notify'), to: z.array(principal).min(1).max(100), text }).strict(),
  z.object({
    kind: z.literal('ask-resident'),
    resident: name.transform(value => ResidentId(value)),
    instruction: text.min(1),
    page: name.optional(),
    autonomyCap: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    budgetCap: z.number().min(0),
    permission: z.enum(['ask', 'auto', 'full']).optional(),
  }).strict(),
  mcpCallSchema,
  httpSchema,
  a2aCallSchema,
  appCallSchema,
])

const approval = z.object({ digest: z.string().min(1), by: principal, at: epochMs }).strict()

/** Schema of a stored {@link AutomationRule}. */
export const ruleSchema: z.ZodType<AutomationRule> = z.object({
  origin: z.object({ sessionId: z.string().min(1).optional(), residentId: z.string().min(1).optional() }).strict().optional(),
  id: z.string().min(1).transform(value => AutomationId(value)),
  scopePage: name,
  authorizer: principal,
  name,
  trigger: triggerSchema,
  conditions: conditionSchema,
  actions: z.array(actionSchema).max(100),
  enabled: z.boolean(),
  revision: z.number().int().positive(),
  externalApproval: approval.optional(),
  binding: bindingSchema.optional(),
  overlap: z.enum(OVERLAP_POLICIES).optional(),
  project: name.optional(),
  notify: z.boolean().optional(),
  disabledReason: z.string().max(2000).optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
}).strict()

const receipt = z.object({
  index: z.number().int().nonnegative(),
  kind: z.enum(ACTION_KINDS),
  status: z.enum(['done', 'failed', 'skipped', 'denied', 'pending-approval', 'delivered', 'deferred', 'dropped']),
  detail: z.string().max(2000).optional(),
  inboxItem: z.string().min(1).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  sessionId: z.string().min(1).optional(),
  createdPageId: z.string().min(1).optional(),
  fullAccessRefused: z.boolean().optional(),
}).strict()

/** Schema of a stored {@link AutomationRun}. */
export const runSchema: z.ZodType<AutomationRun> = z.object({
  id: z.string().min(1).transform(value => AutomationRunId(value)),
  ruleId: z.string().min(1).transform(value => AutomationId(value)),
  ruleRevision: z.number().int().positive(),
  eventId: z.string().min(1),
  eventKind: z.enum(TRIGGER_KINDS),
  pageId: z.string().min(1).optional(),
  startedAt: epochMs,
  finishedAt: epochMs.optional(),
  outcome: z.enum(['running', 'succeeded', 'partial', 'failed', 'skipped', 'denied', 'pending-approval', 'cancelled']),
  reason: z.string().max(2000).optional(),
  manualBy: principal.optional(),
  receipts: z.array(receipt),
}).strict()

/** One external action waiting for its authorizer, keyed by the inbox item that asks for approval. */
export interface PendingExternal {
  readonly runId: AutomationRunId
  readonly ruleId: AutomationId
  readonly index: number
  readonly approver: string
  /** The action as it was when the approval was requested. A later edit of the rule does not change it. */
  readonly action: ExternalAction
  /** Epoch milliseconds when the approval was requested. */
  readonly at: number
  /** Page whose write access is rechecked before the approved action runs. Absent on rows written before this field. */
  readonly pageId?: string | undefined
  /** Trust of the event that requested approval. Absent rows are treated as internal. */
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
  /**
   * Set before the executor runs. A later completion failure keeps this claim so recovery does not send the action again
   * unless the executor is idempotent.
   */
  readonly claim?: { readonly id: string; readonly at: number } | undefined
}

/** Schema of a {@link PendingExternal} row. */
export const pendingSchema: z.ZodType<PendingExternal> = z.object({
  runId: z.string().min(1).transform(value => AutomationRunId(value)),
  ruleId: z.string().min(1).transform(value => AutomationId(value)),
  index: z.number().int().nonnegative(),
  approver: principal,
  action: externalActionSchema,
  at: epochMs,
  pageId: z.string().min(1).optional(),
  trust: z.enum(['verified', 'internal', 'untrusted']).optional(),
  claim: z.object({ id: z.string().min(1), at: epochMs }).optional(),
}).strict()

/** Rules, their editor-attributed revisions, and proposal decisions share one transaction. */
export const ruleDomainSpec = defineDomain({
  name: 'automation_rule',
  version: 3,
  tables: {
    rules: domainTable<AutomationId, AutomationRule>(ruleSchema),
    revisions: domainTable<string, { rule: AutomationRule; savedBy: string }>(z.object({ rule: ruleSchema, savedBy: principal })),
    proposal_decisions: domainTable<string, AutomationProposalDecision>(z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('enabled'), ruleId: z.string().min(1).transform(AutomationId) }).strict(),
      z.object({ kind: z.literal('discarded') }).strict(),
    ])),
  },
})

/**
 * Version 3 adds the `integration` trigger, the `event` condition, and the `app-call` action, which an earlier
 * release cannot read. Version 2 records carry over unchanged.
 */
export const ruleDomainMigration = {
  fromVersion: 2,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

/** Stored counters of one rule's runs, keyed by rule id. `days` maps a local calendar day number to the runs started on it. */
export interface RuleStatsRow {
  /** Absent on rows written before run transitions were counted. */
  readonly runRevision?: number | undefined
  readonly lastRun?: AutomationRuleStats['lastRun']
  readonly days: Readonly<Record<string, number>>
}

const runOutcome = z.enum(['running', 'succeeded', 'partial', 'failed', 'skipped', 'denied', 'pending-approval', 'cancelled'])

const ruleStatsSchema: z.ZodType<RuleStatsRow> = z.object({
  runRevision: z.number().int().nonnegative().optional(),
  lastRun: z.object({
    id: z.string().min(1).transform(value => AutomationRunId(value)), at: epochMs, outcome: runOutcome,
  }).strict().optional(),
  days: z.record(z.string(), z.number().int().positive()),
}).strict()

/**
 * Run domain. Tables: `runs` keyed by run id, `pending_external` keyed by inbox item id, and `rule_stats` keyed by
 * rule id.
 */
export const runDomainSpec = defineDomain({
  name: 'automation_run',
  version: 3,
  tables: {
    runs: domainTable<AutomationRunId, AutomationRun>(runSchema),
    pending_external: domainTable<string, PendingExternal>(pendingSchema),
    rule_stats: domainTable<string, RuleStatsRow>(ruleStatsSchema),
  },
})

/**
 * Version 3 adds the `rule_stats` table, which starts empty and is filled from stored runs when a rule runs, and the
 * `app-call` action of a pending row. Version 2 rows carry over unchanged.
 */
export const runDomainMigration = {
  fromVersion: 2,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

/** Open the current version, upgrading a version 1 store through version 2 first. */
async function openUpgraded<S extends DomainSpec>(
  facility: Pick<DomainFacility, 'open'>, spec: S, latest: typeof ruleDomainMigration, previous: DomainSpec,
): Promise<Domain<S>> {
  try {
    return await facility.open(spec, latest)
  } catch (error: unknown) {
    if (!(error instanceof StorageError) || error.code !== 'version-mismatch') throw error
    const step = await facility.open(previous, { fromVersion: 1, prepare: () => [] })
    await step.close()
    return await facility.open(spec, latest)
  }
}

/**
 * Open the rule domain from any earlier version.
 * @param facility - storage domains of the Host.
 * @returns the open domain; the caller closes it.
 */
export function openRuleDomain(facility: Pick<DomainFacility, 'open'>): Promise<Domain<typeof ruleDomainSpec>> {
  return openUpgraded(facility, ruleDomainSpec, ruleDomainMigration, defineDomain({ ...ruleDomainSpec, version: 2 }))
}

/**
 * Open the run domain from any earlier version.
 * @param facility - storage domains of the Host.
 * @returns the open domain; the caller closes it.
 */
export function openRunDomain(facility: Pick<DomainFacility, 'open'>): Promise<Domain<typeof runDomainSpec>> {
  const { runs, pending_external } = runDomainSpec.tables
  return openUpgraded(facility, runDomainSpec, runDomainMigration, defineDomain({
    name: runDomainSpec.name, version: 2, tables: { runs, pending_external },
  }))
}
