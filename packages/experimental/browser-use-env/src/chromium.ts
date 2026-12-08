/** One Chromium process inside an environment and the CDP calls the runtime makes on it. @module */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { RawData, WebSocket } from 'ws'
import { parseCdpMessage } from './cdp-scope.ts'
import type { Config } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { verifyProfilePolicy } from './policy.ts'
import { frameText, Relays } from './relay.ts'

/** Per-instance launch overrides accepted by {@link EnvironmentBrowser.start}. */
export interface BrowserStartOptions {
  /** Owning principal (for example a resident) scoping this Chromium process and its persistent profile directory. */
  readonly owner?: EnvironmentOwner | undefined
  /** Explicit persistent profile directory override inside the environment. */
  readonly profileDir?: string | undefined
  /** Explicit loopback CDP port override inside the environment. */
  readonly cdpPort?: number | undefined
  /** Explicit initial page URL; defaults to the live local SearXNG start URL when reachable, else `'about:blank'`. */
  readonly startUrl?: string | undefined
}

/** Default local SearXNG search engine URL on the Host. */
export const DEFAULT_HOST_SEARXNG_URL = 'http://127.0.0.1:8080'

/** Default local SearXNG search engine URL reached from inside a Docker container via `host-gateway`. */
export const DEFAULT_CONTAINER_SEARXNG_URL = 'http://host.docker.internal:8080'

const SEARXNG_PROBE_TTL_MS = 15_000
const SEARXNG_PROBE_TIMEOUT_MS = 250
let searxngProbeCache: { readonly url: string; readonly ok: boolean; readonly at: number } | undefined

function toContainerSearxngUrl(hostUrl: string): string {
  return hostUrl.replace(/^(https?:\/\/)(?:127\.0\.0\.1|localhost)(?=[:/]|$)/iu, '$1host.docker.internal')
}

/**
 * Resolve the default start URL for a managed Chromium launch: returns the live built-in SearXNG URL
 * (`http://127.0.0.1:8080` on Host, `http://host.docker.internal:8080` inside containers) when reachable,
 * otherwise falls back to `'about:blank'` so the CDP viewer can render the interactive Orsus Start Page.
 * @param hostWorld - `true` when Chromium runs directly on the Host rather than inside a container.
 * @param options - optional override URL, probe target, timeout, and cancellation signal.
 * @returns navigable initial start URL.
 */
export async function resolveBrowserStartUrl(
  hostWorld: boolean,
  options: {
    readonly startUrl?: string | undefined
    readonly probeUrl?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  } = {},
): Promise<string> {
  if (options.startUrl !== undefined && options.startUrl.trim() !== '') return options.startUrl.trim()
  const configured = process.env['ORSUS_SEARXNG_URL']?.trim()
  const probeTarget = options.probeUrl ?? (configured !== undefined && configured !== '' ? configured : DEFAULT_HOST_SEARXNG_URL)
  if (options.probeUrl === undefined && (configured === undefined || configured === '') && process.env['VITEST'] === 'true') {
    return 'about:blank'
  }
  const now = Date.now()
  if (searxngProbeCache !== undefined && searxngProbeCache.url === probeTarget && now - searxngProbeCache.at < SEARXNG_PROBE_TTL_MS) {
    if (!searxngProbeCache.ok) return 'about:blank'
    return hostWorld ? probeTarget : toContainerSearxngUrl(probeTarget)
  }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, options.timeoutMs ?? SEARXNG_PROBE_TIMEOUT_MS)
  try {
    const fetchSignal = options.signal === undefined ? controller.signal : AbortSignal.any([options.signal, controller.signal])
    const response = await fetch(probeTarget, { method: 'GET', signal: fetchSignal })
    const reachable = response.status >= 200 && response.status < 500
    searxngProbeCache = { url: probeTarget, ok: reachable, at: Date.now() }
    if (!reachable) return 'about:blank'
    return hostWorld ? probeTarget : toContainerSearxngUrl(probeTarget)
  } catch (_probeErr: unknown) {
    // SearXNG is not listening locally; cache negative probe briefly and let the Start Page fallback take over.
    searxngProbeCache = { url: probeTarget, ok: false, at: Date.now() }
    return 'about:blank'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Derive the persistent Chromium profile directory inside an environment for an owner.
 * Distinct owners receive deterministic, collision-resistant subdirectories under `baseProfileDir` that survive
 * context close/reopen across turns without sharing state.
 * @param baseProfileDir - configured base persistent profile path inside the environment.
 * @param owner - owning principal, or `undefined` to use `baseProfileDir` directly.
 * @returns normalized POSIX profile directory path inside the environment.
 */
export function residentProfileDir(baseProfileDir: string, owner?: EnvironmentOwner): string {
  const normalized = baseProfileDir.replace(/\/+$/u, '')
  if (owner === undefined) return normalized
  const digest = createHash('sha256').update(`${owner.kind}:${owner.id}`).digest('hex').slice(0, 16)
  return `${normalized}/${owner.kind}-${digest}`
}

/** Execution world of one environment: its process service, workspace, and release. */
export interface BrowserWorld {
  /** Starts processes inside the environment. */
  readonly subprocess: SubprocessRuntime
  /** Working directory inside the environment. */
  readonly workspace: string
  /** True when running directly on the local Host (`same-world`) instead of an isolated container. */
  readonly hostWorld?: boolean | undefined
  /** Optional X11 display advertised by the environment (for example `':99'` in `env-gui` containers). */
  readonly display?: string | undefined
  /** When `true`, probe and attach to an already-running persistent Chromium on `cdpPort` before spawning. */
  readonly attachExisting?: boolean | undefined
  /**
   * Release the world after its processes are gone. Idempotent.
   * @returns resolution once the lease and connection name are released.
   */
  close(): Promise<void>
}

/** Fields of the browser's `/json/version` document the gateway repeats to clients. */
export interface BrowserVersion {
  /** Product and version, for example `HeadlessChrome/126.0.0.0`. */
  readonly Browser?: string
  /** DevTools protocol version. */
  readonly 'Protocol-Version'?: string
  /** User agent string. */
  readonly 'User-Agent'?: string
  /** Browser-level WebSocket URL; only its path is used. */
  readonly webSocketDebuggerUrl: string
}

const MAX_DIAGNOSTIC_CHARS = 2048
const HOST_START_MAX_ATTEMPTS = 3

/** Host-mode profile directories currently owned by live in-process browsers. */
const activeHostProfileDirs = new Set<string>()
let hostProfileSequence = 0

type CdpCall = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/** Injectable environment overrides used by cross-platform Chromium discovery helpers. */
export interface ChromiumDiscoveryEnv {
  /** Target platform; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Process environment map; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** User home directory; defaults to `os.homedir()`. */
  readonly homeDir?: string | undefined
  /** Existence predicate; defaults to `fs.existsSync`. */
  readonly existsSync?: ((path: string) => boolean) | undefined
  /** Directory reader; defaults to `fs.readdirSync`. */
  readonly readdirSync?: ((path: string) => string[]) | undefined
}

/**
 * Wait on a clock.
 * @param clock - clock owning the timer.
 * @param ms - milliseconds to wait.
 * @param signal - cancels the wait.
 * @returns resolution after the wait; rejects with the signal's reason when cancelled, including when it is already cancelled.
 */
export async function sleep(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clock.clearTimeout(timer); reject(signal.reason as Error) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function stopProcess(handle: SubprocessHandle, clock: Clock, graceMs: number): Promise<void> {
  handle.terminate()
  const grace = new AbortController()
  const timer = clock.setTimeout(() => { grace.abort() }, graceMs)
  try {
    await handle.waitForExit(grace.signal)
  } finally {
    clock.clearTimeout(timer)
  }
}

const MACOS_APP_CANDIDATES: readonly string[] = [
  'Google Chrome.app/Contents/MacOS/Google Chrome',
  'Chromium.app/Contents/MacOS/Chromium',
  'Brave Browser.app/Contents/MacOS/Brave Browser',
  'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'Arc.app/Contents/MacOS/Arc',
]

const WINDOWS_RELATIVE_CANDIDATES: readonly string[] = [
  'Google\\Chrome\\Application\\chrome.exe',
  'Microsoft\\Edge\\Application\\msedge.exe',
  'Chromium\\Application\\chrome.exe',
  'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
]

const LINUX_CHROMIUM_CANDIDATES: readonly string[] = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/snap/bin/chromium',
  '/usr/bin/brave-browser',
  '/usr/bin/microsoft-edge',
]

const PATH_BINARIES_POSIX: readonly string[] = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'chrome',
  'microsoft-edge',
  'brave-browser',
  'chrome-headless-shell',
]

const PATH_BINARIES_WIN32: readonly string[] = [
  'chrome.exe',
  'msedge.exe',
  'chromium.exe',
  'brave.exe',
  'chrome-headless-shell.exe',
]

const PLAYWRIGHT_FULL_SUBPATHS_POSIX: readonly string[] = [
  'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  'chrome-linux64/chrome',
  'chrome-linux/chrome',
]

const PLAYWRIGHT_FULL_SUBPATHS_WIN32: readonly string[] = [
  'chrome-win64\\chrome.exe',
  'chrome-win\\chrome.exe',
]

const PLAYWRIGHT_HEADLESS_SUBPATHS_POSIX: readonly string[] = [
  'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  'chrome-headless-shell-mac-x64/chrome-headless-shell',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-headless-shell-linux-arm64/chrome-headless-shell',
  'chrome-linux/headless_shell',
]

const PLAYWRIGHT_HEADLESS_SUBPATHS_WIN32: readonly string[] = [
  'chrome-headless-shell-win64\\chrome-headless-shell.exe',
  'chrome-headless-shell-win32\\chrome-headless-shell.exe',
]

function dedupeStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

/**
 * Return platform-ordered system Chromium executable candidates for Host-mode discovery.
 * @param options - optional platform, environment, and home directory overrides.
 * @returns ordered candidate executable paths.
 */
export function hostChromiumCandidates(options: ChromiumDiscoveryEnv = {}): readonly string[] {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  if (platform === 'darwin') {
    const systemApps = MACOS_APP_CANDIDATES.map(rel => posix.join('/Applications', rel))
    const userApps = MACOS_APP_CANDIDATES.map(rel => posix.join(home, 'Applications', rel))
    return dedupeStrings([...systemApps, ...userApps])
  }
  if (platform === 'win32') {
    const roots = dedupeStrings([
      env['PROGRAMFILES'] ?? 'C:\\Program Files',
      env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)',
      env['LOCALAPPDATA'] ?? win32.join(home, 'AppData', 'Local'),
    ])
    const candidates: string[] = []
    for (const rel of WINDOWS_RELATIVE_CANDIDATES) {
      for (const root of roots) candidates.push(win32.join(root, rel))
    }
    return dedupeStrings(candidates)
  }
  return LINUX_CHROMIUM_CANDIDATES
}

/**
 * Locate a Chromium-family executable along `PATH`, preferring full browsers ahead of `chrome-headless-shell`.
 * @param options - optional platform, environment, and filesystem overrides.
 * @returns resolved executable path, or `undefined` when none is found on `PATH`.
 */
export function resolvePathChromium(options: ChromiumDiscoveryEnv = {}): string | undefined {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const checkExists = options.existsSync ?? existsSync
  const pathValue = env['PATH'] ?? (platform === 'win32' ? env['Path'] : undefined)
  if (typeof pathValue !== 'string' || pathValue.trim() === '') return undefined
  const delimiter = platform === 'win32' ? ';' : ':'
  const pathApi = platform === 'win32' ? win32 : posix
  const dirs = dedupeStrings(
    pathValue.split(delimiter).map(segment => segment.trim().replace(/^"(.*)"$/u, '$1')),
  )
  const binaries = platform === 'win32' ? PATH_BINARIES_WIN32 : PATH_BINARIES_POSIX
  for (const binary of binaries) {
    for (const dir of dirs) {
      const candidate = pathApi.join(dir, binary)
      if (checkExists(candidate)) return candidate
    }
  }
  return undefined
}

function playwrightRevision(dirName: string): number {
  const match = /-(\d+)$/u.exec(dirName)
  return match?.[1] === undefined ? -1 : Number.parseInt(match[1], 10)
}

function comparePlaywrightDirs(a: string, b: string): number {
  const revDiff = playwrightRevision(b) - playwrightRevision(a)
  return revDiff !== 0 ? revDiff : b.localeCompare(a)
}

/**
 * Locate a Playwright-managed Chromium executable, always sorting full `chromium-*` installs ahead of
 * `chromium_headless_shell-*` installs and newer revisions ahead of older revisions.
 * @param options - optional platform, environment, home directory, and filesystem overrides.
 * @returns resolved Playwright executable path, or `undefined` when no install is found.
 */
export function resolvePlaywrightChromium(options: ChromiumDiscoveryEnv = {}): string | undefined {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const checkExists = options.existsSync ?? existsSync
  const readDir = options.readdirSync ?? ((dir: string) => readdirSync(dir))
  const pathApi = platform === 'win32' ? win32 : posix
  const rawRoots = platform === 'win32'
    ? [
      env['PLAYWRIGHT_BROWSERS_PATH'],
      env['LOCALAPPDATA'] === undefined ? undefined : win32.join(env['LOCALAPPDATA'], 'ms-playwright'),
      win32.join(home, 'AppData', 'Local', 'ms-playwright'),
    ]
    : [
      env['PLAYWRIGHT_BROWSERS_PATH'],
      posix.join(home, 'Library', 'Caches', 'ms-playwright'),
      posix.join(home, '.cache', 'ms-playwright'),
    ]
  const roots = dedupeStrings(rawRoots).filter(root => checkExists(root))
  const fullSubpaths = platform === 'win32' ? PLAYWRIGHT_FULL_SUBPATHS_WIN32 : PLAYWRIGHT_FULL_SUBPATHS_POSIX
  const headlessSubpaths = platform === 'win32' ? PLAYWRIGHT_HEADLESS_SUBPATHS_WIN32 : PLAYWRIGHT_HEADLESS_SUBPATHS_POSIX

  for (const root of roots) {
    let entries: string[]
    try {
      entries = readDir(root)
    } catch (_unreadableRoot) {
      // Unreadable cache root is skipped in favor of remaining Playwright cache roots.
      continue
    }
    const fullDirs = entries.filter(name => /^chromium-/u.test(name)).sort(comparePlaywrightDirs)
    const headlessDirs = entries.filter(name => /^chromium_headless_shell-/u.test(name)).sort(comparePlaywrightDirs)
    for (const dir of fullDirs) {
      for (const subpath of [...fullSubpaths, ...headlessSubpaths]) {
        const candidate = pathApi.join(root, dir, subpath)
        if (checkExists(candidate)) return candidate
      }
    }
    for (const dir of headlessDirs) {
      for (const subpath of headlessSubpaths) {
        const candidate = pathApi.join(root, dir, subpath)
        if (checkExists(candidate)) return candidate
      }
    }
  }
  return undefined
}

/**
 * Locate an Electron-bundled Chromium runtime or explicit browser override environment variable
 * (`ELECTRON_EXEC_PATH`, `ORSUS_CHROMIUM_PATH`, `CHROME_PATH`, or the running Electron binary)
 * as a last-resort fallback on Host machines without standalone Chrome/Edge/Playwright installs.
 * @param options - optional environment and filesystem overrides.
 * @returns resolved executable path, or `undefined` when unavailable.
 */
export function resolveElectronChromium(options: ChromiumDiscoveryEnv = {}): string | undefined {
  const env = options.env ?? process.env
  const checkExists = options.existsSync ?? existsSync
  const candidates = dedupeStrings([
    env['ORSUS_CHROMIUM_PATH']?.trim(),
    env['CHROME_PATH']?.trim(),
    env['ELECTRON_EXEC_PATH']?.trim(),
    typeof process.versions.electron === 'string' && process.versions.electron.length > 0
      ? process.execPath
      : undefined,
  ])
  for (const candidate of candidates) {
    if (checkExists(candidate)) return candidate
  }
  return undefined
}

/**
 * Resolve the Chromium executable to spawn for this runtime configuration.
 * In Host mode with default `'chromium'`, checks platform applications, `PATH`, Playwright cache,
 * and Electron Chromium (`ELECTRON_EXEC_PATH` / running Electron binary) in order.
 * @param config - resolved browser environment settings.
 * @param hostWorld - `true` when launching directly on the local Host instead of inside a container.
 * @param options - optional platform, environment, and filesystem overrides.
 * @returns executable path or command name to spawn.
 */
export function resolveChromiumCommand(
  config: Readonly<Pick<Config, 'chromiumCommand'>>,
  hostWorld: boolean,
  options: ChromiumDiscoveryEnv = {},
): string {
  if (!hostWorld || config.chromiumCommand !== 'chromium') return config.chromiumCommand
  const checkExists = options.existsSync ?? existsSync
  for (const candidate of hostChromiumCandidates(options)) {
    if (checkExists(candidate)) return candidate
  }
  return resolvePathChromium(options)
    ?? resolvePlaywrightChromium(options)
    ?? resolveElectronChromium(options)
    ?? config.chromiumCommand
}

/**
 * Detect whether a Chromium executable path points to `chrome-headless-shell` (`headless_shell`),
 * which is already headless and rejects `--headless=new` and GUI-only browser flags.
 * @param executablePath - path or command name of the browser binary.
 * @returns `true` when the executable basename denotes `chrome-headless-shell` or `headless_shell`.
 */
export function isHeadlessShellExecutable(executablePath: string): boolean {
  const name = executablePath.split(/[\\/]/u).at(-1)?.toLowerCase() ?? ''
  return name.includes('headless-shell') || name.includes('headless_shell')
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const SINGLETON_FILES: readonly string[] = ['SingletonLock', 'SingletonSocket', 'SingletonCookie']

/**
 * Inspect a Host Chromium profile directory and remove stale `SingletonLock`, `SingletonSocket`, and
 * `SingletonCookie` entries when no live process owns them.
 * @param profileDir - local Host profile directory.
 * @param isPidAlive - optional process liveness predicate; defaults to `process.kill(pid, 0)`.
 * @returns `true` when the profile directory is free to use; `false` when a live PID still holds `SingletonLock`.
 */
export function cleanStaleSingletonLocks(
  profileDir: string,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive,
): boolean {
  const lockPath = join(profileDir, 'SingletonLock')
  let lockStat: ReturnType<typeof lstatSync> | undefined
  try {
    lockStat = lstatSync(lockPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
  }
  if (lockStat !== undefined && lockStat.isSymbolicLink()) {
    try {
      const target = readlinkSync(lockPath)
      const pidMatch = /-(\d+)$/u.exec(target)
      if (pidMatch?.[1] !== undefined) {
        const pid = Number.parseInt(pidMatch[1], 10)
        if (isPidAlive(pid)) return false
      }
    } catch (_unreadableLink) {
      // Unreadable lock symlink is treated as stale and removed below.
    }
  }
  for (const name of SINGLETON_FILES) {
    try {
      rmSync(join(profileDir, name), { force: true })
    } catch (_removeFailed) {
      // Missing or already-removed singleton artifact does not block launch.
    }
  }
  return true
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      srv.close((closeErr) => {
        if (closeErr !== undefined) reject(closeErr)
        else resolve(port)
      })
    })
  })
}

function prepareHostProfile(profileDir: string): void {
  const defaultDir = join(profileDir, 'Default')
  mkdirSync(defaultDir, { recursive: true })
  const prefsPath = join(defaultDir, 'Preferences')
  if (!existsSync(prefsPath)) {
    writeFileSync(prefsPath, JSON.stringify({
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { credit_card_enabled: false, profile_enabled: false },
    }))
  }
}

interface ClaimedHostProfile {
  readonly profileDir: string
  readonly ephemeral: boolean
  readonly release: () => void
}

function claimHostProfileDir(desiredProfileDir: string, forceIsolated: boolean): ClaimedHostProfile {
  const canReuseDesired = !forceIsolated
    && !activeHostProfileDirs.has(desiredProfileDir)
    && cleanStaleSingletonLocks(desiredProfileDir)
  const profileDir = canReuseDesired
    ? desiredProfileDir
    : `${desiredProfileDir}-session-${process.pid}-${++hostProfileSequence}-${randomBytes(4).toString('hex')}`
  const ephemeral = !canReuseDesired
  activeHostProfileDirs.add(profileDir)
  prepareHostProfile(profileDir)
  let released = false
  return {
    profileDir,
    ephemeral,
    release: () => {
      if (released) return
      released = true
      activeHostProfileDirs.delete(profileDir)
      if (ephemeral) {
        try {
          rmSync(profileDir, { recursive: true, force: true })
        } catch (_cleanupFailed) {
          // Best-effort cleanup of ephemeral per-session profile directory.
        }
      }
    },
  }
}

/**
 * Build the Chromium launch argv for a profile directory and CDP debugging port.
 * Uses compatible flags for `chrome-headless-shell` (omitting `--headless=new` and GUI-only flags).
 * @param config - resolved browser environment settings.
 * @param profileDir - Chromium `--user-data-dir` path.
 * @param cdpPort - loopback remote-debugging port.
 * @param hostWorld - `true` when running directly on the Host.
 * @param resolvedCommand - optional pre-resolved executable path to avoid repeated filesystem lookups.
 * @param startUrl - initial page URL opened on launch; defaults to `'about:blank'`.
 * @returns command argv array suitable for `SubprocessRuntime.spawn`.
 */
export function chromiumArgv(
  config: Readonly<Pick<Config, 'chromiumCommand' | 'display' | 'chromiumSandbox'>>,
  profileDir: string,
  cdpPort: number,
  hostWorld = false,
  resolvedCommand?: string,
  startUrl = 'about:blank',
): string[] {
  const command = resolvedCommand ?? resolveChromiumCommand(config, hostWorld)
  if (isHeadlessShellExecutable(command)) {
    return [
      command,
      '--remote-debugging-address=127.0.0.1',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--disable-gpu',
      '--window-size=1280,900',
      ...config.chromiumSandbox ? [] : ['--no-sandbox'],
      startUrl,
    ]
  }
  const useHeadless = hostWorld || config.display === undefined
  return [
    command,
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...hostWorld ? ['--disable-save-password-bubble', '--window-size=1280,900'] : [],
    ...useHeadless ? ['--headless=new'] : [],
    ...config.chromiumSandbox ? [] : ['--no-sandbox'],
    startUrl,
  ]
}

function isRetryableHostLaunchFailure(error: unknown): { readonly retry: boolean; readonly isolateProfile: boolean } {
  if (!(error instanceof BrowserEnvironmentError) || error.code !== 'BROWSER_ENV_START') {
    return { retry: false, isolateProfile: false }
  }
  const message = error.message
  const causeText = error.cause instanceof Error ? error.cause.message : typeof error.cause === 'string' ? error.cause : ''
  const combined = `${message} ${causeText}`
  if (/no answer within \d+ ms/iu.test(combined) || /ENOENT|EACCES/u.test(combined)) {
    return { retry: false, isolateProfile: false }
  }
  if (/exit code (?:0|21)\b/u.test(message) || /SingletonLock|process_singleton/iu.test(combined)) {
    return { retry: true, isolateProfile: true }
  }
  if (/address already in use|EADDRINUSE|cannot bind|failed to bind|listen.*failed/iu.test(combined)) {
    return { retry: true, isolateProfile: false }
  }
  return { retry: false, isolateProfile: false }
}

/**
 * Environment of the Chromium process. Crashpad and Fontconfig write under the XDG directories, and a read-only
 * root file system leaves the profile directory as the only place the environment user can write, so both point there.
 */
function chromiumEnv(config: Readonly<Config>, profileDir: string): Record<string, string> {
  return {
    XDG_CONFIG_HOME: `${profileDir}/xdg-config`,
    XDG_CACHE_HOME: `${profileDir}/xdg-cache`,
    ...config.display === undefined ? {} : { DISPLAY: config.display },
  }
}

function isVersion(value: unknown): value is BrowserVersion {
  return typeof value === 'object' && value !== null
    && typeof (value as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl === 'string'
}

/** One running Chromium whose debugging port is reachable through relay processes. */
export class EnvironmentBrowser {
  private stopping: Promise<void> | undefined
  private exited = false

  private constructor(
    private readonly world: BrowserWorld,
    private readonly handle: SubprocessHandle | undefined,
    private readonly relays: Relays,
    private readonly config: Readonly<Config>,
    private readonly clock: Clock,
    /** Browser-level WebSocket path on the debugging port. */
    readonly wsPath: string,
    /** Version document read when the browser became ready. */
    readonly version: BrowserVersion,
    /** Persistent Chromium profile directory inside the environment. */
    readonly profileDir: string,
    /** Loopback-only CDP debugging port inside the environment. */
    readonly cdpPort: number,
    /** Owning principal scoping this browser instance, when present. */
    readonly owner: EnvironmentOwner | undefined,
    private readonly releaseHostProfile?: () => void,
    private readonly effectiveDisplay?: string,
  ) {
    if (handle !== undefined) {
      void handle.done.then(() => { this.exited = true }, () => { this.exited = true })
    }
  }

  /** X display (`:99`) when running headed; `undefined` when headless. */
  get display(): string | undefined {
    return this.effectiveDisplay ?? this.config.display
  }

  /** Whether the Chromium process is still running. */
  get alive(): boolean {
    return !this.exited
  }

  /** Settles when the Chromium process has exited. */
  get ended(): Promise<unknown> {
    return this.handle === undefined ? new Promise(() => {}) : this.handle.done.catch(() => undefined)
  }

  private static async probeExistingVersion(relays: Relays, clock: Clock, signal: AbortSignal): Promise<BrowserVersion | undefined> {
    const budget = new AbortController()
    const timer = clock.setTimeout(() => { budget.abort() }, 1000)
    try {
      const version = await relays.getJson('/json/version', AbortSignal.any([signal, budget.signal]))
      return isVersion(version) ? version : undefined
    } catch (_notRunning) {
      // No existing Chromium instance is listening on the debugging port yet.
      return undefined
    } finally {
      clock.clearTimeout(timer)
    }
  }

  /**
   * Verify the profile policy, start Chromium (or attach to the container's persistent Chromium instance),
   * and wait until it answers on its debugging port.
   * @param world - execution world of the environment; closed again when startup fails.
   * @param config - resolved settings.
   * @param clock - clock owning the readiness timers.
   * @param signal - cancels startup.
   * @param options - optional owner scope, persistent profile path, and loopback CDP port overrides.
   * @returns the ready browser; the caller stops it exactly once.
   * @throws BrowserEnvironmentError `BROWSER_ENV_POLICY` or `BROWSER_ENV_START`.
   */
  static async start(
    world: BrowserWorld,
    config: Readonly<Config>,
    clock: Clock,
    signal: AbortSignal,
    options: BrowserStartOptions = {},
  ): Promise<EnvironmentBrowser> {
    const hostWorld = world.hostWorld === true
    const effectiveDisplay = hostWorld ? undefined : (world.display ?? config.display)
    const effectiveConfig: Readonly<Config> = effectiveDisplay === config.display
      ? config
      : Object.freeze({ ...config, display: effectiveDisplay })
    const baseProfileDir = hostWorld ? join(tmpdir(), 'orsus-browser-env') : effectiveConfig.profileDir
    const desiredProfileDir = options.profileDir ?? residentProfileDir(baseProfileDir, options.owner)
    const maxAttempts = hostWorld && options.cdpPort === undefined ? HOST_START_MAX_ATTEMPTS : 1
    let forceIsolatedProfile = false
    try {
      if (!hostWorld) {
        await verifyProfilePolicy(world.subprocess, world.workspace, effectiveConfig.policyFileName, effectiveConfig.stopGraceMs, signal)
      }
      const command = resolveChromiumCommand(effectiveConfig, hostWorld)
      if (hostWorld && effectiveConfig.chromiumCommand === 'chromium' && command === 'chromium') {
        throw new BrowserEnvironmentError(
          'No Chromium-compatible browser was found on this Host (checked Chrome/Edge/Chromium/Brave/Arc applications, PATH, Playwright cache, and ELECTRON_EXEC_PATH). Install Chrome or Playwright Chromium, or set ELECTRON_EXEC_PATH.',
          'BROWSER_ENV_START',
        )
      }
      if (!hostWorld && world.attachExisting === true) {
        const attachPort = options.cdpPort ?? effectiveConfig.cdpPort
        const attachRelays = new Relays({
          runtime: world.subprocess, relayCommand: effectiveConfig.relayCommand, cwd: world.workspace,
          port: attachPort, graceMs: effectiveConfig.stopGraceMs, maxRelays: effectiveConfig.maxRelays,
          directLoopback: false,
        })
        const existingVersion = await EnvironmentBrowser.probeExistingVersion(attachRelays, clock, signal)
        if (existingVersion !== undefined) {
          return new EnvironmentBrowser(
            world, undefined, attachRelays, effectiveConfig, clock,
            new URL(existingVersion.webSocketDebuggerUrl).pathname, existingVersion,
            desiredProfileDir, attachPort, options.owner, undefined, effectiveDisplay,
          )
        }
        await attachRelays.close()
      }
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        signal.throwIfAborted()
        const claimed = hostWorld ? claimHostProfileDir(desiredProfileDir, forceIsolatedProfile) : undefined
        const profileDir = claimed?.profileDir ?? desiredProfileDir
        const cdpPort = options.cdpPort ?? (hostWorld ? await allocateLoopbackPort() : effectiveConfig.cdpPort)
        const relays = new Relays({
          runtime: world.subprocess, relayCommand: effectiveConfig.relayCommand, cwd: world.workspace,
          port: cdpPort, graceMs: effectiveConfig.stopGraceMs, maxRelays: effectiveConfig.maxRelays,
          directLoopback: hostWorld,
        })
        let handle: SubprocessHandle | undefined
        try {
          signal.throwIfAborted()
          const initialStartUrl = await resolveBrowserStartUrl(hostWorld, { startUrl: options.startUrl, signal })
          const argv = chromiumArgv(effectiveConfig, profileDir, cdpPort, hostWorld, command, initialStartUrl)
          const spawnEnv = hostWorld
            ? (command === process.execPath ? { ...process.env, ELECTRON_RUN_AS_NODE: '' } : undefined)
            : chromiumEnv(effectiveConfig, profileDir)
          try {
            handle = world.subprocess.spawn({
              argv, cwd: world.workspace, graceMs: effectiveConfig.stopGraceMs,
              env: spawnEnv,
              stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
            })
          } catch (spawnError) {
            throw new BrowserEnvironmentError(
              `Chromium failed to spawn (${command}): ${spawnError instanceof Error ? spawnError.message : String(spawnError)}`,
              'BROWSER_ENV_START',
              { cause: spawnError },
            )
          }
          let diagnostic = ''
          handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-MAX_DIAGNOSTIC_CHARS) })
          handle.stdout?.resume()
          const version = await EnvironmentBrowser.awaitReady(relays, handle, effectiveConfig, clock, signal, () => diagnostic)
          return new EnvironmentBrowser(
            world, handle, relays, effectiveConfig, clock, new URL(version.webSocketDebuggerUrl).pathname, version,
            profileDir, cdpPort, options.owner, claimed?.release, effectiveDisplay,
          )
        } catch (error) {
          // Inside a GUI container, a singleton or port-9222 collision means the container's persistent Chromium
          // is already running on :99 — attach cleanly to it instead of failing with a port conflict.
          if (!hostWorld && !signal.aborted && isRetryableHostLaunchFailure(error).retry) {
            await Promise.allSettled([handle === undefined ? undefined : stopProcess(handle, clock, effectiveConfig.stopGraceMs)])
            const existingVersion = await EnvironmentBrowser.probeExistingVersion(relays, clock, signal)
            if (existingVersion !== undefined) {
              return new EnvironmentBrowser(
                world, undefined, relays, effectiveConfig, clock,
                new URL(existingVersion.webSocketDebuggerUrl).pathname, existingVersion,
                profileDir, cdpPort, options.owner, undefined, effectiveDisplay,
              )
            }
          }
          // Cleanup failures must not hide why the start failed.
          await Promise.allSettled([
            handle === undefined ? undefined : stopProcess(handle, clock, effectiveConfig.stopGraceMs),
            relays.close(),
          ])
          claimed?.release()
          const decision = attempt < maxAttempts && !signal.aborted
            ? isRetryableHostLaunchFailure(error)
            : { retry: false, isolateProfile: false }
          if (decision.retry) {
            if (decision.isolateProfile) forceIsolatedProfile = true
            continue
          }
          throw error
        }
      }
      /* v8 ignore next -- loop returns or throws within maxAttempts */
      throw new BrowserEnvironmentError('Chromium did not become ready inside the environment.', 'BROWSER_ENV_START')
    } catch (error) {
      await Promise.allSettled([world.close()])
      throw error
    }
  }

  private static async awaitReady(
    relays: Relays,
    handle: SubprocessHandle,
    config: Readonly<Config>,
    clock: Clock,
    signal: AbortSignal,
    diagnostic: () => string,
  ): Promise<BrowserVersion> {
    const fail = (detail: string, cause: unknown): BrowserEnvironmentError => new BrowserEnvironmentError(
      `Chromium did not become ready inside the environment: ${detail}`, 'BROWSER_ENV_START', { cause },
    )
    const budget = new AbortController()
    const pending = AbortSignal.any([signal, budget.signal])
    let lastFailure: unknown
    const timer = clock.setTimeout(() => {
      budget.abort(fail(`no answer within ${config.startTimeoutMs} ms`, lastFailure))
    }, config.startTimeoutMs)
    void handle.done.then(
      (outcome) => {
        const detail = diagnostic().trim()
        budget.abort(fail(`exit code ${String(outcome.exitCode)}`, detail === '' ? lastFailure : new Error(detail, { cause: lastFailure })))
      },
      (error: unknown) => { budget.abort(fail('the process could not be observed', error)) },
    )
    try {
      for (;;) {
        pending.throwIfAborted()
        try {
          const version = await relays.getJson('/json/version', pending)
          pending.throwIfAborted()
          if (isVersion(version)) return version
          lastFailure = new Error('The browser returned an unexpected version document.')
        } catch (error) {
          pending.throwIfAborted()
          lastFailure = error
        }
        await sleep(clock, config.pollIntervalMs, pending)
      }
    } finally {
      clock.clearTimeout(timer)
    }
  }

  /**
   * Open a relay-backed WebSocket to the browser target of the debugging port.
   * @returns the connecting socket.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` if the relay cannot open.
   */
  connect(): ReturnType<Relays['connect']> {
    try {
      return this.relays.connect(this.wsPath, this.config.maxMessageBytes)
    } catch (error) {
      throw new BrowserEnvironmentError('The browser connection could not be opened. Close unused connections and try again.', 'BROWSER_ENV_CONTEXT', { cause: error })
    }
  }

  /**
   * Fetch the browser's current `/json/version` document.
   * @returns the version document.
   */
  async readVersion(): Promise<BrowserVersion> {
    const abort = new AbortController()
    const timeout = new BrowserEnvironmentError('The browser version request timed out.', 'BROWSER_ENV_CONTEXT')
    const timer = this.clock.setTimeout(() => { abort.abort(timeout) }, this.config.startTimeoutMs)
    try {
      const version = await this.relays.getJson('/json/version', abort.signal)
      if (!isVersion(version)) throw new BrowserEnvironmentError('The browser returned an unexpected version document.', 'BROWSER_ENV_CONTEXT')
      return version
    } catch (error) {
      abort.signal.throwIfAborted()
      throw error
    } finally {
      this.clock.clearTimeout(timer)
    }
  }

  /**
   * Send one browser-level CDP request on a short-lived connection.
   * @param method - CDP method.
   * @param params - method parameters.
   * @returns the result object.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` when the browser refuses the request or the connection fails.
   */
  call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.withConnection(call => call(method, params))
  }

  /**
   * Keep one browser-level relay open across an operation and its rollback.
   * @param operation - awaits each request before sending the next, and finishes using the connection before returning.
   * @returns the operation's result after requesting relay termination.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` if the connection cannot open or a request fails.
   */
  async withConnection<T>(operation: (call: CdpCall) => Promise<T>): Promise<T> {
    const ws = this.connect()
    let connectionError: Error | undefined
    ws.on('error', (error) => { connectionError = error })
    let nextId = 1
    try {
      return await operation((method, params) => {
        if (connectionError !== undefined) {
          return Promise.reject(new BrowserEnvironmentError(`${method} lost its connection.`, 'BROWSER_ENV_CONTEXT', { cause: connectionError }))
        }
        return this.request(ws, nextId++, method, params)
      })
    } finally {
      ws.terminate()
    }
  }

  private request(ws: WebSocket, id: number, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = this.clock.setTimeout(() => { fail(`${method} timed out.`) }, this.config.startTimeoutMs)
      const settle = (): void => {
        this.clock.clearTimeout(timer)
        ws.off('open', send).off('message', receive).off('error', onError).off('close', onClose)
      }
      const fail = (message: string, cause?: Error): void => {
        settle()
        reject(new BrowserEnvironmentError(message, 'BROWSER_ENV_CONTEXT', { cause }))
      }
      const onError = (error: Error): void => { fail(`${method} failed: ${error.message}`, error) }
      const onClose = (): void => { fail(`${method} lost its connection.`) }
      const send = (): void => { ws.send(JSON.stringify({ id, method, params })) }
      const receive = (data: RawData, binary: boolean): void => {
        const reply = binary ? undefined : parseCdpMessage(frameText(data))
        if (reply === undefined) {
          fail(`${method} received an invalid browser response.`)
          return
        }
        if (reply.id !== id) return
        if (reply.result === undefined) {
          fail(`${method} was refused: ${reply.error?.message ?? 'no result'}`)
          return
        }
        settle()
        resolve(reply.result)
      }
      ws.on('message', receive).once('error', onError).once('close', onClose)
      if (ws.readyState === ws.OPEN) send()
      else if (ws.readyState === ws.CONNECTING) ws.once('open', send)
      else onClose()
    })
  }

  /**
   * Stop Chromium, its relays, and release the world. Idempotent.
   * @returns resolution once no process of this browser remains.
   */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      try {
        if (this.handle !== undefined) {
          await stopProcess(this.handle, this.clock, this.config.stopGraceMs)
        } else {
          this.exited = true
        }
      } finally {
        try {
          await this.relays.close()
        } finally {
          try {
            await this.world.close()
          } finally {
            this.releaseHostProfile?.()
          }
        }
      }
    })()
  }
}
