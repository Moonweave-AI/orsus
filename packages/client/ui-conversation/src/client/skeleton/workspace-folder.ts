/**
 * Working-folder standard hook augmentation and comparison helpers for the Conversation skeleton.
 */
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-workspace-controller/types'
import type {
  MaybeSnapshotSelectorHook, ObservableSnapshot, SnapshotSelectorHook,
} from '@moonweaveai/orsus-client-store'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace/types'

/** Working folder of a Session or of the active conversation screen, projected from `uiWorkspace`. */
export interface WorkspaceFolderView {
  /** Execution device that owns the working folder. */
  readonly location: WorkspaceLocation
  /** Folder path on `location`, or undefined while awaiting folder choice (`Choose folder`). */
  readonly path?: string
  /** Registered Workspace identifier matching `(location, path)`, when known. */
  readonly workspaceId?: WorkspaceId
  /** Connection or selection readiness phase. */
  readonly phase: 'ready' | 'pending' | 'failed'
  /** Localized failure sentence when `phase === 'failed'`. */
  readonly failure?: string
  /** True once the conversation has started and locks its device and folder. */
  readonly started: boolean
  /** True while the shown choice is not yet the folder of the conversation; a connecting device alone leaves it unset. */
  readonly switching?: boolean
}

/** Stable empty observable used when `uiWorkspace` omits working-folder observables. */
export const ABSENT_WORKSPACE_FOLDER: ObservableSnapshot<WorkspaceFolderView | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

/**
 * Compare two Workspace locations by device identity (`host`, SSH profile/alias, or environment id).
 * @param left - First location; undefined defaults to `{ kind: 'host' }`.
 * @param right - Second location; undefined defaults to `{ kind: 'host' }`.
 * @returns True when both describe the same execution device.
 */
export function sameFolderLocation(
  left: WorkspaceLocation | undefined,
  right: WorkspaceLocation | undefined,
): boolean {
  const a = left ?? { kind: 'host' as const }
  const b = right ?? { kind: 'host' as const }
  if (a.kind !== b.kind) return false
  if (a.kind === 'host') return true
  if (a.kind === 'ssh' && b.kind === 'ssh') {
    if (a.profileId === b.profileId) return true
    return (a.hostLabel !== undefined && (a.hostLabel === b.profileId || a.hostLabel === b.hostLabel))
      || (b.hostLabel !== undefined && b.hostLabel === a.profileId)
  }
  return a.kind === 'environment' && b.kind === 'environment' && a.environmentId === b.environmentId
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface GlobalStandardProps {
    /** Working folder of the conversation currently shown on screen (including pending selection). */
    useCurrentWorkspaceFolder?: SnapshotSelectorHook<WorkspaceFolderView | undefined>
  }

  interface SessionStandardProps {
    /** Working folder of the bound Session (including pending selection). */
    useWorkspaceFolder?: SnapshotSelectorHook<WorkspaceFolderView | undefined>
  }

  interface SessionMaybeStandardProps {
    /** Working folder of the current Session, or undefined when no Session is selected. */
    useWorkspaceFolder?: MaybeSnapshotSelectorHook<WorkspaceFolderView | undefined>
  }
}
