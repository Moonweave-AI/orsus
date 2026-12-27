/**
 * Real browser and Electron desktop presence telemetry reporter. Tracks idle duration, window visibility/focus,
 * active text entry (`typing`), and optional Electron `powerMonitor` idle seconds, pushing throttled snapshots to
 * the Host `reportPresence` action so the Social Attention Interrupt Gate never interrupts mid-keystroke or away.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/presence-reporter
 */

/** One presence sample, the input of the Host `reportPresence` action. */
export type PresenceReportSample = {
  readonly state: 'active' | 'idle' | 'away' | 'focus'
  readonly idleSeconds?: number
  readonly windowVisible?: boolean
  readonly windowFocused?: boolean
  readonly typing?: boolean
  readonly fullscreen?: boolean
  readonly activeApp?: string
  readonly source?: 'browser' | 'electron-power-monitor'
}

/** Foreground OS window state exposed by Desktop preload (`window.orsusDesktop.getForegroundWindowState`). */
export interface ForegroundWindowState {
  readonly fullscreen: boolean
  readonly appName?: string | undefined
}

/** Optional Electron desktop preload bridge exposing `powerMonitor.getSystemIdleTime()` and foreground window state. */
export interface DesktopIdleBridge {
  /**
   * Read OS-level system idle time in seconds.
   * @returns non-negative idle seconds.
   */
  getSystemIdleTime?(): number | Promise<number>
  /**
   * Read whether the foreground OS window is fullscreen and its application name.
   * @returns foreground window state or `undefined`.
   */
  getForegroundWindowState?(): ForegroundWindowState | undefined | Promise<ForegroundWindowState | undefined>
  /** Optional focused application name from desktop shell. */
  getActiveApp?(): string | undefined
}

/** Configuration options for {@link startPresenceReporter}. */
export interface PresenceReporterOptions {
  /** Callback delivering one telemetry sample to the Host. */
  readonly report: (sample: PresenceReportSample) => void | Promise<void>
  /** Gate returning `true` only when the Host serves this member for telemetry. */
  readonly isEnabled: () => boolean
  /** Seconds of inactivity before state transitions from `active` to `idle`; defaults to 60. */
  readonly idleThresholdSeconds?: number | undefined
  /** Periodic heartbeat interval in milliseconds; defaults to 15_000. */
  readonly heartbeatMs?: number | undefined
  /** Duration in milliseconds `typing` stays `true` after the last text keystroke; defaults to 3_000. */
  readonly typingHoldMs?: number | undefined
  /** Minimum interval in milliseconds between duplicate-state reports; defaults to 4_000. */
  readonly minEmitGapMs?: number | undefined
  /** Optional clock for deterministic tests; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
  /** Optional desktop idle bridge override; falls back to window preload bridge if available. */
  readonly desktopBridge?: DesktopIdleBridge | undefined
}

/** Active presence reporter handle. */
export interface PresenceReporterHandle {
  /** Force an immediate presence sample emission (for example right after initial load). */
  flush(): Promise<void>
  /** Remove all DOM listeners and clear timers. */
  dispose(): void
}

interface GlobalDesktopShell {
  readonly orsusDesktop?: {
    readonly getSystemIdleTime?: () => number | Promise<number>
    readonly getForegroundWindowState?: () => ForegroundWindowState | undefined | Promise<ForegroundWindowState | undefined>
    readonly getActiveApp?: () => string | undefined
  }
  readonly electron?: { readonly powerMonitor?: { readonly getSystemIdleTime?: () => number | Promise<number> } }
}

function detectDesktopBridge(): DesktopIdleBridge | undefined {
  if (typeof globalThis === 'undefined') return undefined
  const host = globalThis as GlobalDesktopShell
  const orsus = host.orsusDesktop
  if (orsus !== undefined && (
    typeof orsus.getSystemIdleTime === 'function'
    || typeof orsus.getForegroundWindowState === 'function'
  )) {
    const getSystemIdleTime = typeof orsus.getSystemIdleTime === 'function'
      ? orsus.getSystemIdleTime.bind(orsus)
      : undefined
    const getForegroundWindowState = typeof orsus.getForegroundWindowState === 'function'
      ? orsus.getForegroundWindowState.bind(orsus)
      : undefined
    const getActiveApp = typeof orsus.getActiveApp === 'function' ? orsus.getActiveApp.bind(orsus) : undefined
    return {
      ...(getSystemIdleTime === undefined ? {} : { getSystemIdleTime }),
      ...(getForegroundWindowState === undefined ? {} : { getForegroundWindowState }),
      ...(getActiveApp === undefined ? {} : { getActiveApp }),
    }
  }
  const pm = host.electron?.powerMonitor
  if (pm !== undefined && typeof pm.getSystemIdleTime === 'function') {
    return { getSystemIdleTime: pm.getSystemIdleTime.bind(pm) }
  }
  return undefined
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false
  const el = target as { readonly tagName?: string; readonly isContentEditable?: boolean }
  if (el.isContentEditable === true) return true
  const tag = el.tagName?.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA'
}

/**
 * Start tracking browser and desktop presence telemetry and reporting it to the Host interrupt gate.
 * @param options - reporter transport, enablement gate, thresholds, and optional clock/bridge.
 * @returns handle with `flush()` and idempotent `dispose()`.
 */
export function startPresenceReporter(options: PresenceReporterOptions): PresenceReporterHandle {
  const now = options.now ?? (() => Date.now())
  const idleThresholdSeconds = options.idleThresholdSeconds ?? 60
  const heartbeatMs = options.heartbeatMs ?? 15_000
  const typingHoldMs = options.typingHoldMs ?? 3_000
  const minEmitGapMs = options.minEmitGapMs ?? 4_000
  const desktop = options.desktopBridge ?? detectDesktopBridge()

  let disposed = false
  let lastActivityAt = now()
  let typingUntilAt = 0
  let lastEmitAt = 0
  let lastStateKey = ''
  let typingTimer: ReturnType<typeof setTimeout> | undefined

  const readVisibility = (): boolean => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden')
  const readFocus = (): boolean => (typeof document === 'undefined' ? true : document.hasFocus())

  const buildSample = async (): Promise<PresenceReportSample> => {
    const currentNow = now()
    const windowVisible = readVisibility()
    const windowFocused = readFocus()
    const typing = currentNow < typingUntilAt && windowVisible
    let idleSeconds = Math.max(0, Math.floor((currentNow - lastActivityAt) / 1000))
    let source: 'browser' | 'electron-power-monitor' = 'browser'
    let activeApp: string | undefined
    let fullscreen = false

    if (desktop !== undefined) {
      try {
        if (typeof desktop.getSystemIdleTime === 'function') {
          const osIdle = await desktop.getSystemIdleTime()
          if (typeof osIdle === 'number' && Number.isFinite(osIdle) && osIdle >= 0) {
            idleSeconds = Math.floor(osIdle)
            source = 'electron-power-monitor'
          }
        }
        if (typeof desktop.getForegroundWindowState === 'function') {
          const fg = await desktop.getForegroundWindowState()
          if (fg !== undefined && typeof fg === 'object') {
            fullscreen =  fg.fullscreen
            if (typeof fg.appName === 'string' && fg.appName.trim() !== '') {
              activeApp = fg.appName.trim()
            }
          }
        }
        activeApp ??= desktop.getActiveApp?.()
      } catch (_error: unknown) {
        // Fall back to browser-local activity clock when the desktop idle bridge is unavailable.
      }
    }

    let state: PresenceReportSample['state']
    if (typing) state = 'active'
    else if (fullscreen) state = 'focus'
    else if (!windowVisible) state = idleSeconds >= idleThresholdSeconds ? 'away' : 'idle'
    else if (idleSeconds >= idleThresholdSeconds) state = 'idle'
    else state = 'active'

    return {
      state,
      idleSeconds,
      windowVisible,
      windowFocused,
      typing,
      fullscreen,
      source,
      ...(activeApp === undefined || activeApp === '' ? {} : { activeApp }),
    }
  }

  const isDisposed = (): boolean => disposed
  const emit = async (force: boolean): Promise<void> => {
    if (isDisposed() || !options.isEnabled()) return
    const sample = await buildSample()
    if (isDisposed() || !options.isEnabled()) return
    const currentNow = now()
    const stateKey = `${sample.state}:${sample.windowVisible}:${sample.windowFocused}:${sample.typing}:${sample.fullscreen === true}`
    const changed = stateKey !== lastStateKey
    if (!force && !changed && currentNow - lastEmitAt < minEmitGapMs) return
    lastStateKey = stateKey
    lastEmitAt = currentNow
    try {
      await options.report(sample)
    } catch (_error: unknown) {
      // Presence telemetry is best-effort; transient transport failures retry on the next tick.
    }
  }

  const markActivity = (event: Event): void => {
    lastActivityAt = now()
    const editing = event.type === 'input' || (event.type === 'keydown' && isEditableTarget(event.target))
    if (editing) {
      const wasTyping = now() < typingUntilAt
      typingUntilAt = now() + typingHoldMs
      if (typingTimer !== undefined) clearTimeout(typingTimer)
      typingTimer = setTimeout(() => {
        typingTimer = undefined
        void emit(true)
      }, typingHoldMs + 50)
      if (!wasTyping) void emit(true)
      return
    }
    void emit(false)
  }

  const onVisibilityOrFocus = (): void => {
    void emit(true)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', markActivity, { passive: true })
    window.addEventListener('keydown', markActivity, { passive: true })
    window.addEventListener('input', markActivity, { passive: true })
    window.addEventListener('focus', onVisibilityOrFocus)
    window.addEventListener('blur', onVisibilityOrFocus)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
  }

  const interval = setInterval(() => {
    void emit(true)
  }, heartbeatMs)

  return {
    flush: () => emit(true),
    dispose: () => {
      if (disposed) return
      disposed = true
      clearInterval(interval)
      if (typingTimer !== undefined) {
        clearTimeout(typingTimer)
        typingTimer = undefined
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', markActivity)
        window.removeEventListener('keydown', markActivity)
        window.removeEventListener('input', markActivity)
        window.removeEventListener('focus', onVisibilityOrFocus)
        window.removeEventListener('blur', onVisibilityOrFocus)
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus)
      }
    },
  }
}
