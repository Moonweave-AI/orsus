/**
 * Live Host-mode desktop (CUA) frame stream for the Computer Dock.
 * Streams real CUA preview frames (`cua/preview-frame`) and delegates cached host-display sampling to
 * `ctx.hostScreen`, reporting structured English status codes when the host-screen provider or OS Screen
 * Recording permission is unavailable.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/host-desktop
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { systemClock, type Clock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import type { FrameMailbox } from './mailbox.ts'
import type { HostDesktopStatusCode } from './types.ts'

const DEFAULT_WIDTH = 1280
const DEFAULT_HEIGHT = 800

/** Structural contract for `ctx.hostScreen` (`HostScreenService`). */
export interface HostScreenServiceLike {
  /** Check OS capture and accessibility permissions without opening permission prompts. */
  checkPermissions(signal?: AbortSignal): Promise<{
    readonly screenRecording: boolean
    readonly accessibility: boolean
    readonly listenEvent: boolean
    readonly sessionLocked: boolean | null
  }>
  /** Enumerate attached displays with logical bounds and scale factor. */
  listDisplays(signal?: AbortSignal): Promise<readonly {
    readonly id: string
    readonly name: string
    readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    readonly primary: boolean
  }[]>
  /** Crop a region from the latest cached host frame without recapturing. */
  cropLatestFrame(
    key: string,
    rect: {
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      readonly coordinateSpace?: 'pixels' | 'display-points'
    },
    options?: { readonly format?: 'webp' | 'jpeg' | 'png'; readonly quality?: number; readonly signal?: AbortSignal },
  ): Promise<{
    readonly mimeType: string
    readonly dataBase64: string
    readonly pixelWidth: number
    readonly pixelHeight: number
  }>
}

/** Explicit options for {@link connectHostDesktop}; callers resolve timings from validated `Config`. */
export interface HostDesktopStreamOptions {
  /** Milliseconds between host-screen cached-frame polls while the stream is open. */
  readonly captureIntervalMs: number
  /** Milliseconds to yield to fresh `cua/preview-frame` pushes before sampling `ctx.hostScreen`. */
  readonly cuaGraceMs: number
  /** JPEG quality (1-100) requested from `ctx.hostScreen.cropLatestFrame`. */
  readonly quality: number
  /** Clock owning poll timers and timestamps; defaults to the system clock. */
  readonly clock?: Clock | undefined
}

/** Structured result of probing Host desktop preview readiness. */
export interface HostDesktopAvailability {
  /** Machine-readable status code for localized UI copy. */
  readonly code: HostDesktopStatusCode
  /** Concise English diagnostic message without Host paths. */
  readonly message: string
  /** Latest cached frame captured during probing, when available. */
  readonly frame?: {
    readonly data: string
    readonly mimeType: string
    readonly width: number
    readonly height: number
  } | undefined
}

interface CuaPreviewFramePayload {
  readonly sessionId?: string
  readonly mimeType?: string
  readonly data?: string
  readonly width?: number
  readonly height?: number
}

function isSignalAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * Look up the optional `ctx.hostScreen` service using a structural guard.
 * @param ctx - Host Cordis context.
 * @returns the mounted host-screen service, or `undefined` when unavailable.
 */
export function resolveHostScreenService(ctx: Context): HostScreenServiceLike | undefined {
  const candidate: unknown = ctx.get('hostScreen' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  const record = candidate as Record<string, unknown>
  if (
    typeof record.checkPermissions !== 'function'
    || typeof record.listDisplays !== 'function'
    || typeof record.cropLatestFrame !== 'function'
  ) {
    return undefined
  }
  return candidate as HostScreenServiceLike
}

/**
 * Probe `ctx.hostScreen` availability and optionally read the latest cached host display frame.
 * @param ctx - Host Cordis context.
 * @param quality - JPEG encoding quality (1-100) for cached frame crops.
 * @param signal - cancels the probe.
 * @param includeFrame - Skip image encoding when only the desktop's status is needed.
 * @returns structured availability status and optional cached frame.
 */
export async function probeHostDesktopAvailability(
  ctx: Context,
  quality: number,
  signal: AbortSignal,
  includeFrame = true,
): Promise<HostDesktopAvailability> {
  const hostScreen = resolveHostScreenService(ctx)
  if (hostScreen === undefined) {
    return {
      code: 'HOST_SCREEN_UNAVAILABLE',
      message: 'Host screen capture provider is unavailable on this runtime.',
    }
  }
  try {
    const permissions = await hostScreen.checkPermissions(signal)
    if (isSignalAborted(signal)) {
      return {
        code: 'HOST_SCREEN_UNAVAILABLE',
        message: 'Host screen probe cancelled.',
      }
    }
    if (!permissions.screenRecording) {
      return {
        code: 'HOST_SCREEN_PERMISSION_REQUIRED',
        message: 'Screen Recording permission is required to preview this computer.',
      }
    }
    const displays = await hostScreen.listDisplays(signal)
    if (isSignalAborted(signal)) {
      return {
        code: 'HOST_SCREEN_UNAVAILABLE',
        message: 'Host screen probe cancelled.',
      }
    }
    const primary = displays.find(display => display.primary) ?? displays[0]
    if (primary === undefined) {
      return {
        code: 'HOST_SCREEN_UNAVAILABLE',
        message: 'No active host display was reported by the host screen provider.',
      }
    }
    if (!includeFrame) return { code: 'HOST_SCREEN_READY', message: 'Host screen provider is ready.' }
    const cropped = await hostScreen.cropLatestFrame(
      primary.id,
      {
        x: 0,
        y: 0,
        width: primary.bounds.width,
        height: primary.bounds.height,
        coordinateSpace: 'display-points',
      },
      { format: 'jpeg', quality, signal },
    )
    return {
      code: 'HOST_SCREEN_READY',
      message: 'Host screen preview is active.',
      frame: {
        data: cropped.dataBase64,
        mimeType: cropped.mimeType,
        width: cropped.pixelWidth,
        height: cropped.pixelHeight,
      },
    }
  } catch (error) {
    const code = (error as { readonly code?: unknown } | null)?.code
    if (isSignalAborted(signal) || code === 'NATIVE_CANCELLED') {
      return {
        code: 'HOST_SCREEN_UNAVAILABLE',
        message: 'Host screen probe cancelled.',
      }
    }
    if (code === 'PERMISSION_DENIED') {
      return {
        code: 'HOST_SCREEN_PERMISSION_REQUIRED',
        message: 'Screen Recording permission is required to preview this computer.',
      }
    }
    if (code === 'FRAME_NOT_CACHED' || code === 'NATIVE_BUSY') {
      return {
        code: 'HOST_SCREEN_READY',
        message: 'Host screen provider is ready and awaiting the next capture frame.',
      }
    }
    return {
      code: 'HOST_SCREEN_UNAVAILABLE',
      message: 'Host screen capture could not read a display frame.',
    }
  }
}

/**
 * Connect the Host-mode desktop view stream over `cua/preview-frame` and `ctx.hostScreen`.
 * Emits structured `host-status` frames when capture permission or provider access is absent.
 * @param ctx - Host Cordis context.
 * @param agent - Session owner being viewed.
 * @param mailbox - outgoing frame mailbox for this stream.
 * @param signal - aborts capture when the viewer closes.
 * @param cleanups - cleanup hooks owned by the stream.
 * @param options - explicit capture interval, CUA grace window, quality, and clock.
 * @returns no-op input sink (native host desktop input occurs directly on the host display).
 */
export async function connectHostDesktop(
  ctx: Context,
  agent: Agent,
  mailbox: FrameMailbox,
  signal: AbortSignal,
  cleanups: Array<() => void | Promise<void>>,
  options: HostDesktopStreamOptions,
): Promise<{ apply(): Promise<boolean> }> {
  const clock = options.clock ?? systemClock
  let lastCuaFrameAt = 0
  let lastStatusCode: HostDesktopStatusCode | undefined
  let inflight = false
  let timer: TimerHandle | undefined

  const rootBus = ctx.root as Context & {
    on(name: string, listener: (payload: unknown) => void): () => void
  }

  const pushStatusIfChanged = (code: HostDesktopStatusCode, message: string): void => {
    if (signal.aborted || lastStatusCode === code) return
    lastStatusCode = code
    mailbox.push({ type: 'host-status', code, message })
  }

  const offFrame = rootBus.on('cua/preview-frame', (raw) => {
    if (signal.aborted || typeof raw !== 'object' || raw === null) return
    const payload = raw as CuaPreviewFramePayload
    if (typeof payload.data !== 'string' || payload.data.length === 0) return
    if (payload.sessionId !== agent.id) return
    lastCuaFrameAt = clock.now().getTime()
    pushStatusIfChanged('HOST_SCREEN_READY', 'Host screen preview is active.')
    mailbox.push({
      type: 'frame',
      data: payload.data,
      width: typeof payload.width === 'number' && payload.width > 0 ? payload.width : DEFAULT_WIDTH,
      height: typeof payload.height === 'number' && payload.height > 0 ? payload.height : DEFAULT_HEIGHT,
    })
  })

  const sampleHostScreen = async (): Promise<void> => {
    if (signal.aborted || inflight) return
    if (lastCuaFrameAt > 0 && clock.now().getTime() - lastCuaFrameAt < options.cuaGraceMs) return
    const previousCuaFrameAt = lastCuaFrameAt
    inflight = true
    try {
      const availability = await probeHostDesktopAvailability(ctx, options.quality, signal)
      if (isSignalAborted(signal) || previousCuaFrameAt !== lastCuaFrameAt) return
      pushStatusIfChanged(availability.code, availability.message)
      if (availability.frame !== undefined) {
        mailbox.push({
          type: 'frame',
          data: availability.frame.data,
          width: availability.frame.width,
          height: availability.frame.height,
        })
      }
    } catch (_sampleError) {
      // Cancellation or transient host-screen probe errors must not escape background polling.
    } finally {
      inflight = false
    }
  }

  const scheduleNext = (): void => {
    if (signal.aborted) return
    timer = clock.setTimeout(() => {
      timer = undefined
      void sampleHostScreen().catch(() => undefined).finally(() => {
        scheduleNext()
      })
    }, options.captureIntervalMs)
  }

  const onAbort = (): void => {
    if (timer !== undefined) {
      clock.clearTimeout(timer)
      timer = undefined
    }
  }
  signal.addEventListener('abort', onAbort, { once: true })

  await sampleHostScreen()
  scheduleNext()

  cleanups.push(() => {
    signal.removeEventListener('abort', onAbort)
    if (timer !== undefined) {
      clock.clearTimeout(timer)
      timer = undefined
    }
    offFrame()
  })

  return {
    apply: () => Promise.resolve(true),
  }
}
