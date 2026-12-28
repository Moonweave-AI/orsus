/** Synchronous UI Automation COM access. No provider pointers outlive the calling apartment. */
import { Buffer } from 'node:buffer'
import { HostScreenDriverError } from '../../types.ts'
import type { KoffiModule, WindowsUiaElementInfo } from './win32-backend.ts'

type Point = { readonly x: number; readonly y: number }

/** One on-screen control of a window, read from the UI Automation control view. */
export interface WindowsUiaNode {
  /** Control type in one English word, such as `button` or `edit`. */
  readonly role: string
  readonly name: string
  /** Frame in virtual-desktop physical pixels. */
  readonly pixelBounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

/** `UIA_*ControlTypeId` values in order from 50000. */
const CONTROL_ROLES = [
  'button', 'calendar', 'checkbox', 'combobox', 'edit', 'link', 'image', 'listitem', 'list', 'menu', 'menubar', 'menuitem',
  'progressbar', 'radiobutton', 'scrollbar', 'slider', 'spinner', 'statusbar', 'tab', 'tabitem', 'text', 'toolbar', 'tooltip',
  'tree', 'treeitem', 'custom', 'group', 'thumb', 'datagrid', 'dataitem', 'document', 'splitbutton', 'window', 'pane', 'header',
  'headeritem', 'table', 'titlebar', 'separator', 'semanticzoom', 'appbar',
]
/** Roles worth listing even without a name. */
const UNNAMED_ROLES: ReadonlySet<string> = new Set(['button', 'checkbox', 'combobox', 'edit', 'radiobutton', 'slider', 'document'])
/** Bounds on one walk, so a huge document cannot stall the Host or fill the model's context. */
const MAX_LISTED = 200
const MAX_VISITED = 2000
const MAX_DEPTH = 40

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
  tree(hwnd: bigint): WindowsUiaNode[]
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
  const setValue = method('void *')
  const fromHandle = method('intptr_t', 'void *')
  const relative = method('void *', 'void *')
  const oleaut = ffi.load('oleaut32.dll')
  const freeString = oleaut.func('void __stdcall SysFreeString(void *)')
  // A BSTR carries its length before the text, so a plain wide string cannot stand in for one.
  const allocString = oleaut.func('void * __stdcall SysAllocString(str16)')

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
      const set = (self: bigint, text: string): unknown => {
        const bstr = allocString(text)
        if (!bstr) throw new HostScreenDriverError('HELPER_CRASHED', 'UI Automation could not receive the text.')
        try {
          return call(self, 3, setValue, bstr)
        } finally {
          freeString(bstr)
        }
      }
      const perform = (self: bigint) => {
        const hr = value === undefined ? call(self, 3, noArgs) : set(self, value)
        if (hr !== 0) {
          throw new HostScreenDriverError('INPUT_PARTIAL', 'UI Automation did not confirm delivery. Check the window before retrying.')
        }
        return true
      }
      return value === undefined
        ? pattern(element, INVOKE, perform) || pattern(element, TOGGLE, perform)
        : pattern(element, VALUE, perform)
    }) ?? false
  }

  /** A COM pointer the caller releases, or `undefined` when there is none. */
  function take(get: (out: Buffer) => unknown): bigint | undefined {
    const out = Buffer.alloc(width)
    return get(out) === 0 ? pointer(out) || undefined : undefined
  }

  function nodeOf(element: bigint): WindowsUiaNode | undefined {
    const offscreen = Buffer.alloc(4)
    if (call(element, 38, outArg, offscreen) === 0 && offscreen.readInt32LE() !== 0) return undefined
    const bounds = Buffer.alloc(16)
    if (call(element, 43, outArg, bounds) !== 0) return undefined
    const x = bounds.readInt32LE()
    const y = bounds.readInt32LE(4)
    const widthPx = bounds.readInt32LE(8) - x
    const height = bounds.readInt32LE(12) - y
    if (widthPx <= 0 || height <= 0) return undefined
    const type = Buffer.alloc(4)
    const role = (call(element, 21, outArg, type) === 0 ? CONTROL_ROLES[type.readInt32LE() - 50000] : undefined) ?? 'control'
    const text = Buffer.alloc(width)
    let name = ''
    if (call(element, 23, outArg, text) === 0 && pointer(text) !== 0n) {
      const decoded = ffi.decode(text, 0, 'str16')
      name = typeof decoded === 'string' ? decoded.replaceAll(/\s+/gu, ' ').trim().slice(0, 120) : ''
      freeString(pointer(text))
    }
    if (name === '' && !UNNAMED_ROLES.has(role)) return undefined
    return { role, name, pixelBounds: { x, y, width: widthPx, height } }
  }

  function tree(hwnd: bigint): WindowsUiaNode[] {
    return withAutomation(automation => withInterface(
      out => call(automation, 14, outArg, out), // get_ControlViewWalker
      walker => withInterface(out => call(automation, 6, fromHandle, hwnd, out), (root) => {
        const nodes: WindowsUiaNode[] = []
        let visited = 0
        const full = (): boolean => nodes.length >= MAX_LISTED || visited >= MAX_VISITED
        const walk = (element: bigint, depth: number): void => {
          visited += 1
          const node = nodeOf(element)
          if (node !== undefined) nodes.push(node)
          if (depth >= MAX_DEPTH) return
          let child = take(out => call(walker, 4, relative, element, out))
          while (child !== undefined) {
            const current = child
            try {
              walk(current, depth + 1)
              child = full() ? undefined : take(out => call(walker, 6, relative, current, out))
            } finally {
              call(current, 2, noArgs)
            }
          }
        }
        walk(root, 0)
        return nodes
      }),
    )) ?? []
  }

  return { inspect, dispatch, tree, available: () => withAutomation(() => true) ?? false }
}
