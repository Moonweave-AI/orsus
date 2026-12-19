/** Agent-owned mapping from observed screenshot pixels or integer ratios to native window or display points. */
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import type { CuaAppHandle, CuaOperation, CuaWindowInfo } from './types.ts'
import { NativeError } from './native-client.ts'

/** Display, DPR, and desktop-generation metadata bound to an observed or captured frame. */
export interface CoordinateFrameMeta {
  /** Display identifier observed at capture time. */
  readonly displayId?: string | undefined
  /** Backing scale factor / DPR observed at capture time (for example `1` or `2`). */
  readonly scaleFactor?: number | undefined
  /** Monotonic desktop or compositor generation counter observed at capture time. */
  readonly generation?: number | undefined
}

interface Frame {
  width: number
  height: number
  image?: { width: number; height: number }
  displayId?: string | undefined
  scaleFactor?: number | undefined
  generation?: number | undefined
  staleReason?: 'display' | 'scaleFactor' | 'generation' | undefined
}

function staleReasonBetween(previous: Frame, next: CoordinateFrameMeta | undefined): Frame['staleReason'] {
  if (next === undefined) return undefined
  if (previous.displayId !== undefined && next.displayId !== undefined && previous.displayId !== next.displayId) {
    return 'display'
  }
  if (previous.scaleFactor !== undefined && next.scaleFactor !== undefined && previous.scaleFactor !== next.scaleFactor) {
    return 'scaleFactor'
  }
  if (previous.generation !== undefined && next.generation !== undefined && previous.generation !== next.generation) {
    return 'generation'
  }
  return undefined
}

const DEFAULT_DISPLAY_KEY = '__default__'

function displayKey(displayId: string | undefined): string {
  return displayId === undefined ? DEFAULT_DISPLAY_KEY : `display:${displayId}`
}

/** Tracks only the current window and display geometry and last successfully prepared screenshot. */
export class CuaCoordinates {
  private readonly applications = new Map<CuaAppHandle, Map<number, Frame>>()
  private readonly displays = new Map<string, Frame>()

  /**
   * Invalidate screenshot mappings when a window closes, changes size, or drifts in display, DPR, or generation.
   * @param appHandle - native application selection.
   * @param windows - freshly observed windows.
   * @param windowId - selected window for a scoped observation; omission means a complete application inventory.
   * @param metadata - optional display, scaleFactor (DPR), and desktop generation observed alongside `windows`.
   */
  observe(appHandle: CuaAppHandle, windows: readonly CuaWindowInfo[], windowId?: number, metadata?: CoordinateFrameMeta): void {
    const previous = this.applications.get(appHandle)
    const current = new Map<number, Frame>(windowId === undefined ? [] : previous)
    if (windowId !== undefined && !windows.some(window => window.windowId === windowId)) current.delete(windowId)
    for (const window of windows) {
      const { width, height } = window.bounds
      const old = previous?.get(window.windowId)
      const drift = old === undefined ? undefined : staleReasonBetween(old, metadata)
      if (old !== undefined && drift !== undefined) {
        current.set(window.windowId, {
          width,
          height,
          displayId: metadata?.displayId ?? old.displayId,
          scaleFactor: metadata?.scaleFactor ?? old.scaleFactor,
          generation: metadata?.generation ?? old.generation,
          staleReason: drift,
        })
      } else if (old !== undefined && old.width === width && old.height === height && old.staleReason === undefined) {
        current.set(window.windowId, {
          ...old,
          ...(metadata?.displayId === undefined ? {} : { displayId: metadata.displayId }),
          ...(metadata?.scaleFactor === undefined ? {} : { scaleFactor: metadata.scaleFactor }),
          ...(metadata?.generation === undefined ? {} : { generation: metadata.generation }),
        })
      } else {
        current.set(window.windowId, {
          width,
          height,
          ...(metadata?.displayId === undefined ? {} : { displayId: metadata.displayId }),
          ...(metadata?.scaleFactor === undefined ? {} : { scaleFactor: metadata.scaleFactor }),
          ...(metadata?.generation === undefined ? {} : { generation: metadata.generation }),
        })
      }
    }
    this.applications.set(appHandle, current)
  }

  /**
   * Record observed display geometry in display points; resizing or DPR/generation drift invalidates prior screenshots.
   * @param displayId - display identifier, or `undefined` for the active default display.
   * @param bounds - current display size in display points.
   * @param metadata - optional DPR/scaleFactor and generation observed for this display.
   */
  observeDisplay(displayId: string | undefined, bounds: { width: number; height: number }, metadata?: CoordinateFrameMeta): void {
    const key = displayKey(displayId)
    const old = this.displays.get(key)
    const nextMeta: CoordinateFrameMeta = { ...metadata, ...(displayId === undefined ? {} : { displayId }) }
    const drift = old === undefined ? undefined : staleReasonBetween(old, nextMeta)
    if (old !== undefined && drift !== undefined) {
      this.displays.set(key, {
        width: bounds.width,
        height: bounds.height,
        displayId: nextMeta.displayId ?? old.displayId,
        scaleFactor: nextMeta.scaleFactor ?? old.scaleFactor,
        generation: nextMeta.generation ?? old.generation,
        staleReason: drift,
      })
      return
    }
    const unchanged = old?.width === bounds.width && old.height === bounds.height && old.staleReason === undefined
    this.displays.set(key, unchanged
      ? {
        ...old,
        ...(nextMeta.displayId === undefined ? {} : { displayId: nextMeta.displayId }),
        ...(nextMeta.scaleFactor === undefined ? {} : { scaleFactor: nextMeta.scaleFactor }),
        ...(nextMeta.generation === undefined ? {} : { generation: nextMeta.generation }),
      }
      : {
        width: bounds.width,
        height: bounds.height,
        ...(nextMeta.displayId === undefined ? {} : { displayId: nextMeta.displayId }),
        ...(nextMeta.scaleFactor === undefined ? {} : { scaleFactor: nextMeta.scaleFactor }),
        ...(nextMeta.generation === undefined ? {} : { generation: nextMeta.generation }),
      })
  }

  /**
   * Bind the exact image delivered to the model to its native window size and optional display/DPR/generation metadata.
   * @param appHandle - native application selection.
   * @param windowId - selected native window.
   * @param bounds - capture-time window size in points.
   * @param image - encoded model-request image dimensions.
   * @param metadata - optional displayId, scaleFactor (DPR), and desktop generation at capture time.
   */
  screenshot(
    appHandle: CuaAppHandle,
    windowId: number,
    bounds: { width: number; height: number },
    image: { width: number; height: number },
    metadata?: CoordinateFrameMeta,
  ): void {
    let frames = this.applications.get(appHandle)
    if (!frames) { frames = new Map(); this.applications.set(appHandle, frames) }
    frames.set(windowId, {
      width: bounds.width,
      height: bounds.height,
      image: { width: image.width, height: image.height },
      ...(metadata?.displayId === undefined ? {} : { displayId: metadata.displayId }),
      ...(metadata?.scaleFactor === undefined ? {} : { scaleFactor: metadata.scaleFactor }),
      ...(metadata?.generation === undefined ? {} : { generation: metadata.generation }),
    })
  }

  /**
   * Bind the exact display screenshot delivered to the model to its native display size in points.
   * @param displayId - display identifier, or `undefined` for the active default display.
   * @param bounds - capture-time display size in points.
   * @param image - encoded model-request image dimensions.
   * @param metadata - optional scaleFactor (DPR) and desktop generation at capture time.
   */
  screenshotDisplay(
    displayId: string | undefined,
    bounds: { width: number; height: number },
    image: { width: number; height: number },
    metadata?: CoordinateFrameMeta,
  ): void {
    const resolvedDisplayId = metadata?.displayId ?? displayId
    this.displays.set(displayKey(displayId), {
      width: bounds.width,
      height: bounds.height,
      image: { width: image.width, height: image.height },
      ...(resolvedDisplayId === undefined ? {} : { displayId: resolvedDisplayId }),
      ...(metadata?.scaleFactor === undefined ? {} : { scaleFactor: metadata.scaleFactor }),
      ...(metadata?.generation === undefined ? {} : { generation: metadata.generation }),
    })
  }

  /**
   * Convert admitted coordinate arguments once, before native dispatch, and remove Host-only options (`relative`, `intent`).
   * Throws `STALE_SNAPSHOT` when the frame was invalidated by display, DPR (`scaleFactor`), or desktop-generation drift.
   * @param request - model request already checked by the operation schema.
   * @param expected - optional live display/DPR/generation state checked against the captured frame before dispatch.
   * @returns native parameters with Host-only options removed.
   */
  parameters(request: CuaOperation, expected?: CoordinateFrameMeta): Record<string, JsonValue> {
    const params = request.params
    const native = z.record(z.string(), z.json()).parse(params)
    delete native.intent
    if (!('x' in params) && !('fromX' in params)) return native
    const isWindowScoped = 'appHandle' in params
    const frame = isWindowScoped
      ? this.applications.get(params.appHandle as CuaAppHandle)?.get(params.windowId)
      : this.displays.get(displayKey(params.displayId))
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      throw isWindowScoped
        ? new NativeError('STALE_SNAPSHOT', `No screenshot of window ${String(params.windowId)} of ${params.appHandle} is current: call listWindows with this appHandle, then screenshot with this appHandle and windowId, and use pixels of that window screenshot`)
        : new NativeError('SCREENSHOT_REQUIRED', 'Take a display screenshot (screenshot without appHandle) before using display coordinates')
    }
    const drift = frame.staleReason ?? staleReasonBetween(frame, expected)
    if (drift !== undefined) {
      throw new NativeError(
        'STALE_SNAPSHOT',
        `Screenshot is stale (${drift} changed); take a fresh screenshot before dispatching pointer coordinates`,
      )
    }
    const relative = params.relative === true
    if (!relative && !frame.image) throw new NativeError('SCREENSHOT_REQUIRED', 'Take a fresh screenshot before using absolute pixel coordinates')
    const convert = (value: number, axis: 'width' | 'height'): number => {
      const pixels = frame.image?.[axis] ?? frame[axis]
      if (relative) return Math.min(value / 1000 * frame[axis], Math.max(0, frame[axis] - 1))
      if (value >= pixels) throw new NativeError('INVALID_ARGUMENT', 'Coordinate is outside the latest screenshot')
      return value * frame[axis] / pixels
    }
    delete native.relative
    if ('x' in params) { native.x = convert(params.x, 'width'); native.y = convert(params.y, 'height') }
    else {
      native.fromX = convert(params.fromX, 'width'); native.fromY = convert(params.fromY, 'height')
      native.toX = convert(params.toX, 'width'); native.toY = convert(params.toY, 'height')
    }
    return native
  }
}
