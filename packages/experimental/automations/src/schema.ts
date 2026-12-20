/**
 * Stored-record schemas and the automation storage domains. Rules and runs live in separate domains,
 * and every table a run update touches shares the run domain so the update commits together.
 * @module @moonweaveai/orsus-experimental-automations/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { bindingSchema } from './binding.ts'
import { cronProblem } from './next-fire.ts'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ACTION_KINDS, AutomationId, AutomationRunId, HTTP_METHODS, MAX_NAME_CHARS, MEMBER_FIELDS, OVERLAP_POLICIES, PROPERTY_OPS, TRIGGER_KINDS,
} from './types.ts'
import type {
  AutomationAction, AutomationCondition, AutomationProposalDecision, AutomationRule, AutomationRun, AutomationTrigger,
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
  }).strict(),
  z.object({
    kind: z.literal('schedule'),
    cron: z.string().min(1).max(200).refine(expression => cronProblem(expression) === undefined, 'not a valid five-field cron expression'),
    utcOffsetMinutes: utcOffset,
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

/** Schema of an external action. */
export const externalActionSchema: z.ZodType<ExternalAction> = z.discriminatedUnion('kind', [
  mcpCallSchema, httpSchema, a2aCallSchema,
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
    autonomyCap: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    budgetCap: z.number().min(0),
  }).strict(),
  mcpCallSchema,
  httpSchema,
  a2aCallSchema,
])

const approval = z.object({ digest: z.string().min(1), by: principal, at: epochMs }).strict()

/** Schema of a stored {@link AutomationRule}. */
export const ruleSchema: z.ZodType<AutomationRule> = z.object({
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
  version: 2,
  tables: {
    rules: domainTable<AutomationId, AutomationRule>(ruleSchema),
    revisions: domainTable<string, { rule: AutomationRule; savedBy: string }>(z.object({ rule: ruleSchema, savedBy: principal })),
    proposal_decisions: domainTable<string, AutomationProposalDecision>(z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('enabled'), ruleId: z.string().min(1).transform(AutomationId) }).strict(),
      z.object({ kind: z.literal('discarded') }).strict(),
    ])),
  },
})

/** Version 2 adds an empty proposal decision table and keeps every original rule and revision. */
export const ruleDomainMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

/** Run domain. Tables: `runs` keyed by run id and `pending_external` keyed by inbox item id. */
export const runDomainSpec = defineDomain({
  name: 'automation_run',
  version: 2,
  tables: {
    runs: domainTable<AutomationRunId, AutomationRun>(runSchema),
    pending_external: domainTable<string, PendingExternal>(pendingSchema),
  },
})

/** Version 2 only adds optional fields to `pending_external` rows, so version 1 rows carry over unchanged. */
export const runDomainMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>
