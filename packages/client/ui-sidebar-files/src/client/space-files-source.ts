/** Authorized Space mount browsing supplied by the active Space owner. */
import type { SpaceProjectDirectoryValue, SpaceProjectFileValue } from '@moonweaveai/dsh-api-space-controller/types'
import type { ObservableSnapshot } from '@moonweaveai/dsh-client-store'

/** Current Space access and the mount identities visible to its actor. */
export type SpaceFilesScope =
  | { readonly kind: 'pending' }
  | { readonly kind: 'unavailable' }
  | {
    readonly kind: 'ready'
    readonly spaceId: string
    readonly spaceName: string
    readonly actorId: string
    readonly accessVersion?: number
    readonly mounts: readonly { readonly id: string; readonly label: string; readonly path?: string }[]
  }

/** Space-scoped reads authorize against the active actor before serving mounted content. */
export interface SpaceFilesSource extends ObservableSnapshot<SpaceFilesScope> {
  /**
   * List direct children of a mounted folder.
   * @param spaceId - active Space identity.
   * @param mountId - active mount identity.
   * @param relativePath - directory within the mount, empty at its root.
   * @param signal - cancellation for the view request.
   * @returns The authorized directory listing.
   */
  browse(spaceId: string, mountId: string, relativePath: string, signal: AbortSignal): Promise<SpaceProjectDirectoryValue>
  /**
   * Read an original file and any preview supplied by the Host.
   * @param spaceId - active Space identity.
   * @param mountId - active mount identity.
   * @param relativePath - file within the mount.
   * @param signal - cancellation for the view request.
   * @returns Authorized file data.
   */
  read(spaceId: string, mountId: string, relativePath: string, signal: AbortSignal): Promise<SpaceProjectFileValue>
  /**
   * Open the current Space's overview.
   * @param spaceId - active Space identity.
   */
  openSpace?(spaceId: string): void
  /**
   * Open the Space's mount settings.
   * @param spaceId - active Space identity.
   */
  manageMounts?(spaceId: string): void
  /**
   * Start a Conversation grounded in an authorized mounted file.
   * @param spaceId - active Space identity.
   * @param mountId - active mount identity.
   * @param path - selected file's mount-relative path.
   */
  discuss?(spaceId: string, mountId: string, path: string): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Authorized mounts for the current Space. */
    spaceFiles: SpaceFilesSource
  }
}
