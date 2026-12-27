/** Declarations shared by the desktop shell, the Host page check and the browser provider. */
import type { Branded } from '@moonweaveai/orsus-brand'

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** A guest's approved, process-local storage partition. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** Host route that reads a page's framing headers and text for the Web carrier. */
export const PAGE_INSPECT_PATH = '/api/sidebar-browser.page'

/** Host route that says whether an agent of a Session can drive the person's tab. */
export const SHARE_CHECK_PATH = '/api/sidebar-browser.share'

/** What the Host reports about one address. */
export interface PageInspection {
  readonly embeddable: boolean
  /** False when the Host could not fetch the page; the person's browser may still reach it. */
  readonly reachable: boolean
  /** An HTTP page that an HTTPS application may not embed. */
  readonly insecure?: boolean
  readonly title: string
  readonly description: string
  readonly text: readonly string[]
}

/** One file the built-in browser saves to the person's download folder. */
export interface DesktopBrowserDownload {
  readonly id: string
  /** File name only; the folder stays in the main process. */
  readonly name: string
  readonly received: number
  /** Zero when the server does not say how large the file is. */
  readonly total: number
  readonly state: 'progressing' | 'completed' | 'cancelled' | 'failed'
}

/** Page permissions the person is asked about; every other permission is refused. */
export type DesktopBrowserPermission = 'camera' | 'microphone' | 'media' | 'geolocation' | 'notifications' | 'clipboard-read'
  | 'clipboard-sanitized-write' | 'fullscreen'

/** Page keys pressed inside the guest that the browser chrome carries out. */
export type DesktopBrowserCommand = 'address' | 'find' | 'reload' | 'back' | 'forward' | 'zoom-in' | 'zoom-out' | 'zoom-reset'

/** One tab agents may use, who is using it, and whether the person took it over. */
export interface DesktopBrowserSharedTab {
  readonly lease: DesktopBrowserLeaseId
  readonly takenOver: boolean
  /** Session of the agent acting on the page right now. */
  readonly agent: string | undefined
}

/** Main-to-application notifications. */
export type DesktopBrowserEvent =
  | { readonly type: 'download'; readonly download: DesktopBrowserDownload }
  | {
    readonly type: 'permission'
    readonly lease: DesktopBrowserLeaseId
    readonly id: string
    readonly permission: DesktopBrowserPermission
    readonly origin: string
  }
  | { readonly type: 'permission-closed'; readonly id: string }
  | { readonly type: 'command'; readonly lease: DesktopBrowserLeaseId; readonly command: DesktopBrowserCommand }
  | { readonly type: 'agents'; readonly tabs: readonly DesktopBrowserSharedTab[] }

/** Application-to-main choices made by the person. */
export type DesktopBrowserControl =
  /** `busy` names the Sessions running a turn, whose private agent tabs stay open. */
  | { readonly type: 'share'; readonly lease: DesktopBrowserLeaseId; readonly shared: boolean; readonly busy?: readonly string[] }
  | { readonly type: 'take-over'; readonly lease: DesktopBrowserLeaseId; readonly taken: boolean }
  /** A Session finished its turn, so a private tab kept for it can give way to a shared one. */
  | { readonly type: 'agent-idle'; readonly session: string }
  | { readonly type: 'permission'; readonly id: string; readonly allow: boolean }
  | { readonly type: 'cancel-download'; readonly id: string }
  | { readonly type: 'show-download'; readonly id: string }

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /** @param workspace - resolved storage account. @returns one approved guest reservation. */
  acquire(workspace: string): Promise<DesktopBrowserReservation>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
  /** @param request - the person's choice. @returns after the main process applied it. */
  control(request: DesktopBrowserControl): Promise<void>
  /** @param listener - download, permission, key and agent notifications. @returns unsubscribe callback. */
  subscribe(listener: (event: DesktopBrowserEvent) => void): () => void
}

/**
 * Whether a URL host name names this computer itself.
 * @param hostname - `URL.hostname`, which already spells IPv4 as dotted quads.
 * @returns true for `localhost` and its subdomains, 127/8, the unspecified addresses and IPv6 loopback forms.
 */
export function isLoopbackHostname(hostname: string): boolean {
  return /^(?:(?:[^.]+\.)*localhost\.?|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/iu.test(hostname)
}
