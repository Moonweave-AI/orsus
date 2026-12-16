/**
 * Live Linux subprocess / D-Bus adapters implementing {@link X11NativeBackend} and
 * {@link WaylandPortalBackend} with scrubbed child environments, plus pure parsers
 * (`parseXrandrOutput`, `parseXInputListOutput`, `scrubbedLinuxEnv`) testable cross-platform.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/native-adapters
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import type { CuaMouseButton } from '@moonweaveai/orsus-cua/api'
import { DisplayId, type DisplayInfo } from '@moonweaveai/orsus-experimental-screen-session/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ResolvedConfig } from '../../config.ts'
import {
  HostScreenDriverError,
  type DriverInputAction,
  type HostScreenPermissions,
  type HostScreenTargetInspection,
} from '../../types.ts'
import { keyNameToX11Keysym, type LinuxRawCapturedFrame } from './shared.ts'
import type {
  WaylandPortalAvailability,
  WaylandPortalBackend,
  WaylandPortalSession,
  WaylandStreamInfo,
  WaylandTargetInfo,
} from './wayland-driver.ts'
import {
  isXTestDeviceInfo,
  type X11NativeBackend,
  type X11TargetInfo,
  type XInput2DeviceInfo,
  type XInput2RawEvent,
} from './x11-driver.ts'

const execFileAsync = promisify(execFile)

const SENSITIVE_ENV_KEY_PATTERN = /(?:KEY|SECRET|TOKEN|PASSWORD)/i

/** Options customizing live Linux subprocess / D-Bus backend executables and environment. */
export interface LinuxLiveAdapterOptions {
  /** Python 3 executable with `gi.repository.Atspi` and `gi.repository.Gio`; defaults to `'/usr/bin/python3'`. */
  readonly pythonExecutable?: string | undefined
  /** Environment mapping inherited (after secret scrubbing) by Linux desktop commands; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Optional diagnostic log sink. */
  readonly log?: ((message: string) => void) | undefined
}

/**
 * Copy `env` while stripping any variable name containing `KEY`, `SECRET`, `TOKEN`, or `PASSWORD`
 * so harness credentials never leak into spawned Linux desktop utilities.
 * @param env - source environment mapping; defaults to `process.env`.
 * @returns scrubbed string-only environment record safe for child processes.
 */
export function scrubbedLinuxEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_KEY_PATTERN.test(key)) continue
    clean[key] = value
  }
  return clean
}

const XRANDR_CONNECTED_PATTERN = /^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/

/**
 * Parse `xrandr --query` stdout into {@link DisplayInfo} entries with logical bounds and primary flags.
 * @param stdout - raw stdout produced by `xrandr --query`.
 * @returns parsed list of active connected X11 displays.
 */
export function parseXrandrOutput(stdout: string): DisplayInfo[] {
  const displays: DisplayInfo[] = []
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    const match = XRANDR_CONNECTED_PATTERN.exec(line)
    if (match === null) continue
    const name = match[1]
    const primary = match[2] !== undefined
    const width = Number.parseInt(match[3] ?? '0', 10)
    const height = Number.parseInt(match[4] ?? '0', 10)
    const x = Number.parseInt(match[5] ?? '0', 10)
    const y = Number.parseInt(match[6] ?? '0', 10)
    if (name === undefined || width <= 0 || height <= 0) continue
    displays.push({
      id: DisplayId(name),
      name,
      bounds: { x, y, width, height },
      scaleFactor: 1,
      primary,
    })
  }
  if (displays.length > 0 && !displays.some(display => display.primary)) {
    const first = displays[0]
    if (first !== undefined) {
      displays[0] = { ...first, primary: true }
    }
  }
  return displays
}

const XINPUT_LINE_PATTERN = /^(?:[⎡⎜⎣↳∼\s]+)?(.+?)\s+id=(\d+)\s+\[([^\]]+)\]/

function parseXInputUse(bracket: string): XInput2DeviceInfo['use'] {
  const lower = bracket.toLowerCase()
  if (lower.includes('master') && lower.includes('pointer')) return 'master-pointer'
  if (lower.includes('master') && lower.includes('keyboard')) return 'master-keyboard'
  if (lower.includes('slave') && lower.includes('pointer')) return 'slave-pointer'
  if (lower.includes('slave') && lower.includes('keyboard')) return 'slave-keyboard'
  return 'floating-slave'
}

/**
 * Parse `xinput list --short` (or `xinput list`) stdout into {@link XInput2DeviceInfo} records
 * with `isXTest` classified for virtual XTEST pointer and keyboard slave devices.
 * @param stdout - raw stdout produced by `xinput list`.
 * @returns parsed XInput2 device list.
 */
export function parseXInputListOutput(stdout: string): XInput2DeviceInfo[] {
  const devices: XInput2DeviceInfo[] = []
  for (const rawLine of stdout.split('\n')) {
    const match = XINPUT_LINE_PATTERN.exec(rawLine)
    if (match === null) continue
    const name = match[1]?.trim()
    const deviceId = Number.parseInt(match[2] ?? '', 10)
    const bracket = match[3] ?? ''
    if (name === undefined || name.length === 0 || !Number.isSafeInteger(deviceId)) continue
    const base: XInput2DeviceInfo = {
      deviceId,
      name,
      use: parseXInputUse(bracket),
    }
    devices.push({ ...base, isXTest: isXTestDeviceInfo(base) })
  }
  return devices
}

function pngDimensions(bytes: Uint8Array, fallbackWidth: number, fallbackHeight: number): { width: number; height: number } {
  if (
    bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }
  return { width: fallbackWidth, height: fallbackHeight }
}

function x11ButtonArg(button: CuaMouseButton): string {
  switch (button) {
    case 'left':
      return '1'
    case 'middle':
      return '2'
    case 'right':
      return '3'
    default:
      return assertNever(button, 'x11ButtonArg')
  }
}

function evdevButtonCode(button: CuaMouseButton): number {
  switch (button) {
    case 'left':
      return 0x110 // BTN_LEFT
    case 'right':
      return 0x111 // BTN_RIGHT
    case 'middle':
      return 0x112 // BTN_MIDDLE
    default:
      return assertNever(button, 'evdevButtonCode')
  }
}

const ATSPI_INSPECT_SCRIPT = String.raw`
import json, sys
mode = sys.argv[1]
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
except Exception:
    print(json.dumps({'available': False}))
    sys.exit(0)

def node_info(node):
    if node is None:
        return None
    role = node.get_role_name() or ''
    title = node.get_name() or ''
    app = node.get_application()
    pid = app.get_process_id() if app is not None else 0
    app_name = (app.get_name() or '') if app is not None else ''
    box = None
    try:
        ext = Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN)
        if ext and ext.width >= 0 and ext.height >= 0:
            box = {'x': ext.x, 'y': ext.y, 'width': ext.width, 'height': ext.height}
    except Exception:
        box = None
    return {
        'available': True,
        'app': ({'pid': pid} if pid > 0 else {}) | ({'name': app_name} if app_name else {}),
        'role': role,
        'title': title if title else None,
        'bounds': box,
        'isSecureField': role.strip().lower().replace(' ', '-') == 'password-text',
    }

desktop = Atspi.get_desktop(0)
if mode == 'probe':
    print(json.dumps({'available': True}))
elif mode == 'focused':
    found = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        stack = [app]
        while stack and found is None:
            cur = stack.pop()
            try:
                states = cur.get_state_set()
                if states is not None and states.contains(Atspi.StateType.FOCUSED):
                    found = cur
                    break
                for j in range(cur.get_child_count()):
                    ch = cur.get_child_at_index(j)
                    if ch is not None:
                        stack.append(ch)
            except Exception:
                continue
    print(json.dumps(node_info(found) or {'available': True, 'found': False}))
elif mode == 'point':
    tx, ty = int(float(sys.argv[2])), int(float(sys.argv[3]))
    found = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        try:
            hit = Atspi.Component.get_accessible_at_point(app, tx, ty, Atspi.CoordType.SCREEN)
            if hit is not None:
                found = hit
                break
        except Exception:
            continue
    print(json.dumps(node_info(found) or {'available': True, 'found': False}))
elif mode == 'action':
    tx, ty = int(float(sys.argv[2])), int(float(sys.argv[3]))
    verb = sys.argv[4]
    val = sys.argv[5] if len(sys.argv) > 5 else ''
    done = False
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        try:
            hit = Atspi.Component.get_accessible_at_point(app, tx, ty, Atspi.CoordType.SCREEN)
            if hit is None:
                continue
            if verb == 'click' and Atspi.Action.get_n_actions(hit) > 0:
                Atspi.Action.do_action(hit, 0)
                done = True
                break
            if verb == 'setValue':
                Atspi.EditableText.set_text_contents(hit, val)
                done = True
                break
        except Exception:
            continue
    print(json.dumps({'handled': done}))
`

const WAYLAND_PORTAL_PROBE_SCRIPT = String.raw`
import json
result = {'screenCast': False, 'remoteDesktop': False, 'globalShortcuts': False, 'accessibility': False, 'sessionLocked': None}
try:
    import gi
    gi.require_version('Gio', '2.0')
    from gi.repository import Gio
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    proxy = Gio.DBusProxy.new_sync(
        bus, Gio.DBusProxyFlags.NONE, None,
        'org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
        'org.freedesktop.DBus.Introspectable', None,
    )
    xml = proxy.call_sync('Introspect', None, Gio.DBusCallFlags.NONE, 2000, None).unpack()[0]
    result['screenCast'] = 'org.freedesktop.portal.ScreenCast' in xml
    result['remoteDesktop'] = 'org.freedesktop.portal.RemoteDesktop' in xml
    result['globalShortcuts'] = 'org.freedesktop.portal.GlobalShortcuts' in xml
except Exception:
    pass
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    Atspi.get_desktop(0)
    result['accessibility'] = True
except Exception:
    pass
print(json.dumps(result))
`

const WAYLAND_PORTAL_SESSION_SCRIPT = String.raw`
import json, os, sys
op = sys.argv[1]
import gi
gi.require_version('Gio', '2.0')
gi.require_version('GLib', '2.0')
from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
sender = bus.get_unique_name()[1:].replace('.', '_')

def call_portal_request(iface, method, args_variant, token_prefix):
    token = f'{token_prefix}_{os.getpid()}'
    req_path = f'/org/freedesktop/portal/desktop/request/{sender}/{token}'
    loop = GLib.MainLoop()
    outcome = {}
    def on_response(_conn, _sender, _path, _iface, _sig, params):
        code, results = params.unpack()
        outcome['code'] = code
        outcome['results'] = results
        loop.quit()
    sub = bus.signal_subscribe(
        'org.freedesktop.portal.Desktop',
        'org.freedesktop.portal.Request',
        'Response',
        req_path,
        None,
        Gio.DBusSignalFlags.NO_MATCH_RULE,
        on_response,
    )
    try:
        bus.call_sync(
            'org.freedesktop.portal.Desktop',
            '/org/freedesktop/portal/desktop',
            iface,
            method,
            args_variant(token),
            None,
            Gio.DBusCallFlags.NONE,
            10000,
            None,
        )
        GLib.timeout_add_seconds(20, loop.quit)
        loop.run()
    finally:
        bus.signal_unsubscribe(sub)
    if outcome.get('code') != 0:
        raise RuntimeError(f'Portal {iface}.{method} rejected with code {outcome.get("code")}')
    return outcome.get('results', {})

if op == 'close':
    handle = sys.argv[2]
    bus.call_sync(
        'org.freedesktop.portal.Desktop', handle, 'org.freedesktop.portal.Session',
        'Close', None, None, Gio.DBusCallFlags.NONE, 3000, None,
    )
    print(json.dumps({'closed': True}))
elif op in ('open-screencast', 'open-remotedesktop'):
    restore_token = sys.argv[2] if len(sys.argv) > 2 else ''
    iface = 'org.freedesktop.portal.ScreenCast' if op == 'open-screencast' else 'org.freedesktop.portal.RemoteDesktop'
    sess_res = call_portal_request(
        iface, 'CreateSession',
        lambda tok: GLib.Variant('(a{sv})', ({
            'handle_token': GLib.Variant('s', tok),
            'session_handle_token': GLib.Variant('s', f'{tok}_sess'),
        },)),
        'orsus_create',
    )
    session_handle = sess_res['session_handle']
    select_opts = {
        'handle_token': GLib.Variant('s', f'orsus_sel_{os.getpid()}'),
        'persist_mode': GLib.Variant('u', 2),
    }
    if restore_token:
        select_opts['restore_token'] = GLib.Variant('s', restore_token)
    if op == 'open-screencast':
        select_opts['types'] = GLib.Variant('u', 1)
        call_portal_request(
            iface, 'SelectSources',
            lambda tok: GLib.Variant('(oa{sv})', (session_handle, {**select_opts, 'handle_token': GLib.Variant('s', tok)})),
            'orsus_sel',
        )
    else:
        select_opts['types'] = GLib.Variant('u', 3)
        call_portal_request(
            iface, 'SelectDevices',
            lambda tok: GLib.Variant('(oa{sv})', (session_handle, {**select_opts, 'handle_token': GLib.Variant('s', tok)})),
            'orsus_sel',
        )
    start_res = call_portal_request(
        iface, 'Start',
        lambda tok: GLib.Variant('(osa{sv})', (session_handle, '', {'handle_token': GLib.Variant('s', tok)})),
        'orsus_start',
    )
    streams = []
    for idx, item in enumerate(start_res.get('streams', [])):
        node_id, props = item
        size = props.get('size', (1920, 1080))
        pos = props.get('position', (0, 0))
        streams.append({
            'nodeId': int(node_id),
            'display': {
                'id': f'wayland-stream-{node_id}',
                'name': f'Wayland Display {idx + 1}',
                'bounds': {'x': int(pos[0]), 'y': int(pos[1]), 'width': int(size[0]), 'height': int(size[1])},
                'scaleFactor': 1,
                'primary': idx == 0,
            },
        })
    print(json.dumps({
        'sessionHandle': session_handle,
        'restoreToken': start_res.get('restore_token') or None,
        'streams': streams,
    }))
`

interface ParsedAtSpiPayload {
  readonly available?: boolean
  readonly found?: boolean
  readonly app?: { readonly pid?: number; readonly name?: string }
  readonly role?: string
  readonly title?: string | null
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
  readonly isSecureField?: boolean
}

function parseAtSpiPayload(raw: string): ParsedAtSpiPayload | undefined {
  try {
    return JSON.parse(raw.trim()) as ParsedAtSpiPayload
  } catch {
    return undefined
  }
}

function toTargetInspection(
  payload: ParsedAtSpiPayload,
  displayId?: DisplayInfo['id'],
): HostScreenTargetInspection {
  return {
    app: {
      ...(payload.app?.pid === undefined ? {} : { pid: payload.app.pid }),
      ...(payload.app?.name === undefined ? {} : { name: payload.app.name }),
      ...(displayId === undefined ? {} : { displayId: String(displayId) }),
    },
    ...(payload.role === undefined ? {} : { role: payload.role }),
    ...(payload.title === null || payload.title === undefined ? {} : { title: payload.title }),
    ...(payload.bounds === null || payload.bounds === undefined ? {} : { bounds: payload.bounds }),
    isSecureField: payload.isSecureField === true,
  }
}

async function runTextCommand(
  file: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], {
    env,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    signal,
  })
  return stdout
}

async function runBinaryCommand(
  file: string,
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const { stdout } = await execFileAsync(file, [...args], {
    env,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    encoding: 'buffer',
    signal,
  })
  return new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength)
}

function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const onDone = () => { resolve() }
    child.once('exit', onDone)
    child.once('error', onDone)
    child.kill('SIGTERM')
  })
}

function createAtSpiHelpers(
  python: string,
  env: Record<string, string>,
  axTimeoutMs: number,
) {
  const runAtSpi = async (args: readonly string[], signal?: AbortSignal): Promise<ParsedAtSpiPayload | undefined> => {
    try {
      const out = await runTextCommand(python, ['-c', ATSPI_INSPECT_SCRIPT, ...args], env, axTimeoutMs, signal)
      return parseAtSpiPayload(out)
    } catch {
      return undefined
    }
  }

  return {
    probe: async (signal?: AbortSignal): Promise<boolean> => {
      const payload = await runAtSpi(['probe'], signal)
      return payload?.available === true
    },

    inspectPoint: async (
      x: number,
      y: number,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<HostScreenTargetInspection> => {
      const screenX = Math.round(display.bounds.x + x)
      const screenY = Math.round(display.bounds.y + y)
      const payload = await runAtSpi(['point', String(screenX), String(screenY)], signal)
      if (payload === undefined || payload.found === false) {
        return { app: { displayId: String(display.id) }, isSecureField: false }
      }
      return toTargetInspection(payload, display.id)
    },

    inspectFocused: async (signal?: AbortSignal): Promise<HostScreenTargetInspection | undefined> => {
      const payload = await runAtSpi(['focused'], signal)
      if (payload === undefined || payload.found === false) return undefined
      return toTargetInspection(payload)
    },

    tryAction: async (
      action: DriverInputAction,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> => {
      if (action.kind !== 'click' && action.kind !== 'setValue') return false
      if (action.kind === 'setValue' && (action.x === undefined || action.y === undefined)) return false
      const x = Math.round(display.bounds.x + (action.x ?? 0))
      const y = Math.round(display.bounds.y + (action.y ?? 0))
      const extra = action.kind === 'setValue' ? [action.value] : []
      try {
        const out = await runTextCommand(
          python,
          ['-c', ATSPI_INSPECT_SCRIPT, 'action', String(x), String(y), action.kind, ...extra],
          env,
          axTimeoutMs,
          signal,
        )
        const parsed = JSON.parse(out.trim()) as { readonly handled?: boolean }
        return parsed.handled === true
      } catch {
        return false
      }
    },
  }
}

/**
 * Create the live Linux {@link X11NativeBackend} backed by `xrandr`, `xinput` (XInput2),
 * `xdotool` (`XSendEvent` / `XTest`), ImageMagick `import`, and AT-SPI2 over Python GI.
 * @param config - resolved host-screen plugin configuration supplying timeouts and bounds.
 * @param options - optional Python executable, environment mapping, and diagnostic log sink.
 * @returns live {@link X11NativeBackend} implementation.
 */
export function createLiveX11NativeBackend(
  config: ResolvedConfig,
  options: LinuxLiveAdapterOptions = {},
): X11NativeBackend {
  const python = options.pythonExecutable?.trim() || '/usr/bin/python3'
  const env = scrubbedLinuxEnv(options.env ?? process.env)
  const atspi = createAtSpiHelpers(python, env, config.axTimeoutMs)
  const children = new Set<ChildProcess>()

  return {
    async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
      const stdout = await runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs, signal)
      return parseXrandrOutput(stdout)
    },

    async getPointerPosition(signal?: AbortSignal): Promise<{ readonly x: number; readonly y: number } | undefined> {
      try {
        const stdout = await runTextCommand('xdotool', ['getmouselocation', '--shell'], env, config.requestTimeoutMs, signal)
        let x: number | undefined
        let y: number | undefined
        for (const line of stdout.split('\n')) {
          if (line.startsWith('X=')) x = Number.parseInt(line.slice(2), 10)
          if (line.startsWith('Y=')) y = Number.parseInt(line.slice(2), 10)
        }
        return x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
      } catch {
        return undefined
      }
    },

    async captureDisplayFrame(display: DisplayInfo, signal?: AbortSignal): Promise<LinuxRawCapturedFrame> {
      const crop = `${Math.round(display.bounds.width)}x${Math.round(display.bounds.height)}+${Math.round(display.bounds.x)}+${Math.round(display.bounds.y)}`
      const bytes = await runBinaryCommand(
        'import',
        ['-window', 'root', '-crop', crop, 'png:-'],
        env,
        config.screenshotTimeoutMs,
        signal,
      )
      const dims = pngDimensions(bytes, Math.round(display.bounds.width), Math.round(display.bounds.height))
      return {
        bytes,
        mimeType: 'image/png',
        pixelWidth: dims.width,
        pixelHeight: dims.height,
        capturedAt: Date.now(),
      }
    },

    async inspectTargetAt(x: number, y: number, display: DisplayInfo, signal?: AbortSignal): Promise<X11TargetInfo> {
      const inspected = await atspi.inspectPoint(x, y, display, signal)
      const screenX = Math.round(display.bounds.x + x)
      const screenY = Math.round(display.bounds.y + y)
      let windowId: number | undefined
      if (inspected.app.pid !== undefined) {
        try {
          const searchOut = await runTextCommand('xdotool', ['search', '--pid', String(inspected.app.pid)], env, config.requestTimeoutMs, signal)
          const candidateIds = searchOut.split('\n')
            .map(line => Number.parseInt(line.trim(), 10))
            .filter(id => Number.isSafeInteger(id) && id > 0)
          for (const candidateId of candidateIds) {
            try {
              const geom = await runTextCommand('xdotool', ['getwindowgeometry', '--shell', String(candidateId)], env, config.requestTimeoutMs, signal)
              let wx: number | undefined
              let wy: number | undefined
              let ww: number | undefined
              let wh: number | undefined
              for (const line of geom.split('\n')) {
                if (line.startsWith('X=')) wx = Number.parseInt(line.slice(2), 10)
                if (line.startsWith('Y=')) wy = Number.parseInt(line.slice(2), 10)
                if (line.startsWith('WIDTH=')) ww = Number.parseInt(line.slice(6), 10)
                if (line.startsWith('HEIGHT=')) wh = Number.parseInt(line.slice(7), 10)
              }
              if (wx !== undefined && wy !== undefined && ww !== undefined && wh !== undefined
                && screenX >= wx && screenX < wx + ww && screenY >= wy && screenY < wy + wh) {
                windowId = candidateId
                break
              }
            } catch (_error) {
              // Window closed or unmapped before geometry read; continue checking sibling windows.
            }
          }
          if (windowId === undefined && candidateIds.length > 0) {
            windowId = candidateIds[0]
          }
        } catch (_error) {
          // PID search failed; fall back to pointer location lookup below.
          windowId = undefined
        }
      }
      if (windowId === undefined) {
        try {
          const loc = await runTextCommand('xdotool', ['getmouselocation', '--shell'], env, config.requestTimeoutMs, signal)
          const winLine = loc.split('\n').find(line => line.startsWith('WINDOW='))
          if (winLine !== undefined) {
            const parsed = Number.parseInt(winLine.slice('WINDOW='.length), 10)
            if (Number.isSafeInteger(parsed) && parsed > 0) windowId = parsed
          }
        } catch (_error) {
          // X11 pointer query unavailable; omit windowId and allow Tier 1 / Tier 3 routing.
          windowId = undefined
        }
      }
      return {
        ...inspected,
        ...(windowId === undefined ? {} : { windowId }),
      }
    },

    inspectFocusedTarget(signal?: AbortSignal): Promise<X11TargetInfo | undefined> {
      return atspi.inspectFocused(signal)
    },

    tryAtSpiAction(
      _target: X11TargetInfo | undefined,
      action: DriverInputAction,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> {
      return atspi.tryAction(action, display, signal)
    },

    async tryXSendEvent(
      windowId: number,
      action: DriverInputAction,
      _display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> {
      const win = String(windowId)
      try {
        switch (action.kind) {
          case 'click': {
            const btn = x11ButtonArg(action.mouseButton ?? 'left')
            const repeat = String(action.clickCount ?? 1)
            await runTextCommand(
              'xdotool',
              ['mousemove', '--window', win, String(Math.round(action.x)), String(Math.round(action.y))],
              env,
              config.requestTimeoutMs,
              signal,
            )
            await runTextCommand(
              'xdotool',
              ['click', '--window', win, '--repeat', repeat, btn],
              env,
              config.requestTimeoutMs,
              signal,
            )
            return true
          }
          case 'typeText':
            await runTextCommand(
              'xdotool',
              ['type', '--window', win, '--clearmodifiers', '--', action.text],
              env,
              config.requestTimeoutMs,
              signal,
            )
            return true
          case 'pressKey':
            await runTextCommand(
              'xdotool',
              ['key', '--window', win, '--clearmodifiers', action.key],
              env,
              config.requestTimeoutMs,
              signal,
            )
            return true
          case 'drag':
          case 'scroll':
          case 'hover':
          case 'setValue':
            return false
          default:
            return assertNever(action, 'createLiveX11NativeBackend.tryXSendEvent')
        }
      } catch {
        return false
      }
    },

    async xtestMotion(screenX: number, screenY: number, signal?: AbortSignal): Promise<void> {
      await runTextCommand('xdotool', ['mousemove', '--sync', String(screenX), String(screenY)], env, config.requestTimeoutMs, signal)
    },

    async xtestButton(button: CuaMouseButton, pressed: boolean, signal?: AbortSignal): Promise<void> {
      const verb = pressed ? 'mousedown' : 'mouseup'
      await runTextCommand('xdotool', [verb, x11ButtonArg(button)], env, config.requestTimeoutMs, signal)
    },

    async xtestKey(keysym: number, pressed: boolean, signal?: AbortSignal): Promise<void> {
      const verb = pressed ? 'keydown' : 'keyup'
      await runTextCommand('xdotool', [verb, `0x${keysym.toString(16)}`], env, config.requestTimeoutMs, signal)
    },

    async xtestKeyName(key: string, pressed: boolean, signal?: AbortSignal): Promise<void> {
      const verb = pressed ? 'keydown' : 'keyup'
      const keysym = keyNameToX11Keysym(key)
      await runTextCommand('xdotool', [verb, `0x${keysym.toString(16)}`], env, config.requestTimeoutMs, signal)
    },

    async xtestTypeText(text: string, signal?: AbortSignal): Promise<void> {
      await runTextCommand('xdotool', ['type', '--clearmodifiers', '--', text], env, config.requestTimeoutMs, signal)
    },

    async xtestScroll(
      screenX: number,
      screenY: number,
      deltaLinesX: number,
      deltaLinesY: number,
      signal?: AbortSignal,
    ): Promise<void> {
      await runTextCommand('xdotool', ['mousemove', '--sync', String(screenX), String(screenY)], env, config.requestTimeoutMs, signal)
      if (deltaLinesY !== 0) {
        const btn = deltaLinesY > 0 ? '4' : '5'
        await runTextCommand(
          'xdotool',
          ['click', '--repeat', String(Math.abs(Math.round(deltaLinesY))), btn],
          env,
          config.requestTimeoutMs,
          signal,
        )
      }
      if (deltaLinesX !== 0) {
        const btn = deltaLinesX > 0 ? '7' : '6'
        await runTextCommand(
          'xdotool',
          ['click', '--repeat', String(Math.abs(Math.round(deltaLinesX))), btn],
          env,
          config.requestTimeoutMs,
          signal,
        )
      }
    },

    async queryXInput2Devices(signal?: AbortSignal): Promise<readonly XInput2DeviceInfo[]> {
      const stdout = await runTextCommand('xinput', ['list', '--short'], env, config.requestTimeoutMs, signal)
      return parseXInputListOutput(stdout)
    },

    subscribeXInput2RawEvents(handler: (event: XInput2RawEvent) => void): () => void {
      const child = spawn('xinput', ['test-xi2', '--root'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      children.add(child)
      let buffer = ''
      let currentType: XInput2RawEvent['type'] | undefined
      let currentDeviceId: number | undefined
      let currentDetail: number | undefined

      const flush = () => {
        if (currentType === undefined || currentDeviceId === undefined) return
        if (currentType === 'XI_RawMotion') {
          handler({ type: 'XI_RawMotion', deviceId: currentDeviceId, dx: 1, dy: 1 })
        } else if ((currentType === 'XI_RawButtonPress' || currentType === 'XI_RawButtonRelease') && currentDetail !== undefined) {
          handler({ type: currentType, deviceId: currentDeviceId, button: currentDetail })
        } else if ((currentType === 'XI_RawKeyPress' || currentType === 'XI_RawKeyRelease') && currentDetail !== undefined) {
          handler({ type: currentType, deviceId: currentDeviceId, keycode: currentDetail, key: `keycode:${currentDetail}` })
        }
        currentType = undefined
        currentDeviceId = undefined
        currentDetail = undefined
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk
        for (;;) {
          const idx = buffer.indexOf('\n')
          if (idx === -1) break
          const line = buffer.slice(0, idx).trim()
          buffer = buffer.slice(idx + 1)
          if (line.startsWith('EVENT type')) {
            flush()
            if (line.includes('(RawMotion)')) currentType = 'XI_RawMotion'
            else if (line.includes('(RawButtonPress)')) currentType = 'XI_RawButtonPress'
            else if (line.includes('(RawButtonRelease)')) currentType = 'XI_RawButtonRelease'
            else if (line.includes('(RawKeyPress)')) currentType = 'XI_RawKeyPress'
            else if (line.includes('(RawKeyRelease)')) currentType = 'XI_RawKeyRelease'
            else currentType = undefined
          } else if (line.startsWith('device:')) {
            const match = /\((\d+)\)/.exec(line)
            const idMatch = match?.[1] ?? /device:\s*(\d+)/.exec(line)?.[1]
            if (idMatch !== undefined) currentDeviceId = Number.parseInt(idMatch, 10)
          } else if (line.startsWith('detail:')) {
            const match = /detail:\s*(\d+)/.exec(line)
            if (match?.[1] !== undefined) currentDetail = Number.parseInt(match[1], 10)
          }
        }
      })

      child.once('exit', () => { children.delete(child) })
      return () => {
        children.delete(child)
        void terminateChild(child)
      }
    },

    subscribeRandRScreenChanges(handler: (displays: readonly DisplayInfo[]) => void): () => void {
      const child = spawn('xev', ['-root', '-event', 'randr'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      children.add(child)
      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk
        for (;;) {
          const idx = buffer.indexOf('\n')
          if (idx === -1) break
          const line = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 1)
          if (line.includes('RRScreenChangeNotify')) {
            void runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs)
              .then((stdout) => { handler(parseXrandrOutput(stdout)) })
              .catch((error: unknown) => {
                options.log?.(
                  `[host-screen.linux.x11] xrandr refresh failed: ${error instanceof Error ? error.message : String(error)}`,
                )
              })
          }
        }
      })
      child.once('exit', () => { children.delete(child) })
      return () => {
        children.delete(child)
        void terminateChild(child)
      }
    },

    async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
      let screenRecording = false
      try {
        await runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs, signal)
        screenRecording = true
      } catch {
        screenRecording = false
      }
      let listenEvent = false
      try {
        await runTextCommand('xinput', ['list', '--short'], env, config.requestTimeoutMs, signal)
        listenEvent = true
      } catch {
        listenEvent = false
      }
      const accessibility = await atspi.probe(signal)
      return {
        screenRecording,
        accessibility,
        listenEvent,
        sessionLocked: null,
      }
    },

    async dispose(): Promise<void> {
      const running = [...children]
      children.clear()
      await Promise.allSettled(running.map(child => terminateChild(child)))
    },
  }
}

interface RawPortalSessionPayload {
  readonly sessionHandle: string
  readonly restoreToken?: string | null
  readonly streams?: ReadonlyArray<{
    readonly nodeId: number
    readonly display: {
      readonly id: string
      readonly name: string
      readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly scaleFactor: number
      readonly primary: boolean
    }
  }>
}

function parsePortalSessionPayload(raw: string): WaylandPortalSession {
  const parsed = JSON.parse(raw.trim()) as RawPortalSessionPayload
  const streams: WaylandStreamInfo[] | undefined = parsed.streams?.map(stream => ({
    nodeId: stream.nodeId,
    display: {
      id: DisplayId(stream.display.id),
      name: stream.display.name,
      bounds: { ...stream.display.bounds },
      scaleFactor: stream.display.scaleFactor,
      primary: stream.display.primary,
    },
  }))
  return {
    sessionHandle: parsed.sessionHandle,
    ...(typeof parsed.restoreToken === 'string' && parsed.restoreToken.length > 0
      ? { restoreToken: parsed.restoreToken }
      : {}),
    ...(streams === undefined ? {} : { streams }),
  }
}

/**
 * Create the live Linux {@link WaylandPortalBackend} probing and driving XDG Desktop Portals over
 * session D-Bus (`ScreenCast` + PipeWire, `RemoteDesktop`, `GlobalShortcuts`) and AT-SPI2 via Python GI.
 * @param config - resolved host-screen plugin configuration supplying timeouts.
 * @param options - optional Python executable, environment mapping, and diagnostic log sink.
 * @returns live {@link WaylandPortalBackend} implementation.
 */
export function createLiveWaylandPortalBackend(
  config: ResolvedConfig,
  options: LinuxLiveAdapterOptions = {},
): WaylandPortalBackend {
  const python = options.pythonExecutable?.trim() || '/usr/bin/python3'
  const env = scrubbedLinuxEnv(options.env ?? process.env)
  const atspi = createAtSpiHelpers(python, env, config.axTimeoutMs)

  const openPortalSession = async (
    op: 'open-screencast' | 'open-remotedesktop',
    restoreToken: string | undefined,
    signal?: AbortSignal,
  ): Promise<WaylandPortalSession> => {
    try {
      const args = restoreToken === undefined ? [op] : [op, restoreToken]
      const out = await runTextCommand(
        python,
        ['-c', WAYLAND_PORTAL_SESSION_SCRIPT, ...args],
        env,
        config.requestTimeoutMs,
        signal,
      )
      return parsePortalSessionPayload(out)
    } catch (error) {
      throw new HostScreenDriverError(
        'DISPLAY_UNAVAILABLE',
        `Wayland portal ${op} failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  const closePortalSession = async (sessionHandle: string, signal?: AbortSignal): Promise<void> => {
    try {
      await runTextCommand(
        python,
        ['-c', WAYLAND_PORTAL_SESSION_SCRIPT, 'close', sessionHandle],
        env,
        config.graceMs,
        signal,
      )
    } catch (error) {
      options.log?.(
        `[host-screen.linux.wayland] portal close failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return {
    async checkPortals(signal?: AbortSignal): Promise<WaylandPortalAvailability> {
      try {
        const out = await runTextCommand(python, ['-c', WAYLAND_PORTAL_PROBE_SCRIPT], env, config.requestTimeoutMs, signal)
        const parsed = JSON.parse(out.trim()) as Partial<WaylandPortalAvailability>
        return {
          screenCast: parsed.screenCast === true,
          remoteDesktop: parsed.remoteDesktop === true,
          globalShortcuts: parsed.globalShortcuts === true,
          accessibility: parsed.accessibility === true,
          sessionLocked: typeof parsed.sessionLocked === 'boolean' ? parsed.sessionLocked : null,
        }
      } catch {
        return {
          screenCast: false,
          remoteDesktop: false,
          globalShortcuts: false,
          accessibility: false,
          sessionLocked: null,
        }
      }
    },

    openScreenCastSession(request, signal): Promise<WaylandPortalSession> {
      return openPortalSession('open-screencast', request.restoreToken, signal)
    },

    closeScreenCastSession(sessionHandle, signal): Promise<void> {
      return closePortalSession(sessionHandle, signal)
    },

    openRemoteDesktopSession(request, signal): Promise<WaylandPortalSession> {
      return openPortalSession('open-remotedesktop', request.restoreToken, signal)
    },

    closeRemoteDesktopSession(sessionHandle, signal): Promise<void> {
      return closePortalSession(sessionHandle, signal)
    },

    async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
      try {
        const stdout = await runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs, signal)
        return parseXrandrOutput(stdout)
      } catch {
        return []
      }
    },

    async grabPipeWireFrame(
      _sessionHandle: string,
      display: DisplayInfo,
      streamNodeId: number | undefined,
      signal?: AbortSignal,
    ): Promise<LinuxRawCapturedFrame> {
      if (streamNodeId === undefined) {
        throw new HostScreenDriverError(
          'DISPLAY_UNAVAILABLE',
          `No PipeWire stream node is attached for Wayland display "${display.id}".`,
        )
      }
      const bytes = await runBinaryCommand(
        'gst-launch-1.0',
        [
          '-q',
          'pipewiresrc',
          `path=${streamNodeId}`,
          'num-buffers=1',
          '!',
          'videoconvert',
          '!',
          'pngenc',
          '!',
          'fdsink',
          'fd=1',
        ],
        env,
        config.screenshotTimeoutMs,
        signal,
      )
      const dims = pngDimensions(bytes, Math.round(display.bounds.width), Math.round(display.bounds.height))
      return {
        bytes,
        mimeType: 'image/png',
        pixelWidth: dims.width,
        pixelHeight: dims.height,
        capturedAt: Date.now(),
      }
    },

    inspectTargetAt(x: number, y: number, display: DisplayInfo, signal?: AbortSignal): Promise<WaylandTargetInfo> {
      return atspi.inspectPoint(x, y, display, signal)
    },

    inspectFocusedTarget(signal?: AbortSignal): Promise<WaylandTargetInfo | undefined> {
      return atspi.inspectFocused(signal)
    },

    tryAtSpiAction(
      _target: WaylandTargetInfo | undefined,
      action: DriverInputAction,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> {
      return atspi.tryAction(action, display, signal)
    },

    async notifyPointerMotionAbsolute(
      sessionHandle: string,
      streamNodeId: number | undefined,
      x: number,
      y: number,
      signal?: AbortSignal,
    ): Promise<void> {
      const node = streamNodeId ?? 0
      await runTextCommand(
        'gdbus',
        [
          'call', '--session',
          '--dest', 'org.freedesktop.portal.Desktop',
          '--object-path', '/org/freedesktop/portal/desktop',
          '--method', 'org.freedesktop.portal.RemoteDesktop.NotifyPointerMotionAbsolute',
          sessionHandle, '{}', String(node), String(x), String(y),
        ],
        env,
        config.requestTimeoutMs,
        signal,
      )
    },

    async notifyPointerButton(
      sessionHandle: string,
      button: CuaMouseButton,
      pressed: boolean,
      signal?: AbortSignal,
    ): Promise<void> {
      await runTextCommand(
        'gdbus',
        [
          'call', '--session',
          '--dest', 'org.freedesktop.portal.Desktop',
          '--object-path', '/org/freedesktop/portal/desktop',
          '--method', 'org.freedesktop.portal.RemoteDesktop.NotifyPointerButton',
          sessionHandle, '{}', String(evdevButtonCode(button)), pressed ? '1' : '0',
        ],
        env,
        config.requestTimeoutMs,
        signal,
      )
    },

    async notifyPointerAxis(
      sessionHandle: string,
      deltaLinesX: number,
      deltaLinesY: number,
      signal?: AbortSignal,
    ): Promise<void> {
      if (deltaLinesY !== 0) {
        await runTextCommand(
          'gdbus',
          [
            'call', '--session',
            '--dest', 'org.freedesktop.portal.Desktop',
            '--object-path', '/org/freedesktop/portal/desktop',
            '--method', 'org.freedesktop.portal.RemoteDesktop.NotifyPointerAxisDiscrete',
            sessionHandle, '{}', '0', String(Math.round(deltaLinesY)),
          ],
          env,
          config.requestTimeoutMs,
          signal,
        )
      }
      if (deltaLinesX !== 0) {
        await runTextCommand(
          'gdbus',
          [
            'call', '--session',
            '--dest', 'org.freedesktop.portal.Desktop',
            '--object-path', '/org/freedesktop/portal/desktop',
            '--method', 'org.freedesktop.portal.RemoteDesktop.NotifyPointerAxisDiscrete',
            sessionHandle, '{}', '1', String(Math.round(deltaLinesX)),
          ],
          env,
          config.requestTimeoutMs,
          signal,
        )
      }
    },

    async notifyKeyboardKeysym(
      sessionHandle: string,
      keysym: number,
      pressed: boolean,
      signal?: AbortSignal,
    ): Promise<void> {
      await runTextCommand(
        'gdbus',
        [
          'call', '--session',
          '--dest', 'org.freedesktop.portal.Desktop',
          '--object-path', '/org/freedesktop/portal/desktop',
          '--method', 'org.freedesktop.portal.RemoteDesktop.NotifyKeyboardKeysym',
          sessionHandle, '{}', String(keysym), pressed ? '1' : '0',
        ],
        env,
        config.requestTimeoutMs,
        signal,
      )
    },

    dispose(): Promise<void> {
      return Promise.resolve()
    },
  }
}
