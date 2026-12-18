/** Synchronous UI Automation COM access. No provider pointers outlive the calling apartment. */
import { Buffer } from 'node:buffer'
import { HostScreenDriverError } from '../../types.ts'
import type { KoffiModule, WindowsUiaElementInfo } from './win32-backend.ts'

type Point = { readonly x: number; readonly y: number }

// UIAutomationClient.h GUIDs in native memory order.
const CLSID_AUTOMATION = Buffer.from('a4db48ffef600142aa8754103eef594e', 'hex')
const IID_AUTOMATION = Buffer.from('7de5cb30d0d92a45ab137ac5ac4825ee', 'hex')
const INVOKE = { id: 10000, iid: Buffer.from('be7f37fba68ed5469c736499642d3059', 'hex') }
const VALUE = { id: 10002, iid: Buffer.from('b1d84ca94408d64c9d2d640537ab39e9', 'hex') }
const TOGGLE = { id: 10015, iid: Buffer.from('5880cf948d9bb94a8bfd4cd0a33c8c70', 'hex') }

/**
 * Pass a POINT by value on both Win32 and Win64.
 * @param point - Signed physical coordinates.
 * @returns Little-endian pair of LONGs.
 */
export function packWindowsPoint(point: Point): bigint {
  return BigInt.asIntN(64, (BigInt(Math.round(point.y)) << 32n) | BigInt.asUintN(32, BigInt(Math.round(point.x))))
}

/**
 * Bind UIAutomationClient.h methods by vtable slot. Only read non-text metadata.
 * @param ffi - Native runtime.
 * @param width - Pointer width of the current process.
 * @returns Focus and hit-test operations, plus guarded pattern dispatch.
 */
export function bindWin32Automation(ffi: KoffiModule, width: 4 | 8): {
  inspect(point?: Point): WindowsUiaElementInfo | undefined
  dispatch(point: Point | undefined, value?: string): boolean
  available(): boolean
} {
  const ole = ffi.load('ole32.dll')
  const initialize = ole.func('int32_t __stdcall CoInitializeEx(void *, uint32_t)')
  const uninitialize = ole.func('void __stdcall CoUninitialize()')
  const create = ole.func('int32_t __stdcall CoCreateInstance(void *, void *, uint32_t, void *, void *)')
  const method = (...types: string[]) => ffi.proto('__stdcall', 'int32_t', ['void *', ...types])
  const noArgs = method()
  const outArg = method('void *')
  const hitTest = method('int64_t', 'void *')
  const patternAs = method('int32_t', 'void *', 'void *')
  const setValue = method('str16')

  function call(self: bigint, slot: number, type: unknown, ...args: unknown[]) {
    const table = ffi.decode(self, 0, 'void *')
    if (!table) throw new HostScreenDriverError('HELPER_CRASHED', 'Invalid UI Automation interface.')
    const fn = ffi.decode(table, slot * width, 'void *')
    if (!fn) throw new HostScreenDriverError('HELPER_CRASHED', 'Invalid UI Automation method.')
    return ffi.call(fn, type, self, ...args)
  }

  function pointer(out: Buffer): bigint {
    return width === 8 ? out.readBigUInt64LE() : BigInt(out.readUInt32LE())
  }

  function withInterface<T>(get: (out: Buffer) => unknown, use: (self: bigint) => T): T | undefined {
    const out = Buffer.alloc(width)
    if (get(out) !== 0) return undefined
    const self = pointer(out)
    if (!self) return undefined
    try {
      return use(self)
    } finally {
      call(self, 2, noArgs) // IUnknown::Release
    }
  }

  function withAutomation<T>(operation: (automation: bigint) => T): T | undefined {
    const hr = initialize(null, 0)
    // RPC_E_CHANGED_MODE means the host already initialized this thread in another apartment.
    if (hr !== 0 && hr !== 1 && hr !== -2147417850) return undefined
    try {
      return withInterface(out => create(CLSID_AUTOMATION, null, 1, IID_AUTOMATION, out), operation)
    } finally {
      if (hr === 0 || hr === 1) uninitialize()
    }
  }

  function withElement<T>(point: Point | undefined, use: (element: bigint) => T): T | undefined {
    return withAutomation(automation => withInterface(
      out => point === undefined
        ? call(automation, 8, outArg, out)
        : call(automation, 7, hitTest, packWindowsPoint(point), out),
      use,
    ))
  }

  function pattern(element: bigint, spec: typeof INVOKE, use: (self: bigint) => boolean): boolean {
    return withInterface(out => call(element, 14, patternAs, spec.id, spec.iid, out), use) ?? false
  }

  function isPassword(element: bigint): boolean {
    const result = Buffer.alloc(4)
    return call(element, 35, outArg, result) !== 0 || result.readInt32LE() !== 0
  }

  function inspect(point?: Point): WindowsUiaElementInfo | undefined {
    return withElement(point, (element) => {
      const pid = Buffer.alloc(4)
      const hwnd = Buffer.alloc(width)
      const bounds = Buffer.alloc(16)
      const password = isPassword(element)
      const result: WindowsUiaElementInfo = {
        isPassword: password,
        pid: call(element, 20, outArg, pid) === 0 ? pid.readUInt32LE() || undefined : undefined,
        hwnd: call(element, 36, outArg, hwnd) === 0 ? pointer(hwnd) || undefined : undefined,
        supportsInvokePattern: !password && pattern(element, INVOKE, () => true),
        supportsTogglePattern: !password && pattern(element, TOGGLE, () => true),
        supportsValuePattern: !password && pattern(element, VALUE, () => true),
      }
      if (call(element, 43, outArg, bounds) !== 0) return result
      const x = bounds.readInt32LE()
      const y = bounds.readInt32LE(4)
      const widthPx = bounds.readInt32LE(8) - x
      const height = bounds.readInt32LE(12) - y
      if (widthPx <= 0 || height <= 0) return result
      return { ...result, pixelBounds: { x, y, width: widthPx, height } }
    })
  }

  function dispatch(point: Point | undefined, value?: string): boolean {
    return withElement(point, (element) => {
      if (isPassword(element)) {
        throw new HostScreenDriverError('SECURE_FIELD_REFUSED', 'Windows cannot confirm an unprotected input. Take over directly.')
      }
      const perform = (self: bigint) => {
        const hr = value === undefined ? call(self, 3, noArgs) : call(self, 3, setValue, value)
        if (hr !== 0) {
          throw new HostScreenDriverError('PERMISSION_DENIED', 'UI Automation did not confirm delivery. Check the window before retrying.')
        }
        return true
      }
      return value === undefined
        ? pattern(element, INVOKE, perform) || pattern(element, TOGGLE, perform)
        : pattern(element, VALUE, perform)
    }) ?? false
  }

  return { inspect, dispatch, available: () => withAutomation(() => true) ?? false }
}
