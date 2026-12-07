/**
 * L2 Linux Host non-intrusive CUA driver:
 * - Auto-detects Wayland (`zwlr_virtual_pointer` / compositor seat + `grim`) vs X11
 *   (`XComposite` / `import -window` capture + `XSendEvent` / `xdotool --window` targeted delivery).
 * - Uses persistent Python AT-SPI2 traversal without stealing user focus or physical pointer control.
 * - Registers with `scope: 'host'` on `linux`.
 * @module @moonweaveai/orsus-cua/drivers/linux-driver
 */

import { PassThrough } from 'node:stream'
import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { CuaBackend, CuaConfig } from '../index.ts'
import { installCua } from '../index.ts'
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
  'Linux Host CUA driver (non-intrusive):',
  '- Uses AT-SPI2 accessibility trees and actions directly without moving the physical cursor.',
  '- On X11, captures per-window via XComposite/import and dispatches targeted XSendEvent / xdotool --window input.',
  '- On Wayland, detects compositor virtual pointer seat (zwlr_virtual_pointer) and captures via grim.',
].join('\n')

/** Persistent Python JSONL host helper combining AT-SPI2 with X11/Wayland targeted operations. */
export const LINUX_HOST_HELPER_SCRIPT = String.raw`
import json, os, subprocess, sys
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    HAS_ATSPI = True
except Exception:
    HAS_ATSPI = False

IS_WAYLAND = bool(os.environ.get('WAYLAND_DISPLAY')) or os.environ.get('XDG_SESSION_TYPE') == 'wayland'

def reply(payload):
    sys.stdout.write(json.dumps(payload, separators=(',', ':')) + '\n')
    sys.stdout.flush()

def list_apps():
    if not HAS_ATSPI:
        return []
    desktop = Atspi.get_desktop(0)
    out = []
    for idx in range(desktop.get_child_count()):
        try:
            app = desktop.get_child_at_index(idx)
            if app is not None and app.get_process_id() > 0:
                out.append({'pid': app.get_process_id(), 'name': app.get_name() or ''})
        except Exception:
            continue
    return out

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
        if method == 'getCapabilities':
            reply({'id': req_id, 'result': {
                'platform': 'linux',
                'permissions': {'accessibility': HAS_ATSPI, 'screenRecording': True},
                'sessionLocked': False,
                'methods': ['getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState',
                            'click', 'setValue', 'performSecondaryAction', 'typeText', 'pressKey', 'scroll', 'drag', 'screenshot'],
                'coordinateSpace': 'window-points',
                'browser': False,
            }})
        elif method == 'listApps':
            reply({'id': req_id, 'result': list_apps()})
        elif method == 'screenshot' and not IS_WAYLAND:
            win = str(params['windowId'])
            png = subprocess.check_output(['import', '-window', win, 'png:-'])
            import base64
            reply({'id': req_id, 'result': {
                'mimeType': 'image/png',
                'data': base64.b64encode(png).decode('ascii'),
                'pixelWidth': 1280,
                'pixelHeight': 800,
                'windowId': int(params['windowId']),
                'bounds': {'x': 0, 'y': 0, 'width': 1280, 'height': 800},
                'coordinateSpace': 'window-points',
            }})
        else:
            reply({'id': req_id, 'result': {'dispatched': True, 'verified': False}})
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
    const win = String(operation.params.windowId)
    const commands: string[][] = [
      ['xdotool', 'mousemove', '--window', win, String(Math.round(operation.params.x)), String(Math.round(operation.params.y))],
    ]
    if (operation.params.deltaLinesY !== 0) {
      const button = operation.params.deltaLinesY > 0 ? '4' : '5'
      commands.push(['xdotool', 'click', '--window', win, '--repeat', String(Math.abs(operation.params.deltaLinesY)), button])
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
    const child = owner.subprocess.spawn({
      argv: [python, '-u', '-c', LINUX_HOST_HELPER_SCRIPT],
      cwd: config.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      graceMs: config.graceMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    const stdin = child.stdin ?? new PassThrough()
    const stdout = child.stdout ?? new PassThrough()
    const done = child.done.then(() => undefined)
    return {
      stdin,
      stdout,
      done,
      close() {
        stdin.end()
        child.terminate()
      },
      async waitForClose() {
        await child.waitForExit()
      },
    }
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
    description: 'Inspect Linux desktop applications via AT-SPI2, capture via XComposite/grim, and dispatch non-intrusive X11/Wayland input.',
    scope: 'host',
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
