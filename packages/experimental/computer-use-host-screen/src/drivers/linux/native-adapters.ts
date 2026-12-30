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
import { z } from 'zod'
import type { ResolvedConfig } from '../../config.ts'
import {
  HostScreenDriverError,
  type DriverInputAction,
  type HostScreenPermissions,
  type HostScreenProblem,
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

const XRANDR_CONNECTED_PATTERN = /^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)([+-]\d+)([+-]\d+)/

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
    role = 'password-text' if node.get_role() == Atspi.Role.PASSWORD_TEXT else node.get_role_name() or ''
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
def control_at_point(x, y):
    # Application roots need not implement Component. Resolve a visible window first.
    hits = []
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        for j in range(app.get_child_count()):
            try:
                window = app.get_child_at_index(j)
                states = window.get_state_set()
                if not states.contains(Atspi.StateType.SHOWING):
                    continue
                hit = Atspi.Component.get_accessible_at_point(window, x, y, Atspi.CoordType.SCREEN)
                if hit is None:
                    continue
                active = states.contains(Atspi.StateType.ACTIVE)
                hits.append((active, hit))
            except Exception:
                continue
    top = [hit for active, hit in hits if active] or [hit for _, hit in hits]
    if len(top) != 1:
        return None
    hit = top[0]
    visited = set()
    while hit not in visited and 'Component' in hit.get_interfaces():
        visited.add(hit)
        if hit.get_role() == Atspi.Role.PASSWORD_TEXT:
            break
        child = Atspi.Component.get_accessible_at_point(hit, x, y, Atspi.CoordType.SCREEN)
        if child is None:
            break
        hit = child
    return hit

if mode == 'probe':
    print(json.dumps({'available': True}))
elif mode in ('focused', 'typeText'):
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
    info = node_info(found)
    if mode == 'focused':
        print(json.dumps(info or {'available': True, 'found': False}))
    elif info and info['isSecureField']:
        print(json.dumps({'secure': True}))
    elif (info and info['app'].get('pid') == int(sys.argv[2])
          and found.get_state_set().contains(Atspi.StateType.EDITABLE)
          and 'EditableText' in found.get_interfaces() and 'Text' in found.get_interfaces()):
        value = sys.stdin.read()
        start = Atspi.Text.get_caret_offset(found)
        end = start
        if Atspi.Text.get_n_selections(found) > 0:
            selection = Atspi.Text.get_selection(found, 0)
            start, end = selection.start_offset, selection.end_offset
        if start < 0 or end < start:
            print(json.dumps({'handled': False}))
        else:
            if end > start and not Atspi.EditableText.delete_text(found, start, end):
                raise RuntimeError('Cannot replace selected text')
            if value and not Atspi.EditableText.insert_text(found, start, value, len(value.encode('utf8'))):
                raise RuntimeError('Cannot insert text')
            Atspi.Text.set_caret_offset(found, start + len(value))
            print(json.dumps({'handled': True}))
    else:
        print(json.dumps({'handled': False}))
elif mode == 'point':
    tx, ty = int(float(sys.argv[2])), int(float(sys.argv[3]))
    print(json.dumps(node_info(control_at_point(tx, ty)) or {'available': True, 'found': False}))
elif mode == 'action':
    tx, ty = int(float(sys.argv[2])), int(float(sys.argv[3]))
    verb = sys.argv[4]
    val = sys.stdin.read() if verb == 'setValue' else ''
    done = False
    hit = control_at_point(tx, ty)
    if hit is not None:
        interfaces = hit.get_interfaces()
        if verb == 'click' and 'Action' in interfaces and 'EditableText' not in interfaces:
            for index in range(Atspi.Action.get_n_actions(hit)):
                if Atspi.Action.get_action_name(hit, index) in ('click', 'press'):
                    done = bool(Atspi.Action.do_action(hit, index))
                    break
        elif verb == 'setValue':
            if hit.get_role() == Atspi.Role.PASSWORD_TEXT:
                print(json.dumps({'secure': True}))
                sys.exit(0)
            if 'EditableText' in interfaces and hit.get_state_set().contains(Atspi.StateType.EDITABLE):
                done = bool(Atspi.EditableText.set_text_contents(hit, val))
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
import json, os, sys, struct
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

def send(payload):
    sys.stdout.buffer.write(struct.pack('>I', len(payload)))
    sys.stdout.buffer.write(payload)
    sys.stdout.buffer.flush()

def receive():
    return json.loads(sys.stdin.buffer.readline())

options = receive()
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
destination = 'org.freedesktop.portal.Desktop'
desktop = '/org/freedesktop/portal/desktop'
screen = 'org.freedesktop.portal.ScreenCast'
remote = 'org.freedesktop.portal.RemoteDesktop'
session = 'org.freedesktop.portal.Session'
owner = remote if options['control'] else screen
timeout = options['requestTimeoutMs']
handle = None
streams = {}

def call(iface, method, args, path=desktop):
    return bus.call_sync(destination, path, iface, method, args, None, Gio.DBusCallFlags.NONE, timeout, None).unpack()

def request(iface, method, args):
    token = 'orsus_' + os.urandom(12).hex()
    sender = bus.get_unique_name()[1:].replace('.', '_')
    expected = f'{desktop}/request/{sender}/{token}'
    responses = {}
    loop = GLib.MainLoop()
    def on_response(_bus, _sender, path, _iface, _sig, params):
        responses[path] = params.unpack()
        if path == expected:
            loop.quit()
    sub = bus.signal_subscribe(destination, 'org.freedesktop.portal.Request', 'Response',
                               None, None, Gio.DBusSignalFlags.NONE, on_response)
    try:
        expected = call(iface, method, args(token))[0]
        if expected not in responses:
            loop.run()
    finally:
        bus.signal_unsubscribe(sub)
    code, result = responses[expected]
    if code == 1:
        raise PermissionError()
    if code != 0:
        raise RuntimeError()
    return result

def select(iface, method, types):
    opts = {'types': GLib.Variant('u', types)}
    if iface == owner:
        opts['persist_mode'] = GLib.Variant('u', 2)
        if options.get('restoreToken'):
            opts['restore_token'] = GLib.Variant('s', options['restoreToken'])
    request(iface, method, lambda token: GLib.Variant('(oa{sv})',
        (handle, dict(opts, handle_token=GLib.Variant('s', token)))))

def start():
    global handle
    created = request(owner, 'CreateSession', lambda token: GLib.Variant('(a{sv})', ({
        'handle_token': GLib.Variant('s', token),
        'session_handle_token': GLib.Variant('s', token + '_session'),
    },)))
    handle = created['session_handle']
    bus.signal_subscribe(destination, session, 'Closed', handle, None, Gio.DBusSignalFlags.NONE,
                         lambda *_: os._exit(0))
    if owner == remote:
        select(remote, 'SelectDevices', 3)
    select(screen, 'SelectSources', 1)
    result = request(owner, 'Start', lambda token: GLib.Variant('(osa{sv})',
        (handle, '', {'handle_token': GLib.Variant('s', token)})))
    if owner == remote and (result.get('devices', 0) & 3) != 3:
        raise PermissionError()
    displays = []
    for idx, (node, props) in enumerate(result.get('streams', [])):
        width, height = props['size']
        x, y = props.get('position', (0, 0))
        streams[node] = props
        displays.append({'nodeId': node, 'display': {
            'id': f'wayland-{x}-{y}-{width}-{height}', 'name': f'Wayland Display {idx + 1}',
            'bounds': {'x': x, 'y': y, 'width': width, 'height': height}, 'scaleFactor': 1, 'primary': idx == 0,
        }})
    if not displays:
        raise PermissionError()
    send(json.dumps({'sessionHandle': handle, 'restoreToken': result.get('restore_token'), 'streams': displays}).encode())

def capture(node):
    props = streams[node]
    gi.require_version('Gst', '1.0')
    from gi.repository import Gst
    Gst.init(None)
    result, fds = bus.call_with_unix_fd_list_sync(
        destination, desktop, screen, 'OpenPipeWireRemote', GLib.Variant('(oa{sv})', (handle, {})),
        None, Gio.DBusCallFlags.NONE, timeout, None, None)
    fd = fds.get(result.unpack()[0])
    pipeline = None
    try:
        pipeline = Gst.parse_launch('pipewiresrc name=src num-buffers=1 ! videoconvert ! pngenc ! appsink name=sink sync=false')
        src = pipeline.get_by_name('src')
        src.set_property('fd', fd)
        if 'pipewire-serial' in props and src.find_property('target-object'):
            src.set_property('target-object', str(props['pipewire-serial']))
        else:
            src.set_property('path', str(node))
        pipeline.set_state(Gst.State.PLAYING)
        sample = pipeline.get_by_name('sink').emit('try-pull-sample', options['screenshotTimeoutMs'] * Gst.MSECOND)
        if not sample:
            raise RuntimeError()
        buf = sample.get_buffer()
        return buf.extract_dup(0, buf.get_size())
    finally:
        if pipeline is not None:
            pipeline.set_state(Gst.State.NULL)
        os.close(fd)

signatures = {'NotifyPointerMotionAbsolute': 'udd', 'NotifyPointerButton': 'iu',
              'NotifyPointerAxisDiscrete': 'ui', 'NotifyKeyboardKeysym': 'iu'}
def dispatch(_source, event):
    if event & GLib.IO_HUP:
        loop.quit()
        return False
    try:
        method, *args = receive()
        if method == 'capture':
            send(capture(args[0]))
        else:
            if owner != remote or (method == 'NotifyPointerMotionAbsolute' and args[0] not in streams):
                raise PermissionError()
            signature = '(oa{sv}' + signatures[method] + ')'
            call(remote, method, GLib.Variant(signature, (handle, {}, *args)))
            send(b'ok')
        return True
    except Exception:
        send(b'failed')
        loop.quit()
        return False

try:
    start()
    loop = GLib.MainLoop()
    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, dispatch)
    loop.run()
except PermissionError:
    send(b'denied')
except Exception:
    send(b'failed')
finally:
    if handle:
        call(session, 'Close', None, handle)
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
  input?: string,
): Promise<string> {
  const task = execFileAsync(file, [...args], {
    env,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    signal,
  })
  let writeFailure: Error | undefined
  if (input !== undefined) {
    const stdin = task.child.stdin
    if (stdin === null) {
      task.child.kill()
      await task.catch(() => undefined)
      throw new HostScreenDriverError('HELPER_CRASHED', 'Linux helper has no input pipe.')
    }
    stdin.on('error', (error) => { writeFailure = error })
    stdin.end(input)
  }
  const { stdout } = await task
  if (writeFailure !== undefined) throw writeFailure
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
      if (payload?.available !== true || payload.found === false) return undefined
      return toTargetInspection(payload)
    },

    tryAction: async (
      action: DriverInputAction,
      display: DisplayInfo,
      signal?: AbortSignal,
      targetPid?: number,
    ): Promise<boolean> => {
      let args: string[]
      let input: string | undefined
      if (action.kind === 'typeText' && targetPid !== undefined) {
        args = ['typeText', String(targetPid)]
        input = action.text
      } else if (action.kind === 'click' || action.kind === 'setValue') {
        if (action.x === undefined || action.y === undefined) return false
        const x = Math.round(display.bounds.x + action.x)
        const y = Math.round(display.bounds.y + action.y)
        args = ['action', String(x), String(y), action.kind]
        input = action.kind === 'setValue' ? action.value : undefined
      } else {
        return false
      }
      try {
        const out = await runTextCommand(
          python,
          ['-c', ATSPI_INSPECT_SCRIPT, ...args],
          env,
          axTimeoutMs,
          signal,
          input,
        )
        const parsed = z.object({ handled: z.boolean().optional(), secure: z.boolean().optional() }).parse(JSON.parse(out.trim()))
        if (parsed.secure === true) throw new HostScreenDriverError('SECURE_FIELD_REFUSED', 'The target is a password field.')
        return parsed.handled === true
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof HostScreenDriverError) throw error
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
        throw new HostScreenDriverError('HELPER_CRASHED', 'AT-SPI action result is unknown. Inspect the screen before retrying.', { cause: error })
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
  const focusedWindowId = async (signal?: AbortSignal): Promise<number> => {
    try {
      const id = Number((await runTextCommand('xdotool', ['getwindowfocus'], env, config.requestTimeoutMs, signal)).trim())
      if (Number.isSafeInteger(id) && id > 0) return id
    } catch (error) {
      signal?.throwIfAborted()
      throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Cannot identify the focused X11 window.', { cause: error })
    }
    throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'No X11 window has keyboard focus.')
  }
  const monitors = new Map<ChildProcess, Promise<void>>()
  const subscribe = (program: string, args: string[], receive: (line: string) => void): (() => void) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'pipe', 'ignore'] })
    let active = true
    let pending = ''
    const closed = new Promise<void>((resolve) => {
      child.on('error', (error) => { options.log?.(program + ' monitor failed: ' + error.message) })
      child.once('close', () => {
        monitors.delete(child)
        active = false
        resolve()
      })
    })
    monitors.set(child, closed)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      pending += chunk
      let idx = pending.indexOf('\n')
      while (active && idx !== -1) {
        const line = pending.slice(0, idx).trim()
        pending = pending.slice(idx + 1)
        receive(line)
        idx = pending.indexOf('\n')
      }
    })
    return () => {
      if (!active) return
      active = false
      child.kill('SIGTERM')
    }
  }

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
      const { width, height, x, y } = display.bounds
      const offset = (point: number): string => point < 0 ? String(Math.round(point)) : '+' + String(Math.round(point))
      const crop = String(Math.round(width)) + 'x' + String(Math.round(height)) + offset(x) + offset(y)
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
        } catch (_error) {
          signal?.throwIfAborted()
          // A different window under the user's pointer is not a valid fallback.
        }
      }
      const { windowId: _ignoredWindowId, ...restInspected } = inspected
      return {
        ...restInspected,
        ...(windowId === undefined ? {} : { windowId }),
      }
    },

    async inspectFocusedTarget(signal?: AbortSignal): Promise<X11TargetInfo | undefined> {
      const target = await atspi.inspectFocused(signal)
      if (target === undefined) return undefined
      const { windowId: _ignoredWindowId, ...restTarget } = target
      return { ...restTarget, windowId: await focusedWindowId(signal) }
    },

    async activateWindow(windowId: number, expectedPid?: number, signal?: AbortSignal): Promise<boolean> {
      try {
        const win = String(windowId)
        if (expectedPid !== undefined) {
          const pidOut = (await runTextCommand('xdotool', ['getwindowpid', win], env, config.requestTimeoutMs, signal)).trim()
          const actualPid = Number.parseInt(pidOut, 10)
          if (!Number.isSafeInteger(actualPid) || actualPid !== expectedPid) return false
        }
        await runTextCommand('xdotool', ['windowactivate', '--sync', win], env, config.requestTimeoutMs, signal)
        return await focusedWindowId(signal) === windowId
      } catch (_error) {
        signal?.throwIfAborted()
        return false
      }
    },

    async tryAtSpiAction(
      target: X11TargetInfo | undefined,
      action: DriverInputAction,
      display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> {
      if (action.kind === 'typeText' && target?.windowId !== undefined && target.windowId !== await focusedWindowId(signal)) {
        return false
      }
      return await atspi.tryAction(action, display, signal, target?.app.pid)
    },

    async tryXSendEvent(
      windowId: number,
      action: DriverInputAction,
      _display: DisplayInfo,
      signal?: AbortSignal,
    ): Promise<boolean> {
      const win = String(windowId)
      if (action.kind === 'typeText' || action.kind === 'pressKey') {
        // A focused GTK window can ignore XSendEvent even after xdotool reports success.
        if (await focusedWindowId(signal) === windowId) return false
      }
      try {
        switch (action.kind) {
          case 'click':
            // xdotool mousemove --window displaces the physical cursor. Use the tracked XTest path.
            return false
          case 'typeText':
            await runTextCommand(
              'xdotool',
              ['type', '--window', win, '--clearmodifiers', '--delay', String(Math.round(config.textEventIntervalMs)), '--file', '-'],
              env,
              config.requestTimeoutMs,
              signal,
              action.text,
            )
            return true
          case 'pressKey':
            if (action.modifiers?.length || action.key.startsWith('-')) return false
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
      } catch (error) {
        signal?.throwIfAborted()
        throw new HostScreenDriverError('HELPER_CRASHED', 'Targeted input result is unknown. Inspect the screen before retrying.', { cause: error })
      }
    },

    async xtestMotion(screenX: number, screenY: number, signal?: AbortSignal): Promise<void> {
      await runTextCommand('xdotool', ['mousemove', String(screenX), String(screenY)], env, config.requestTimeoutMs, signal)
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
      await runTextCommand('xdotool', ['type', '--clearmodifiers', '--delay', String(Math.round(config.textEventIntervalMs)), '--file', '-'], env, config.requestTimeoutMs, signal, text)
    },

    async xtestScroll(
      screenX: number,
      screenY: number,
      deltaLinesX: number,
      deltaLinesY: number,
      signal?: AbortSignal,
    ): Promise<void> {
      await runTextCommand('xdotool', ['mousemove', String(screenX), String(screenY)], env, config.requestTimeoutMs, signal)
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
      let currentType: XInput2RawEvent['type'] | undefined
      let deviceId: number | undefined
      let dx = 0
      let dy = 0
      return subscribe('xinput', ['test-xi2', '--root'], (line) => {
        if (line.startsWith('EVENT type') || line.length === 0) {
          if (currentType === 'XI_RawMotion' && deviceId !== undefined && (dx !== 0 || dy !== 0)) {
            handler({ type: currentType, deviceId, dx, dy })
          }
          deviceId = undefined
          dx = 0
          dy = 0
          if (line.includes('(RawMotion)')) currentType = 'XI_RawMotion'
          else if (line.includes('(RawButtonPress)')) currentType = 'XI_RawButtonPress'
          else if (line.includes('(RawButtonRelease)')) currentType = 'XI_RawButtonRelease'
          else if (line.includes('(RawKeyPress)')) currentType = 'XI_RawKeyPress'
          else if (line.includes('(RawKeyRelease)')) currentType = 'XI_RawKeyRelease'
          else currentType = undefined
        } else if (line.startsWith('device:')) {
          const source = /\((\d+)\)/.exec(line)?.[1] ?? /device:\s*(\d+)/.exec(line)?.[1]
          if (source !== undefined) deviceId = Number.parseInt(source, 10)
        } else if (currentType === 'XI_RawMotion') {
          const axis = /^([01]):\s*([+-]?\d+(?:\.\d+)?)/.exec(line)
          if (axis?.[2] === undefined) return
          if (axis[1] === '0') dx = Number(axis[2])
          else dy = Number(axis[2])
        } else if (deviceId !== undefined && currentType !== undefined && line.startsWith('detail:')) {
          const detail = /detail:\s*(\d+)/.exec(line)?.[1]
          if (detail === undefined) return
          const code = Number.parseInt(detail, 10)
          if (currentType === 'XI_RawButtonPress' || currentType === 'XI_RawButtonRelease') {
            handler({ type: currentType, deviceId, button: code })
          } else {
            handler({ type: currentType, deviceId, keycode: code, key: 'keycode:' + String(code) })
          }
          currentType = undefined
        }
      })
    },

    subscribeRandRScreenChanges(handler: (displays: readonly DisplayInfo[]) => void): () => void {
      const controller = new AbortController()
      const unsubscribe = subscribe('xev', ['-root', '-event', 'randr'], (line) => {
        if (!line.includes('RRScreenChangeNotify')) return
        void runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs, controller.signal)
          .then((stdout) => { if (!controller.signal.aborted) handler(parseXrandrOutput(stdout)) })
          .catch((error: unknown) => {
            if (!controller.signal.aborted) options.log?.('xrandr refresh failed: ' + String(error))
          })
      })
      return () => {
        controller.abort()
        unsubscribe()
      }
    },

    async checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions> {
      const probe = async (program: string, args: string[]): Promise<HostScreenProblem | undefined> => {
        try {
          await runTextCommand(program, args, env, config.requestTimeoutMs, signal)
          return undefined
        } catch (error) {
          signal?.throwIfAborted()
          return x11ProbeProblem(program, error)
        }
      }
      const capture = await probe('xrandr', ['--query'])
      const activity = await probe('xinput', ['list', '--short'])
      const accessibility = await atspi.probe(signal)
      // X11 has no permission to grant: a false flag always names the program or service that failed.
      const problem: HostScreenProblem | undefined = capture !== undefined
        ? { ...capture, stopsCapture: true }
        : activity !== undefined
          ? { ...activity, stopsCapture: false }
          : accessibility
            ? undefined
            : {
              code: 'HELPER_UNAVAILABLE',
              message: 'The AT-SPI accessibility service is not available, so controls cannot be inspected. Install python3-gi and at-spi2-core and turn on accessibility in the desktop settings.',
              stopsCapture: false,
            }
      return {
        screenRecording: capture === undefined,
        accessibility,
        listenEvent: activity === undefined,
        sessionLocked: null,
        ...(problem === undefined ? {} : { problem }),
      }
    },

    async dispose(): Promise<void> {
      for (const child of monitors.keys()) {
        if (!child.killed) child.kill('SIGTERM')
      }
      await Promise.all(monitors.values())
    },
  }
}

function x11ProbeProblem(program: string, error: unknown): HostScreenProblem {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return { code: 'HELPER_UNAVAILABLE', message: `The program "${program}" is not installed. Install it with the system package manager, then check again.`, stopsCapture: true }
  }
  if (error instanceof Error && 'killed' in error && error.killed === true) {
    return { code: 'HELPER_TIMEOUT', message: `The program "${program}" did not answer in time. Check again; if it repeats, restart the desktop session.`, stopsCapture: true }
  }
  return { code: 'DISPLAY_UNAVAILABLE', message: `"${program}" could not reach the X11 display. Start Orsus inside the graphical session and check DISPLAY.`, stopsCapture: true }
}

const portalPayload = z.object({
  sessionHandle: z.string().startsWith('/org/freedesktop/portal/desktop/session/'),
  restoreToken: z.string().min(1).nullish(),
  streams: z.array(z.object({
    nodeId: z.number().int().nonnegative(),
    display: z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      bounds: z.object({
        x: z.number().int(),
        y: z.number().int(),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      }),
      scaleFactor: z.number().positive(),
      primary: z.boolean(),
    }),
  })).nonempty(),
})

function portalUnavailable(): HostScreenDriverError {
  return new HostScreenDriverError('HELPER_UNAVAILABLE', 'Wayland portal unavailable. Check screen sharing, Python GI and GStreamer.')
}

/**
 * Create a Wayland backend with one owning D-Bus connection per portal grant. No consent
 * request is issued during display discovery. Input and capture use only the granted streams.
 * @param config - resolved timeouts and frame bounds for each helper exchange.
 * @param options - optional Python executable and scrubbed desktop environment.
 * @returns the live portal backend.
 */
export function createLiveWaylandPortalBackend(
  config: ResolvedConfig,
  options: LinuxLiveAdapterOptions = {},
): WaylandPortalBackend {
  const python = options.pythonExecutable?.trim() || '/usr/bin/python3'
  const env = scrubbedLinuxEnv(options.env ?? process.env)
  const atspi = createAtSpiHelpers(python, env, config.axTimeoutMs)
  const lifetime = new AbortController()
  const workers = new Set<Promise<void>>()
  const sessions = new Map<string, {
    control: boolean
    streams: readonly WaylandStreamInfo[]
    exchange: (request: readonly unknown[], timeout: number, signal?: AbortSignal) => Promise<Buffer>
    close: () => Promise<void>
  }>()
  const open = async (control: boolean, restoreToken: string | undefined, signal?: AbortSignal): Promise<WaylandPortalSession> => {
    lifetime.signal.throwIfAborted()
    signal?.throwIfAborted()
    const child = spawn(python, ['-u', '-c', WAYLAND_PORTAL_SESSION_SCRIPT], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    const stopped = new AbortController()
    let handle: string | undefined
    let closing = false
    const isClosing = (): boolean => closing
    const closed = new Promise<void>((resolve) => {
      child.once('close', () => {
        closing = true
        if (handle !== undefined) sessions.delete(handle)
        workers.delete(closed)
        stopped.abort(portalUnavailable())
        resolve()
      })
    })
    workers.add(closed)
    const terminate = (): void => {
      closing = true
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    child.on('error', terminate)
    child.stdin.on('error', terminate)
    child.stdout.on('error', terminate)
    const close = async (): Promise<void> => {
      if (closing) return closed
      closing = true
      const timer = setTimeout(terminate, config.graceMs)
      child.stdin.end()
      await closed
      clearTimeout(timer)
    }
    const shutdown = (): void => {
      if (!closing) terminate()
    }
    lifetime.signal.addEventListener('abort', shutdown, { once: true })
    stopped.signal.addEventListener('abort', () => { lifetime.signal.removeEventListener('abort', shutdown) }, { once: true })

    const receive = async (message: object, timeout: number, abort?: AbortSignal): Promise<Buffer> => {
      abort?.throwIfAborted()
      if (closing) throw portalUnavailable()
      const line = JSON.stringify(message) + '\n'
      if (Buffer.byteLength(line) > config.maxRequestBytes) throw portalUnavailable()
      const signals = [lifetime.signal, stopped.signal, AbortSignal.timeout(timeout)]
      if (abort !== undefined) signals.push(abort)
      const active = AbortSignal.any(signals)
      // Exactly one request is in flight. A torn response invalidates the connection.
      const response = await new Promise<Buffer>((resolve, reject) => {
        const header = Buffer.alloc(4)
        let received = 0
        let payload: Buffer | undefined
        const finish = (result?: Buffer): void => {
          child.stdout.off('data', onData)
          active.removeEventListener('abort', onAbort)
          if (result === undefined) {
            const reason: unknown = abort?.reason
            reject(reason instanceof Error ? reason : portalUnavailable())
          } else {
            resolve(result)
          }
        }
        const onAbort = (): void => { finish() }
        const onData = (chunk: Buffer): void => {
          if (payload === undefined) {
            const copied = chunk.copy(header, received)
            received += copied
            if (received < header.length) return
            const size = header.readUInt32BE()
            if (size === 0 || size > config.maxResponseBytes) {
              finish()
              return
            }
            payload = Buffer.alloc(size)
            received = 0
            chunk = chunk.subarray(copied)
          }
          if (received + chunk.length > payload.length) {
            finish()
            return
          }
          received += chunk.copy(payload, received)
          if (received === payload.length) finish(payload)
        }
        if (active.aborted) {
          finish()
          return
        }
        active.addEventListener('abort', onAbort, { once: true })
        child.stdout.on('data', onData)
        child.stdin.write(line)
      })
      if (response.equals(Buffer.from('denied'))) {
        throw new HostScreenDriverError('SHARING_DECLINED', 'The Wayland sharing request was declined or cancelled. Try again and choose Share in the system dialog.')
      }
      if (response.equals(Buffer.from('failed'))) throw portalUnavailable()
      return response
    }
    try {
      const response = await receive({
        control, restoreToken, requestTimeoutMs: config.requestTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
      }, config.requestTimeoutMs, signal)
      const parsed = portalPayload.safeParse(JSON.parse(response.toString()))
      if (!parsed.success || sessions.has(parsed.data.sessionHandle) || isClosing()) throw portalUnavailable()
      signal?.throwIfAborted()
      const streams = parsed.data.streams.map(({ nodeId, display }) => ({ nodeId, display: { ...display, id: DisplayId(display.id) } }))
      handle = parsed.data.sessionHandle
      let previous = Promise.resolve()
      sessions.set(handle, {
        streams, control, close,
        exchange: (request, timeout, abort) => {
          const next = previous.then(async () => {
            abort?.throwIfAborted()
            try {
              return await receive(request, timeout, abort)
            } catch (error) {
              terminate()
              await closed
              throw error
            }
          })
          previous = next.then(() => undefined, () => undefined)
          return next
        },
      })
      return { sessionHandle: handle, restoreToken: parsed.data.restoreToken ?? undefined, streams, closed: stopped.signal }
    } catch (error) {
      terminate()
      await closed
      signal?.throwIfAborted()
      if (error instanceof HostScreenDriverError) throw error
      throw portalUnavailable()
    }
  }
  const closePortalSession = async (sessionHandle: string): Promise<void> => {
    await sessions.get(sessionHandle)?.close()
  }
  const notify = async (id: string, request: readonly unknown[], signal?: AbortSignal): Promise<void> => {
    const session = sessions.get(id)
    if (session?.control !== true) throw portalUnavailable()
    const reply = await session.exchange(request, config.requestTimeoutMs, signal)
    if (!reply.equals(Buffer.from('ok'))) {
      await session.close()
      throw portalUnavailable()
    }
  }

  return {
    async checkPortals(signal?: AbortSignal): Promise<WaylandPortalAvailability> {
      try {
        const out = await runTextCommand(python, ['-c', WAYLAND_PORTAL_PROBE_SCRIPT], env, config.requestTimeoutMs, signal)
        return z.object({
          screenCast: z.boolean(),
          remoteDesktop: z.boolean(),
          globalShortcuts: z.boolean(),
          accessibility: z.boolean(),
          sessionLocked: z.boolean().nullable(),
        }).parse(JSON.parse(out))
      } catch {
        signal?.throwIfAborted()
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
      return open(false, request.restoreToken, signal)
    },

    closeScreenCastSession(sessionHandle): Promise<void> {
      return closePortalSession(sessionHandle)
    },

    openRemoteDesktopSession(request, signal): Promise<WaylandPortalSession> {
      return open(true, request.restoreToken, signal)
    },

    closeRemoteDesktopSession(sessionHandle): Promise<void> {
      return closePortalSession(sessionHandle)
    },

    async listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]> {
      // GDK reports compositor coordinates even when XWayland is absent or scaled.
      const discover = String.raw`
import gi, json
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk
display = Gdk.Display.get_default()
monitors = []
for i in range(display.get_n_monitors()):
    monitor = display.get_monitor(i)
    r = monitor.get_geometry()
    monitors.append({'x': r.x, 'y': r.y, 'width': r.width, 'height': r.height,
                     'scaleFactor': monitor.get_scale_factor(), 'primary': monitor.is_primary()})
print(json.dumps(monitors))
`
      try {
        const stdout = await runTextCommand(
          python, ['-c', discover], { ...env, GDK_BACKEND: 'wayland' }, config.requestTimeoutMs, signal,
        )
        const monitors = z.array(z.object({
          x: z.number().int(), y: z.number().int(),
          width: z.number().int().positive(), height: z.number().int().positive(),
          scaleFactor: z.number().positive(), primary: z.boolean(),
        })).parse(JSON.parse(stdout))
        return monitors.map(({ scaleFactor, primary, ...bounds }, index) => ({
          id: DisplayId(`wayland-${bounds.x}-${bounds.y}-${bounds.width}-${bounds.height}`),
          name: `Wayland Display ${index + 1}`,
          bounds, scaleFactor, primary,
        }))
      } catch {
        signal?.throwIfAborted()
        // Some desktops only expose monitor geometry via XWayland before consent.
        try {
          const stdout = await runTextCommand('xrandr', ['--query'], env, config.requestTimeoutMs, signal)
          return parseXrandrOutput(stdout).map((display) => {
            const { x, y, width, height } = display.bounds
            return { ...display, id: DisplayId(`wayland-${x}-${y}-${width}-${height}`) }
          })
        } catch {
          signal?.throwIfAborted()
          return []
        }
      }
    },

    async grabPipeWireFrame(sessionHandle, display, streamNodeId, signal): Promise<LinuxRawCapturedFrame> {
      const session = sessions.get(sessionHandle)
      if (!session?.streams.some(item => item.display.id === display.id && item.nodeId === streamNodeId)) {
        throw new HostScreenDriverError('DISPLAY_NOT_FOUND', 'Display is outside the current Wayland grant.')
      }
      const bytes = await session.exchange(['capture', streamNodeId], config.screenshotTimeoutMs, signal)
      const dims = pngDimensions(bytes, 0, 0)
      if (!dims.width || !dims.height) throw portalUnavailable()
      return { bytes, mimeType: 'image/png', pixelWidth: dims.width, pixelHeight: dims.height, capturedAt: Date.now() }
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
      if (action.kind !== 'click' && action.kind !== 'setValue') return Promise.resolve(false)
      const { x, y } = action
      if (x === undefined || y === undefined) return Promise.resolve(false)
      const granted = [...sessions.values()].some(session =>
        session.control && session.streams.some(stream => stream.display.id === display.id
          && x >= 0 && x < stream.display.bounds.width && y >= 0 && y < stream.display.bounds.height))
      return granted ? atspi.tryAction(action, display, signal) : Promise.resolve(false)
    },

    async notifyPointerMotionAbsolute(sessionHandle, streamNodeId, x, y, signal) {
      const stream = sessions.get(sessionHandle)?.streams.find(item => item.nodeId === streamNodeId)
      if (stream === undefined || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0
        || x >= stream.display.bounds.width || y >= stream.display.bounds.height) {
        throw new HostScreenDriverError('DISPLAY_NOT_FOUND', 'Pointer target is outside the shared Wayland display.')
      }
      await notify(sessionHandle, ['NotifyPointerMotionAbsolute', streamNodeId, x, y], signal)
    },

    async notifyPointerButton(sessionHandle, button, pressed, signal) {
      await notify(sessionHandle, ['NotifyPointerButton', evdevButtonCode(button), Number(pressed)], signal)
    },

    async notifyPointerAxis(sessionHandle, deltaLinesX, deltaLinesY, signal) {
      await Promise.all([deltaLinesY, deltaLinesX].map(async (steps, axis) => {
        if (steps !== 0) await notify(sessionHandle, ['NotifyPointerAxisDiscrete', axis, Math.round(steps)], signal)
      }))
    },

    async notifyKeyboardKeysym(sessionHandle, keysym, pressed, signal) {
      await notify(sessionHandle, ['NotifyKeyboardKeysym', keysym, Number(pressed)], signal)
    },

    async dispose() {
      const closing = [...sessions.values()].map(session => session.close())
      lifetime.abort()
      await Promise.all([...workers, ...closing])
    },
  }
}
