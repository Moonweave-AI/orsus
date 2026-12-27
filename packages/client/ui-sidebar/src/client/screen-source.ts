/** Reactive desktop screen-control availability and active-session state for the sidebar footer button. */

import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'

/** DOM event dispatched when the user triggers "Use my screen" from the sidebar footer. */
export const SCREEN_SESSION_OPEN_EVENT = 'orsus:screen-session:open' as const

/** DOM event observed to track whether a screen-control session is currently active. */
export const SCREEN_SESSION_STATE_EVENT = 'orsus:screen-session:state' as const

/** Event detail emitted when opening the full-screen control bar from the sidebar footer. */
export interface SidebarScreenOpenDetail {
  readonly source: 'sidebar'
}

/** Event detail observed from `orsus:screen-session:state` broadcasts. */
export interface SidebarScreenStateDetail {
  readonly active: boolean
}

/** Kind of the latest computer operation of a running full-screen session. */
export type SidebarScreenOperationKind =
  | 'click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'move'
  | 'drag'
  | 'open'
  | 'focus'
  | 'capture'
  | 'look'
  | 'select'
  | 'other'

/** Phase of a running full-screen session. */
export type SidebarScreenRunningPhase = 'working' | 'paused' | 'review' | 'teaching'

/** Progress of a full-screen session in which the agent is on this computer. */
export interface SidebarScreenRunning {
  readonly phase: SidebarScreenRunningPhase
  /** Whether the full bar, not only its orb, is on screen. */
  readonly barExpanded: boolean
  readonly task?: string
  readonly thought?: string
  readonly operation?: { readonly kind: SidebarScreenOperationKind; readonly target?: string }
}

const RUNNING_PHASES: ReadonlySet<string> = new Set(['working', 'paused', 'review', 'teaching'])
const OPERATION_KINDS: ReadonlySet<string> = new Set([
  'click', 'type', 'key', 'scroll', 'move', 'drag', 'open', 'focus', 'capture', 'look', 'select', 'other',
])
/** Most characters accepted in one status text from the desktop shell. */
const STATUS_TEXT_MAX_CHARS = 2000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function statusText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= STATUS_TEXT_MAX_CHARS ? value : undefined
}

/**
 * Read the running part of a desktop full-screen status pushed over the preload bridge.
 * @param raw - Status value received from the desktop shell.
 * @returns Running progress, or `undefined` when no agent is on the computer or the value is malformed.
 */
export function parseSidebarScreenRunning(raw: unknown): SidebarScreenRunning | undefined {
  if (!isRecord(raw) || raw.running !== true || typeof raw.phase !== 'string' || !RUNNING_PHASES.has(raw.phase)) {
    return undefined
  }
  const live = isRecord(raw.live) ? raw.live : {}
  const task = statusText(live.task)
  const thought = statusText(live.thought)
  const rawOperation = isRecord(live.operation) ? live.operation : undefined
  const target = statusText(rawOperation?.target)
  const operation = rawOperation !== undefined && typeof rawOperation.kind === 'string' && OPERATION_KINDS.has(rawOperation.kind)
    ? { kind: rawOperation.kind as SidebarScreenOperationKind, ...(target === undefined ? {} : { target }) }
    : undefined
  return {
    phase: raw.phase as SidebarScreenRunningPhase,
    barExpanded: raw.barExpanded === true,
    ...(task === undefined ? {} : { task }),
    ...(thought === undefined ? {} : { thought }),
    ...(operation === undefined ? {} : { operation }),
  }
}

/** Optional preload bridge exposed on `globalThis.orsusDesktop.screen`. */
export interface DesktopScreenBridge {
  /** Open the desktop full-screen control bar. */
  open?(detail?: { readonly source?: string }): void | Promise<void>
  /** Read whether a full-screen control session is currently active. */
  isActive?(): boolean | Promise<boolean>
  /** Read the current full-screen status, including the running session's latest progress. */
  status?(): Promise<unknown>
  /** Stop the running full-screen session. */
  stop?(): void | Promise<void>
  /** Subscribe to active-session and status changes from the desktop shell. */
  subscribe?(listener: (state: { readonly active: boolean; readonly status?: unknown }) => void): () => void
}

/** Optional Cordis service provided by the screen-bar plugin for opening and tracking screen sessions. */
export interface ScreenSessionEntryService {
  /** Whether desktop screen control is available in this runtime (defaults to `true` when service is mounted). */
  readonly available?: boolean | undefined
  /** Reactive active-session indicator. */
  readonly active?: ObservableSnapshot<boolean> | undefined
  /** Open the full-screen bar or focus an existing screen session. */
  open(options?: { readonly source?: string; readonly sessionId?: string }): void | Promise<void>
}

/** Snapshot published to the sidebar footer screen button. */
export interface SidebarScreenView {
  /** Whether the button should be shown (desktop carrier or screen entry service present). */
  readonly available: boolean
  /** Whether a full-screen control session is currently active. */
  readonly active: boolean
  /** Latest progress while the agent is on this computer. */
  readonly running?: SidebarScreenRunning
}

/** Configuration for {@link SidebarScreenSource}. */
export interface SidebarScreenSourceOptions {
  /** Optional Cordis screen-session entry service. */
  readonly service?: ScreenSessionEntryService | undefined
  /** Whether the Electron desktop carrier is present on `globalThis`. */
  readonly desktopPresent?: boolean | undefined
  /** Optional preload screen bridge exposed on `globalThis.orsusDesktop.screen`. */
  readonly bridge?: DesktopScreenBridge | undefined
  /** Optional event target for `orsus:screen-session:*` events (defaults to `globalThis`). */
  readonly target?: EventTarget | undefined
}

/** Carrier probe result from `globalThis.orsusDesktop`. */
export interface DesktopScreenCarrier {
  readonly desktopPresent: boolean
  readonly bridge?: DesktopScreenBridge | undefined
}

/**
 * Inspect `globalThis.orsusDesktop` to determine whether the app is running in the desktop shell
 * and whether a preload `screen` bridge is exposed.
 * @returns Desktop presence flag and optional preload bridge.
 */
export function readDesktopScreenCarrier(): DesktopScreenCarrier {
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: { readonly protocolVersion?: number; readonly screen?: DesktopScreenBridge }
    }
  ).orsusDesktop
  if (carrier === undefined) return { desktopPresent: false }
  return {
    desktopPresent: true,
    ...(carrier.screen === undefined ? {} : { bridge: carrier.screen }),
  }
}

/**
 * Owns desktop screen-session availability and active-indicator subscriptions for the sidebar footer.
 */
export class SidebarScreenSource {
  /** Observable snapshot consumed via framework selector hooks. */
  readonly store
  private live = true
  private service: ScreenSessionEntryService | undefined
  private unsubService: (() => void) | undefined
  private readonly desktopPresent: boolean
  private readonly bridge: DesktopScreenBridge | undefined
  private readonly target: EventTarget | undefined
  private readonly cleanups: (() => void)[] = []
  private statusReceived = false

  /**
   * @param options - Optional Cordis screen entry service, desktop carrier facts, and event target.
   */
  constructor(options: SidebarScreenSourceOptions = {}) {
    this.desktopPresent = options.desktopPresent ?? false
    this.bridge = options.bridge
    this.target = options.target ?? (typeof globalThis.addEventListener === 'function' ? globalThis : undefined)
    this.store = createSnapshotStore<SidebarScreenView>({
      available: this.desktopPresent || this.bridge !== undefined,
      active: false,
    })

    if (options.service !== undefined) {
      this.attachService(options.service)
    }

    if (this.bridge?.subscribe !== undefined) {
      const unsub = this.bridge.subscribe((state) => {
        if (!this.live) return
        this.statusReceived = this.statusReceived || state.status !== undefined
        const current = this.store.getSnapshot()
        const running = state.status === undefined ? current.running : parseSidebarScreenRunning(state.status)
        this.update({
          available: current.available,
          active: state.active,
          ...(running === undefined ? {} : { running }),
        })
      })
      this.cleanups.push(unsub)
    }

    if (this.bridge?.status !== undefined) {
      void this.bridge.status().then((status) => {
        if (!this.live || this.statusReceived) return
        const current = this.store.getSnapshot()
        const running = parseSidebarScreenRunning(status)
        const active = isRecord(status) && typeof status.active === 'boolean' ? status.active : current.active
        this.update({ available: current.available, active, ...(running === undefined ? {} : { running }) })
      }).catch(() => {
        // Optional preload status probe degrades quietly; live events still update the status.
      })
    }

    if (this.bridge?.isActive !== undefined) {
      void Promise.resolve(this.bridge.isActive()).then((active) => {
        if (!this.live) return
        this.setActive(active)
      }).catch(() => {
        // Optional preload state probe degrades quietly; live events still update the dot.
      })
    }

    if (this.target !== undefined) {
      const onState = (event: Event): void => {
        if (!this.live) return
        const detail: unknown = Reflect.get(event, 'detail')
        if (typeof detail !== 'object' || detail === null) return
        const active: unknown = Reflect.get(detail, 'active')
        if (typeof active === 'boolean') this.setActive(active)
      }
      this.target.addEventListener(SCREEN_SESSION_STATE_EVENT, onState)
      this.cleanups.push(() => { this.target?.removeEventListener(SCREEN_SESSION_STATE_EVENT, onState) })
    }
  }

  /**
   * Bind a dynamically registered `screenSessionEntry` service and track its availability/active snapshot.
   * @param service - Registered screen-session entry service.
   * @returns Disposer detaching this service when its plugin unloads.
   */
  attachService(service: ScreenSessionEntryService): () => void {
    this.unsubService?.()
    this.service = service
    const syncFromService = (): void => {
      if (!this.live) return
      const serviceAvailable = service.available !== false
      const available = serviceAvailable || this.desktopPresent || this.bridge !== undefined
      const current = this.store.getSnapshot()
      const active = service.active === undefined ? current.active : service.active.getSnapshot()
      this.update({ available, active, ...(current.running === undefined ? {} : { running: current.running }) })
    }
    syncFromService()
    const unsub = service.active?.subscribe(syncFromService)
    this.unsubService = () => {
      unsub?.()
      if (this.service === service) {
        this.service = undefined
        if (this.live) {
          this.update({
            available: this.desktopPresent || this.bridge !== undefined,
            active: false,
          })
        }
      }
    }
    return this.unsubService
  }

  /** Trigger opening the full-screen bar from the sidebar footer. */
  openScreen(): void {
    if (this.service !== undefined) {
      void Promise.resolve(this.service.open({ source: 'sidebar' })).catch(() => {
        // Entry errors are owned and surfaced by the screen-session controller.
      })
    } else if (this.bridge?.open !== undefined) {
      void Promise.resolve(this.bridge.open({ source: 'sidebar' })).catch(() => {
        // Preload errors are owned by the desktop shell.
      })
    }
    if (this.target !== undefined && typeof CustomEvent === 'function') {
      const detail: SidebarScreenOpenDetail = { source: 'sidebar' }
      this.target.dispatchEvent(new CustomEvent(SCREEN_SESSION_OPEN_EVENT, { detail }))
    }
  }

  /** Stop the running full-screen session from the Orsus window. */
  stopScreen(): void {
    if (this.bridge?.stop === undefined) return
    void Promise.resolve(this.bridge.stop()).catch(() => {
      // The desktop shell owns and reports stop failures on the bar.
    })
  }

  /** Detach all listeners and subscriptions. */
  dispose(): void {
    this.live = false
    this.unsubService?.()
    this.unsubService = undefined
    for (const cleanup of this.cleanups) cleanup()
    this.cleanups.length = 0
  }

  private setActive(active: boolean): void {
    const current = this.store.getSnapshot()
    this.update({
      available: current.available,
      active,
      ...(active && current.running !== undefined ? { running: current.running } : {}),
    })
  }

  private update(next: SidebarScreenView): void {
    const current = this.store.getSnapshot()
    const running = next.active ? next.running : undefined
    if (current.available === next.available && current.active === next.active
      && JSON.stringify(current.running) === JSON.stringify(running)) return
    this.store.set({ available: next.available, active: next.active, ...(running === undefined ? {} : { running }) })
  }
}
