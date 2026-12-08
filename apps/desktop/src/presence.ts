/** Safe OS user-idle and foreground fullscreen presence probes for Electron main process. */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ForegroundWindowState } from './ipc.ts'

const execFileAsync = promisify(execFile)

/** Minimal Electron BrowserWindow slice required for local fullscreen checks. */
export interface FocusedWindowLike {
  isDestroyed(): boolean
  isFullScreen(): boolean
  isSimpleFullScreen?(): boolean
}

/** Injectable execution function matching `promisify(execFile)` stdout output. */
export type ExecProbe = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<string>

/** Options for {@link readForegroundWindowState}. */
export interface ForegroundWindowProbeOptions {
  /** Currently focused Electron BrowserWindow, or `null` when another app is foreground. */
  readonly focusedWindow: FocusedWindowLike | null
  /** Application name returned when the Electron window itself is foreground. */
  readonly appName?: string
  /** Operating system platform override for deterministic testing. */
  readonly platform?: NodeJS.Platform
  /** Subprocess probe timeout in milliseconds (default `800`). */
  readonly timeoutMs?: number
  /** Subprocess probe override for deterministic unit testing. */
  readonly execProbe?: ExecProbe
}

const DEFAULT_PROBE_TIMEOUT_MS = 800

const MACOS_FOREGROUND_SCRIPT = [
  'tell application "System Events"',
  '  set frontApp to first application process whose frontmost is true',
  '  set appName to name of frontApp',
  '  set isFull to false',
  '  try',
  '    if (count of windows of frontApp) > 0 then',
  '      set isFull to value of attribute "AXFullScreen" of window 1 of frontApp',
  '    end if',
  '  end try',
  '  return appName & (ASCII character 9) & (isFull as text)',
  'end tell',
].join('\n')

const WINDOWS_FOREGROUND_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class OrsusFgProbe {',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
  '  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint dwFlags);',
  '  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '}',
  '"@ -ErrorAction Stop',
  '$hwnd = [OrsusFgProbe]::GetForegroundWindow()',
  'if ($hwnd -eq [IntPtr]::Zero) { Write-Output "`tfalse"; exit 0 }',
  '$rect = New-Object OrsusFgProbe+RECT',
  '$okRect = [OrsusFgProbe]::GetWindowRect($hwnd, [ref]$rect)',
  '$mon = [OrsusFgProbe]::MonitorFromWindow($hwnd, 2)',
  '$mi = New-Object OrsusFgProbe+MONITORINFO',
  '$mi.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($mi)',
  '$okMon = [OrsusFgProbe]::GetMonitorInfo($mon, [ref]$mi)',
  '$full = $false',
  'if ($okRect -and $okMon) {',
  '  $full = ($rect.Left -le $mi.rcMonitor.Left) -and ($rect.Top -le $mi.rcMonitor.Top) -and ($rect.Right -ge $mi.rcMonitor.Right) -and ($rect.Bottom -ge $mi.rcMonitor.Bottom)',
  '}',
  '$procId = [uint32]0',
  '[void][OrsusFgProbe]::GetWindowThreadProcessId($hwnd, [ref]$procId)',
  '$name = ""',
  'if ($procId -gt 0) { try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {} }',
  'Write-Output ($name + "`t" + $full.ToString().ToLowerInvariant())',
].join('\n')

async function defaultExecProbe(file: string, args: readonly string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], {
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    windowsHide: true,
    encoding: 'utf8',
  })
  return stdout
}

function parseTabOutput(raw: string): ForegroundWindowState {
  const line = raw.trim().split(/\r?\n/u).at(-1) ?? ''
  const tabIndex = line.indexOf('\t')
  if (tabIndex === -1) {
    return { fullscreen: line.toLowerCase() === 'true' }
  }
  const appName = line.slice(0, tabIndex).trim()
  const flag = line.slice(tabIndex + 1).trim().toLowerCase()
  return {
    fullscreen: flag === 'true',
    ...(appName === '' ? {} : { appName }),
  }
}

function parseXpropActiveWindowId(output: string): string | undefined {
  const match = /window id #\s*(0x[0-9a-f]+)/iu.exec(output)
  const id = match?.[1]
  return id === undefined || id === '0x0' ? undefined : id
}

function parseXpropWindowDetails(output: string): ForegroundWindowState {
  const fullscreen = output.includes('_NET_WM_STATE_FULLSCREEN')
  const classMatch = /WM_CLASS\([^)]*\)\s*=\s*(.+)$/mu.exec(output)
  let appName: string | undefined
  if (classMatch?.[1] !== undefined) {
    const quoted = [...classMatch[1].matchAll(/"([^"]+)"/gu)]
    const last = quoted.at(-1)?.[1]?.trim()
    if (last !== undefined && last !== '') appName = last
  }
  return {
    fullscreen,
    ...(appName === undefined ? {} : { appName }),
  }
}

/**
 * Safely read OS user idle time in non-negative whole seconds.
 * Never throws if Electron's `powerMonitor` cannot query the platform session.
 * @param getIdleTime - Reader callback returning idle seconds (typically `() => powerMonitor.getSystemIdleTime()`).
 * @returns Non-negative integer seconds since the last user input event.
 */
export function readSystemIdleTime(getIdleTime: () => number): number {
  try {
    const value = getIdleTime()
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
  } catch (_error) {
    // Unavailable OS idle counters fall back safely to zero idle seconds.
    return 0
  }
}

/**
 * Safely determine whether the active foreground window is currently fullscreen
 * without stealing focus or throwing on permission or platform errors.
 * Uses Electron's focused `BrowserWindow` directly when Orsus is active, and
 * falls back to a bounded-timeout OS probe when another application is foreground.
 * @param options - Focused Electron window, platform, and optional probe overrides.
 * @returns Fullscreen status and optional foreground application name.
 */
export async function readForegroundWindowState(
  options: ForegroundWindowProbeOptions,
): Promise<ForegroundWindowState> {
  try {
    const focused = options.focusedWindow
    if (focused !== null && !focused.isDestroyed()) {
      const fullscreen = focused.isFullScreen() || focused.isSimpleFullScreen?.() === true
      const appName = options.appName?.trim()
      return {
        fullscreen,
        ...(appName === undefined || appName === '' ? {} : { appName }),
      }
    }

    const platform = options.platform ?? process.platform
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    const execProbe = options.execProbe ?? defaultExecProbe

    if (platform === 'darwin') {
      const stdout = await execProbe('osascript', ['-e', MACOS_FOREGROUND_SCRIPT], timeoutMs)
      return parseTabOutput(stdout)
    }

    if (platform === 'win32') {
      const stdout = await execProbe(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WINDOWS_FOREGROUND_SCRIPT],
        timeoutMs,
      )
      return parseTabOutput(stdout)
    }

    if (platform === 'linux') {
      const rootOut = await execProbe('xprop', ['-root', '_NET_ACTIVE_WINDOW'], timeoutMs)
      const windowId = parseXpropActiveWindowId(rootOut)
      if (windowId === undefined) return { fullscreen: false }
      const details = await execProbe('xprop', ['-id', windowId, '_NET_WM_STATE', 'WM_CLASS'], timeoutMs)
      return parseXpropWindowDetails(details)
    }

    return { fullscreen: false }
  } catch (_error) {
    // Permission denials, Wayland environments, or timeouts degrade cleanly without throwing.
    return { fullscreen: false }
  }
}
