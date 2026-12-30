/**
 * The browse picking occupant (package-internal; the `./client` surface
 * exposes only the Loader exports). Same-package tests exercise it directly
 * through this module.
 */
import { createElement } from 'react'
import type { ReactElement } from 'react'
import type { DirectoryListing, DirectoryPickerTarget, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { Translate } from '@moonweaveai/orsus-client-locale/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: the owner contract of the directory-flow holes.
import type { DirectoryFlowOwnerProps } from '@moonweaveai/orsus-client-ui-workspace/client'
import { DirectoryBrowser } from './DirectoryBrowser.tsx'

/** Known working folder entry for one device. */
export interface DeviceFolderItem {
  /** Target location owning the folder. */
  readonly location: WorkspaceLocation
  /** Canonical directory path on that location. */
  readonly path: string
}

/** Injected face: the browse wire calls and copy the dialog drives (bound in apply's closure). */
export interface BrowseFlowInjected {
  /** Optional target discovery listing local Host, SSH hosts, and Agent Computers. */
  listTargets?: ((signal?: AbortSignal) => Promise<readonly DirectoryPickerTarget[]>) | undefined
  /** List one directory level (absent path = the target's home directory); the signal aborts a superseded scan. */
  listDirectory: (
    path?: string,
    signal?: AbortSignal,
    location?: WorkspaceLocation,
    options?: { readonly fresh?: boolean },
  ) => Promise<DirectoryListing>
  /** Create one child directory under an existing parent. */
  createDirectory: (path: string, name: string, location?: WorkspaceLocation) => Promise<string>
  /** Synchronously inspect a kept directory listing in client memory for same-frame opening. */
  peekListing?: ((path: string | undefined, location?: WorkspaceLocation) => DirectoryListing | undefined) | undefined
  /** Known recent folders belonging strictly to `location`, from memory. */
  foldersOf?: ((location: WorkspaceLocation) => readonly DeviceFolderItem[]) | undefined
  /** Active device of the conversation on the screen, used when the caller did not specify `initialLocation`. */
  currentLocation?: (() => WorkspaceLocation | undefined) | undefined
  /** Localized dialog copy (this package's namespace). */
  t: Translate
}

/** Reactive state carried by the global `shell.overlay` directory-browser modal. */
export interface DirectoryBrowserOverlayState {
  /** Whether the modal is currently open. */
  readonly open: boolean
  /** Optional starting target location for the active pick. */
  readonly initialLocation?: WorkspaceLocation | undefined
  /** Optional starting absolute directory path for the active pick. */
  readonly initialPath?: string | undefined
}

/** Injected face for the global `shell.overlay` directory-browser modal opened via `ctx.directoryBrowserPicker`. */
export interface DirectoryBrowserOverlayInjected extends BrowseFlowInjected {
  /** Reactive open-state observable bound by SlotRegistry into `usePickerOpen`. */
  readonly hooks: {
    readonly pickerOpen: HostObservable<DirectoryBrowserOverlayState>
  }
  /** Resolve the active pick promise with the chosen absolute directory path and target location. */
  readonly onPicked: (path: string, location?: WorkspaceLocation) => void
  /** Resolve the active pick promise with `null` on cancel or dismissal. */
  readonly onCancel: () => void
}

/** Component props received by {@link DirectoryBrowserOverlay}. */
export interface DirectoryBrowserOverlayProps extends BrowseFlowInjected {
  /** Framework selector hook bound to the overlay open state. */
  readonly usePickerOpen: <T>(select: (state: DirectoryBrowserOverlayState) => T) => T
  /** Resolve the active pick promise with the chosen absolute directory path and target location. */
  readonly onPicked: (path: string, location?: WorkspaceLocation) => void
  /** Resolve the active pick promise with `null` on cancel or dismissal. */
  readonly onCancel: () => void
}

/**
 * Flow occupant: adapts the hole's owner conversation onto the browser
 * dialog — a confirmed directory is the picked path, dismissal is the
 * cancellation. Browse failures (unreadable targets, create conflicts) stay
 * inside the dialog's own alert surfaces, so the owner's `onError` arm is
 * never driven by this occupant.
 * @param props - owner conversation plus the injected browse face.
 * @returns the dialog element (renders nothing while closed).
 */
export function BrowseDirectoryFlow(props: DirectoryFlowOwnerProps & BrowseFlowInjected): ReactElement {
  return createElement(DirectoryBrowser, {
    open: props.open,
    busy: props.busy,
    initialLocation: props.currentLocation?.(),
    listTargets: props.listTargets,
    listDirectory: props.listDirectory,
    createDirectory: props.createDirectory,
    peekListing: props.peekListing,
    foldersOf: props.foldersOf,
    t: props.t,
    onOpen: props.onPicked,
    onClose: props.onCancel,
  })
}

/**
 * Shell-overlay occupant driving the in-app {@link DirectoryBrowser} modal whenever
 * another surface (such as Files or Space folder settings) calls `ctx.directoryBrowserPicker.pick()`.
 * @param props - reactive open hook, browse RPC callbacks, and settlement handlers.
 * @returns the dialog element (renders nothing while closed).
 */
export function DirectoryBrowserOverlay(props: DirectoryBrowserOverlayProps): ReactElement {
  const state = props.usePickerOpen(value => value)
  return createElement(DirectoryBrowser, {
    open: state.open,
    busy: false,
    initialLocation: state.initialLocation ?? props.currentLocation?.(),
    initialPath: state.initialPath,
    listTargets: props.listTargets,
    listDirectory: props.listDirectory,
    createDirectory: props.createDirectory,
    peekListing: props.peekListing,
    foldersOf: props.foldersOf,
    t: props.t,
    onOpen: (path, location) => { props.onPicked(path, location) },
    onClose: props.onCancel,
  })
}
