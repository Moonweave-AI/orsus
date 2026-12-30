/** The composer footer's project name pill showing the active local or remote workspace directory. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { IconFolderCloseMedium, IconFolderOpenRegular, Menu, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { WorkspaceLocation, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/types'
import type { SessionFolder, WorkFolder } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** The workspace list the button reads its registered title from. */
type WorkspaceItems = { readonly items: readonly WorkspaceView[] }

/** Localized copy resolved from the `workspace` dictionary namespace for {@link ProjectSeat}. */
export interface ProjectSeatWorkspaceCopy {
  /** Placeholder shown when the active device has no chosen folder yet. */
  readonly chooseFolder: string
  /** Menu note explaining that choosing another folder on a started Session opens a new conversation there. */
  readonly startedFolderNote: string
}

/** Current location and optional path passed when opening the directory picker from {@link ProjectSeat}. */
export interface ProjectSeatCurrentFolder {
  /** Active execution device of the Session. */
  readonly location: WorkspaceLocation
  /** Current working folder path on that device, or undefined when none is chosen yet. */
  readonly path?: string | undefined
}

/** Services and observables injected into {@link ProjectSeat}. */
export interface ProjectSeatInjected {
  /** Open the files tool in the right sidebar. */
  openFiles: () => void
  /**
   * Commit a saved working folder on the active device through `uiWorkspace.selectLocation`
   * (updating a blank Session in place, or opening a new conversation when started).
   */
  selectFolder?: ((sessionId: SessionId, location: WorkspaceLocation, path: string) => Promise<void>) | undefined
  /**
   * Open the directory picker on the active device and commit the chosen folder through `uiWorkspace.selectLocation`.
   */
  pickFolder?: ((sessionId: SessionId, current: ProjectSeatCurrentFolder) => Promise<void>) | undefined
  /**
   * Read known folders of one device ordered most-recently-used first.
   */
  foldersOf?: ((location: WorkspaceLocation) => readonly WorkFolder[]) | undefined
  hooks: {
    /** The registered workspaces. */
    workspaces: ObservableSnapshot<WorkspaceItems>
    /** Live working folder of the Session from `uiWorkspace.locationOf(sessionId)`. */
    sessionFolder: ObservableSnapshot<SessionFolder | undefined>
    /** Localized copy from the `workspace` dictionary namespace. */
    workspaceCopy: ObservableSnapshot<ProjectSeatWorkspaceCopy>
  }
}

/** The button's composed props. */
export type ProjectSeatProps =
  PropsRuntime<'conversation.composer.project'> & InjectFace<ProjectSeatInjected> & PropsLocale<'sessionWorkbench'>

const ACTION_VIEW_FILES = 'view-files'
const ACTION_CHANGE_DIR = 'change-directory'
const WORKSPACE_ITEM_PREFIX = 'workspace:'
const HOST_LOCATION: WorkspaceLocation = { kind: 'host' }
const OPAQUE_PATH_SEGMENT_RE = new RegExp(
  '(?:^|[/\\\\])(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}|default-workspace|default|workspace'
  + ')(?:[/\\\\]|$)',
  'iu',
)

function posixBasename(remotePath: string): string {
  const segments = remotePath.split('/').filter(Boolean)
  return segments.at(-1) ?? remotePath
}

function hostBasename(hostPath: string): string {
  return hostPath.split(/[/\\]/u).filter(Boolean).at(-1) ?? hostPath
}

function matchesActiveDevice(workspace: WorkspaceView, activeLocation: WorkspaceLocation): boolean {
  const loc = workspace.location ?? HOST_LOCATION
  if (activeLocation.kind === 'host') return loc.kind === 'host'
  if (activeLocation.kind === 'ssh') {
    if (loc.kind !== 'ssh') return false
    if (loc.profileId === activeLocation.profileId) return true
    const activeAlias = activeLocation.hostLabel
    const wsAlias = loc.hostLabel
    return (activeAlias !== undefined && (loc.profileId === activeAlias || wsAlias === activeAlias))
      || (wsAlias !== undefined && wsAlias === activeLocation.profileId)
  }
  return loc.kind === 'environment' && loc.environmentId === activeLocation.environmentId
}

function orderByRecentFolders(
  workspaces: readonly WorkspaceView[],
  recent: readonly WorkFolder[] | undefined,
): readonly WorkspaceView[] {
  if (recent === undefined || recent.length === 0) return workspaces
  const rank = new Map<string, number>()
  for (let index = 0; index < recent.length; index++) {
    const folder = recent[index]
    if (folder !== undefined && !rank.has(folder.path)) rank.set(folder.path, index)
  }
  return [...workspaces].sort((left, right) => {
    const leftRank = rank.get(left.path)
    const rightRank = rank.get(right.path)
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank
    if (leftRank !== undefined) return -1
    if (rightRank !== undefined) return 1
    return 0
  })
}

function workspaceMenuLabel(workspace: WorkspaceView, isHost: boolean): string {
  if (workspace.title !== '') return workspace.title
  return isHost ? hostBasename(workspace.path) : posixBasename(workspace.path)
}

function customWorkspaceTitle(workspace: WorkspaceView | undefined): string | undefined {
  if (workspace === undefined || workspace.title === '') return undefined
  return hostBasename(workspace.path) === workspace.title ? undefined : workspace.title
}

/**
 * The title a workspace was given, when it says more than the folder name the footer already shows.
 * @param items - the registered workspaces.
 * @param sessionId - the Session.
 * @returns the title, or undefined.
 */
export function namedWorkspaceTitle(items: readonly WorkspaceView[], sessionId: string): string | undefined {
  const workspace = items.find(item => item.sessionIds.some(id => String(id) === sessionId))
  return customWorkspaceTitle(workspace)
}

/**
 * Project name button of the composer footer. Reads the Session's working folder from
 * `uiWorkspace.locationOf(sessionId)` and offers saved folders of the active device only,
 * directory picking on that device, and Files access. On a started Session, choosing another
 * folder opens a new conversation there.
 * @param props - the footer's name and styling, the copy, and the open/select actions.
 * @returns the button and optional action menu.
 */
export function ProjectSeat({
  sessionId,
  name,
  title,
  className,
  labelClassName,
  openFiles,
  selectFolder,
  pickFolder,
  foldersOf,
  useWorkspaces,
  useSessionFolder,
  useWorkspaceCopy,
  t,
}: ProjectSeatProps): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const allWorkspaces = useWorkspaces(view => view.items)
  const folder = typeof useSessionFolder === 'function' ? useSessionFolder(value => value) : undefined
  const copy = typeof useWorkspaceCopy === 'function' ? useWorkspaceCopy(value => value) : undefined
  const memberWorkspace = allWorkspaces.find(item => item.sessionIds.some(id => String(id) === sessionId))

  const activeLocation: WorkspaceLocation = folder !== undefined
    ? folder.location
    : (memberWorkspace?.location ?? HOST_LOCATION)
  const isHost = activeLocation.kind === 'host'
  const deviceWorkspaces = orderByRecentFolders(
    allWorkspaces.filter(item => matchesActiveDevice(item, activeLocation)),
    foldersOf?.(activeLocation),
  )

  const currentPath = folder !== undefined ? folder.path : memberWorkspace?.path
  const matchedWorkspace = folder !== undefined
    ? (folder.workspaceId !== undefined
      ? (deviceWorkspaces.find(item => item.workspaceId === folder.workspaceId)
        ?? (currentPath === undefined ? undefined : deviceWorkspaces.find(item => item.path === currentPath)))
      : (currentPath === undefined ? undefined : deviceWorkspaces.find(item => item.path === currentPath)))
    : (memberWorkspace !== undefined && matchesActiveDevice(memberWorkspace, activeLocation) ? memberWorkspace : undefined)

  let shown: string
  let tooltip: string
  if (folder !== undefined && folder.path === undefined) {
    shown = copy !== undefined && copy.chooseFolder !== '' ? copy.chooseFolder : name
    tooltip = title
  } else if (isHost) {
    const hostTitle = customWorkspaceTitle(matchedWorkspace)
    if (hostTitle !== undefined) {
      shown = hostTitle
      tooltip = folder?.path ?? title
    } else if (folder?.path !== undefined && title !== folder.path && !OPAQUE_PATH_SEGMENT_RE.test(folder.path)) {
      shown = hostBasename(folder.path)
      tooltip = folder.path
    } else {
      shown = name
      tooltip = title
    }
  } else {
    const remotePath = currentPath ?? ''
    const remoteTitle = matchedWorkspace !== undefined && matchedWorkspace.title !== ''
      ? matchedWorkspace.title
      : undefined
    shown = remoteTitle ?? posixBasename(remotePath)
    const targetLabel = activeLocation.kind === 'ssh'
      ? (activeLocation.hostLabel ?? activeLocation.profileId)
      : activeLocation.label
    tooltip = targetLabel !== undefined && targetLabel !== '' ? `${targetLabel}:${remotePath}` : remotePath
  }

  const getAnchorRect = useCallback(
    () => anchorRef.current?.getBoundingClientRect() ?? null,
    [],
  )

  const canOpenMenu = selectFolder !== undefined || pickFolder !== undefined

  const handleClick = (): void => {
    if (!canOpenMenu) {
      openFiles()
      return
    }
    setMenuOpen(open => !open)
  }

  const workspaceEntries: MenuEntry[] = selectFolder === undefined
    ? []
    : deviceWorkspaces.map(item => ({
      id: `${WORKSPACE_ITEM_PREFIX}${item.workspaceId}`,
      label: workspaceMenuLabel(item, isHost),
      icon: <IconFolderCloseMedium size={14} />,
    }))

  const selectedMenuId = matchedWorkspace === undefined
    ? undefined
    : `${WORKSPACE_ITEM_PREFIX}${matchedWorkspace.workspaceId}`

  const startedNote = folder?.started === true && copy !== undefined && copy.startedFolderNote !== ''
    ? copy.startedFolderNote
    : undefined

  const menuItems: MenuEntry[] = [
    ...(startedNote === undefined ? [] : [{ type: 'label' as const, id: 'started-note', text: startedNote }]),
    ...workspaceEntries,
    ...(workspaceEntries.length > 0 ? [{ type: 'separator' as const, id: 'workspaces-sep' }] : []),
    ...(pickFolder === undefined
      ? []
      : [{ id: ACTION_CHANGE_DIR, label: t('composer.changeDirectory'), icon: <IconFolderOpenRegular size={14} /> }]),
    { id: ACTION_VIEW_FILES, label: t('composer.viewFiles'), icon: <IconFolderCloseMedium size={14} /> },
  ]

  const handleSelect = (id: string): void => {
    setMenuOpen(false)
    if (id === ACTION_VIEW_FILES) {
      openFiles()
      return
    }
    if (id === ACTION_CHANGE_DIR && pickFolder !== undefined) {
      void pickFolder(sessionId, {
        location: activeLocation,
        ...(currentPath === undefined ? {} : { path: currentPath }),
      }).catch(() => undefined)
      return
    }
    if (id.startsWith(WORKSPACE_ITEM_PREFIX) && selectFolder !== undefined) {
      const targetWorkspaceId = id.slice(WORKSPACE_ITEM_PREFIX.length)
      const picked = deviceWorkspaces.find(item => String(item.workspaceId) === targetWorkspaceId)
      if (picked !== undefined) {
        void selectFolder(sessionId, activeLocation, picked.path).catch(() => undefined)
      }
    }
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={className}
        title={tooltip}
        aria-label={t('composer.projectFiles', { name: shown })}
        aria-haspopup={canOpenMenu ? 'menu' : undefined}
        aria-expanded={canOpenMenu ? menuOpen : undefined}
        onClick={handleClick}
      >
        <IconFolderCloseMedium size={16} />
        <span className={labelClassName}>{shown}</span>
      </button>
      {canOpenMenu && (
        <Menu
          open={menuOpen}
          anchor={null}
          items={menuItems}
          selectedId={selectedMenuId}
          onSelect={handleSelect}
          onClose={() => { setMenuOpen(false) }}
          side="top"
          portal
          getAnchorRect={getAnchorRect}
        />
      )}
    </>
  )
}
