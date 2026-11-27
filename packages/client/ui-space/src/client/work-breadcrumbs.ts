/** The Work panel's hierarchical path, derived from the current Space, viewer and Work selection. */
import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceKey } from './locales.ts'
import type { SpaceScreen, TeamWorkbenchSelection } from './store-types.ts'

/** Everything the path is derived from. */
export interface WorkBreadcrumbInputs {
  readonly screen: HostObservable<SpaceScreen>
  readonly t: (key: SpaceKey) => string
  /** Observe locale changes. */
  readonly subscribeLocale: (listener: () => void) => () => void
  /** Change the retained Work selection of the current Space and viewer. */
  readonly select: (changes: Partial<TeamWorkbenchSelection>) => void
}

/**
 * Derive Team features, Projects & tasks, then the open trash, project and task.
 * A stale or unmatched snapshot contributes no record names.
 * @param inputs - the Space screen, copy and selection command.
 * @returns the path source and the disposer of its subscriptions.
 */
export function workBreadcrumbs(inputs: WorkBreadcrumbInputs): {
  readonly source: ObservableSnapshot<readonly Crumb[]>
  readonly dispose: () => void
} {
  const { screen, t, select } = inputs
  const derive = (): readonly Crumb[] => {
    const state = screen.getSnapshot()
    if (state.spaceId === null) return []
    const selection = state.teamWorkbenches?.[JSON.stringify([state.spaceId, state.actorId ?? 'owner'])]
    const snapshot = state.accessStale !== true && state.snapshot?.space.id === state.spaceId ? state.snapshot : null
    const project = selection?.mode === 'projects'
      ? snapshot?.projects.find(item => item.projectId === selection.projectId) : undefined
    const task = selection?.taskId == null ? undefined
      : snapshot?.pages.find(item => item.id === selection.taskId && item.kind === 'task' && item.lifecycle === 'active')
    const path: Crumb[] = [
      { id: 'work:team', label: t('work.crumb.team') },
      { id: 'work', label: t('teams.panel'), select: () => { select({ projectId: null, taskId: null, trash: false }) } },
    ]
    if (selection?.trash === true) return [...path, { id: 'work:trash', label: t('work.page.trash') }]
    if (selection?.mode === 'projects') {
      path.push({ id: 'work:projects', label: t('workbench.projects'),
        select: () => { select({ mode: 'projects', projectId: null, taskId: null }) } })
    }
    if (project !== undefined) {
      path.push({ id: `work:project:${project.projectId}`, label: project.title, select: () => { select({ taskId: null }) } })
    }
    if (task !== undefined) path.push({ id: `work:task:${task.id}`, label: task.title })
    return path
  }
  const signature = (path: readonly Crumb[]): string => JSON.stringify(path.map(crumb => [crumb.id, crumb.label]))
  const store = createSnapshotStore<readonly Crumb[]>(derive())
  let shown = signature(store.getSnapshot())
  const refresh = (): void => {
    const next = derive()
    const nextShown = signature(next)
    if (nextShown === shown) return
    shown = nextShown
    store.set(next)
  }
  const offs = [screen.subscribe(refresh), inputs.subscribeLocale(refresh)]
  return { source: store, dispose: () => { for (const off of offs) off() } }
}
