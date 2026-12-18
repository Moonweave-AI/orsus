/** Physical display geometry, visible HWND ownership, and one-shot Win32 desktop capture. */
import { Buffer } from 'node:buffer'
import { DisplayId } from '@moonweaveai/orsus-experimental-screen-session/types'
import { packWindowsPoint } from './win32-uia.ts'
import { HostScreenDriverError } from '../../types.ts'
import type { KoffiModule, WindowsCapturedFrame, WindowsHwnd, WindowsMonitorInfo, WindowsWindowRecord } from './win32-backend.ts'

function requireDisplay(value: unknown, operation: string): asserts value {
  if (!value) throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', operation + ' failed on the current Windows desktop.')
}

/**
 * Bind physical-coordinate Windows APIs. Every capture owns its temporary GDI objects.
 * @param ffi - Native runtime for the current process.
 * @returns Synchronous operations scoped to the caller's thread.
 */
export function bindWin32Display(ffi: KoffiModule): {
  physical<T>(operation: () => T): T
  enumerateMonitors(): WindowsMonitorInfo[]
  listWindowsForPids(pids: readonly number[]): WindowsWindowRecord[]
  capture(handle: WindowsHwnd): WindowsCapturedFrame
} {
  const user = ffi.load('user32.dll')
  const gdi = ffi.load('gdi32.dll')
  const shcore = ffi.load('shcore.dll')
  const setDpi = user.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)')
  const device = user.func('int32_t __stdcall EnumDisplayDevicesW(void *, uint32_t, void *, uint32_t)')
  const settings = user.func('int32_t __stdcall EnumDisplaySettingsW(str16, uint32_t, void *)')
  const monitorAt = user.func('uintptr_t __stdcall MonitorFromPoint(int64_t, uint32_t)')
  const monitorInfo = user.func('int32_t __stdcall GetMonitorInfoW(uintptr_t, void *)')
  const getDpi = shcore.func('int32_t __stdcall GetDpiForMonitor(uintptr_t, int32_t, _Out_ uint32_t *, _Out_ uint32_t *)')
  const top = user.func('uintptr_t __stdcall GetTopWindow(uintptr_t)')
  const next = user.func('uintptr_t __stdcall GetWindow(uintptr_t, uint32_t)')
  const isWindow = user.func('int32_t __stdcall IsWindow(uintptr_t)')
  const visible = user.func('int32_t __stdcall IsWindowVisible(uintptr_t)')
  const pidOf = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)')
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

  function describe(hmonitor: WindowsHwnd): WindowsMonitorInfo {
    const info = Buffer.alloc(104) // MONITORINFOEXW
    info.writeUInt32LE(info.length)
    requireDisplay(monitorInfo(hmonitor, info), 'GetMonitorInfoW')
    const x = info.readInt32LE(4)
    const y = info.readInt32LE(8)
    const width = info.readInt32LE(12) - x
    const height = info.readInt32LE(16) - y
    const name = info.toString('utf16le', 40).split('\0')[0]
    const dx = [0]
    const dy = [0]
    requireDisplay(getDpi(hmonitor, 0, dx, dy) === 0, 'GetDpiForMonitor')
    const dpiX = dx[0] ?? 0
    const dpiY = dy[0] ?? 0
    requireDisplay(name && width > 0 && height > 0 && dpiX > 0 && dpiY > 0, 'Monitor geometry')
    return {
      id: DisplayId(name), hmonitor, name, pixelBounds: { x, y, width, height },
      dpiX, dpiY, primary: (info.readUInt32LE(36) & 1) !== 0,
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
        requireDisplay(name && settings(name, 0xffffffff, mode), 'EnumDisplaySettingsW')
        const point = packWindowsPoint({ x: mode.readInt32LE(76), y: mode.readInt32LE(80) })
        const handle = monitorAt(point, 0)
        requireDisplay(handle && (typeof handle === 'number' || typeof handle === 'bigint'), 'MonitorFromPoint')
        if (!result.has(String(handle))) result.set(String(handle), describe(handle))
      }
      requireDisplay(result.size, 'EnumDisplayDevicesW')
      return [...result.values()]
    })
  }

  function listWindowsForPids(pids: readonly number[]): WindowsWindowRecord[] {
    const result: WindowsWindowRecord[] = []
    const visited = new Set<string>()
    let hwnd = top(0)
    requireDisplay(hwnd, 'GetTopWindow')
    while (hwnd) {
      requireDisplay((typeof hwnd === 'number' || typeof hwnd === 'bigint') && !visited.has(String(hwnd)), 'Window order')
      visited.add(String(hwnd))
      if (visible(hwnd)) {
        const owner = [0]
        requireDisplay(pidOf(hwnd, owner), 'GetWindowThreadProcessId')
        const pid = owner[0] ?? 0
        if (pids.includes(pid)) result.push({ hwnd, pid })
      }
      const following = next(hwnd, 2) // GW_HWNDNEXT
      requireDisplay(following || isWindow(hwnd), 'Window enumeration')
      hwnd = following
    }
    return result
  }

  function capture(hmonitor: WindowsHwnd): WindowsCapturedFrame {
    const { x, y, width, height } = describe(hmonitor).pixelBounds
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

  return { physical, enumerateMonitors, listWindowsForPids, capture: (handle: WindowsHwnd) => physical(() => capture(handle)) }
}
