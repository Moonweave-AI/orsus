/**
 * Durable rows of the work area: projects, tasks, milestones, saved views, calendar blocks, and the per-Space task
 * number counter. Every row carries its Space and a revision that rises with each write.
 * @module @moonweaveai/orsus-experimental-workspace-work/schema
 */

import { z } from 'zod'
import type { KvMigration, KvMutation } from '@moonweaveai/orsus-storage'
import { defineDomain, domainTable, jsonValueSchema, scopedKey } from '@moonweaveai/orsus-storage-domain'

/** Plain JSON object schema used by structured automation triggers, conditions, and actions. */
export const jsonRecordSchema = z.record(z.string(), jsonValueSchema)

/** Health of a project. */
export const PROJECT_HEALTH = ['on', 'risk', 'off'] as const

/** Lifecycle of a project. `trashed` projects keep their tasks, which carry `trashedWith`. */
export const PROJECT_STATUS = ['active', 'archived', 'trashed'] as const

/** Task states in board order. */
export const TASK_STATUS = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled'] as const

/** Kinds of calendar block. */
export const BLOCK_KIND = ['focus', 'run', 'meeting'] as const

/** States of a calendar block. */
export const BLOCK_STATE = ['planned', 'running', 'done', 'canceled'] as const

/** Recurrence of a calendar block. */
export const BLOCK_REPEAT = ['weekly', 'weekdays'] as const

/** Layouts a saved view may open in. */
export const VIEW_LAYOUT = ['list', 'board', 'timeline', 'calendar'] as const

/** States of an agent run. */
export const RUN_STATUS = ['planned', 'running', 'done', 'stopped'] as const

/** Overlap policies of a schedule or automation. */
export const OVERLAP_POLICY = ['skip', 'queue', 'allow'] as const

/** Reasons a schedule or automation is paused. */
export const PAUSED_BY = ['retire', 'user', 'project'] as const

const id = z.string().min(1).max(120)
const day = z.number().int()

/**
 * One project. Day fields count whole UTC days since 1970-01-01, so a stored value never depends on the viewer's
 * clock. `lead` and `members` are Space principal or resident ids.
 */
export const projectSchema = z.object({
  id,
  spaceId: id,
  name: z.string().trim().min(1).max(120),
  lead: id.nullable(),
  members: z.array(id),
  health: z.enum(PROJECT_HEALTH),
  due: day,
  /** CSS color token or value that tints the project. */
  hue: z.string().min(1).max(64),
  status: z.enum(PROJECT_STATUS),
  description: z.string().max(4000).optional(),
  /** Goal the project reports to; the goals area owns the other side of the link. */
  goalId: id.nullable().optional(),
  /** Display label of the goal this project serves. */
  goal: z.string().max(200).optional(),
  /** Display label of the key result this project serves. */
  kr: z.string().max(200).optional(),
  /** Ids of `ctx.automations` rules paused when this project was deleted so restore can re-enable them. */
  pausedAutomationIds: z.array(id).optional(),
  by: id.optional(),
  byAgent: z.boolean().optional(),
  forMember: id.optional(),
  /** Creation instant in epoch milliseconds, strictly increasing within a Space; absent on records stored without it. */
  createdAt: z.number().int().nonnegative().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link projectSchema}. */
export type ProjectRecord = z.infer<typeof projectSchema>

/** One checklist line of a task. */
export const subtaskSchema = z.object({ title: z.string().trim().min(1).max(200), done: z.boolean() })

/** One task. `id` is the Space's task key such as `CAN-142`; it is never reissued. */
export const taskSchema = z.object({
  id,
  spaceId: id,
  title: z.string().trim().min(1).max(200),
  status: z.enum(TASK_STATUS),
  prio: z.number().int().min(0).max(4),
  assignee: id.nullable(),
  project: id,
  labels: z.array(id),
  start: day.nullable(),
  due: day.nullable(),
  est: z.number().min(0).optional(),
  blocked: z.boolean().optional(),
  blockedBy: z.array(id).optional(),
  relates: z.array(id).optional(),
  desc: z.string().max(20_000).optional(),
  subs: z.array(subtaskSchema).optional(),
  recurring: z.boolean().optional(),
  created: day,
  /** Creation instant in epoch milliseconds, strictly increasing within a Space; absent on records stored without it. */
  createdAt: z.number().int().nonnegative().optional(),
  /** Instant the task was last set to done, in epoch milliseconds; absent while it is open and on records done before the field existed. */
  completedAt: z.number().int().nonnegative().optional(),
  milestone: id.optional(),
  trashed: z.boolean().optional(),
  /** Project whose deletion trashed this task; restoring the project restores it. */
  trashedWith: id.optional(),
  trashedAt: z.number().int().optional(),
  trashedBy: id.optional(),
  archived: z.boolean().optional(),
  by: id.optional(),
  byAgent: z.boolean().optional(),
  forMember: id.optional(),
  lastBy: id.optional(),
  lastByAgent: z.boolean().optional(),
  lastForMember: id.optional(),
  canceledReason: z.string().max(500).optional(),
  /** Latest agent run Session associated with this task. */
  sessionId: id.optional(),
  /** Optional turn sequence within {@link sessionId} when the task was created or run. */
  sessionTurnSeq: z.number().int().nonnegative().optional(),
  /** Originating Comms channel id when this task was created from a Space chat message. */
  originChannelId: id.optional(),
  /** Originating Comms message id when this task was created from a Space chat message. */
  originMessageId: id.optional(),
  /** Position in the agents' queue, lowest first; a task without one has not been placed by hand. */
  queueRank: z.number().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link taskSchema}. */
export type TaskRecord = z.infer<typeof taskSchema>

/** One dated milestone of a project. */
export const milestoneSchema = z.object({
  id,
  spaceId: id,
  project: id,
  title: z.string().trim().min(1).max(120),
  at: day,
  trashed: z.boolean().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link milestoneSchema}. */
export type MilestoneRecord = z.infer<typeof milestoneSchema>

/** One saved view of the task list. `filters` maps a field to the ids it keeps. */
export const viewSchema = z.object({
  id,
  spaceId: id,
  name: z.string().trim().min(1).max(120),
  owner: id,
  layout: z.enum(VIEW_LAYOUT).optional(),
  group: z.string().max(40).optional(),
  filters: z.record(z.string(), z.array(z.string())).optional(),
  q: z.string().max(200).optional(),
  filter: z.object({ labels: z.array(id), project: id.optional(), assignee: id.nullable().optional() }),
  rev: z.number().int().positive(),
})

/** Stored value of {@link viewSchema}. */
export type ViewRecord = z.infer<typeof viewSchema>

/**
 * One calendar block. `day` is a UTC day number; `from` and `to` are hours of that day in the Space's calendar and may
 * be fractional.
 */
export const blockSchema = z.object({
  id,
  spaceId: id,
  title: z.string().trim().min(1).max(200),
  day,
  from: z.number().min(0).max(24),
  to: z.number().min(0).max(24),
  who: id.nullable(),
  kind: z.enum(BLOCK_KIND),
  task: id.optional(),
  project: id.optional(),
  state: z.enum(BLOCK_STATE).optional(),
  by: id.optional(),
  byAgent: z.boolean().optional(),
  forMember: id.optional(),
  repeat: z.enum(BLOCK_REPEAT).optional(),
  run: id.optional(),
  /** Associated Conversation Session for scheduled or active agent runs. */
  session: id.optional(),
  /** Project whose deletion canceled this block; restoring the project plans it again. */
  canceledWith: id.optional(),
  /** Repeating entry this run was started from; that entry shows no planned occurrence on the day of this one. */
  plan: id.optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link blockSchema}. */
export type BlockRecord = z.infer<typeof blockSchema>

/** One action step receipt stored inside a run log entry. */
export const actionReceiptSchema = z.object({
  index: z.number().int().nonnegative(),
  kind: z.string().min(1),
  status: z.string().min(1),
  detail: z.string().optional(),
  inboxItem: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
  createdPageId: z.string().optional(),
})

/** One execution entry in a schedule or automation history. */
export const runLogSchema = z.object({
  id,
  at: z.number().int().nonnegative(),
  status: z.enum(['ok', 'failed']),
  outcome: z.string().optional(),
  by: id,
  manual: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  receipts: z.array(actionReceiptSchema).optional(),
})

/** Stored value of {@link runLogSchema}. */
export type RunLogRecord = z.infer<typeof runLogSchema>

/** What the Session turn that finished a run produced; absent fields were not recorded. */
export const runResultSchema = z.object({
  endedAt: z.number().int().nonnegative(),
  turn: z.number().int().nonnegative().optional(),
  /** Text of the turn's last assistant message. */
  summary: z.string().optional(),
  files: z.array(z.object({ path: z.string(), added: z.number().int().optional(), deleted: z.number().int().optional() })).optional(),
  filesTotal: z.number().int().nonnegative().optional(),
  tests: z.object({
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    command: z.string().optional(),
  }).optional(),
})

/** Stored value of {@link runResultSchema}. */
export type RunResultRecord = z.infer<typeof runResultSchema>

/** One agent run. */
export const runSchema = z.object({
  id,
  spaceId: id,
  agent: id,
  title: z.string().trim().min(1).max(200),
  task: id.optional(),
  project: id.optional(),
  session: id.optional(),
  /** Fingerprint of an automatically launched Session and its original execution scope. */
  sessionScope: z.string().optional(),
  status: z.enum(RUN_STATUS),
  startedAt: z.number().int().nonnegative(),
  result: runResultSchema.optional(),
  /** The run's rework note has not been read: only the turn that receives it settles the run. */
  noteQueued: z.boolean().optional(),
  /** Basis a member gave when accepting the run's outcome. */
  acceptance: z.string().max(2000).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link runSchema}. */
export type RunRecord = z.infer<typeof runSchema>

const automationCommonSchema = {
  id,
  spaceId: id,
  title: z.string().trim().min(1).max(200),
  owner: id,
  project: id.optional(),
  pausedBy: z.enum(PAUSED_BY).optional(),
  instruction: z.string().max(4000).optional(),
  overlap: z.enum(OVERLAP_POLICY).optional(),
  notify: z.boolean().optional(),
  triggerSpec: jsonRecordSchema.optional(),
  actions: z.array(jsonRecordSchema).optional(),
  history: z.array(runLogSchema).optional(),
  rev: z.number().int().positive(),
}

/** One recurring schedule. */
export const scheduleSchema = z.object({
  ...automationCommonSchema,
  every: z.string().trim().min(1).max(120),
  paused: z.boolean(),
})

/** Stored value of {@link scheduleSchema}. */
export type ScheduleRecord = z.infer<typeof scheduleSchema>

/** One event-driven automation. */
export const automationSchema = z.object({
  ...automationCommonSchema,
  trigger: z.string().trim().min(1).max(200),
  on: z.boolean(),
})

/** Stored value of {@link automationSchema}. */
export type AutomationRecord = z.infer<typeof automationSchema>

/**
 * What an engine rule's row does not hold: the owner and instruction a member chose and the text the schedule or
 * event was written as. Rules without a row read these from the rule itself.
 */
export const ruleMetaSchema = z.object({
  id,
  spaceId: id,
  owner: z.string().optional(),
  instruction: z.string().optional(),
  cadence: z.string().optional(),
  /** Canonical JSON of the trigger `cadence` describes; the label is ignored once the rule's trigger differs. */
  cadenceTrigger: z.string().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link ruleMetaSchema}. */
export type RuleMetaRecord = z.infer<typeof ruleMetaSchema>

/** Highest task number issued in a Space; `rev` is the number. */
export const counterSchema = z.object({ id, spaceId: id, rev: z.number().int().nonnegative() })

/** Stored value of {@link counterSchema}. */
export type CounterRecord = z.infer<typeof counterSchema>

/** Storage domain of the work area. Version 2 partitions all 8 entity tables by `${spaceId}\0${id}`. */
export const workDomainSpec = defineDomain({
  name: 'workspace_work',
  version: 2,
  tables: {
    project: domainTable<string, ProjectRecord>(projectSchema),
    task: domainTable<string, TaskRecord>(taskSchema),
    milestone: domainTable<string, MilestoneRecord>(milestoneSchema),
    view: domainTable<string, ViewRecord>(viewSchema),
    block: domainTable<string, BlockRecord>(blockSchema),
    run: domainTable<string, RunRecord>(runSchema),
    schedule: domainTable<string, ScheduleRecord>(scheduleSchema),
    automation: domainTable<string, AutomationRecord>(automationSchema),
    rule_meta: domainTable<string, RuleMetaRecord>(ruleMetaSchema),
    counter: domainTable<string, CounterRecord>(counterSchema),
  },
})

const SCOPED_WORK_TABLES = [
  'project', 'task', 'milestone', 'view', 'block', 'run', 'schedule', 'automation',
] as const

/**
 * Version 1 to 2 migration of `workspace_work`: moves bare entity keys (`CAN-1`, `inbox`, etc.) to Space-scoped
 * physical keys (`${spaceId}\0${id}`) across all 8 entity tables while keeping `counter` keyed by `spaceId`.
 */
export const workDomainMigration: KvMigration = {
  fromVersion: 1,
  prepare(snapshot) {
    const mutations: KvMutation[] = []
    for (const table of SCOPED_WORK_TABLES) {
      const records = snapshot.tables[table]
      if (records === undefined) continue
      for (const [key, raw] of Object.entries(records)) {
        if (key.includes('\0') || typeof raw !== 'object' || raw === null) continue
        const rec = raw as Record<string, unknown>
        if (typeof rec['spaceId'] !== 'string' || typeof rec['id'] !== 'string') continue
        mutations.push({ operation: 'delete', table, key })
        mutations.push({ operation: 'put', table, key: scopedKey(rec['spaceId'], rec['id']), value: raw })
      }
    }
    return mutations
  },
}
