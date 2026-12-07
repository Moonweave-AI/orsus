/**
 * The browse picking occupant (package-internal; the `./client` surface
 * exposes only the Loader exports). Same-package tests exercise it directly
 * through this module.
 */
import { createElement } from 'react'
import type { ReactElement } from 'react'
import type { DirectoryListing } from '@moonweaveai/orsus-api-remotes/client'
import type { Translate } from '@moonweaveai/orsus-client-locale/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: the owner contract of the directory-flow holes.
import type { DirectoryFlowOwnerProps } from '@moonweaveai/orsus-client-ui-workspace/client'
import { DirectoryBrowser } from './DirectoryBrowser.tsx'

/** Injected face: the browse wire calls and copy the dialog drives (bound in apply's closure). */
export interface BrowseFlowInjected {
  /** List one directory level (absent path = the Host home directory); the signal aborts a superseded scan. */
  listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryListing>
  /** Create one child directory under an existing parent. */
  createDirectory: (path: string, name: string) => Promise<string>
  /** Localized dialog copy (this package's namespace). */
  t: Translate
}

/** Injected face for the global `shell.overlay` directory-browser modal opened via `ctx.directoryBrowserPicker`. */
export interface DirectoryBrowserOverlayInjected extends BrowseFlowInjected {
  /** Reactive open-state observable bound by SlotRegistry into `usePickerOpen`. */
  readonly hooks: {
    readonly pickerOpen: HostObservable<boolean>
  }
  /** Resolve the active pick promise with the chosen absolute directory path. */
  readonly onPicked: (path: string) => void
  /** Resolve the active pick promise with `null` on cancel or dismissal. */
  readonly onCancel: () => void
}

/** Component props received by {@link DirectoryBrowserOverlay}. */
export interface DirectoryBrowserOverlayProps extends BrowseFlowInjected {
  /** Framework selector hook bound to the overlay open state. */
  readonly usePickerOpen: <T>(select: (open: boolean) => T) => T
  /** Resolve the active pick promise with the chosen absolute directory path. */
  readonly onPicked: (path: string) => void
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
    listDirectory: props.listDirectory,
    createDirectory: props.createDirectory,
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
  const open = props.usePickerOpen(value => value)
  return createElement(DirectoryBrowser, {
    open,
    busy: false,
    listDirectory: props.listDirectory,
    createDirectory: props.createDirectory,
    t: props.t,
    onOpen: props.onPicked,
    onClose: props.onCancel,
  })
}
