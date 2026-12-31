/** Physical display geometry, visible HWND ownership, and one-shot Win32 desktop capture. */
import { Buffer } from 'node:buffer'
import { DisplayId, type DisplayBounds } from '@moonweaveai/orsus-experimental-screen-session/types'
import { packWindowsPoint } from './win32-uia.ts'
import { HostScreenDriverError } from '../../types.ts'
import type {
  KoffiLibrary,
  KoffiModule,
  WindowsCapturedFrame,
  WindowsHwnd,
  WindowsMonitorInfo,
  WindowsScreenWindow,
} from './win32-backend.ts'

const GWL_EXSTYLE = -20
const WS_EX_TOPMOST = 0x00000008
const WS_EX_TRANSPARENT = 0x00000020
const WS_EX_TOOLWINDOW = 0x80
const WS_EX_LAYERED = 0x00080000
const WS_EX_NOREDIRECTIONBITMAP = 0x00200000
const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const DWMWA_CLOAKED = 14

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requireDisplay(value: unknown, operation: string): asserts value {
  if (!value) throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', operation + ' failed on the current Windows desktop.')
}

/** Bind a function that a Windows edition or a locked-down machine may lack. */
function optional(
  library: () => KoffiLibrary,
  signature: string,
  log: (message: string) => void,
): ((...args: readonly unknown[]) => unknown) | undefined {
  try {
    return library().func(signature)
  } catch (error) {
    log(`[host-screen.windows] not available: ${signature.split('(')[0] ?? signature}: ${errorText(error)}`)
    return undefined
  }
}

/**
 * Bind physical-coordinate Windows APIs. Every capture owns its temporary GDI objects. One unreadable monitor
 * or window is skipped; an absent optional export falls back.
 * @param ffi - Native runtime for the current process.
 * @param log - Sink for skipped monitors and absent optional exports.
 * @returns Synchronous operations scoped to the caller's thread.
 */
export function bindWin32Display(ffi: KoffiModule, log: (message: string) => void = () => {}): {
  physical<T>(operation: () => T): T
  enumerateMonitors(): WindowsMonitorInfo[]
  listWindows(): WindowsScreenWindow[]
  sharesPixels(hwnd: WindowsHwnd, point: { readonly x: number; readonly y: number }): boolean
  capture(handle: WindowsHwnd, region?: DisplayBounds): WindowsCapturedFrame
} {
  const user = ffi.load('user32.dll')
  const gdi = ffi.load('gdi32.dll')
  const shcore = (): KoffiLibrary => ffi.load('shcore.dll')
  const dwm = (): KoffiLibrary => ffi.load('dwmapi.dll')
  const fromUser = (): KoffiLibrary => user
  const setDpi = user.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)')
  const device = user.func('int32_t __stdcall EnumDisplayDevicesW(void *, uint32_t, void *, uint32_t)')
  const settings = user.func('int32_t __stdcall EnumDisplaySettingsW(str16, uint32_t, void *)')
  const monitorAt = user.func('uintptr_t __stdcall MonitorFromPoint(int64_t, uint32_t)')
  const monitorInfo = user.func('int32_t __stdcall GetMonitorInfoW(uintptr_t, void *)')
  const getDpi = optional(shcore, 'int32_t __stdcall GetDpiForMonitor(uintptr_t, int32_t, _Out_ uint32_t *, _Out_ uint32_t *)', log)
  const systemDpi = optional(fromUser, 'uint32_t __stdcall GetDpiForSystem()', log)
  const windowDpi = optional(fromUser, 'uint32_t __stdcall GetDpiForWindow(uintptr_t)', log)
  const enumMonitors = optional(fromUser, 'int32_t __stdcall EnumDisplayMonitors(uintptr_t, void *, void *, intptr_t)', log)
  const enumWindows = user.func('int32_t __stdcall EnumWindows(void *, intptr_t)')
  const visible = user.func('int32_t __stdcall IsWindowVisible(uintptr_t)')
  const pidOf = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)')
  const iconic = optional(fromUser, 'int32_t __stdcall IsIconic(uintptr_t)', log)
  const exStyle = optional(fromUser, 'int32_t __stdcall GetWindowLongW(uintptr_t, int32_t)', log)
  const windowRect = optional(fromUser, 'int32_t __stdcall GetWindowRect(uintptr_t, void *)', log)
  const dwmAttribute = optional(dwm, 'int32_t __stdcall DwmGetWindowAttribute(uintptr_t, uint32_t, void *, uint32_t)', log)
  const getDC = user.func('uintptr_t __stdcall GetDC(uintptr_t)')
  const releaseDC = user.func('int32_t __stdcall ReleaseDC(uintptr_t, uintptr_t)')
  const createDC = gdi.func('uintptr_t __stdcall CreateCompatibleDC(uintptr_t)')
  const deleteDC = gdi.func('int32_t __stdcall DeleteDC(uintptr_t)')
  const createBitmap = gdi.func('uintptr_t __stdcall CreateCompatibleBitmap(uintptr_t, int32_t, int32_t)')
  const select = gdi.func('uintptr_t __stdcall SelectObject(uintptr_t, uintptr_t)')
  const deleteObject = gdi.func('int32_t __stdcall DeleteObject(uintptr_t)')
  const copy = gdi.func('int32_t __stdcall BitBlt(uintptr_t, int32_t, int32_t, int32_t, int32_t, uintptr_t, int32_t, int32_t, uint32_t)')
  const getBits = gdi.func('int32_t __stdcall GetDIBits(uintptr_t, uintptr_t, uint32_t, uint32_t, void *, void *, uint32_t)')

  function physical<T>(operation: () => T): T {
    const previous = setDpi(-4) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    requireDisplay(previous, 'SetThreadDpiAwarenessContext')
    try {
      return operation()
    } finally {
      requireDisplay(setDpi(previous), 'Restoring thread DPI awareness')
    }
  }

  function dpiOf(hmonitor: WindowsHwnd): { readonly x: number; readonly y: number } {
    const dx = [0]
    const dy = [0]
    if (getDpi?.(hmonitor, 0, dx, dy) === 0 && (dx[0] ?? 0) > 0 && (dy[0] ?? 0) > 0) return { x: dx[0] ?? 0, y: dy[0] ?? 0 }
    const system = systemDpi?.()
    const fallback = typeof system === 'number' && system > 0 ? system : 96
    return { x: fallback, y: fallback }
  }

  function describe(hmonitor: WindowsHwnd): WindowsMonitorInfo {
    const info = Buffer.alloc(104) // MONITORINFOEXW
    info.writeUInt32LE(info.length)
    requireDisplay(monitorInfo(hmonitor, info), 'GetMonitorInfoW')
    const x = info.readInt32LE(4)
    const y = info.readInt32LE(8)
    const width = info.readInt32LE(12) - x
    const height = info.readInt32LE(16) - y
    const name = info.toString('utf16le', 40).split('\0')[0]
    requireDisplay(name && width > 0 && height > 0, 'Monitor geometry')
    const dpi = dpiOf(hmonitor)
    return {
      id: DisplayId(name), hmonitor, name, pixelBounds: { x, y, width, height },
      dpiX: dpi.x, dpiY: dpi.y, primary: (info.readUInt32LE(36) & 1) !== 0,
    }
  }

  /** Run `operation` for one monitor; a monitor that cannot be read is logged and left out. */
  function addMonitor(result: Map<string, WindowsMonitorInfo>, label: string, operation: () => unknown): void {
    try {
      const handle = operation()
      requireDisplay(handle && (typeof handle === 'number' || typeof handle === 'bigint'), 'Monitor handle')
      if (!result.has(String(handle))) result.set(String(handle), describe(handle))
    } catch (error) {
      log(`[host-screen.windows] skipping ${label}: ${errorText(error)}`)
    }
  }

  // Koffi keeps every declared type for the life of the process, so each callback type is declared once.
  const callbackType = (parameters: string[]) => ffi.pointer(ffi.proto('__stdcall', 'int32_t', parameters))
  const monitorProc = callbackType(['uintptr_t', 'uintptr_t', 'void *', 'intptr_t'])
  const windowProc = callbackType(['uintptr_t', 'intptr_t'])

  /** Call a Win32 enumeration with a callback that lives for the duration of the call. */
  function enumerate(type: unknown, each: (...args: unknown[]) => void, run: (callback: unknown) => unknown): void {
    const callback = ffi.register((...args: unknown[]) => {
      each(...args)
      return 1
    }, type)
    try {
      requireDisplay(run(callback), 'Enumeration')
    } finally {
      ffi.unregister(callback)
    }
  }

  function enumerateMonitors(): WindowsMonitorInfo[] {
    return physical(() => {
      const result = new Map<string, WindowsMonitorInfo>()
      const descriptor = Buffer.alloc(840) // DISPLAY_DEVICEW
      const mode = Buffer.alloc(220) // DEVMODEW
      descriptor.writeUInt32LE(descriptor.length)
      mode.writeUInt16LE(mode.length, 68)
      for (let i = 0; device(null, i, descriptor, 0); i += 1) {
        if (!(descriptor.readUInt32LE(324) & 1)) continue // DISPLAY_DEVICE_ATTACHED_TO_DESKTOP
        const name = descriptor.toString('utf16le', 4, 68).split('\0')[0]
        addMonitor(result, name ?? `adapter ${String(i)}`, () => {
          requireDisplay(name && settings(name, 0xffffffff, mode), 'EnumDisplaySettingsW')
          return monitorAt(packWindowsPoint({ x: mode.readInt32LE(76), y: mode.readInt32LE(80) }), 0)
        })
      }
      // Mirrored, virtual and remote-session displays can be absent from the adapter list.
      if (result.size === 0 && enumMonitors !== undefined) {
        enumerate(monitorProc,
          (handle) => { addMonitor(result, 'monitor', () => handle) },
          callback => enumMonitors(0, null, callback, 0))
      }
      requireDisplay(result.size, 'Finding a monitor')
      return [...result.values()]
    })
  }

  function rectOf(hwnd: WindowsHwnd): DisplayBounds | undefined {
    const rect = Buffer.alloc(16)
    if (dwmAttribute?.(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, rect, 16) !== 0 && !windowRect?.(hwnd, rect)) return undefined
    const x = rect.readInt32LE(0)
    const y = rect.readInt32LE(4)
    const width = rect.readInt32LE(8) - x
    const height = rect.readInt32LE(12) - y
    return width > 0 && height > 0 ? { x, y, width, height } : undefined
  }

  /** The window, or `undefined` when it is hidden or closed while being read. */
  function windowOf(hwnd: WindowsHwnd): WindowsScreenWindow | undefined {
    if (!visible(hwnd)) return undefined
    const owner = [0]
    if (!pidOf(hwnd, owner) || !owner[0]) return undefined
    const bounds = rectOf(hwnd)
    if (bounds === undefined) return undefined
    const cloaked = Buffer.alloc(4)
    const style = exStyle?.(hwnd, GWL_EXSTYLE)
    const bits = typeof style === 'number' ? style : 0
    return {
      hwnd,
      pid: owner[0],
      bounds,
      minimized: Boolean(iconic?.(hwnd)),
      cloaked: dwmAttribute?.(hwnd, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked.readUInt32LE() !== 0,
      // A layered or transparent window, and a topmost composition surface, may show what is behind it.
      seeThrough: (bits & (WS_EX_LAYERED | WS_EX_TRANSPARENT)) !== 0
        || ((bits & WS_EX_TOPMOST) !== 0 && (bits & WS_EX_NOREDIRECTIONBITMAP) !== 0),
      clickThrough: (bits & WS_EX_TRANSPARENT) !== 0,
      toolWindow: (bits & WS_EX_TOOLWINDOW) !== 0,
    }
  }

  /** Visible top-level windows from the front to the back. */
  function listWindows(): WindowsScreenWindow[] {
    return physical(() => {
      const result: WindowsScreenWindow[] = []
      enumerate(windowProc, (hwnd) => {
        if (typeof hwnd !== 'number' && typeof hwnd !== 'bigint') return
        const window = windowOf(hwnd)
        if (window !== undefined) result.push(window)
      }, callback => enumWindows(callback, 0))
      return result
    })
  }

  /**
   * Whether a window at `point` counts in the same pixels as the screen. A posted message is not scaled for a
   * program that draws for another DPI, so coordinates posted to it land elsewhere.
   */
  function sharesPixels(hwnd: WindowsHwnd, point: { readonly x: number; readonly y: number }): boolean {
    return physical(() => {
      const own = windowDpi?.(hwnd)
      if (typeof own !== 'number' || own === 0) return true
      const monitor = monitorAt(packWindowsPoint(point), 2) // MONITOR_DEFAULTTONEAREST
      return typeof monitor !== 'number' && typeof monitor !== 'bigint' ? true : own === dpiOf(monitor).x
    })
  }

  function capture(hmonitor: WindowsHwnd, region?: DisplayBounds): WindowsCapturedFrame {
    const monitorBounds = describe(hmonitor).pixelBounds
    const bounds = region === undefined
      ? monitorBounds
      : (() => {
        const left = Math.max(monitorBounds.x, Math.round(region.x))
        const top = Math.max(monitorBounds.y, Math.round(region.y))
        const right = Math.min(monitorBounds.x + monitorBounds.width, Math.round(region.x + region.width))
        const bottom = Math.min(monitorBounds.y + monitorBounds.height, Math.round(region.y + region.height))
        return right > left && bottom > top
          ? { x: left, y: top, width: right - left, height: bottom - top }
          : undefined
      })()
    if (bounds === undefined) {
      return { encoding: 'raw-rgba', bytes: Buffer.alloc(0), pixelWidth: 0, pixelHeight: 0 }
    }
    const { x, y, width, height } = bounds
    const size = width * height * 4
    requireDisplay(Number.isSafeInteger(size) && size <= 0x7fffffff, 'Bitmap size')
    const screen = getDC(0)
    requireDisplay(screen, 'GetDC')
    let memory: unknown
    let bitmap: unknown
    try {
      memory = createDC(screen)
      requireDisplay(memory, 'CreateCompatibleDC')
      bitmap = createBitmap(screen, width, height)
      requireDisplay(bitmap, 'CreateCompatibleBitmap')
      const original = select(memory, bitmap)
      requireDisplay(original, 'SelectObject')
      try {
        requireDisplay(copy(memory, 0, 0, width, height, screen, x, y, 0x40cc0020), 'BitBlt')
      } finally {
        requireDisplay(select(memory, original), 'Restoring the selected bitmap')
      }
      const header = Buffer.alloc(44) // BITMAPINFO with a top-down 32-bit BI_RGB bitmap
      header.writeUInt32LE(40)
      header.writeInt32LE(width, 4)
      header.writeInt32LE(-height, 8)
      header.writeUInt16LE(1, 12)
      header.writeUInt16LE(32, 14)
      const bytes = Buffer.alloc(size)
      requireDisplay(getBits(memory, bitmap, 0, height, bytes, header, 0) === height, 'GetDIBits')
      // Convert BGRX in place so the encoder can consume a single full-size buffer.
      for (let i = 0; i < size; i += 4) {
        const blue = bytes[i] ?? 0
        bytes[i] = bytes[i + 2] ?? 0
        bytes[i + 2] = blue
        bytes[i + 3] = 255
      }
      return { encoding: 'raw-rgba', bytes, pixelWidth: width, pixelHeight: height }
    } finally {
      if (memory) deleteDC(memory)
      if (bitmap) deleteObject(bitmap)
      releaseDC(0, screen)
    }
  }

  return {
    physical,
    enumerateMonitors,
    listWindows,
    sharesPixels,
    capture: (handle: WindowsHwnd, region?: DisplayBounds) => physical(() => capture(handle, region)),
  }
}
