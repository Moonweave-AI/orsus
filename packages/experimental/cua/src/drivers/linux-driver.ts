/**
 * L2 Linux Host non-intrusive CUA driver:
 * - Auto-detects Wayland (`zwlr_virtual_pointer` / compositor seat + `grim`) vs X11
 *   (`XComposite` / `import -window` capture + `XSendEvent` / `xdotool --window` targeted delivery).
 * - Uses persistent Python AT-SPI2 traversal without stealing user focus or physical pointer control.
 * - Registers with `scope: 'host'` on `linux`.
 * @module @moonweaveai/orsus-cua/drivers/linux-driver
 */

import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { CuaBackend, CuaConfig } from '../index.ts'
import { installCua } from '../index.ts'
import { spawnHelperChannel } from './helper-channel.ts'
import type { NativeChannel, NativeChannelFactory, NativeClientConfig } from '../native-client.ts'
import type { CuaOperation } from '../types.ts'

/** Detected Linux desktop display protocol and non-intrusive capabilities. */
export interface LinuxDisplayBackendInfo {
  /** Active display protocol (`'wayland'`, `'x11'`, or `'unavailable'`). */
  readonly protocol: 'wayland' | 'x11' | 'unavailable'
  /** Active display or Wayland socket identifier. */
  readonly displayName: string | undefined
  /** Detected Wayland compositor seat name when available (for example `'sway'`, `'hyprland'`, `'wlroots'`). */
  readonly compositorSeat: string | undefined
  /** Whether the Wayland compositor advertises wlroots virtual pointer (`zwlr_virtual_pointer`) support. */
  readonly hasWlrVirtualPointer: boolean
  /** Window capture tool chosen for this session (`'grim'` on Wayland, `'import'` on X11). */
  readonly captureTool: 'grim' | 'import' | 'none'
  /** Targeted input tool chosen for this session. */
  readonly inputTool: 'zwlr_virtual_pointer' | 'xdotool' | 'none'
}

/** Generated non-intrusive Linux command plan for a single CUA operation. */
export interface LinuxWindowCommandPlan {
  /** Protocol targeting mode (`'atspi'`, `'x11-window'`, `'wayland-virtual-pointer'`, or `'wayland-grim'`). */
  readonly mode: 'atspi' | 'x11-window' | 'wayland-virtual-pointer' | 'wayland-grim'
  /** Ordered subprocess argv invocations (empty when handled purely in-process over AT-SPI2). */
  readonly commands: readonly (readonly string[])[]
  /** Whether the command targets a specific window without stealing foreground focus or global pointer. */
  readonly nonIntrusive: boolean
}

/** Options configuring the Linux Host CUA driver. */
export interface LinuxDriverOptions {
  /** Python 3 executable with `gi.repository.Atspi`; defaults to `/usr/bin/python3`. */
  readonly pythonExecutable?: string | undefined
  /** Environment variables inspected for Wayland/X11 detection; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Host platform override for cross-platform tests; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Optional custom channel factory for tests. */
  readonly createChannel?: NativeChannelFactory | undefined
}

/** Platform guidance appended to the model prompt when running the Linux Host CUA driver. */
export const LINUX_DRIVER_GUIDANCE = [
  'Linux Host CUA driver:',
  '- Uses AT-SPI2 accessibility trees and actions directly without moving the physical cursor.',
  '- On X11, capture uses import. Coordinate operations with xdotool can move the system pointer.',
  '- On Wayland, focus the selected application and use AT-SPI element targets. The grim capture covers its visible screen region including overlapping content.',
].join('\n')

/**
 * Python that names the program behind a process for "Always allow": a Flatpak or Snap application id, otherwise the
 * real executable path and its SHA-256. A file that cannot be read, or that other accounts can replace, gives an
 * identity that lasts only as long as the process.
 */
export const LINUX_IDENTITY_SCRIPT = String.raw`
import configparser, grp, hashlib, os, pwd, stat

file_digests = {}

def digest(*parts):
    return hashlib.sha256('\n'.join(parts).encode('utf-8', 'surrogateescape')).hexdigest()

def started_at(pid, proc_root='/proc'):
    try:
        with open(f'{proc_root}/{pid}/stat', 'rb') as handle:
            return handle.read().rsplit(b')', 1)[1].split()[19].decode()
    except (OSError, IndexError):
        return None

def private_group(gid):
    try:
        user = pwd.getpwuid(os.getuid()).pw_name
        group = grp.getgrgid(gid)
    except KeyError:
        return False
    return group.gr_name == user and all(member == user for member in group.gr_mem)

def others_may_change(info, is_folder_above):
    if info.st_uid not in (0, os.getuid()):
        return True
    shared = info.st_mode & stat.S_IWOTH or (info.st_mode & stat.S_IWGRP and not private_group(info.st_gid))
    # A sticky folder further up lets others add entries but not replace ours.
    return bool(shared) and not (is_folder_above and info.st_mode & stat.S_ISVTX)

def shared_location(path):
    folder = os.path.dirname(path)
    if others_may_change(os.stat(path), False) or others_may_change(os.stat(folder), False):
        return True
    while os.path.dirname(folder) != folder:
        folder = os.path.dirname(folder)
        if others_may_change(os.stat(folder), True):
            return True
    return False

def content_digest(running):
    with open(running, 'rb') as handle:
        info = os.fstat(handle.fileno())
        key = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
        if key not in file_digests:
            content = hashlib.sha256()
            for block in iter(lambda: handle.read(1024 * 1024), b''):
                content.update(block)
            file_digests[key] = content.hexdigest()
    return file_digests[key]

def flatpak_id(pid, path, running, proc_root, flatpak_roots, app_mount):
    info = configparser.ConfigParser(interpolation=None, strict=False)
    if not info.read(f'{proc_root}/{pid}/root/.flatpak-info') or not path.startswith(app_mount + '/'):
        return None
    name = info.get('Application', 'name', fallback='')
    installed = info.get('Instance', 'app-path', fallback='')
    # The sandbox describes itself, so the running file must be the one Flatpak installed under that id.
    if not name or not any(installed.startswith(os.path.join(root, name) + '/') for root in flatpak_roots):
        return None
    return name if os.path.samefile(running, installed + path[len(app_mount):]) else None

def snap_name(path):
    for mount in ('/snap/', '/var/lib/snapd/snap/'):
        if path.startswith(mount):
            name = path[len(mount):].split('/', 1)[0]
            return None if name == 'bin' else name
    return None

def application_identity(pid, proc_root='/proc', flatpak_roots=None, app_mount='/app'):
    running = f'{proc_root}/{pid}/exe'
    path = os.path.realpath(running)
    if flatpak_roots is None:
        flatpak_roots = ('/var/lib/flatpak/app', os.path.expanduser('~/.local/share/flatpak/app'))
    try:
        application = flatpak_id(pid, path, running, proc_root, flatpak_roots, app_mount)
        if application is not None:
            return {'id': digest('flatpak', application), 'executablePath': path, 'persistable': True}
        snap = snap_name(path)
        if snap is not None and os.path.samefile(running, path):
            return {'id': digest('snap', snap), 'executablePath': path, 'persistable': True}
        if os.path.samefile(running, path) and not shared_location(path):
            return {'id': digest('file', path, content_digest(running)), 'executablePath': path, 'persistable': True}
    except (OSError, configparser.Error):
        pass  # An unreadable file or folder leaves only the process identity below.
    return {'id': digest('process', str(pid), str(started_at(pid, proc_root)), path), 'executablePath': path, 'persistable': False}
`

/** Persistent Python JSONL host helper combining AT-SPI2 with X11/Wayland targeted operations and click-through overlay support. */
export const LINUX_HOST_HELPER_SCRIPT = LINUX_IDENTITY_SCRIPT + String.raw`
import base64, json, re, struct, subprocess, sys
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    HAS_ATSPI = True
except Exception:
    Atspi = None
    HAS_ATSPI = False

IS_WAYLAND = bool(os.environ.get('WAYLAND_DISPLAY')) or os.environ.get('XDG_SESSION_TYPE') == 'wayland'
apps_by_handle = {}
snapshots = {}
seq = 0

def reply(payload):
    sys.stdout.write(json.dumps(payload, separators=(',', ':')) + '\n')
    sys.stdout.flush()

def safe(fn, default=None):
    try:
        return fn()
    except Exception:
        return default

def list_apps():
    if not HAS_ATSPI:
        return []
    desktop = Atspi.get_desktop(0)
    out = []
    for idx in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(idx))
        if app is not None and safe(lambda: app.get_process_id(), 0) > 0:
            out.append({'pid': app.get_process_id(), 'name': app.get_name() or ''})
    return out

def find_atspi_app(pid):
    if not HAS_ATSPI:
        return None
    desktop = Atspi.get_desktop(0)
    for idx in range(desktop.get_child_count()):
        app = safe(lambda: desktop.get_child_at_index(idx))
        if app is not None and safe(lambda: app.get_process_id(), 0) == pid:
            return app
    return None

def active_wayland_window(app):
    root = find_atspi_app(app['pid'])
    if root is not None:
        for index in range(root.get_child_count()):
            window = root.get_child_at_index(index)
            if window is None or not window.get_state_set().contains(Atspi.StateType.ACTIVE):
                continue
            box = Atspi.Component.get_extents(window, Atspi.CoordType.SCREEN)
            if box is None or box.width <= 0 or box.height <= 0:
                continue
            return {
                'windowId': index + 1, 'pid': app['pid'], 'appName': app['name'],
                'title': window.get_name() or app['name'],
                'bounds': {'x': box.x, 'y': box.y, 'width': box.width, 'height': box.height},
                'isOnScreen': True, 'onCurrentSpace': True,
            }
    raise RuntimeError('WINDOW_UNAVAILABLE: Focus the selected Wayland application before continuing')

def list_windows_x11(pid, app_name):
    proc = subprocess.run(['xdotool', 'search', '--onlyvisible', '--pid', str(pid)], capture_output=True, text=True)
    ids = [int(l) for l in proc.stdout.splitlines() if l.strip().isdigit()] if proc.returncode == 0 else []
    windows = []
    for wid in ids:
        info = subprocess.run(['xwininfo', '-id', str(wid)], capture_output=True, text=True)
        if info.returncode == 0:
            mx = re.search(r'Absolute upper-left X:\s*(-?\d+)', info.stdout)
            my = re.search(r'Absolute upper-left Y:\s*(-?\d+)', info.stdout)
            mw = re.search(r'Width:\s*(\d+)', info.stdout)
            mh = re.search(r'Height:\s*(\d+)', info.stdout)
            if mw and mh and int(mw.group(1)) > 0 and int(mh.group(1)) > 0:
                title = subprocess.run(['xdotool', 'getwindowname', str(wid)], capture_output=True, text=True).stdout.strip()
                windows.append({
                    'windowId': wid, 'pid': pid, 'appName': app_name, 'title': title,
                    'bounds': {'x': int(mx.group(1)) if mx else 0, 'y': int(my.group(1)) if my else 0, 'width': int(mw.group(1)), 'height': int(mh.group(1))},
                    'isOnScreen': True, 'onCurrentSpace': True,
                })
                continue
        geo = subprocess.run(['xdotool', 'getwindowgeometry', '--shell', str(wid)], capture_output=True, text=True)
        if geo.returncode != 0:
            continue
        fields = dict(l.split('=', 1) for l in geo.stdout.splitlines() if '=' in l)
        w, h = int(fields.get('WIDTH', '0')), int(fields.get('HEIGHT', '0'))
        if w <= 0 or h <= 0:
            continue
        title = subprocess.run(['xdotool', 'getwindowname', str(wid)], capture_output=True, text=True).stdout.strip()
        windows.append({
            'windowId': wid, 'pid': pid, 'appName': app_name, 'title': title,
            'bounds': {'x': int(fields.get('X', '0')), 'y': int(fields.get('Y', '0')), 'width': w, 'height': h},
            'isOnScreen': True, 'onCurrentSpace': True,
        })
    return windows

def walk_atspi(root, max_elements, max_depth):
    nodes, lines, truncated = [], [], False
    def visit(node, depth):
        nonlocal truncated
        if len(nodes) >= max_elements:
            truncated = True
            return
        idx = len(nodes)
        nodes.append(node)
        role = safe(lambda: node.get_role_name(), 'unknown')
        name = safe(lambda: node.get_name(), '') or ''
        box = safe(lambda: Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN))
        b = f' ({box.x},{box.y},{box.width}x{box.height})' if box and box.width > 0 and box.height > 0 else ''
        lines.append(f'{"  " * depth}[{idx}] {role} "{name}"{b}')
        if depth >= max_depth:
            return
        for i in range(safe(lambda: node.get_child_count(), 0)):
            child = safe(lambda: node.get_child_at_index(i))
            if child is not None:
                visit(child, depth + 1)
    visit(root, 0)
    return nodes, '\n'.join(lines), truncated

def png_dims(png):
    if len(png) >= 24 and png[:8] == b'\x89PNG\r\n\x1a\n':
        return struct.unpack('>II', png[16:24])
    return (1280, 800)

def btn_code(name):
    return '3' if name == 'right' else ('2' if name == 'middle' else '1')

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    req = json.loads(raw)
    if req.get('type') == 'cancel':
        continue
    req_id = req.get('id', '')
    method = req.get('method', '')
    params = req.get('params', {})
    try:
        if 'appHandle' in params:
            app = apps_by_handle.get(params['appHandle'])
            # A process id is reused after its program exits; access stays with the process that was selected.
            if app is None or started_at(app['pid']) != app['started']:
                raise RuntimeError('STALE_APP')
            if 'elementIndex' in params and (app.get('snapshotId') != params.get('snapshotId') or params.get('snapshotId') not in snapshots):
                raise RuntimeError('STALE_SNAPSHOT')
            if 'windowId' in params and not IS_WAYLAND:
                owner = subprocess.check_output(['xdotool', 'getwindowpid', str(params['windowId'])])
                if int(owner) != app['pid']:
                    raise RuntimeError('WINDOW_UNAVAILABLE')
            if IS_WAYLAND and ('windowId' in params or method in ('pressKey', 'typeText', 'listWindows', 'getState')):
                active = active_wayland_window(app)
                if 'windowId' in params and params['windowId'] != active['windowId']:
                    raise RuntimeError('WINDOW_UNAVAILABLE')
            if not IS_WAYLAND and method in ('pressKey', 'typeText'):
                windows = list_windows_x11(app['pid'], app['name'])
                if not windows:
                    raise RuntimeError('WINDOW_UNAVAILABLE')
                keyboard_window = str(app.get('windowId') or windows[0]['windowId'])
                if not any(str(window['windowId']) == keyboard_window for window in windows):
                    raise RuntimeError('WINDOW_UNAVAILABLE')
        if method == 'getCapabilities':
            reply({'id': req_id, 'result': {
                'platform': 'linux',
                'permissions': {'accessibility': HAS_ATSPI, 'screenRecording': True},
                'sessionLocked': False,
                'methods': ['getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState',
                            'click', 'setValue', 'performSecondaryAction', 'typeText', 'pressKey', 'screenshot']
                           + ([] if IS_WAYLAND else ['hover', 'scroll', 'drag']),
                'coordinateSpace': 'window-points',
                'browser': False,
                'fullDisplay': False,
            }})
        elif method == 'listApps':
            reply({'id': req_id, 'result': list_apps()})
        elif method == 'findApps':
            q = str(params.get('query', '')).lower()
            limit = int(params.get('maxAppMatches', 20))
            found = [
                {'id': f'linux-{a["pid"]}', 'displayName': a['name'], 'path': f'/proc/{a["pid"]}/exe', 'isRunning': True, 'pid': a['pid']}
                for a in list_apps() if q in a['name'].lower()
            ][:limit]
            reply({'id': req_id, 'result': found})
        elif method == 'getApp':
            sel = str(params.get('selector', ''))
            apps = list_apps()
            match = next((a for a in apps if sel in (str(a['pid']), f'linux-{a["pid"]}') or a['name'].lower() == sel.lower()), None)
            if match is None and not sel.startswith('linux-'):
                match = next((a for a in apps if sel.lower() in a['name'].lower()), None)
            if match is None:
                raise RuntimeError(f'APP_UNAVAILABLE: No running Linux application matched {sel!r}')
            seq += 1
            handle = f'linux-app-{seq}'
            apps_by_handle[handle] = {**match, 'started': started_at(match['pid'])}
            reply({'id': req_id, 'result': {
                'appHandle': handle, 'pid': match['pid'], 'name': match['name'],
                'authorization': {**application_identity(match['pid']), 'name': match['name']},
            }})
        elif method == 'listWindows':
            app = apps_by_handle.get(params.get('appHandle'))
            if app is None:
                raise RuntimeError('STALE_APP')
            wins = [active] if IS_WAYLAND else list_windows_x11(app['pid'], app['name'])
            reply({'id': req_id, 'result': wins})
        elif method == 'getState':
            app = apps_by_handle.get(params.get('appHandle'))
            if app is None:
                raise RuntimeError('STALE_APP')
            wins = [active] if IS_WAYLAND else list_windows_x11(app['pid'], app['name'])
            atspi_app = find_atspi_app(app['pid'])
            nodes, tree, truncated = walk_atspi(atspi_app, int(params.get('maxElements', 2000)), int(params.get('maxDepth', 25))) if atspi_app is not None else ([], '', False)
            seq += 1
            snap_id = f'linux-snap-{seq}'
            snapshots.pop(app.get('snapshotId'), None)
            app['snapshotId'] = snap_id
            snapshots[snap_id] = nodes
            win_id = params.get('windowId') or (wins[0]['windowId'] if wins else None)
            app['windowId'] = win_id
            reply({'id': req_id, 'result': {
                'appHandle': params['appHandle'], 'pid': app['pid'], 'windowId': win_id, 'snapshotId': snap_id,
                'tree': tree, 'windows': wins, 'truncated': truncated,
            }})
        elif method == 'click':
            if 'elementIndex' in params and params.get('snapshotId') in snapshots:
                node = snapshots[params['snapshotId']][int(params['elementIndex'])]
                if not HAS_ATSPI or not Atspi.Action.do_action(node, 0):
                    raise RuntimeError('Element does not support click')
            elif IS_WAYLAND:
                raise RuntimeError('Use an accessibility element for targeted Wayland clicks')
            else:
                win = str(params['windowId'])
                subprocess.check_call(['xdotool', 'mousemove', '--window', win, str(int(round(params['x']))), str(int(round(params['y'])))])
                subprocess.check_call(['xdotool', 'click', '--window', win, '--repeat', str(int(params.get('clickCount', 1))), btn_code(params.get('mouseButton'))])
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
        elif method == 'setValue':
            node = snapshots[params['snapshotId']][int(params['elementIndex'])]
            if not HAS_ATSPI or not Atspi.EditableText.set_text_contents(node, str(params.get('value', ''))):
                raise RuntimeError('Element does not support setValue')
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
        elif method == 'performSecondaryAction':
            node = snapshots[params['snapshotId']][int(params['elementIndex'])]
            action = str(params.get('action', ''))
            names = [Atspi.Action.get_action_name(node, i) for i in range(Atspi.Action.get_n_actions(node))]
            if action not in names or not Atspi.Action.do_action(node, names.index(action)):
                raise RuntimeError('Element does not support the requested action')
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
        elif method in ('scroll', 'hover', 'drag') and not IS_WAYLAND and 'windowId' in params:
            win = str(params['windowId'])
            def move(x, y):
                subprocess.check_call(['xdotool', 'mousemove', '--window', win, str(int(round(x))), str(int(round(y)))])
            if method == 'drag':
                button = btn_code(params.get('mouseButton'))
                move(params['fromX'], params['fromY'])
                subprocess.check_call(['xdotool', 'mousedown', '--window', win, button])
                try:
                    move(params['toX'], params['toY'])
                finally:
                    subprocess.check_call(['xdotool', 'mouseup', '--window', win, button])
            else:
                move(params['x'], params['y'])
            result = {'dispatched': True, 'verified': False}
            if method == 'hover':
                result.update(hoverRoute='system-pointer', systemPointerMoved=True)
            elif method == 'scroll':
                for delta, pos, neg in [(params['deltaLinesY'], '4', '5'), (params['deltaLinesX'], '7', '6')]:
                    if delta != 0:
                        subprocess.check_call(['xdotool', 'click', '--window', win, '--repeat', str(abs(delta)), pos if delta > 0 else neg])
            reply({'id': req_id, 'result': result})
        elif method == 'typeText':
            if IS_WAYLAND:
                subprocess.check_call(['wtype', '--', str(params.get('text', ''))])
            else:
                subprocess.check_call(['xdotool', 'type', '--window', keyboard_window, '--clearmodifiers', '--', str(params.get('text', ''))])
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
        elif method == 'pressKey':
            key = str(params.get('key', ''))
            if IS_WAYLAND:
                subprocess.check_call(['wtype', '-k', key])
            else:
                subprocess.check_call(['xdotool', 'key', '--window', keyboard_window, '--clearmodifiers', key])
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
        elif method == 'screenshot':
            if IS_WAYLAND:
                box = active['bounds']
                geometry = f'{box["x"]},{box["y"]} {box["width"]}x{box["height"]}'
                png = subprocess.check_output(['grim', '-g', geometry, '-t', 'png', '-'])
            else:
                png = subprocess.check_output(['import', '-window', str(params['windowId']), 'png:-'])
            w, h = png_dims(png)
            reply({'id': req_id, 'result': {
                'mimeType': 'image/png',
                'data': base64.b64encode(png).decode('ascii'),
                'pixelWidth': w,
                'pixelHeight': h,
                'windowId': int(params['windowId']),
                'bounds': {'x': 0, 'y': 0, 'width': w, 'height': h},
                'coordinateSpace': 'window-points',
            }})
        else:
            reply({'id': req_id, 'error': {'code': 'UNSUPPORTED_METHOD', 'message': f'{method} unavailable for this Linux desktop or target'}})
    except Exception as exc:
        reply({'id': req_id, 'error': {'code': 'NATIVE_ERROR', 'message': str(exc)}})
`

/**
 * Inspect Linux session environment variables to select Wayland (`zwlr_virtual_pointer` + `grim`)
 * or X11 (`XComposite`/`import` + `XSendEvent`/`xdotool --window`).
 * @param env - environment map; defaults to `process.env`.
 * @returns detected display backend and compositor seat metadata.
 */
export function detectLinuxDisplayBackend(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LinuxDisplayBackendInfo {
  const waylandDisplay = env.WAYLAND_DISPLAY?.trim()
  const sessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase()
  const x11Display = env.DISPLAY?.trim()

  if ((waylandDisplay !== undefined && waylandDisplay.length > 0) || sessionType === 'wayland') {
    const desktop = (env.XDG_CURRENT_DESKTOP ?? '').toLowerCase()
    const isSway = Boolean(env.SWAYSOCK) || desktop.includes('sway')
    const isHyprland = Boolean(env.HYPRLAND_INSTANCE_SIGNATURE) || desktop.includes('hyprland')
    const isWlroots = isSway || isHyprland || desktop.includes('river') || desktop.includes('labwc') || desktop.includes('wayfire')
    const compositorSeat = isSway ? 'sway' : isHyprland ? 'hyprland' : isWlroots ? 'wlroots' : (desktop || 'wayland-seat0')
    return {
      protocol: 'wayland',
      displayName: waylandDisplay || 'wayland-0',
      compositorSeat,
      hasWlrVirtualPointer: isWlroots || env.WLR_BACKENDS !== undefined,
      captureTool: 'grim',
      inputTool: 'zwlr_virtual_pointer',
    }
  }

  if (x11Display !== undefined && x11Display.length > 0) {
    return {
      protocol: 'x11',
      displayName: x11Display,
      compositorSeat: undefined,
      hasWlrVirtualPointer: false,
      captureTool: 'import',
      inputTool: 'xdotool',
    }
  }

  return {
    protocol: 'unavailable',
    displayName: undefined,
    compositorSeat: undefined,
    hasWlrVirtualPointer: false,
    captureTool: 'none',
    inputTool: 'none',
  }
}

function x11ButtonCode(button: 'left' | 'right' | 'middle' | undefined): string {
  if (button === 'right') return '3'
  if (button === 'middle') return '2'
  return '1'
}

/**
 * Build non-intrusive targeted commands for one CUA operation under the detected Linux display backend.
 * X11 operations target `--window <windowId>` (`XSendEvent`) and `import -window <windowId>`;
 * Wayland operations use `grim` and `zwlr_virtual_pointer` / virtual seat routing.
 * @param backend - detected Linux display backend.
 * @param operation - validated CUA operation.
 * @returns non-intrusive command plan.
 */
export function buildLinuxWindowCommand(
  backend: LinuxDisplayBackendInfo,
  operation: CuaOperation,
): LinuxWindowCommandPlan {
  if (
    operation.method === 'getState'
    || operation.method === 'listApps'
    || operation.method === 'setValue'
    || operation.method === 'performSecondaryAction'
    || (operation.method === 'click' && 'elementIndex' in operation.params)
  ) {
    return { mode: 'atspi', commands: [], nonIntrusive: true }
  }

  if (backend.protocol === 'wayland') {
    if (operation.method === 'screenshot') {
      return {
        mode: 'wayland-grim',
        commands: [['grim', '-t', 'png', '-']],
        nonIntrusive: true,
      }
    }
    if (operation.method === 'click' && 'x' in operation.params) {
      const btn = x11ButtonCode(operation.params.mouseButton)
      return {
        mode: 'wayland-virtual-pointer',
        commands: [
          ['wlrctl', 'pointer', 'move', String(Math.round(operation.params.x)), String(Math.round(operation.params.y))],
          ['wlrctl', 'pointer', 'click', btn],
        ],
        nonIntrusive: backend.hasWlrVirtualPointer,
      }
    }
    if (operation.method === 'typeText') {
      return {
        mode: 'wayland-virtual-pointer',
        commands: [['wtype', '--', operation.params.text]],
        nonIntrusive: true,
      }
    }
    return { mode: 'wayland-virtual-pointer', commands: [], nonIntrusive: true }
  }

  // X11 targeted window delivery via `--window <id>` (XSendEvent) + XComposite `import -window`.
  if (operation.method === 'screenshot') {
    if (!('windowId' in operation.params)) {
      return { mode: 'x11-window', commands: [], nonIntrusive: true }
    }
    return {
      mode: 'x11-window',
      commands: [['import', '-window', String(operation.params.windowId), 'png:-']],
      nonIntrusive: true,
    }
  }
  if (operation.method === 'click' && 'windowId' in operation.params) {
    const win = String(operation.params.windowId)
    const btn = x11ButtonCode(operation.params.mouseButton)
    const repeat = String(operation.params.clickCount ?? 1)
    return {
      mode: 'x11-window',
      commands: [
        ['xdotool', 'mousemove', '--window', win, String(Math.round(operation.params.x)), String(Math.round(operation.params.y))],
        ['xdotool', 'click', '--window', win, '--repeat', repeat, btn],
      ],
      nonIntrusive: true,
    }
  }
  if (operation.method === 'scroll') {
    if (!('windowId' in operation.params)) {
      return { mode: 'x11-window', commands: [], nonIntrusive: true }
    }
    const win = String(operation.params.windowId)
    const commands: string[][] = []
    if ('x' in operation.params && 'y' in operation.params && typeof operation.params.x === 'number' && typeof operation.params.y === 'number') {
      commands.push(['xdotool', 'mousemove', '--window', win, String(Math.round(operation.params.x)), String(Math.round(operation.params.y))])
    }
    const deltaLinesY = operation.params.deltaLinesY ?? 0
    if (deltaLinesY !== 0) {
      const button = deltaLinesY > 0 ? '4' : '5'
      commands.push(['xdotool', 'click', '--window', win, '--repeat', String(Math.abs(deltaLinesY)), button])
    }
    return { mode: 'x11-window', commands, nonIntrusive: true }
  }
  if (operation.method === 'typeText') {
    return {
      mode: 'x11-window',
      commands: [['xdotool', 'type', '--clearmodifiers', '--', operation.params.text]],
      nonIntrusive: true,
    }
  }
  return { mode: 'x11-window', commands: [], nonIntrusive: true }
}

/**
 * Create a {@link NativeChannelFactory} launching the persistent Python AT-SPI2 + X11/Wayland JSONL helper.
 * @param options - Python executable and environment overrides.
 * @returns channel factory accepted by `NativeClient` and `installCua`.
 */
export function createLinuxNativeChannelFactory(
  options: Pick<LinuxDriverOptions, 'pythonExecutable' | 'env'> = {},
): NativeChannelFactory {
  return (owner: { subprocess: Pick<SubprocessRuntime, 'spawn'> }, config: NativeClientConfig): NativeChannel => {
    const python = options.pythonExecutable?.trim() || '/usr/bin/python3'
    return spawnHelperChannel(owner.subprocess, {
      argv: [python, '-u', '-c', LINUX_HOST_HELPER_SCRIPT],
      cwd: config.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      graceMs: config.graceMs,
    })
  }
}

/**
 * Construct a Linux Host {@link CuaBackend} serving `scope: 'host'` via AT-SPI2 and X11/Wayland targeted I/O.
 * @param options - optional Python path, environment, or test channel factory.
 * @returns Host-scoped `CuaBackend`.
 */
export function createLinuxCuaBackend(options: LinuxDriverOptions = {}): CuaBackend {
  const python = options.pythonExecutable?.trim() || '/usr/bin/python3'
  return {
    helperPath: python,
    createChannel: options.createChannel ?? createLinuxNativeChannelFactory(options),
    guidance: LINUX_DRIVER_GUIDANCE,
    description: 'Inspect Linux desktop applications via AT-SPI2, capture via XComposite/grim, annotate overlay marks without acting, and dispatch non-intrusive X11/Wayland input. Declare intent ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action.',
    scope: 'host',
    fullDisplay: false,
  }
}

/**
 * Register the Linux non-intrusive Host CUA driver on `linux` with `scope: 'host'`.
 * @param ctx - Host Cordis context with `computerUse`, `tools`, `systemPrompt`, `subprocess`, and `agents`.
 * @param config - validated CUA configuration.
 * @param options - optional platform, env, or channel overrides for testing.
 * @returns `true` when registered on `linux` with an available display server, `false` otherwise.
 */
export function registerLinuxCuaDriver(
  ctx: Context,
  config: CuaConfig,
  options: LinuxDriverOptions = {},
): boolean {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') return false
  const backend = detectLinuxDisplayBackend(options.env)
  if (backend.protocol === 'unavailable') return false
  installCua(ctx, config, createLinuxCuaBackend(options))
  return true
}
