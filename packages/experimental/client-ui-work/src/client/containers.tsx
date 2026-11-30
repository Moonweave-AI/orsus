/** Containers: read the workspace store, run actions with undo, and pass props to the prop-driven pages. */

import { useEffect, useState } from 'react'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-store'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { KindName, StoreResult, WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { CalendarPage, type CalendarMode, type NewBlock } from './CalendarPage.tsx'
import type { Translate } from './locales.ts'
import { dayOf, shiftMonth } from './model.ts'
import { ProjectsPage } from './ProjectsPage.tsx'
import type { Notice, PageState } from './types.ts'

/** Props both containers receive: the store state through the renderer's `hooks` compartment, plus bound callbacks. */
export interface ContainerProps {
  /** Selector hook the renderer synthesizes from the `snapshot` source; the identity selector returns the whole state. */
  readonly useSnapshot: SnapshotSelectorHook<WorkspaceState>
  /** Request a kind once; the store keeps it current. */
  readonly load: (kind: KindName) => void
  /** Run a workspace action. */
  readonly act: (name: string, input: JsonValue) => Promise<StoreResult>
  /** Reload every loaded kind. */
  readonly refetch: () => void
  readonly t: Translate
  readonly locale: string
  /** Current time in epoch milliseconds. */
  readonly now: () => number
}

/**
 * Request each kind once and derive the page load state.
 * @param props - container props.
 * @param snapshot - current store state.
 * @param kinds - kinds the page shows.
 * @returns `error` when any kind failed, `loading` until all are ready, else `ready`.
 */
export function useKinds({ load }: ContainerProps, snapshot: WorkspaceState, kinds: readonly KindName[]): PageState {
  const key = kinds.join(',')
  useEffect(() => { for (const kind of key.split(',') as KindName[]) load(kind) }, [load, key])
  const views = kinds.map(kind => snapshot.kinds[kind]?.status)
  if (views.includes('error')) return 'error'
  return views.every(status => status === 'ready') ? 'ready' : 'loading'
}

/**
 * Run an action and turn its result into a notice with an undo.
 * @param props - container props.
 * @param setNotice - notice setter.
 * @returns a runner taking the action name, input, success text, and force flag.
 */
function useRunner({ act, t }: ContainerProps, setNotice: (notice: Notice | undefined) => void) {
  return async (name: string, input: JsonValue, done: string): Promise<void> => {
    const result: StoreResult = await act(name, input)
    if (result.ok) {
      const { undo } = result
      setNotice({
        text: done,
        ...(undo === undefined ? {} : {
          undo: () => { void undo.undo().then((back) => { setNotice({ text: back.ok ? t('notice.undone') : t('notice.refused') }) }) },
        }),
      })
      return
    }
    setNotice({ text: result.status === 'in-use' ? t('notice.inUse', { count: result.bindings.length }) : t('notice.refused') })
  }
}

/**
 * Projects page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
export function ProjectsContainer(props: ContainerProps) {
  const { t } = props
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['project', 'task'])
  const [tab, setTab] = useState<'tasks' | 'projects'>('tasks')
  const [notice, setNotice] = useState<Notice | undefined>()
  const run = useRunner(props, setNotice)
  return (
    <ProjectsPage state={state} tab={tab} locale={props.locale} t={t} notice={notice}
      projects={snapshot.kinds.project?.items ?? []} tasks={snapshot.kinds.task?.items ?? []}
      onTab={setTab} onRetry={() => { props.refetch() }}
      onCreateTask={(input) => { void run('createTask', input, t('task.create')) }}
      onCreateProject={(input) => { void run('createProject', input, t('project.create')) }}
      onDeleteTask={(id) => { void run('deleteTask', { id }, t('notice.taskDeleted')) }}
      onDeleteProject={(id) => { void run('deleteProject', { id }, t('notice.projectDeleted')) }} />
  )
}

/**
 * Calendar page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
export function CalendarContainer(props: ContainerProps) {
  const { t } = props
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['block', 'task', 'milestone'])
  const today = dayOf(props.now())
  const [cursor, setCursor] = useState(today)
  const [mode, setMode] = useState<CalendarMode>('week')
  const [notice, setNotice] = useState<Notice | undefined>()
  const run = useRunner(props, setNotice)
  const navigate = (step: -1 | 0 | 1): void => {
    if (step === 0) setCursor(today)
    else setCursor(mode === 'week' ? cursor + 7 * step : shiftMonth(cursor, step))
  }
  return (
    <CalendarPage state={state} mode={mode} cursor={cursor} today={today} locale={props.locale} t={t} notice={notice}
      blocks={snapshot.kinds.block?.items ?? []} tasks={snapshot.kinds.task?.items ?? []}
      milestones={snapshot.kinds.milestone?.items ?? []}
      onMode={setMode} onNavigate={navigate} onRetry={() => { props.refetch() }}
      onCreateBlock={(block: NewBlock) => { void run('createBlock', { ...block }, t('block.create')) }}
      onDeleteBlock={(id) => { void run('deleteBlock', { id }, t('block.deleted')) }} />
  )
}
