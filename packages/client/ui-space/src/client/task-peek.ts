/** Identity, heading path and authorized record of a task shown in the shell side peek. */
import type { Crumb, PeekId, PeekKind } from '@moonweaveai/cantilune-client-ui-layout/client'
import type { ObservableSnapshot } from '@moonweaveai/cantilune-client-store'
import type { HostObservable } from '@moonweaveai/cantilune-client-ui-slots'
import type { SpaceKey } from './locales.ts'
import type { SpaceScreen } from './store-types.ts'

/** The Space task peek kind and its `shell.peek` entry key. */
export const SPACE_TASK_PEEK = 'space.task' as PeekKind

/** Task view that a peek opens on. */
export type SpaceTaskPeekTab = 'overview' | 'execution'

/** The Space, viewer and task a task peek was opened for. */
export interface SpaceTaskTarget {
  readonly spaceId: string
  readonly actorId: string | null
  readonly taskId: string
  readonly tab: SpaceTaskPeekTab
}

/**
 * Encode a task with the Space and viewer that were authorized to open it.
 * @param target - the opened task.
 * @returns its peek identity.
 */
export function spaceTaskPeekId(target: SpaceTaskTarget): PeekId {
  return JSON.stringify([target.spaceId, target.actorId, target.taskId, target.tab]) as PeekId
}

/**
 * Read the task a peek identity names.
 * @param id - an identity made by {@link spaceTaskPeekId}.
 * @returns the task it names.
 */
export function readSpaceTaskPeekId(id: PeekId): SpaceTaskTarget {
  const [spaceId, actorId, taskId, tab] = JSON.parse(id) as [string, string | null, string, SpaceTaskPeekTab]
  return { spaceId, actorId, taskId, tab }
}

/** A task the current viewer can read, with the snapshot that lists it. */
export interface SpaceTaskRecord {
  readonly snapshot: NonNullable<SpaceScreen['snapshot']>
  readonly page: NonNullable<SpaceScreen['snapshot']>['pages'][number]
}

/**
 * Find the task in the current snapshot. Unconfirmed read access, a different
 * Space or viewer, or a missing, trashed or non-task page yields undefined.
 * @param screen - the current Space screen.
 * @param target - the opened task.
 * @returns the snapshot and task page the current viewer can still read.
 */
export function spaceTask(screen: SpaceScreen, target: Omit<SpaceTaskTarget, 'tab'>): SpaceTaskRecord | undefined {
  const snapshot = screen.snapshot
  if (screen.accessStale === true || screen.spaceId !== target.spaceId || screen.actorId !== target.actorId) return undefined
  if (snapshot?.space.id !== target.spaceId) return undefined
  const page = snapshot.pages.find(item => item.id === target.taskId && item.lifecycle === 'active' && item.kind === 'task')
  return page === undefined ? undefined : { snapshot, page }
}

/**
 * Show Team features, the Work surface, the owning project and the task while the task is readable.
 * @param screen - the observable Space screen.
 * @param id - the previewed task.
 * @param t - Space copy.
 * @returns a path whose snapshot is stable until a name changes.
 */
export function spaceTaskCrumbs(screen: HostObservable<SpaceScreen>, id: PeekId,
  t: (key: SpaceKey) => string): ObservableSnapshot<readonly Crumb[]> {
  const target = readSpaceTaskPeekId(id)
  let shown = ''
  let path: readonly Crumb[] = []
  return {
    subscribe: listener => screen.subscribe(listener),
    getSnapshot: () => {
      const record = spaceTask(screen.getSnapshot(), target)
      const linked = record?.snapshot.projects.filter(project => project.taskIds.includes(target.taskId)) ?? []
      const primaryId = record?.snapshot.taskRelations.find(item => item.taskPageId === target.taskId)?.primaryProjectId
      const project = linked.find(item => item.projectId === primaryId) ?? linked[0]
      const next = record === undefined ? [] : [
        { id: 'work:team', label: t('work.crumb.team') },
        { id: 'work', label: t('teams.panel') },
        ...(project === undefined ? [] : [{ id: `work:project:${project.projectId}`, label: project.title }]),
        { id: `work:task:${record.page.id}`, label: record.page.title },
      ]
      const signature = JSON.stringify(next)
      if (signature !== shown) { shown = signature; path = next }
      return path
    },
  }
}
