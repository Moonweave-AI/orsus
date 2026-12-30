/** The composer footer's project name pill showing the active local or remote workspace directory. */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { IconFolderCloseMedium, IconFolderOpenRegular, Menu, type MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { WorkspaceLocation, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkbenchFetch } from './api.ts'
import { useSessionEnvironment } from './environment.ts'

/** The workspace list the button reads its registered title from. */
type WorkspaceItems = { readonly items: readonly WorkspaceView[] }

/** Subset of the Session `environmentBinding` projection consumed by {@link ProjectSeat}. */
export interface ProjectSeatEnvironmentBinding {
  readonly current: {
    readonly environmentId: string
    readonly provider: string
    readonly isolation: string
    readonly image: string
    readonly workspacePath: string
    readonly owner: { readonly kind: string; readonly id: string }
  } | null
}

/** Current target location and directory passed when selecting a workspace or opening the directory picker from {@link ProjectSeat}. */
export interface ProjectSeatCurrentTarget {
  readonly location?: WorkspaceLocation | undefined
  readonly workspacePath?: string | undefined
  /** Remote target identifier for `selectTargetDirectory` (`'host'`, `'ssh:<alias>'`, or environment id). */
  readonly targetId?: string | undefined
}

/** What the button needs from the plugin. */
export interface ProjectSeatInjected {
  /** Open the files tool in the right sidebar. */
  openFiles: () => void
  /**
   * Optional action to switch the current blank Session to a saved workspace on the active device.
   */
  selectWorkspace?: ((sessionId: SessionId, workspace: WorkspaceView, target: ProjectSeatCurrentTarget) => Promise<void>) | undefined
  /**
   * Optional action to pick a new working directory on the active device,
   * ensure its Workspace, and bind the Session to it.
   */
  changeWorkingDirectory?: ((sessionId: SessionId, current: ProjectSeatCurrentTarget) => Promise<void>) | undefined
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch | undefined
  hooks: {
    /** The registered workspaces. */
    workspaces: ObservableSnapshot<WorkspaceItems>
    /** Live Session environment binding state. */
    environmentBinding: ObservableSnapshot<ProjectSeatEnvironmentBinding | undefined>
    /** Whether the Session has already started (running or has any `user/message` event). */
    sessionStarted: ObservableSnapshot<boolean>
  }
}

/** The button's composed props. */
export type ProjectSeatProps =
  PropsRuntime<'conversation.composer.project'> & InjectFace<ProjectSeatInjected> & PropsLocale<'sessionWorkbench'>

const ACTION_VIEW_FILES = 'view-files'
const ACTION_CHANGE_DIR = 'change-directory'
const WORKSPACE_ITEM_PREFIX = 'workspace:'
const HOST_LOCATION: WorkspaceLocation = { kind: 'host' }

function posixBasename(remotePath: string): string {
  const segments = remotePath.split('/').filter(Boolean)
  return segments.at(-1) ?? remotePath
}

function sshAliasFromImage(image: string): string | undefined {
  const match = /^ssh\/([^@]+)/.exec(image)
  return match?.[1]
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

function workspaceMenuLabel(workspace: WorkspaceView, isHost: boolean): string {
  if (workspace.title !== '') return workspace.title
  return isHost
    ? (workspace.path.split(/[/\\]/u).filter(Boolean).at(-1) ?? workspace.path)
    : posixBasename(workspace.path)
}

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
 * Project name button of the composer footer. Displays the active local or remote directory
 * name, locks to opening Files once the Session has started, and while blank offers
 * device-scoped saved workspaces, directory browsing, and Files access.
 * @param props - the footer's name and styling, the copy, and the open/change actions.
 * @returns the button and optional action menu.
 */
export function ProjectSeat({
  sessionId,
  name,
  title,
  className,
  labelClassName,
  openFiles,
  selectWorkspace,
  changeWorkingDirectory,
  fetcher,
  useWorkspaces,
  useEnvironmentBinding,
  useSessionStarted,
  t,
}: ProjectSeatProps): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const allWorkspaces = useWorkspaces(view => view.items)
  const workspace = allWorkspaces.find(item => item.sessionIds.some(id => String(id) === sessionId))
  const customTitle = namedWorkspaceTitle(allWorkspaces, sessionId)
  const binding = typeof useEnvironmentBinding === 'function'
    ? useEnvironmentBinding(state => state?.current ?? null)
    : null
  const sessionStarted = typeof useSessionStarted === 'function'
    ? useSessionStarted(started => started)
    : false
  const envState = useSessionEnvironment(
    sessionId,
    `${binding?.environmentId ?? ''}:${binding?.workspacePath ?? ''}:${refreshTick}`,
    fetcher,
  )

  const boundRemote = binding !== null && binding.isolation !== 'same-world' ? binding : null
  const fetchedRemote = boundRemote === null && envState.status === 'environment' ? envState.environment : null

  let activeLocation: WorkspaceLocation = HOST_LOCATION
  let activeRemotePath: string | undefined
  let activeTargetId = 'host'
  let activeTargetLabel: string | undefined

  if (boundRemote !== null) {
    activeRemotePath = boundRemote.workspacePath
    const sshAlias = boundRemote.provider === 'ssh'
      ? (sshAliasFromImage(boundRemote.image) ?? (boundRemote.owner.kind === 'ssh-profile' ? boundRemote.owner.id : boundRemote.provider))
      : undefined
    activeTargetLabel = sshAlias
      ?? (workspace?.location?.kind === 'environment' && workspace.location.label ? workspace.location.label : boundRemote.provider)
    if (sshAlias !== undefined) {
      activeLocation = {
        kind: 'ssh',
        profileId: boundRemote.owner.kind === 'ssh-profile' ? boundRemote.owner.id : sshAlias,
        hostLabel: sshAlias,
      }
      activeTargetId = `ssh:${sshAlias}`
    } else {
      activeLocation = { kind: 'environment', environmentId: boundRemote.environmentId, label: activeTargetLabel }
      activeTargetId = boundRemote.environmentId
    }
  } else if (fetchedRemote !== null) {
    activeRemotePath = fetchedRemote.workspacePath
    if (workspace?.location?.kind === 'ssh') {
      activeLocation = workspace.location
      activeTargetLabel = workspace.location.hostLabel ?? workspace.location.profileId
      activeTargetId = `ssh:${activeTargetLabel}`
    } else {
      activeTargetLabel = workspace?.location?.kind === 'environment' && workspace.location.label
        ? workspace.location.label
        : fetchedRemote.provider
      activeLocation = workspace?.location ?? { kind: 'environment', environmentId: fetchedRemote.environmentId, label: activeTargetLabel }
      activeTargetId = fetchedRemote.environmentId
    }
  } else if (workspace?.location !== undefined && workspace.location.kind !== 'host') {
    activeLocation = workspace.location
    activeRemotePath = workspace.path
    activeTargetLabel = workspace.location.kind === 'ssh'
      ? (workspace.location.hostLabel ?? workspace.location.profileId)
      : (workspace.location.label ?? t('guide.tool.computer'))
    activeTargetId = workspace.location.kind === 'ssh'
      ? `ssh:${workspace.location.hostLabel ?? workspace.location.profileId}`
      : workspace.location.environmentId
  }

  const deviceWorkspaces = allWorkspaces.filter(item => matchesActiveDevice(item, activeLocation))
  const isHost = activeLocation.kind === 'host'
  const currentWorkspacePath = isHost ? workspace?.path : activeRemotePath
  const currentTarget: ProjectSeatCurrentTarget = {
    location: activeLocation,
    targetId: activeTargetId,
    ...(currentWorkspacePath === undefined ? {} : { workspacePath: currentWorkspacePath }),
  }

  let shown: string
  let tooltip: string
  if (isHost) {
    const hostTitle = workspace !== undefined && matchesActiveDevice(workspace, HOST_LOCATION)
      ? customTitle
      : undefined
    shown = hostTitle ?? name
    tooltip = title
  } else {
    const remotePath = activeRemotePath ?? ''
    const matchedRemoteWorkspace = deviceWorkspaces.find(item => item.path === remotePath)
    const remoteCustomTitle = matchedRemoteWorkspace !== undefined && matchedRemoteWorkspace.title !== ''
      ? matchedRemoteWorkspace.title
      : undefined
    shown = remoteCustomTitle ?? posixBasename(remotePath)
    tooltip = activeTargetLabel !== undefined ? `${activeTargetLabel}:${remotePath}` : remotePath
  }

  const getAnchorRect = useCallback(
    () => anchorRef.current?.getBoundingClientRect() ?? null,
    [],
  )

  const canSwitchWorkspace = !sessionStarted && (changeWorkingDirectory !== undefined || selectWorkspace !== undefined)

  const handleClick = (): void => {
    if (!canSwitchWorkspace) {
      openFiles()
      return
    }
    setMenuOpen(open => !open)
  }

  const workspaceEntries: MenuEntry[] = selectWorkspace === undefined
    ? []
    : deviceWorkspaces.map(item => ({
      id: `${WORKSPACE_ITEM_PREFIX}${item.workspaceId}`,
      label: workspaceMenuLabel(item, isHost),
      icon: <IconFolderCloseMedium size={14} />,
    }))

  const selectedMenuId = (() => {
    if (isHost) {
      return workspace !== undefined && matchesActiveDevice(workspace, HOST_LOCATION)
        ? `${WORKSPACE_ITEM_PREFIX}${workspace.workspaceId}`
        : undefined
    }
    const matched = deviceWorkspaces.find(item => item.path === activeRemotePath)
    return matched === undefined ? undefined : `${WORKSPACE_ITEM_PREFIX}${matched.workspaceId}`
  })()

  const menuItems: MenuEntry[] = [
    ...workspaceEntries,
    ...(workspaceEntries.length > 0 ? [{ type: 'separator' as const, id: 'workspaces-sep' }] : []),
    ...(changeWorkingDirectory === undefined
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
    if (id === ACTION_CHANGE_DIR && changeWorkingDirectory !== undefined) {
      void changeWorkingDirectory(sessionId as SessionId, currentTarget).then(() => {
        setRefreshTick(tick => tick + 1)
      })
      return
    }
    if (id.startsWith(WORKSPACE_ITEM_PREFIX) && selectWorkspace !== undefined) {
      const targetWorkspaceId = id.slice(WORKSPACE_ITEM_PREFIX.length)
      const picked = deviceWorkspaces.find(item => String(item.workspaceId) === targetWorkspaceId)
      if (picked !== undefined) {
        void selectWorkspace(sessionId as SessionId, picked, currentTarget).then(() => {
          setRefreshTick(tick => tick + 1)
        })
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
        aria-haspopup={canSwitchWorkspace ? 'menu' : undefined}
        aria-expanded={canSwitchWorkspace ? menuOpen : undefined}
        onClick={handleClick}
      >
        <IconFolderCloseMedium size={16} />
        <span className={labelClassName}>{shown}</span>
      </button>
      {canSwitchWorkspace && (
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
