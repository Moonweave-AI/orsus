/**
 * Visibility-gated `Page.startScreencast` / `Page.stopScreencast` controller for one agent browser tab.
 * Guarantees 0 fps (stops screencast immediately and drops any trailing frames) whenever the dock is collapsed,
 * paces emitted frames to `screencastMaxFps` when visible, and keeps frames strictly in memory.
 * @module
 */

import type { ElectronTabBounds, ElectronTabBridge, ElectronTabCdpEvent } from './bridge.ts'
import type { ScreencastFormat } from './config.ts'

/** In-memory screencast frame delivered to preview subscribers; never persisted to disk. */
export interface ScreencastFrame {
  readonly tabId: string
  readonly data: string
  readonly format: ScreencastFormat
  readonly width: number
  readonly height: number
  readonly timestamp: number
  readonly sessionId: number
}

/** Resolved screencast settings passed to {@link ScreencastController}. */
export interface ScreencastSettings {
  readonly maxFps: number
  readonly quality: number
  readonly maxWidth: number
  readonly maxHeight: number
  readonly format: ScreencastFormat
  readonly commandTimeoutMs: number
}

/** Collaborators of {@link ScreencastController}. */
export interface ScreencastControllerOptions {
  readonly tabId: string
  readonly bridge: ElectronTabBridge
  readonly settings: ScreencastSettings
  /** Keep Chromium painting an attached preview on platforms that suspend hidden windows. */
  readonly wakeHiddenView?: boolean
  readonly now?: (() => number) | undefined
  readonly warn?: ((message: string, error?: unknown) => void) | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Controls `Page.startScreencast` / `Page.stopScreencast` for one agent browser tab based on dock visibility.
 * Starts collapsed (`visible = false`, 0 fps) until explicitly expanded.
 */
export class ScreencastController {
  private readonly tabId: string
  private readonly bridge: ElectronTabBridge
  private readonly settings: ScreencastSettings
  private readonly now: () => number
  private readonly warn: ((message: string, error?: unknown) => void) | undefined
  private readonly wakeHiddenView: boolean
  private wakeTimer: ReturnType<typeof setTimeout> | undefined
  private wakeRequest: AbortController | undefined
  private readonly subscribers = new Set<(frame: ScreencastFrame) => void>()
  private readonly unsubscribeEvents: () => void
  private visible = false
  private running = false
  private disposed = false
  private lastEmittedAtMs = -Infinity
  private pending: ScreencastFrame | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private transitionTail: Promise<void> = Promise.resolve()

  /** @param options - Tab identifier, Electron bridge, validated screencast settings, and optional clock/logger. */
  constructor(options: ScreencastControllerOptions) {
    this.tabId = options.tabId
    this.bridge = options.bridge
    this.settings = options.settings
    this.wakeHiddenView = options.wakeHiddenView === true
    this.now = options.now ?? (() => Date.now())
    this.warn = options.warn
    this.unsubscribeEvents = this.bridge.onCdpEvent(this.tabId, (event) => {
      this.handleCdpEvent(event)
    })
  }

  /** Whether the dock preview is currently marked visible. */
  get isVisible(): boolean { return this.visible }

  /** Whether `Page.startScreencast` is currently active on the tab. */
  get isRunning(): boolean { return this.running }

  /**
   * Subscribe to in-memory screencast frames while the dock preview is visible.
   * @param listener - Callback receiving paced frames (never persisted to disk).
   * @returns Disposer removing the subscriber.
   */
  subscribe(listener: (frame: ScreencastFrame) => void): () => void {
    this.subscribers.add(listener)
    this.scheduleWake()
    return () => {
      this.subscribers.delete(listener)
      if (this.subscribers.size === 0) this.stopWake()
    }
  }

  /**
   * Update dock visibility for this tab. Collapsing (`visible: false`) immediately stops screencast (0 fps);
   * expanding (`visible: true`) resumes `Page.startScreencast` at configured quality and `maxFps`.
   * @param visible - Whether the dock preview is expanded and visible.
   * @param bounds - Optional logical viewport bounds forwarded to Electron main.
   * @returns Completion once the serialized visibility transition settles.
   */
  setVisibility(visible: boolean, bounds?: ElectronTabBounds): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.visible = visible
    if (!visible) {
      this.stopWake()
      this.cancelPending()
    } else this.scheduleWake()
    this.bridge.setVisibility(this.tabId, visible, bounds)
    const step = this.transitionTail.then(async () => {
      if (this.disposed) return
      const desired = this.visible
      if (!desired) {
        if (this.running) {
          this.running = false
          await this.sendStopScreencast()
        }
        return
      }
      if (this.running) return
      await this.sendStartScreencast()
      // Re-check visibility in case collapse or disposal raced while startScreencast was in flight.
      if (this.shouldStopAfterStart()) {
        this.running = false
        await this.sendStopScreencast()
      }
    })
    this.transitionTail = step.then(() => undefined, () => undefined)
    return step
  }

  private shouldStopAfterStart(): boolean {
    return (!this.visible || this.disposed) && this.running
  }

  /**
   * Stop any active screencast, unsubscribe from bridge events, and clear all subscribers. Idempotent.
   * @returns Completion once screencast shutdown settles.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.visible = false
    this.stopWake()
    this.cancelPending()
    this.unsubscribeEvents()
    this.subscribers.clear()
    await this.transitionTail
    if (this.running) {
      this.running = false
      await this.sendStopScreencast()
    }
  }

  private async sendStartScreencast(): Promise<void> {
    const signal = AbortSignal.timeout(this.settings.commandTimeoutMs)
    await this.bridge.sendCdpCommand(this.tabId, 'Page.startScreencast', {
      format: this.settings.format,
      quality: this.settings.quality,
      maxWidth: this.settings.maxWidth,
      maxHeight: this.settings.maxHeight,
      everyNthFrame: 1,
    }, undefined, signal)
    this.running = true
    this.scheduleWake()
  }

  private stopWake(): void {
    clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    this.wakeRequest?.abort()
  }

  // Hidden macOS views can suspend requestAnimationFrame. Never clip a compositor
  // refresh: Chromium also applies clip dimensions to the concurrent screencast.
  private scheduleWake(): void {
    if (!this.wakeHiddenView || !this.visible || !this.running || this.disposed || this.subscribers.size === 0 || this.wakeRequest) return
    clearTimeout(this.wakeTimer)
    this.wakeTimer = setTimeout(() => {
      const controller = new AbortController()
      this.wakeRequest = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.settings.commandTimeoutMs)])
      void this.bridge.sendCdpCommand(this.tabId, 'Page.captureScreenshot', {
        format: 'jpeg', fromSurface: true, quality: 0, captureBeyondViewport: false,
      }, undefined, signal).catch((error: unknown) => {
        if (!controller.signal.aborted) this.warn?.('Could not refresh the hidden browser preview.', error)
      }).finally(() => {
        this.wakeRequest = undefined
        this.scheduleWake()
      })
    }, Math.ceil(1000 / this.settings.maxFps))
  }

  private async sendStopScreencast(): Promise<void> {
    try {
      const signal = AbortSignal.timeout(this.settings.commandTimeoutMs)
      await this.bridge.sendCdpCommand(this.tabId, 'Page.stopScreencast', {}, undefined, signal)
    } catch (error) {
      this.warn?.(`Screencast stop failed for tab "${this.tabId}".`, error)
    }
  }

  private handleCdpEvent(event: ElectronTabCdpEvent): void {
    if (event.method !== 'Page.screencastFrame' || event.params === undefined) return
    const sessionId = event.params.sessionId
    if (typeof sessionId !== 'number' || !Number.isSafeInteger(sessionId)) return

    // Always acknowledge frames so Chromium never stalls its frame pipeline.
    void this.bridge.sendCdpCommand(
      this.tabId,
      'Page.screencastFrameAck',
      { sessionId },
      undefined,
      AbortSignal.timeout(this.settings.commandTimeoutMs),
    ).catch((error: unknown) => {
      this.warn?.(`Screencast frame ack failed for tab "${this.tabId}".`, error)
    })

    // Collapsed or disposed tabs guarantee 0 fps emitted.
    if (!this.visible || this.disposed) return

    this.scheduleWake()
    const nowMs = this.now()
    const minIntervalMs = 1000 / this.settings.maxFps
    if (this.subscribers.size === 0) return

    const data = event.params.data
    if (typeof data !== 'string' || data.length === 0) return
    const metadata = isRecord(event.params.metadata) ? event.params.metadata : {}
    const width = typeof metadata.deviceWidth === 'number' && Number.isFinite(metadata.deviceWidth)
      ? metadata.deviceWidth
      : this.settings.maxWidth
    const height = typeof metadata.deviceHeight === 'number' && Number.isFinite(metadata.deviceHeight)
      ? metadata.deviceHeight
      : this.settings.maxHeight
    const timestamp = typeof metadata.timestamp === 'number' && Number.isFinite(metadata.timestamp)
      ? metadata.timestamp
      : nowMs

    const frame: ScreencastFrame = {
      tabId: this.tabId,
      data,
      format: this.settings.format,
      width,
      height,
      timestamp,
      sessionId,
    }
    const remaining = minIntervalMs - (nowMs - this.lastEmittedAtMs)
    if (remaining > 0) {
      this.pending = frame
      this.timer ??= setTimeout(() => {
        const latest = this.pending
        this.cancelPending()
        if (latest !== undefined) this.deliver(latest)
      }, Math.ceil(remaining))
      return
    }
    this.cancelPending()
    this.deliver(frame)
  }

  private cancelPending(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    this.lastEmittedAtMs = -Infinity
  }

  private deliver(frame: ScreencastFrame): void {
    this.lastEmittedAtMs = this.now()
    for (const subscriber of [...this.subscribers]) {
      if (!this.visible || this.disposed) break
      try {
        subscriber(frame)
      } catch (error) {
        this.warn?.('Browser preview subscriber failed.', error)
      }
    }
  }
}
