/** The Files panel's path: Files, the linked folder and the focused file's directories. */
import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceKey } from './locales.ts'
import { projectPanes, projectScope } from './project.ts'
import type { SpaceScreen } from './store-types.ts'

/** Everything the path is derived from. */
export interface FilesBreadcrumbInputs {
  readonly screen: HostObservable<SpaceScreen>
  readonly t: (key: SpaceKey) => string
  /** Observe locale changes. */
  readonly subscribeLocale: (listener: () => void) => () => void
  /** Show the Files panel. */
  readonly open: () => void
}

/**
 * Derive the Files path from the focused pane. A file whose folder is no longer linked adds no levels.
 * @param inputs - the Space screen, copy and the panel command.
 * @returns the path source and the disposer of its subscriptions.
 */
export function filesBreadcrumbs(inputs: FilesBreadcrumbInputs): {
  readonly source: ObservableSnapshot<readonly Crumb[]>
  readonly dispose: () => void
} {
  const derive = (): readonly Crumb[] => {
    const screen = inputs.screen.getSnapshot()
    const root: Crumb = { id: 'space-files', label: inputs.t('files.title'), select: inputs.open }
    const state = screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]
    if (state === undefined) return [root]
    const key = projectPanes(state).find(pane => pane.focused)?.selected
    const tab = key == null ? undefined : state.tabs[key]
    const snapshot = screen.snapshot?.space.id === screen.spaceId ? screen.snapshot : null
    const mount = tab === undefined ? undefined : snapshot?.mounts.find(item => item.status === 'active' && (item.id === tab.mountId
      || (tab.mountId === null && item.directoryWorkspaceId === snapshot.space.mountWorkspaceId)))
    if (tab === undefined || mount === undefined) return [root]
    const segments = tab.relativePath.split('/')
    return [root, { id: `space-files:${mount.id}`, label: mount.label ?? inputs.t('project.root') },
      ...segments.map((label, index) => ({ id: `space-files:${mount.id}:${segments.slice(0, index + 1).join('/')}`, label }))]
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
  const offs = [inputs.screen.subscribe(refresh), inputs.subscribeLocale(refresh)]
  return { source: store, dispose: () => { for (const off of offs) off() } }
}
