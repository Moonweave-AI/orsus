/** Containers: read the workspace store, run actions with undo, and pass props to the prop-driven pages. */

import { useCallback, useEffect, useMemo } from 'react'
import type { SnapshotSelectorHook } from '@moonweaveai/cantilune-client-store'
import type { PeekId } from '@moonweaveai/cantilune-client-ui-layout/client'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { KindName, StoreResult, WorkspaceState } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import { CalendarPage } from './calendar/Calendar.tsx'
import type { Translate } from './locales.ts'
import { dayOf } from './model.ts'
import { Peek } from './projects/Peek.tsx'
import { ProjectsPage } from './projects/Projects.tsx'
import { WorkProvider, actions, buildModel, toHostInput, type Call, type Task, type WorkModel } from './projects/model.tsx'
import type { PageState } from './types.ts'
import entityCss from './entity-cards.module.css'

/** Props both containers receive: the store state through the renderer's `hooks` compartment, plus bound callbacks. */
export interface ContainerProps {
  /** Selector hook the renderer synthesizes from the `snapshot` source; the identity selector returns the whole state. */
  readonly useSnapshot: SnapshotSelectorHook<WorkspaceState>
  /** Request a kind once; the store keeps it current. */
  readonly load: (kind: KindName) => void
  /** Run a workspace action. */
  readonly act: (name: string, input: JsonValue, options?: { readonly force?: boolean }) => Promise<StoreResult>
  /** Read one page of the activity log. */
  readonly activity: WorkModel['activity']
  /** Undo one applied activity entry. */
  readonly undo: WorkModel['undo']
  /** Reload every loaded kind. */
  readonly refetch: () => void
  readonly t: Translate
  readonly locale: string
  /** Current time in epoch milliseconds. */
  readonly now: () => number
  /** Optional external subscription to open the New Task or New Project dialog. */
  readonly onCreateRequest?: ((listener: (kind: 'task' | 'project') => void) => () => void) | undefined
  /** Optional external subscription to focus a task inside the Projects page. */
  readonly onFocusTask?: ((listener: (taskId: string) => void) => () => void) | undefined
  /** Optional external subscription to focus a project inside the Projects page. */
  readonly onFocusProject?: ((listener: (projectId: string) => void) => () => void) | undefined
  /** Optional callback opening another task inside the shell SidePeek. */
  readonly openTaskPeek?: ((taskId: string) => boolean) | undefined
  /** Optional callback closing the shell SidePeek. */
  readonly closePeek?: (() => void) | undefined
  /** Optional callback updating the active project breadcrumb segment. */
  readonly onProjectCrumb?: ((projectName: string | null) => void) | undefined
  /** Optional callback to open an Inbox approval item. */
  readonly openInboxItem?: ((id: string) => void) | undefined
  /** Optional callback to navigate to the Projects panel. */
  readonly openProjects?: (() => void) | undefined
  /** Optional callback to navigate to the Calendar panel. */
  readonly openCalendar?: (() => void) | undefined
  /** Optional callback to open a workspace document by id or title. */
  readonly openDoc?: ((ref: string) => void) | undefined
  /** Optional callback to create/bind and open a Conversation Session for a task run. */
  readonly openTaskSession?: WorkModel['openTaskSession'] | undefined
}

/**
 * Request each kind once and derive the page load state from the required kinds.
 * @param props - container props.
 * @param snapshot - current store state.
 * @param kinds - required kinds that gate page readiness.
 * @param optional - optional cross-area kinds loaded without blocking readiness.
 * @returns `error` when any required kind failed, `loading` until all required kinds are ready, else `ready`.
 */
export function useKinds(
  { load }: ContainerProps,
  snapshot: WorkspaceState,
  kinds: readonly string[],
  optional: readonly string[] = [],
): PageState {
  const key = [...kinds, ...optional].join(',')
  useEffect(() => { for (const kind of key.split(',') as KindName[]) load(kind) }, [load, key])
  const kindsRecord = snapshot.kinds as Readonly<Record<string, { readonly status: string } | undefined>>
  const views = kinds.map(kind => kindsRecord[kind]?.status)
  if (views.includes('error')) return 'error'
  return views.every(status => status === 'ready') ? 'ready' : 'loading'
}

/**
 * Projects page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
function useWorkModel(props: ContainerProps, snapshot: Parameters<typeof buildModel>[0]) {
  const { act, t, locale, now, activity, undo, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession } = props
  const run = useCallback(
    (call: Call, force: boolean): Promise<StoreResult> => act(call.action, call.input as JsonValue, force ? { force } : undefined),
    [act],
  )
  return useMemo(
    () => buildModel(snapshot, dayOf(now()), run, t, locale, {
      activity,
      undo,
      ...(openInboxItem === undefined ? {} : { openInboxItem }),
      ...(openProjects === undefined ? {} : { openProjects }),
      ...(openCalendar === undefined ? {} : { openCalendar }),
      ...(openDoc === undefined ? {} : { openDoc }),
      ...(openTaskSession === undefined ? {} : { openTaskSession }),
    }),
    [snapshot, now, run, t, locale, activity, undo, openInboxItem, openProjects, openCalendar, openDoc, openTaskSession],
  )
}

export function ProjectsContainer(props: ContainerProps) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['project', 'task', 'label', 'view', 'milestone', 'person'], ['comment', 'attachment', 'run', 'inbox', 'doc'])
  const model = useWorkModel(props, snapshot)
  return (
    <WorkProvider model={model}>
      <ProjectsPage
        state={state}
        onRetry={props.refetch}
        onCreateRequest={props.onCreateRequest}
        onFocusTask={props.onFocusTask}
        onFocusProject={props.onFocusProject}
        onProjectCrumb={props.onProjectCrumb}
        openDoc={props.openDoc}
      />
    </WorkProvider>
  )
}

/**
 * Calendar page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
export function CalendarContainer(props: ContainerProps) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['block', 'task', 'project', 'label', 'milestone', 'person'], ['inbox', 'run', 'comment', 'attachment', 'doc'])
  const model = useWorkModel(props, snapshot)
  return (
    <WorkProvider model={model}>
      <CalendarPage state={state} onRetry={props.refetch} openDoc={props.openDoc} />
    </WorkProvider>
  )
}

/**
 * Shell SidePeek body for one task (`WORK_TASK_PEEK`).
 * @param props - container props plus the previewed task id.
 * @returns the task detail peek or a localized empty notice when absent.
 */
export function WorkTaskPeekContainer(props: ContainerProps & { readonly id: PeekId }) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['task', 'project', 'label', 'milestone', 'person'], ['comment', 'attachment', 'run', 'inbox', 'doc'])
  const model = useWorkModel(props, snapshot)
  const tasks = useMemo(() => model.tasks.filter(item => item.archived !== true && item.trashed !== true), [model.tasks])
  const task = tasks.find(item => item.id === String(props.id))
  const onPatch = useCallback((patch: Partial<Task>) => {
    if (task === undefined) return
    const call = actions.updateTask({ id: task.id, patch })
    void props.act(call.action, toHostInput(call.input, model.today))
  }, [model.today, props, task])
  const onNav = useCallback((dir: 1 | -1) => {
    if (task === undefined || tasks.length === 0) return
    const idx = tasks.findIndex(item => item.id === task.id)
    const next = tasks[(idx + dir + tasks.length) % tasks.length]
    if (next !== undefined) props.openTaskPeek?.(next.id)
  }, [props, task, tasks])
  if (task === undefined) {
    return (
      <div className={entityCss.peekEmpty} role="status">
        {state === 'loading' ? props.t('loading.label') : props.t('entity.taskNotFound')}
      </div>
    )
  }
  return (
    <WorkProvider model={model}>
      <Peek
        key={task.id}
        task={task}
        all={[...tasks]}
        onPatch={onPatch}
        onClose={() => { props.closePeek?.() }}
        onNav={onNav}
        onOpen={(nextId) => { props.openTaskPeek?.(nextId) }}
        openDoc={props.openDoc}
      />
    </WorkProvider>
  )
}
