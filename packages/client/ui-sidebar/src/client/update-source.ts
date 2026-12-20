/** Reactive shell update source observing the Desktop preload carrier or optional Host status endpoint. */

import { createSnapshotStore } from '@moonweaveai/orsus-client-store'

/** Classified failure kind reported by the Desktop updater carrier. */
export type ShellUpdateFailureKind =
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'

/** Observable update status rendered by the sidebar pill and Settings status card. */
export interface ShellUpdatePresentation {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly percent?: number
  readonly bytesPerSecond?: number
  readonly transferred?: number
  readonly total?: number
  readonly size?: number
  readonly notes?: readonly string[]
  readonly publishedAt?: string
  readonly releaseUrl?: string
  readonly failure?: ShellUpdateFailureKind
}

/** Optional Electron preload update carrier exposed on `window.orsusDesktop.updates`. */
export interface ShellUpdateBridge {
  status(): Promise<ShellUpdatePresentation>
  open(): Promise<void>
  check?(): Promise<ShellUpdatePresentation>
  updateAndRestart?(): Promise<ShellUpdatePresentation>
  subscribe(listener: (state: ShellUpdatePresentation) => void): () => void
}

/** Snapshot published to reactive sidebar and Settings consumers. */
export interface ShellUpdateView {
  readonly presentation?: ShellUpdatePresentation
  readonly currentVersion?: string
  readonly canOneClickUpdate: boolean
  readonly failed: boolean
  readonly busy: boolean
}

/** Configuration for {@link ShellUpdateSource}. */
export interface ShellUpdateSourceOptions {
  /** Optional Desktop preload update bridge. */
  readonly bridge?: ShellUpdateBridge
  /** Optional Host status endpoint path (for example `/api/updates/status`) used in Web/CLI browsers. */
  readonly hostStatusEndpoint?: string
  /** Optional Host check endpoint path (for example `/api/updates/check`) used for manual Web/CLI refreshes. */
  readonly hostCheckEndpoint?: string
  /** Optional polling interval in ms for Web/CLI Host status checks (default 30 minutes). */
  readonly pollIntervalMs?: number
  /** Optional fetch implementation for deterministic unit testing. */
  readonly fetchImpl?: typeof fetch
  /** Optional current version display fallback. */
  readonly currentVersion?: string
}

const DEFAULT_POLL_INTERVAL_MS = 30 * 60 * 1_000
const BUSY_PHASES: ReadonlySet<ShellUpdatePresentation['phase']> = new Set([
  'checking',
  'downloading',
  'verifying',
  'installing',
])

function isSafeHttpUrl(url: string | undefined): url is string {
  if (url === undefined || url === '') return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch (_error) {
    // Reject malformed release URLs before opening external navigation.
    return false
  }
}

function parseHostStatus(raw: unknown): { readonly presentation: ShellUpdatePresentation; readonly currentVersion?: string } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  if (record.phase !== 'idle' && record.phase !== 'available' && record.phase !== 'error') return undefined
  const notes = Array.isArray(record.notes)
    ? record.notes.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : undefined
  const presentation: ShellUpdatePresentation = {
    phase: record.phase,
    ...(typeof record.version === 'string' && record.version !== '' ? { version: record.version } : {}),
    ...(notes !== undefined && notes.length > 0 ? { notes } : {}),
    ...(typeof record.publishedAt === 'string' && record.publishedAt !== '' ? { publishedAt: record.publishedAt } : {}),
    ...(typeof record.releaseUrl === 'string' && record.releaseUrl !== '' ? { releaseUrl: record.releaseUrl } : {}),
    ...(record.phase === 'error' ? { failure: 'check' as const } : {}),
  }
  return {
    presentation,
    ...(typeof record.currentVersion === 'string' && record.currentVersion !== '' ? { currentVersion: record.currentVersion } : {}),
  }
}

/**
 * Read the optional Electron preload update bridge from `globalThis.orsusDesktop`.
 * @returns The carrier updates bridge when running inside Orsus Desktop protocol v1, otherwise `undefined`.
 */
export function readDesktopUpdateBridge(): ShellUpdateBridge | undefined {
  const carrier = (
    globalThis as typeof globalThis & {
      orsusDesktop?: { readonly protocolVersion?: number; readonly updates?: ShellUpdateBridge }
    }
  ).orsusDesktop
  return carrier?.protocolVersion === 1 ? carrier.updates : undefined
}

/**
 * Check whether the booted Host advertised the optional `/api/updates/status` HTTP routes.
 * @returns `true` only when the Host injected `__ORSUS_HOST_UPDATE_STATUS__ = true`.
 */
export function hasHostUpdateStatusCapability(): boolean {
  return (globalThis as { __ORSUS_HOST_UPDATE_STATUS__?: unknown }).__ORSUS_HOST_UPDATE_STATUS__ === true
}

/**
 * Owns update status subscriptions for the sidebar footer pill and Settings card.
 * Prefers the Electron preload carrier when available and optionally polls the
 * Host HTTP update status endpoint in Web/CLI environments.
 */
export class ShellUpdateSource {
  /** Observable snapshot consumed via framework selector hooks. */
  readonly store
  private live = true
  private received = false
  private readonly bridge: ShellUpdateBridge | undefined
  private readonly hostStatusEndpoint: string | undefined
  private readonly hostCheckEndpoint: string | undefined
  private readonly fetchImpl: typeof fetch | undefined
  private readonly unsubscribe: (() => void) | undefined
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private controller: AbortController | undefined

  /**
   * @param options - Preload carrier, optional Host endpoint, and polling overrides.
   */
  constructor(options: ShellUpdateSourceOptions = {}) {
    this.bridge = options.bridge
    this.hostStatusEndpoint = options.bridge === undefined ? options.hostStatusEndpoint : undefined
    this.hostCheckEndpoint = options.bridge === undefined ? options.hostCheckEndpoint : undefined
    this.fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)

    this.store = createSnapshotStore<ShellUpdateView>({
      ...(options.currentVersion === undefined ? {} : { currentVersion: options.currentVersion }),
      canOneClickUpdate: this.bridge !== undefined,
      failed: false,
      busy: false,
    })

    if (this.bridge !== undefined) {
      this.unsubscribe = this.bridge.subscribe((presentation) => {
        if (!this.live) return
        this.received = true
        this.store.set({
          ...this.store.getSnapshot(),
          presentation,
          failed: false,
          busy: BUSY_PHASES.has(presentation.phase),
        })
      })
      void this.bridge.status().then((presentation) => {
        if (!this.live || this.received) return
        this.store.set({
          ...this.store.getSnapshot(),
          presentation,
          failed: false,
          busy: BUSY_PHASES.has(presentation.phase),
        })
      }, () => {
        if (!this.live || this.received) return
        this.store.set({ ...this.store.getSnapshot(), failed: true, busy: false })
      })
    } else if (this.hostStatusEndpoint !== undefined && this.fetchImpl !== undefined) {
      void this.pollHost(this.hostStatusEndpoint, 'GET')
      const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
      if (interval > 0) {
        this.pollTimer = setInterval(() => {
          if (this.hostStatusEndpoint !== undefined) void this.pollHost(this.hostStatusEndpoint, 'GET')
        }, interval)
      }
    }
  }

  /**
   * Run a one-click update and restart on Desktop, or open the release page on Web/CLI.
   */
  triggerUpdate(): void {
    if (!this.live) return
    const current = this.store.getSnapshot()
    if (current.busy) return
    if (this.bridge !== undefined) {
      this.store.set({ ...current, busy: true, failed: false })
      const action = this.bridge.updateAndRestart !== undefined
        ? this.bridge.updateAndRestart().then((presentation) => {
          if (!this.live) return
          this.received = true
          this.store.set({
            ...this.store.getSnapshot(),
            presentation,
            failed: false,
            busy: BUSY_PHASES.has(presentation.phase),
          })
        })
        : this.bridge.open()
      void action.catch(() => {
        if (!this.live) return
        this.store.set({ ...this.store.getSnapshot(), failed: true, busy: false })
      }).finally(() => {
        if (!this.live) return
        const latest = this.store.getSnapshot()
        if (latest.presentation === undefined || !BUSY_PHASES.has(latest.presentation.phase)) {
          this.store.set({ ...latest, busy: false })
        }
      })
      return
    }
    const releaseUrl = current.presentation?.releaseUrl
    if (isSafeHttpUrl(releaseUrl) && typeof window !== 'undefined') {
      window.open(releaseUrl, '_blank', 'noopener,noreferrer')
    }
  }

  /**
   * Check for updates on demand through the Desktop carrier or Host status endpoint.
   */
  checkForUpdates(): void {
    if (!this.live) return
    const current = this.store.getSnapshot()
    if (current.busy) return
    if (this.bridge !== undefined) {
      this.store.set({ ...current, busy: true, failed: false })
      const action = this.bridge.check !== undefined
        ? this.bridge.check().then((presentation) => {
          if (!this.live) return
          this.received = true
          this.store.set({
            ...this.store.getSnapshot(),
            presentation,
            failed: false,
            busy: BUSY_PHASES.has(presentation.phase),
          })
        })
        : this.bridge.open()
      void action.catch(() => {
        if (!this.live) return
        this.store.set({ ...this.store.getSnapshot(), failed: true, busy: false })
      }).finally(() => {
        if (!this.live) return
        const latest = this.store.getSnapshot()
        if (latest.presentation === undefined || !BUSY_PHASES.has(latest.presentation.phase)) {
          this.store.set({ ...latest, busy: false })
        }
      })
      return
    }
    const endpoint = this.hostCheckEndpoint ?? this.hostStatusEndpoint
    if (endpoint !== undefined) {
      void this.pollHost(endpoint, this.hostCheckEndpoint !== undefined ? 'POST' : 'GET')
    }
  }

  /** Detach carrier subscriptions, timers, and pending Host requests. */
  dispose(): void {
    this.live = false
    this.unsubscribe?.()
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    this.controller?.abort()
    this.controller = undefined
  }

  private isLive(): boolean {
    return this.live
  }

  private async pollHost(endpoint: string, method: 'GET' | 'POST'): Promise<void> {
    if (!this.live || this.fetchImpl === undefined) return
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    try {
      const response = await this.fetchImpl(endpoint, { method, signal: controller.signal })
      if (!this.isLive() || !response.ok) return
      const payload: unknown = await response.json()
      const parsed = parseHostStatus(payload)
      if (!this.isLive() || parsed === undefined) return
      this.store.set({
        ...this.store.getSnapshot(),
        presentation: parsed.presentation,
        ...(parsed.currentVersion === undefined ? {} : { currentVersion: parsed.currentVersion }),
        failed: false,
        busy: false,
      })
    } catch (_error) {
      // Optional Web/CLI Host update polling degrades silently when offline or unsupported.
    } finally {
      if (this.controller === controller) this.controller = undefined
    }
  }
}
