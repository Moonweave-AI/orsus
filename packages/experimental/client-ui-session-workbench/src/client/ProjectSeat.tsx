/** The composer footer's project name as a button that opens the Session's files. */
import { IconFolderCloseMedium } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ReactNode } from 'react'
import type { WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/types'

/** The workspace list the button reads its registered title from. */
type WorkspaceItems = { readonly items: readonly WorkspaceView[] }

/** What the button needs from the plugin. */
export interface ProjectSeatInjected {
  /** Open the files tool in the right sidebar. */
  openFiles: () => void
  hooks: {
    /** The registered workspaces. */
    workspaces: ObservableSnapshot<WorkspaceItems>
  }
}

/** The button's composed props. */
export type ProjectSeatProps =
  PropsRuntime<'conversation.composer.project'> & InjectFace<ProjectSeatInjected> & PropsLocale<'sessionWorkbench'>

/**
 * The title a workspace was given, when it says more than the folder name the footer already shows.
 * @param items - the registered workspaces.
 * @param sessionId - the Session.
 * @returns the title, or undefined.
 */
export function namedWorkspaceTitle(items: readonly WorkspaceView[], sessionId: string): string | undefined {
  const workspace = items.find(item => item.sessionIds.some(id => String(id) === sessionId))
  if (workspace === undefined || workspace.title === '') return undefined
  return workspace.path.split(/[/\\]/u).filter(Boolean).at(-1) === workspace.title ? undefined : workspace.title
}

/**
 * Project name button of the composer footer.
 * @param props - the footer's name and styling, the copy and the open action.
 * @returns the button.
 */
export function ProjectSeat({
  sessionId, name, title, className, labelClassName, openFiles, useWorkspaces, t,
}: ProjectSeatProps): ReactNode {
  const shown = useWorkspaces(view => namedWorkspaceTitle(view.items, sessionId)) ?? name
  return (
    <button type="button" className={className} title={title} aria-label={t('composer.projectFiles', { name: shown })} onClick={openFiles}>
      <IconFolderCloseMedium size={16} />
      <span className={labelClassName}>{shown}</span>
    </button>
  )
}
