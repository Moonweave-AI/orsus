/** Agent-owned mapping from observed screenshot pixels or integer ratios to native window or display points. */
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import type { CuaAppHandle, CuaOperation, CuaWindowInfo } from './types.ts'
import { NativeError } from './native-client.ts'

interface Frame {
  width: number
  height: number
  image?: { width: number; height: number }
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
   * Invalidate screenshot mappings when a window closes or changes size.
   * @param appHandle - native application selection.
   * @param windows - freshly observed windows.
   * @param windowId - selected window for a scoped observation; omission means a complete application inventory.
   */
  observe(appHandle: CuaAppHandle, windows: readonly CuaWindowInfo[], windowId?: number): void {
    const previous = this.applications.get(appHandle)
    const current = new Map<number, Frame>(windowId === undefined ? [] : previous)
    if (windowId !== undefined && !windows.some(window => window.windowId === windowId)) current.delete(windowId)
    for (const window of windows) {
      const { width, height } = window.bounds
      const old = previous?.get(window.windowId)
      current.set(window.windowId, old?.width === width && old.height === height ? old : { width, height })
    }
    this.applications.set(appHandle, current)
  }

  /**
   * Record observed display geometry in display points; resizing invalidates any prior display screenshot mapping.
   * @param displayId - display identifier, or `undefined` for the active default display.
   * @param bounds - current display size in display points.
   */
  observeDisplay(displayId: string | undefined, bounds: { width: number; height: number }): void {
    const key = displayKey(displayId)
    const old = this.displays.get(key)
    const unchanged = old?.width === bounds.width && old.height === bounds.height
    this.displays.set(key, unchanged ? old : { width: bounds.width, height: bounds.height })
  }

  /**
   * Bind the exact image delivered to the model to its native window size.
   * @param appHandle - native application selection.
   * @param windowId - selected native window.
   * @param bounds - capture-time window size in points.
   * @param image - encoded model-request image dimensions.
   */
  screenshot(
    appHandle: CuaAppHandle, windowId: number, bounds: { width: number; height: number }, image: { width: number; height: number },
  ): void {
    let frames = this.applications.get(appHandle)
    if (!frames) { frames = new Map(); this.applications.set(appHandle, frames) }
    frames.set(windowId, { width: bounds.width, height: bounds.height, image: { width: image.width, height: image.height } })
  }

  /**
   * Bind the exact display screenshot delivered to the model to its native display size in points.
   * @param displayId - display identifier, or `undefined` for the active default display.
   * @param bounds - capture-time display size in points.
   * @param image - encoded model-request image dimensions.
   */
  screenshotDisplay(
    displayId: string | undefined, bounds: { width: number; height: number }, image: { width: number; height: number },
  ): void {
    this.displays.set(displayKey(displayId), {
      width: bounds.width,
      height: bounds.height,
      image: { width: image.width, height: image.height },
    })
  }

  /**
   * Convert admitted coordinate arguments once, before native dispatch, and remove Host-only options (`relative`, `intent`).
   * @param request - model request already checked by the operation schema.
   * @returns native parameters with Host-only options removed.
   */
  parameters(request: CuaOperation): Record<string, JsonValue> {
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
