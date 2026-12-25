/**
 * Tasks as records of automations: rules can start when a task is created, moves to another status, or is due.
 * @module @moonweaveai/orsus-experimental-workspace-work/task-events
 */

import type { WorkspaceChange } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { ACCESS, isActiveWorkTask, type WorkDomain } from './kernel.ts'
import type { TaskRecord } from './schema.ts'
import { TASK_KIND } from './tasks.ts'

const DAY_MS = 86_400_000
const PREFIX = 'task:'

/* jscpd:ignore-start -- workspace-work defines a structural snapshot port without depending on experimental-automations. */
/** A task as conditions read it. */
export interface TaskSnapshot {
  readonly id: string
  readonly spaceId: string
  readonly parentId: string | null
  readonly title: string
  readonly status: string | null
  readonly assignee: string | null
  readonly dueAt: number | null
  readonly labels: readonly string[]
  readonly creator: string | null
  readonly properties: Readonly<Record<string, string>>
}
/* jscpd:ignore-end */

/** The part of the automations engine that receives tasks. */
export interface TaskEventEngine {
  attachRecords(source: {
    record(id: string): TaskSnapshot | undefined
    dueRecords(spaceId: string, beforeMs: number): readonly TaskSnapshot[]
  }): () => void
  ingest(event: {
    readonly id: string
    readonly kind: 'record.created' | 'record.status.changed'
    readonly pageId: string
    readonly actor: string
    readonly at: number
    readonly trust: 'internal'
    readonly data: Readonly<Record<string, string>>
  }): Promise<unknown>
}

/** Ids of tasks repeat between Spaces, so the record id names the Space too. */
const recordId = (task: Pick<TaskRecord, 'id' | 'spaceId'>): string => `${PREFIX}${encodeURIComponent(task.spaceId)}:${task.id}`

function snapshotOf(task: TaskRecord): TaskSnapshot {
  return {
    id: recordId(task), spaceId: task.spaceId, parentId: null, title: task.title, status: task.status, assignee: task.assignee,
    dueAt: task.due === null ? null : task.due * DAY_MS, labels: task.labels, creator: task.by ?? null,
    properties: { project: task.project },
  }
}

/**
 * Announce changed tasks to the automations and let its rules read them.
 * @param domain - open work domain.
 * @param engine - the automations engine.
 * @param subscribe - listens to the change stream of the workspace.
 * @param now - clock in epoch milliseconds.
 * @param report - receives a failure of the engine; the task change is stored already.
 * @returns a disposer that detaches both.
 */
export function connectTasksToAutomations(
  domain: WorkDomain, engine: TaskEventEngine, subscribe: (listener: (change: WorkspaceChange) => void) => () => void,
  now: () => number, report: (error: unknown) => void,
): () => void {
  // The change stream names the changed task but not what it was before.
  const statuses = new Map(ACCESS.task.values(domain).map(task => [recordId(task), task.status] as const))
  const detach = engine.attachRecords({
    record(id) {
      const [space, task] = id.startsWith(PREFIX) ? id.slice(PREFIX.length).split(':') : []
      if (space === undefined || task === undefined) return undefined
      const found = ACCESS.task.get(domain, decodeURIComponent(space), task)
      return found === undefined ? undefined : snapshotOf(found)
    },
    dueRecords: (spaceId, beforeMs) => ACCESS.task.values(domain, spaceId)
      .filter(task => task.due !== null && task.due * DAY_MS <= beforeMs && isActiveWorkTask(task) && task.status !== 'done')
      .map(snapshotOf),
  })
  const stop = subscribe((change) => {
    for (const patch of change.patches) {
      if (patch.kind !== TASK_KIND) continue
      const task = ACCESS.task.get(domain, change.spaceId, String(patch.id))
      if (task === undefined) {
        statuses.delete(recordId({ id: String(patch.id), spaceId: change.spaceId }))
        continue
      }
      const pageId = recordId(task)
      const from = statuses.get(pageId)
      statuses.set(pageId, task.status)
      if (from === task.status || task.trashed === true) continue
      const event = { id: `${pageId}:${String(task.rev)}`, pageId, actor: task.lastBy ?? task.by ?? 'system', at: now(), trust: 'internal' as const }
      engine.ingest(from === undefined
        ? { ...event, kind: 'record.created', data: {} }
        : { ...event, kind: 'record.status.changed', data: { from, to: task.status } }).catch(report)
    }
  })
  return () => {
    stop()
    detach()
  }
}
