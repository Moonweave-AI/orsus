/** Cross-platform OS permission probes, live macOS native helper probing, polling, and Settings deep links. */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shell, systemPreferences } from 'electron'
import type {
  LinuxPortalAvailability,
  LinuxSessionType,
  ScreenPermissionEntry,
  ScreenPermissionKind,
  ScreenPermissionsReport,
  ScreenPermissionStatus,
  WindowsElevationStatus,
} from './host-protocol.ts'
import {
  readMacOSMicrophonePermissionStatus,
  readMicrophonePermissionStatus,
  requestMacOSMicrophonePermission,
  type DesktopMicrophoneStatusPreferences,
  type MacOSMediaAccessStatus,
} from './microphone-permissions.ts'

/** macOS System Settings deep links for full-screen computer-use permissions. */
export const MACOS_PERMISSION_SETTINGS_URLS: Readonly<Record<ScreenPermissionKind, string>> = {
  'screen-recording': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'input-monitoring': 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
}

/** Windows Settings deep links for full-screen computer-use permissions. */
export const WINDOWS_PERMISSION_SETTINGS_URLS: Readonly<Partial<Record<ScreenPermissionKind, string>>> = {
  microphone: 'ms-settings:privacy-microphone',
}

/** Default timeout in milliseconds for one macOS native helper `checkScreenPermissions` RPC. */
export const DEFAULT_NATIVE_PERMISSION_PROBE_TIMEOUT_MS = 2500

/** Default live permission re-check polling interval in milliseconds while the onboarding sheet is visible. */
export const DEFAULT_PERMISSIONS_POLL_INTERVAL_MS = 1000

/** Default milliseconds a finished permission report is shared by all callers before the next probe may run. */
export const DEFAULT_PERMISSIONS_PROBE_TTL_MS = 1000

/** Structured flags returned by the macOS native helper `checkScreenPermissions` RPC. */
export interface MacOSNativePermissionsSnapshot {
  readonly screenRecording: boolean
  readonly accessibility: boolean
  readonly listenEvent: boolean
  readonly sessionLocked: boolean | null
}

/** Narrow macOS `systemPreferences` contract for probing and prompting TCC grants. */
export interface MacOSScreenSystemPreferences {
  getMediaAccessStatus(mediaType: 'screen' | 'microphone'): MacOSMediaAccessStatus
  askForMediaAccess(mediaType: 'microphone'): Promise<boolean>
  isTrustedAccessibilityClient(prompt: boolean): boolean
}

/** Extensible native-helper hook that reports macOS Input Monitoring grant status. */
export interface InputMonitoringProbe {
  (): Promise<ScreenPermissionStatus> | ScreenPermissionStatus
}

/** Live macOS native helper probe invoking `checkScreenPermissions`; returns `undefined` when helper is absent. */
export interface MacOSNativeHelperProbe {
  (): Promise<MacOSNativePermissionsSnapshot | undefined> | MacOSNativePermissionsSnapshot | undefined
}

/** Extensible Windows target-elevation detector used to surface UIPI takeover notices. */
export interface WindowsTargetElevationDetector {
  /**
   * Inspect whether the target foreground window is elevated above this non-elevated process.
   * @returns Structured elevation status, or `undefined` when elevation probing is unavailable.
   */
  detect(): Promise<WindowsElevationStatus | undefined> | WindowsElevationStatus | undefined
}

/** Extensible Linux XDG Desktop Portal availability probe. */
export interface LinuxPortalProbe {
  /**
   * Check whether the XDG Desktop Portal exposes GlobalShortcuts, ScreenCast, and RemoteDesktop.
   * @param sessionType - Detected Linux display session type.
   * @returns Portal availability flags for each required desktop interface.
   */
  probe(sessionType: LinuxSessionType): Promise<LinuxPortalAvailability> | LinuxPortalAvailability
}

/** Options for locating the compiled `orsus-cua-native` macOS helper binary. */
export interface ResolveMacOSNativeHelperOptions {
  /** Target CPU architecture; defaults to `process.arch`. */
  readonly arch?: string
  /** Environment variables checked for `ORSUS_CUA_NATIVE_HELPER_PATH`. */
  readonly env?: NodeJS.ProcessEnv
  /** Electron packaged `process.resourcesPath`, when running in a packaged app. */
  readonly resourcesPath?: string
  /** Injectable executability predicate for deterministic tests. */
  readonly checkExecutable?: (candidate: string) => Promise<boolean>
}

/** Minimal spawned child-process contract accepted by {@link invokeMacOSNativePermissionCheck}. */
export interface NativePermissionHelperProcess {
  readonly stdin: {
    write(chunk: string, callback?: (error: Error | null | undefined) => void): unknown
    end(): unknown
  } | null
  readonly stdout: {
    on(event: 'data', listener: (chunk: Buffer | string) => void): unknown
    removeAllListeners(event?: string): unknown
  } | null
  kill(): boolean
  once(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  removeAllListeners(event?: string): unknown
}

/** Options for invoking `checkScreenPermissions` against the macOS native helper. */
export interface InvokeMacOSNativePermissionCheckOptions {
  /** Maximum milliseconds to wait for the helper JSONL response before terminating it. */
  readonly timeoutMs?: number
  /** Injectable process spawner for deterministic unit tests. */
  readonly spawnProcess?: (executable: string) => NativePermissionHelperProcess
}

/** Options for constructing {@link createMacOSNativeHelperPermissionProbe}. */
export interface CreateMacOSNativeHelperProbeOptions
  extends ResolveMacOSNativeHelperOptions,
  InvokeMacOSNativePermissionCheckOptions {
  /** Explicit absolute helper binary path bypassing filesystem candidate discovery. */
  readonly helperPath?: string
}

/** Narrow Windows `systemPreferences` contract for probing microphone privacy access. */
export type WindowsScreenSystemPreferences = DesktopMicrophoneStatusPreferences

/** Dependencies injected into {@link probeScreenPermissions}, {@link openScreenPermissionSettings}, and {@link promptScreenPermission}. */
export interface ScreenPermissionsDependencies {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly systemPreferences?: MacOSScreenSystemPreferences | WindowsScreenSystemPreferences
  readonly openExternal?: (url: string) => Promise<void>
  readonly probeInputMonitoring?: InputMonitoringProbe
  /** Live native helper `checkScreenPermissions` probe; pass `null` to disable default auto-probing. */
  readonly probeNativeHelper?: MacOSNativeHelperProbe | null
  readonly detectWindowsElevation?: WindowsTargetElevationDetector
  readonly probeLinuxPortals?: LinuxPortalProbe
  /**
   * macOS identity of the running Orsus bundle. Enables stale-grant detection and the bundle path shown to the user;
   * omitted in tests and on other platforms.
   */
  readonly identity?: MacOSPermissionIdentity
}

/** Permission kinds whose grant is bound to the code identity of the running Orsus bundle. */
export type MacOSIdentityBoundPermission = 'accessibility' | 'screen-recording'

/** Code-identity digest of the build that last held each identity-bound grant. */
export type MacOSLastGrantedDigests = Readonly<Partial<Record<MacOSIdentityBoundPermission, string>>>

/**
 * Code identity of the running Orsus bundle, the process macOS asks the user to authorize.
 * Ad hoc signed builds get a new identity on every rebuild, which orphans the earlier System Settings entry.
 */
export interface MacOSPermissionIdentity {
  /** Absolute path of the running `.app` bundle (or the executable when it is not inside a bundle). */
  readonly appBundlePath: string
  /** @returns Digest identifying the running build; computed once and cached. */
  currentDigest(): Promise<string>
  /** @returns Digests recorded the last time each permission was observed granted. */
  readLastGranted(): Promise<MacOSLastGrantedDigests>
  /**
   * Record that `kind` was observed granted by the build with `digest`.
   * @param kind - Identity-bound permission.
   * @param digest - Digest from {@link MacOSPermissionIdentity.currentDigest}.
   */
  recordGranted(kind: MacOSIdentityBoundPermission, digest: string): Promise<void>
}

/** Options for {@link createMacOSPermissionIdentity}. */
export interface CreateMacOSPermissionIdentityOptions {
  /** Absolute path of the running main executable (`app.getPath('exe')`). */
  readonly executablePath: string
  /** Absolute `userData` directory that holds the grant record. */
  readonly userDataPath: string
  /** Extra text mixed into the digest, such as the application version. */
  readonly salt?: string
}

/** Options for {@link SharedScreenPermissionProbe.get}. */
export interface ScreenPermissionsProbeOptions {
  /** Skip the TTL cache. A probe already in flight is still shared; a forced call queues at most one follow-up probe. */
  readonly force?: boolean
}

/** Options configuring {@link SharedScreenPermissionProbe}. */
export interface SharedScreenPermissionProbeOptions {
  /** The underlying probe; each call may spawn a native helper. */
  readonly probe: () => Promise<ScreenPermissionsReport>
  /** Milliseconds a finished report is reused; defaults to {@link DEFAULT_PERMISSIONS_PROBE_TTL_MS}. */
  readonly ttlMs?: number
  /** Clock override for tests. */
  readonly now?: () => number
}

/** Options configuring {@link ScreenPermissionsPoller}. */
export interface ScreenPermissionsPollerOptions {
  /** Polling cadence in milliseconds; defaults to {@link DEFAULT_PERMISSIONS_POLL_INTERVAL_MS}. */
  readonly intervalMs?: number
  /** Dependencies forwarded to {@link probeScreenPermissions} on each tick. */
  readonly dependencies?: ScreenPermissionsDependencies
  /** Custom probe override (defaults to `() => probeScreenPermissions(dependencies)`). */
  readonly probe?: () => Promise<ScreenPermissionsReport>
  /** Invoked whenever the polled permissions report changes. */
  readonly onChange: (report: ScreenPermissionsReport) => void
}

const DEFAULT_LINUX_PORTALS: LinuxPortalAvailability = {
  globalShortcuts: false,
  screenCast: false,
  remoteDesktop: false,
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    await access(candidate, fsConstants.X_OK)
    return true
  } catch (_error) {
    // Missing or non-executable binary candidates fall through to the next path.
    return false
  }
}

/**
 * Locate the compiled macOS `orsus-cua-native` helper binary across environment override,
 * packaged Electron resources, and local workspace checkout paths.
 * @param options - Optional architecture, env, resourcesPath, and executability checker.
 * @returns Absolute executable path when present, or `undefined` when absent.
 */
export async function resolveMacOSNativeHelperPath(
  options: ResolveMacOSNativeHelperOptions = {},
): Promise<string | undefined> {
  const arch = options.arch ?? process.arch
  if (arch !== 'arm64' && arch !== 'x64') return undefined
  const env = options.env ?? process.env
  const check = options.checkExecutable ?? isExecutableFile
  const candidates: string[] = []
  const envOverride = env.ORSUS_CUA_NATIVE_HELPER_PATH?.trim()
  if (envOverride !== undefined && envOverride.length > 0) {
    candidates.push(envOverride)
  }
  const resourcesPath = options.resourcesPath ?? (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    candidates.push(join(resourcesPath, 'cua-macos', 'native', 'bin', `darwin-${arch}`, 'orsus-cua-native'))
    candidates.push(join(
      resourcesPath,
      'app.asar.unpacked',
      'orsus',
      'node_modules',
      '@moonweaveai',
      'orsus-experimental-cua-macos',
      'native',
      'bin',
      `darwin-${arch}`,
      'orsus-cua-native',
    ))
    candidates.push(join(
      resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      '@moonweaveai',
      'orsus-experimental-cua-macos',
      'native',
      'bin',
      `darwin-${arch}`,
      'orsus-cua-native',
    ))
  }
  const moduleDir = fileURLToPath(new URL('.', import.meta.url))
  candidates.push(resolve(
    moduleDir,
    '../../../packages/experimental/cua-macos/native/bin',
    `darwin-${arch}`,
    'orsus-cua-native',
  ))
  for (const candidate of candidates) {
    if (await check(candidate)) return candidate
  }
  return undefined
}

function parseNativePermissionsResult(raw: unknown): MacOSNativePermissionsSnapshot | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  if (typeof record.screenRecording !== 'boolean'
    || typeof record.accessibility !== 'boolean'
    || typeof record.listenEvent !== 'boolean') {
    return undefined
  }
  const sessionLocked = record.sessionLocked
  if (sessionLocked !== null && sessionLocked !== undefined && typeof sessionLocked !== 'boolean') {
    return undefined
  }
  return {
    screenRecording: record.screenRecording,
    accessibility: record.accessibility,
    listenEvent: record.listenEvent,
    sessionLocked: sessionLocked === undefined ? null : sessionLocked,
  }
}

/**
 * Invoke one bounded `checkScreenPermissions` JSONL request against the macOS native helper.
 * Terminates the child proxy cleanly once the matching reply arrives or when `timeoutMs` elapses.
 * @param helperPath - Absolute path to the executable `orsus-cua-native` helper.
 * @param options - Optional timeout and injectable spawner for unit tests.
 * @returns Validated live macOS permission flags from the native helper.
 */
export function invokeMacOSNativePermissionCheck(
  helperPath: string,
  options: InvokeMacOSNativePermissionCheckOptions = {},
): Promise<MacOSNativePermissionsSnapshot> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_NATIVE_PERMISSION_PROBE_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error('screen permissions: timeoutMs must be a positive finite number'))
  }
  const requestId = 'screen-permissions-check'
  const spawnProcess = options.spawnProcess ?? ((executable: string) => spawn(executable, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
  }))

  return new Promise<MacOSNativePermissionsSnapshot>((resolvePromise, rejectPromise) => {
    let child: NativePermissionHelperProcess
    try {
      child = spawnProcess(helperPath)
    } catch (error) {
      rejectPromise(error instanceof Error ? error : new Error(String(error)))
      return
    }
    const stdin = child.stdin
    const stdout = child.stdout
    if (stdin === null || stdout === null) {
      child.kill()
      rejectPromise(new Error('screen permissions: native helper stdio pipes are unavailable'))
      return
    }

    let settled = false
    let buffered = ''
    type HelperOutcome =
      | { readonly ok: true; readonly value: MacOSNativePermissionsSnapshot }
      | { readonly ok: false; readonly error: Error }
    const finish = (outcome: HelperOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stdout.removeAllListeners('data')
      child.removeAllListeners('error')
      child.removeAllListeners('exit')
      try { stdin.end() } catch (_error) {
        // Closing an already ended stdin pipe during teardown is safe to ignore.
      }
      try { child.kill() } catch (_error) {
        // Process already exited cleanly before kill().
      }
      if (outcome.ok) resolvePromise(outcome.value)
      else rejectPromise(outcome.error)
    }

    const timer = setTimeout(() => {
      finish({ ok: false, error: new Error(`screen permissions: native helper timed out after ${timeoutMs}ms`) })
    }, timeoutMs)

    child.once('error', (error: Error) => {
      finish({ ok: false, error })
    })
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      finish({
        ok: false,
        error: new Error(`screen permissions: native helper exited before replying (${String(code)}, ${String(signal)})`),
      })
    })

    stdout.on('data', (chunk: Buffer | string) => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      let newlineIndex = buffered.indexOf('\n')
      while (newlineIndex >= 0) {
        const line = buffered.slice(0, newlineIndex).trim()
        buffered = buffered.slice(newlineIndex + 1)
        if (line.length > 0) {
          let parsed: unknown
          try {
            parsed = JSON.parse(line)
          } catch (_error) {
            // Ignore non-JSON diagnostic lines until a valid reply arrives.
            newlineIndex = buffered.indexOf('\n')
            continue
          }
          if (typeof parsed === 'object' && parsed !== null && (parsed as Record<string, unknown>).id === requestId) {
            const reply = parsed as Record<string, unknown>
            if ('error' in reply && typeof reply.error === 'object' && reply.error !== null) {
              const message = typeof (reply.error as Record<string, unknown>).message === 'string'
                ? (reply.error as Record<string, unknown>).message as string
                : 'native checkScreenPermissions error'
              finish({ ok: false, error: new Error(message) })
              return
            }
            const validated = parseNativePermissionsResult(reply.result)
            if (validated === undefined) {
              finish({ ok: false, error: new Error('screen permissions: malformed checkScreenPermissions reply') })
              return
            }
            finish({ ok: true, value: validated })
            return
          }
        }
        newlineIndex = buffered.indexOf('\n')
      }
    })

    const requestLine = `${JSON.stringify({ id: requestId, method: 'checkScreenPermissions', params: {} })}\n`
    stdin.write(requestLine, (error) => {
      if (error !== null && error !== undefined) {
        finish({ ok: false, error })
      }
    })
  })
}

/**
 * Create a live macOS native helper permission probe that resolves `orsus-cua-native` and runs
 * `checkScreenPermissions`, gracefully returning `undefined` whenever the helper binary is absent.
 * @param options - Optional helper path, candidate discovery options, and timeout overrides.
 * @returns Reusable {@link MacOSNativeHelperProbe} safe for repeated live polling.
 */
export function createMacOSNativeHelperPermissionProbe(
  options: CreateMacOSNativeHelperProbeOptions = {},
): MacOSNativeHelperProbe {
  return async () => {
    const resolvedPath = options.helperPath ?? await resolveMacOSNativeHelperPath(options)
    if (resolvedPath === undefined) return undefined
    try {
      return await invokeMacOSNativePermissionCheck(resolvedPath, options)
    } catch (_error) {
      // Missing/unusable helper binary degrades cleanly to Electron systemPreferences + unknown listenEvent.
      return undefined
    }
  }
}

/**
 * Parse `XDG_SESSION_TYPE` into a normalized Linux session discriminant.
 * @param env - Process environment containing optional `XDG_SESSION_TYPE` / `WAYLAND_DISPLAY` / `DISPLAY`.
 * @returns `'x11'`, `'wayland'`, or `'unknown'`.
 */
export function resolveLinuxSessionType(env: NodeJS.ProcessEnv = process.env): LinuxSessionType {
  const raw = env.XDG_SESSION_TYPE?.trim().toLowerCase()
  if (raw === 'x11') return 'x11'
  if (raw === 'wayland') return 'wayland'
  if ((env.WAYLAND_DISPLAY?.trim() ?? '') !== '') return 'wayland'
  if ((env.DISPLAY?.trim() ?? '') !== '') return 'x11'
  return 'unknown'
}

/**
 * Resolve the platform Settings deep link for a permission kind (macOS Privacy panes and Windows Microphone privacy).
 * @param kind - Permission identifier to open.
 * @param platform - Target OS platform; defaults to `process.platform`.
 * @returns Platform Settings URL on `darwin` or `win32` (for microphone), or `undefined` when none applies.
 */
export function screenPermissionSettingsUrl(
  kind: ScreenPermissionKind,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform === 'darwin') return MACOS_PERMISSION_SETTINGS_URLS[kind]
  if (platform === 'win32') return WINDOWS_PERMISSION_SETTINGS_URLS[kind]
  return undefined
}

/**
 * Resolve the `.app` bundle that contains a macOS executable.
 * @param executablePath - Absolute path such as `/Applications/Orsus.app/Contents/MacOS/Orsus`.
 * @returns The outermost `.app` directory, or `executablePath` when it is not inside a bundle.
 */
export function resolveAppBundlePath(executablePath: string): string {
  const match = /^(.*?\.app)(?:\/|$)/u.exec(executablePath)
  return match?.[1] ?? executablePath
}

/**
 * Create the identity record for the running bundle. The digest covers the main executable and
 * `Contents/_CodeSignature/CodeResources`, so every rebuild or re-signing changes it. Hashing streams the files
 * asynchronously once per process.
 * @param options - Executable path, `userData` directory, and optional salt.
 * @returns Identity reading and writing `screen-permission-grants.json` in `userData`.
 */
export function createMacOSPermissionIdentity(options: CreateMacOSPermissionIdentityOptions): MacOSPermissionIdentity {
  const appBundlePath = resolveAppBundlePath(options.executablePath)
  const recordPath = join(options.userDataPath, 'screen-permission-grants.json')
  let digest: Promise<string> | undefined
  let record: Promise<Partial<Record<MacOSIdentityBoundPermission, string>>> | undefined

  async function hashFile(hash: ReturnType<typeof createHash>, path: string): Promise<void> {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  }

  async function computeDigest(): Promise<string> {
    const hash = createHash('sha256')
    hash.update(options.salt ?? '')
    await hashFile(hash, options.executablePath)
    try {
      await hashFile(hash, join(appBundlePath, 'Contents', '_CodeSignature', 'CodeResources'))
    } catch (error) {
      // Unsigned development builds have no signature resources; the executable hash alone identifies them.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return hash.digest('hex')
  }

  async function loadRecord(): Promise<Partial<Record<MacOSIdentityBoundPermission, string>>> {
    let raw: string
    try {
      raw = await readFile(recordPath, 'utf8')
    } catch (error) {
      // A missing record means no grant was observed yet.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    const result: Partial<Record<MacOSIdentityBoundPermission, string>> = {}
    if (typeof parsed === 'object' && parsed !== null) {
      const fields = parsed as Record<string, unknown>
      if (typeof fields.accessibility === 'string') result.accessibility = fields.accessibility
      if (typeof fields['screen-recording'] === 'string') result['screen-recording'] = fields['screen-recording']
    }
    return result
  }

  return {
    appBundlePath,
    currentDigest: () => digest ??= computeDigest(),
    readLastGranted: () => record ??= loadRecord(),
    async recordGranted(kind, value) {
      const current = await (record ??= loadRecord())
      if (current[kind] === value) return
      current[kind] = value
      await mkdir(dirname(recordPath), { recursive: true })
      await writeFile(recordPath, `${JSON.stringify(current)}\n`)
    },
  }
}

async function resolveIdentityFlags(
  identity: MacOSPermissionIdentity | undefined,
  granted: Readonly<Record<MacOSIdentityBoundPermission, boolean>>,
): Promise<Readonly<Record<MacOSIdentityBoundPermission, boolean>>> {
  const stale = { accessibility: false, 'screen-recording': false }
  if (identity === undefined) return stale
  try {
    const [digest, recorded] = await Promise.all([identity.currentDigest(), identity.readLastGranted()])
    for (const kind of ['accessibility', 'screen-recording'] as const) {
      const previous = recorded[kind]
      if (granted[kind]) {
        if (previous !== digest) await identity.recordGranted(kind, digest)
      } else {
        stale[kind] = previous !== undefined && previous !== digest
      }
    }
  } catch (error) {
    // The identity record only refines the instructions; the grant status itself is unaffected.
    console.warn('screen permissions: code identity record unavailable', error)
  }
  return stale
}

function isMacOSSystemPreferences(
  candidate: MacOSScreenSystemPreferences | WindowsScreenSystemPreferences,
): candidate is MacOSScreenSystemPreferences {
  return 'isTrustedAccessibilityClient' in candidate
    && typeof candidate.isTrustedAccessibilityClient === 'function'
    && 'askForMediaAccess' in candidate
    && typeof candidate.askForMediaAccess === 'function'
}

function requireMacOSSystemPreferences(
  preferences: ScreenPermissionsDependencies['systemPreferences'],
): MacOSScreenSystemPreferences {
  if (preferences !== undefined && isMacOSSystemPreferences(preferences)) {
    return preferences
  }
  return systemPreferences
}

async function probeMacOSPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  const preferences = requireMacOSSystemPreferences(dependencies.systemPreferences)
  // The Electron main process is the responsible process the user authorizes; only its own answers decide status.
  const screenStatus: ScreenPermissionStatus = preferences.getMediaAccessStatus('screen')
  const accessibilityGranted = preferences.isTrustedAccessibilityClient(false)
  const microphoneStatus = readMacOSMicrophonePermissionStatus(preferences)
  let inputMonitoringStatus: ScreenPermissionStatus = 'unknown'
  let inputMonitoringDetail: string | undefined = 'native helper probe unavailable'
  let helperScreenStatus: ScreenPermissionStatus | undefined
  let helperAccessibilityStatus: ScreenPermissionStatus | undefined

  if (dependencies.probeInputMonitoring !== undefined) {
    try {
      inputMonitoringStatus = await dependencies.probeInputMonitoring()
      inputMonitoringDetail = undefined
    } catch (error) {
      inputMonitoringStatus = 'unknown'
      inputMonitoringDetail = error instanceof Error ? error.message : String(error)
    }
  } else if (dependencies.probeNativeHelper !== null) {
    const helperProbe = dependencies.probeNativeHelper
      ?? (dependencies.systemPreferences === undefined ? createMacOSNativeHelperPermissionProbe() : undefined)
    if (helperProbe !== undefined) {
      try {
        const snapshot = await helperProbe()
        if (snapshot !== undefined) {
          // The helper does the capture and input, and a running one keeps the answer it started with: its
          // refusal lowers the app's status below, while its approval never raises it.
          helperScreenStatus = snapshot.screenRecording ? 'granted' : 'denied'
          helperAccessibilityStatus = snapshot.accessibility ? 'granted' : 'denied'
          inputMonitoringStatus = snapshot.listenEvent ? 'granted' : 'denied'
          inputMonitoringDetail = undefined
        }
      } catch (error) {
        inputMonitoringStatus = 'unknown'
        inputMonitoringDetail = error instanceof Error ? error.message : String(error)
      }
    }
  }

  const effectiveScreenStatus: ScreenPermissionStatus = screenStatus === 'granted' && helperScreenStatus === 'denied' ? 'denied' : screenStatus
  const effectiveAccessibility = accessibilityGranted && helperAccessibilityStatus !== 'denied'
  const stale = await resolveIdentityFlags(dependencies.identity, {
    accessibility: effectiveAccessibility,
    'screen-recording': effectiveScreenStatus === 'granted',
  })

  const permissions: ScreenPermissionEntry[] = [
    {
      kind: 'screen-recording',
      status: effectiveScreenStatus,
      required: true,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['screen-recording'],
      ...(stale['screen-recording'] ? { stale: true } : {}),
      ...(helperScreenStatus === undefined ? {} : { helperStatus: helperScreenStatus }),
    },
    {
      kind: 'accessibility',
      status: effectiveAccessibility ? 'granted' : 'denied',
      required: true,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.accessibility,
      ...(stale.accessibility ? { stale: true } : {}),
      ...(helperAccessibilityStatus === undefined ? {} : { helperStatus: helperAccessibilityStatus }),
    },
    {
      kind: 'input-monitoring',
      status: inputMonitoringStatus,
      required: false,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS['input-monitoring'],
      ...(inputMonitoringDetail === undefined ? {} : { detail: inputMonitoringDetail }),
    },
    {
      kind: 'microphone',
      status: microphoneStatus,
      required: false,
      settingsUrl: MACOS_PERMISSION_SETTINGS_URLS.microphone,
    },
  ]
  const ready = permissions.every(entry => !entry.required || entry.status === 'granted')
  return {
    platform: 'darwin',
    status: ready ? 'ready' : 'missing-permissions',
    permissions,
    ...(dependencies.identity === undefined ? {} : { appBundlePath: dependencies.identity.appBundlePath }),
  }
}

async function probeWindowsPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  let elevation: WindowsElevationStatus | undefined
  if (dependencies.detectWindowsElevation !== undefined) {
    try {
      elevation = await dependencies.detectWindowsElevation.detect()
    } catch (error) {
      elevation = {
        processElevated: false,
        targetElevated: false,
        uipiBlocked: false,
        notice: error instanceof Error ? error.message : String(error),
      }
    }
  }
  const microphoneStatus = readMicrophonePermissionStatus(dependencies.systemPreferences ?? systemPreferences)
  const permissions: ScreenPermissionEntry[] = [
    { kind: 'screen-recording', status: 'not-required', required: false },
    { kind: 'accessibility', status: 'not-required', required: false },
    { kind: 'input-monitoring', status: 'not-required', required: false },
    {
      kind: 'microphone',
      status: microphoneStatus,
      required: false,
      ...(WINDOWS_PERMISSION_SETTINGS_URLS.microphone === undefined
        ? {}
        : { settingsUrl: WINDOWS_PERMISSION_SETTINGS_URLS.microphone }),
    },
  ]
  return {
    platform: 'win32',
    status: 'not-required',
    message: 'nothing to grant',
    permissions,
    ...(elevation === undefined ? {} : { elevation }),
  }
}

async function probeLinuxPermissions(dependencies: ScreenPermissionsDependencies): Promise<ScreenPermissionsReport> {
  const sessionType = resolveLinuxSessionType(dependencies.env)
  let portals: LinuxPortalAvailability = DEFAULT_LINUX_PORTALS
  if (dependencies.probeLinuxPortals !== undefined) {
    try {
      portals = await dependencies.probeLinuxPortals.probe(sessionType)
    } catch (_error) {
      // Portal probe failure degrades gracefully to all portals unavailable.
      portals = DEFAULT_LINUX_PORTALS
    }
  }
  const permissions: ScreenPermissionEntry[] = [
    {
      kind: 'screen-recording',
      status: sessionType === 'x11' ? 'not-required' : portals.screenCast ? 'not-determined' : 'denied',
      required: sessionType === 'wayland',
      ...(sessionType === 'wayland' ? { detail: portals.screenCast ? 'ScreenCast portal available' : 'ScreenCast portal unavailable' } : {}),
    },
    {
      kind: 'accessibility',
      status: sessionType === 'unknown' ? 'unknown' : 'not-required',
      required: false,
    },
    {
      kind: 'input-monitoring',
      status: sessionType === 'x11' ? 'not-required' : 'denied',
      required: false,
      ...(sessionType === 'wayland' ? { detail: 'Move-to-take-over is not available on Wayland' } : {}),
    },
    {
      kind: 'microphone',
      status: 'not-required',
      required: false,
    },
  ]
  if (sessionType === 'x11') {
    return { platform: 'linux', status: 'ready', sessionType, portals, permissions }
  }
  if (sessionType === 'wayland') {
    const waylandCapable = portals.screenCast && portals.remoteDesktop
    return {
      platform: 'linux',
      status: waylandCapable ? 'degraded' : 'unavailable',
      sessionType,
      portals,
      permissions,
      notice: waylandCapable
        ? 'Move-to-take-over is not available on Wayland; pause from the bar or with Escape.'
        : 'Wayland desktop portals (ScreenCast and RemoteDesktop) are required for full-screen computer use.',
    }
  }
  return {
    platform: 'linux',
    status: 'unavailable',
    sessionType,
    portals,
    permissions,
    notice: 'Unable to determine Linux display session type (XDG_SESSION_TYPE).',
  }
}

/**
 * Probe OS-level permissions and platform capabilities required for full-screen computer use.
 * Never prompts the user interactively; callers use {@link promptScreenPermission} or {@link openScreenPermissionSettings}.
 * @param dependencies - Optional platform and OS API facades for testing and helper integration.
 * @returns Structured cross-platform permissions report.
 */
export async function probeScreenPermissions(
  dependencies: ScreenPermissionsDependencies = {},
): Promise<ScreenPermissionsReport> {
  const platform = dependencies.platform ?? process.platform
  switch (platform) {
    case 'darwin':
      return probeMacOSPermissions(dependencies)
    case 'win32':
      return probeWindowsPermissions(dependencies)
    case 'linux':
      return probeLinuxPermissions(dependencies)
    default:
      return {
        platform: 'unsupported',
        status: 'unavailable',
        message: `Unsupported platform: ${platform}`,
        permissions: [],
      }
  }
}

/**
 * Open the platform Settings pane for a given permission when supported (macOS Privacy panes).
 * @param kind - Permission pane to open.
 * @param dependencies - Optional platform and URL-opener facades.
 * @returns `true` when a Settings URL was dispatched, `false` when no Settings URL applies.
 */
export async function openScreenPermissionSettings(
  kind: ScreenPermissionKind,
  dependencies: Pick<ScreenPermissionsDependencies, 'platform' | 'openExternal'> = {},
): Promise<boolean> {
  const url = screenPermissionSettingsUrl(kind, dependencies.platform)
  if (url === undefined) return false
  const openExternal = dependencies.openExternal ?? (target => shell.openExternal(target))
  await openExternal(url)
  return true
}

/**
 * Trigger the native OS prompt or open Settings for one full-screen permission on macOS.
 * @param kind - Permission to prompt or open Settings for.
 * @param dependencies - Optional platform, `systemPreferences`, and URL-opener facades.
 * @returns Resulting status (`'granted'`, `'denied'`, or `'not-required'`), plus whether Settings was opened.
 */
export async function promptScreenPermission(
  kind: ScreenPermissionKind,
  dependencies: Pick<ScreenPermissionsDependencies, 'platform' | 'systemPreferences' | 'openExternal'> = {},
): Promise<{ readonly status: ScreenPermissionStatus; readonly openedSettings: boolean }> {
  const platform = dependencies.platform ?? process.platform
  if (platform === 'win32') {
    if (kind !== 'microphone') {
      return { status: 'not-required', openedSettings: false }
    }
    const status = readMicrophonePermissionStatus(dependencies.systemPreferences ?? systemPreferences)
    const openedSettings = status === 'denied' || status === 'restricted'
      ? await openScreenPermissionSettings('microphone', dependencies)
      : false
    return { status, openedSettings }
  }
  if (platform !== 'darwin') {
    return { status: 'not-required', openedSettings: false }
  }
  const preferences = requireMacOSSystemPreferences(dependencies.systemPreferences)
  switch (kind) {
    case 'accessibility': {
      const granted = preferences.isTrustedAccessibilityClient(true)
      // The system prompt is not shown for a stale entry, so the exact pane is always opened as well.
      const openedSettings = granted ? false : await openScreenPermissionSettings(kind, dependencies)
      return { status: granted ? 'granted' : 'denied', openedSettings }
    }
    case 'microphone': {
      const granted = await requestMacOSMicrophonePermission(preferences)
      return { status: granted ? 'granted' : 'denied', openedSettings: false }
    }
    case 'screen-recording':
    case 'input-monitoring': {
      const openedSettings = await openScreenPermissionSettings(kind, dependencies)
      const status = kind === 'screen-recording' ? preferences.getMediaAccessStatus('screen') : 'unknown'
      return { status, openedSettings }
    }
  }
}

/**
 * Show the running Orsus bundle in Finder so the user can identify and drag the exact copy being authorized.
 * @param bundlePath - Absolute bundle path from {@link MacOSPermissionIdentity.appBundlePath}.
 * @param reveal - Finder reveal function; defaults to Electron `shell.showItemInFolder`.
 */
export function revealAppBundle(bundlePath: string, reveal: (path: string) => void = (path) => { shell.showItemInFolder(path) }): void {
  reveal(bundlePath)
}

/**
 * Probe cache shared by every permission caller (poller, IPC, host queries, actions, window fallback).
 * Concurrent callers join one in-flight probe; finished reports are reused for the TTL unless forced.
 */
export class SharedScreenPermissionProbe {
  private readonly probe: () => Promise<ScreenPermissionsReport>
  private readonly ttlMs: number
  private readonly now: () => number
  private inFlight: Promise<ScreenPermissionsReport> | undefined
  private queued: Promise<ScreenPermissionsReport> | undefined
  private cached: { readonly report: ScreenPermissionsReport; readonly at: number } | undefined

  /** @param options - Underlying probe, TTL, and clock. */
  constructor(options: SharedScreenPermissionProbeOptions) {
    const ttlMs = options.ttlMs ?? DEFAULT_PERMISSIONS_PROBE_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new Error('screen permissions probe: ttlMs must be a non-negative finite number')
    }
    this.probe = options.probe
    this.ttlMs = ttlMs
    this.now = options.now ?? (() => Date.now())
  }

  /**
   * Read the permissions report.
   * @param options - `force` bypasses the TTL cache.
   * @returns A cached, in-flight, or fresh report.
   */
  get(options: ScreenPermissionsProbeOptions = {}): Promise<ScreenPermissionsReport> {
    if (this.inFlight !== undefined) {
      if (options.force !== true) return this.inFlight
      // A change made after the running probe started needs one more probe; all forced callers share it.
      this.queued ??= this.inFlight.catch(() => undefined).then(() => this.start())
      return this.queued
    }
    if (options.force !== true && this.cached !== undefined && this.now() - this.cached.at < this.ttlMs) {
      return Promise.resolve(this.cached.report)
    }
    return this.start()
  }

  /** Drop the cached report so the next call probes again. */
  invalidate(): void {
    this.cached = undefined
  }

  private start(): Promise<ScreenPermissionsReport> {
    this.queued = undefined
    const run = this.probe().then((report) => {
      this.cached = { report, at: this.now() }
      return report
    }).finally(() => {
      if (this.inFlight === run) this.inFlight = undefined
    })
    this.inFlight = run
    return run
  }
}

/**
 * Live permission re-check poller active solely while the first-use or permissions sheet is visible.
 * Coalesces overlapping ticks and emits only when the structured permissions report changes.
 */
export class ScreenPermissionsPoller {
  private readonly intervalMs: number
  private readonly runProbe: () => Promise<ScreenPermissionsReport>
  private readonly onChange: (report: ScreenPermissionsReport) => void
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight = false
  private generation = 0
  private lastSerialized: string | undefined
  private disposed = false

  /** @param options - Polling interval, probe function, and change listener. */
  constructor(options: ScreenPermissionsPollerOptions) {
    const intervalMs = options.intervalMs ?? DEFAULT_PERMISSIONS_POLL_INTERVAL_MS
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new Error('screen permissions poller: intervalMs must be a positive finite number')
    }
    this.intervalMs = Math.round(intervalMs)
    this.runProbe = options.probe ?? (() => probeScreenPermissions(options.dependencies))
    this.onChange = options.onChange
  }

  /** Whether periodic permission polling is currently active. */
  get isRunning(): boolean { return this.timer !== undefined }

  /** Start polling immediately (triggering one probe right away) and continue on `intervalMs`. */
  start(): void {
    if (this.disposed || this.timer !== undefined) return
    void this.pollOnce()
    this.timer = setInterval(() => {
      void this.pollOnce()
    }, this.intervalMs)
  }

  /** Invalidate in-flight reports and refresh the next sheet even if permissions have not changed. */
  stop(): void {
    this.generation++
    this.lastSerialized = undefined
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /**
   * Execute one non-overlapping permission probe and emit if the report changed.
   * @returns Latest probed report, or `undefined` when skipped due to overlap or disposal.
   */
  async pollOnce(): Promise<ScreenPermissionsReport | undefined> {
    if (this.isDisposed() || this.inFlight) return undefined
    const generation = this.generation
    this.inFlight = true
    try {
      const report = await this.runProbe()
      if (this.isDisposed() || generation !== this.generation) return undefined
      const serialized = JSON.stringify(report)
      if (serialized !== this.lastSerialized) {
        this.lastSerialized = serialized
        this.onChange(report)
      }
      return report
    } catch (error) {
      console.warn('screen permissions poller: probe failed', error)
      return undefined
    } finally {
      this.inFlight = false
      if (this.isRunning && generation !== this.generation) void this.pollOnce()
    }
  }

  /** Stop polling and prevent any further callbacks; idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()
  }

  private isDisposed(): boolean {
    return this.disposed
  }
}
