/**
 * Durable rows of the work area: projects, tasks, milestones, saved views, calendar blocks, and the per-Space task
 * number counter. Every row carries its Space and a revision that rises with each write.
 * @module @moonweaveai/dsh-experimental-workspace-work/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'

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
  by: id.optional(),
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
  milestone: id.optional(),
  trashed: z.boolean().optional(),
  /** Project whose deletion trashed this task; restoring the project restores it. */
  trashedWith: id.optional(),
  trashedAt: z.number().int().optional(),
  trashedBy: id.optional(),
  archived: z.boolean().optional(),
  by: id.optional(),
  lastBy: id.optional(),
  canceledReason: z.string().max(500).optional(),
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
  repeat: z.enum(BLOCK_REPEAT).optional(),
  run: id.optional(),
  /** Project whose deletion canceled this block; restoring the project plans it again. */
  canceledWith: id.optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link blockSchema}. */
export type BlockRecord = z.infer<typeof blockSchema>

/** Highest task number issued in a Space; `rev` is the number. */
export const counterSchema = z.object({ id, spaceId: id, rev: z.number().int().nonnegative() })

/** Stored value of {@link counterSchema}. */
export type CounterRecord = z.infer<typeof counterSchema>

/** Storage domain of the work area. */
export const workDomainSpec = defineDomain({
  name: 'workspace_work',
  version: 1,
  tables: {
    project: domainTable<string, ProjectRecord>(projectSchema),
    task: domainTable<string, TaskRecord>(taskSchema),
    milestone: domainTable<string, MilestoneRecord>(milestoneSchema),
    view: domainTable<string, ViewRecord>(viewSchema),
    block: domainTable<string, BlockRecord>(blockSchema),
    counter: domainTable<string, CounterRecord>(counterSchema),
  },
})
