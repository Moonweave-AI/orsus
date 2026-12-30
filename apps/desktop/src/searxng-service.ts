/**
 * Desktop-owned SearXNG: migrate saved search settings and run the instance
 * that ships beside the primary runtime. Packaged and development launches
 * share this path.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yaml from 'js-yaml'

/** Search provider ids the desktop no longer keeps in a saved profile patch. */
const RETIRED_SEARCH_PROVIDERS = new Set(['orsus-official', 'orsus-search-api'])

/** Local origin. The search provider uses this when its base URL is blank. */
export const DESKTOP_SEARXNG_ORIGIN = 'http://127.0.0.1:8080'

const SEARXNG_PORT = 8080
const DEFAULT_START_LIMIT_MS = 60_000
const START_POLL_MS = 500
const MAX_SEARXNG_STDERR_CHARS = 8 * 1024
const PORT_BIND_ERROR_PATTERN = /Address already in use|EADDRINUSE|10048|10013|PermissionError|Cannot assign requested address/iu

const JsExpr = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  resolve: data => typeof data === 'string',
  construct: (data: string) => ({ __jsExpr: data }),
  predicate: (data: unknown) => typeof data === 'object' && data !== null && '__jsExpr' in data,
  represent: (data: unknown) => (typeof data === 'object' && data !== null && '__jsExpr' in data
    && typeof data.__jsExpr === 'string' ? data.__jsExpr : ''),
})

const patchSchema = yaml.JSON_SCHEMA.extend(JsExpr)

/**
 * Render SearXNG settings YAML bound to one local loopback port.
 * @param port - Local TCP port on `127.0.0.1`.
 * @returns Settings YAML text written to the writable desktop data directory.
 */
export function renderSearxngSettings(port: number): string {
  return `use_default_settings:
  engines:
    remove: [ahmia, torch]
general:
  instance_name: Orsus
server:
  bind_address: 127.0.0.1
  port: ${String(port)}
  secret_key: orsus-desktop
  limiter: false
  image_proxy: false
search:
  safe_search: 0
  autocomplete: ""
  formats:
    - html
    - json
engines:
  - name: yahoo
    disabled: false
  - name: 360search
    disabled: false
  - name: duckduckgo
    disabled: true
  - name: brave
    disabled: true
  - name: google cse
    disabled: true
  - name: wikidata
    disabled: true
`
}

/** Settings written into the desktop data directory, not the signed resources. */
export const DESKTOP_SEARXNG_SETTINGS = renderSearxngSettings(SEARXNG_PORT)

/**
 * Rewrite a profile patch so a saved Orsus search selection cannot override SearXNG.
 * @param text - the profile `cordis.patch.yml` contents.
 * @returns the rewritten text and whether it changed.
 */
export function migrateWebSearchPatchText(text: string): { changed: boolean; text: string } {
  const parsed: unknown = text.trim() === '' ? [] : yaml.load(text, { schema: patchSchema })
  const migrated = migrateWebSearchDocument(parsed)
  if (!migrated.changed) return { changed: false, text }
  return {
    changed: true,
    text: yaml.dump(migrated.document, { schema: patchSchema, lineWidth: -1, noRefs: true }),
  }
}

/**
 * Rewrite one parsed patch list.
 * @param document - a Cordis patch list.
 * @returns the document and whether it changed.
 */
export function migrateWebSearchDocument(document: unknown): { changed: boolean; document: unknown } {
  if (!Array.isArray(document)) return { changed: false, document }
  let changed = false
  const next: unknown[] = []
  for (const entry of document) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      next.push(entry)
      continue
    }
    const record = entry as Record<string, unknown>
    if (record.id === 'web-search-orsus') {
      changed = true
      continue
    }
    let current = record
    const config = record.config
    if (record.id === 'web' && typeof config === 'object' && config !== null && !Array.isArray(config)) {
      const section = config as Record<string, unknown>
      if (typeof section.searchProvider === 'string' && RETIRED_SEARCH_PROVIDERS.has(section.searchProvider)) {
        current = { ...record, config: { ...section, searchProvider: 'searxng' } }
        changed = true
      }
    }
    if (Array.isArray(current.insert)) {
      const nested = migrateWebSearchDocument(current.insert)
      if (nested.changed) {
        current = { ...current, insert: nested.document }
        changed = true
      }
    }
    next.push(current)
  }
  return { changed, document: next }
}

/**
 * Migrate every profile patch under a Harness home.
 * @param home - `$ORSUS_HOME`.
 * @returns how many patch files changed.
 */
export async function migrateDesktopWebSearchSettings(home: string): Promise<number> {
  const profiles = join(home, 'profiles')
  if (!existsSync(profiles)) return 0
  let changed = 0
  for (const name of await readdir(profiles)) {
    const path = join(profiles, name, 'cordis.patch.yml')
    if (!existsSync(path)) continue
    const migrated = migrateWebSearchPatchText(await readFile(path, 'utf8'))
    if (!migrated.changed) continue
    await writeFile(path, migrated.text)
    changed += 1
  }
  return changed
}

/** Check a local loopback port and close the probe socket before settling.
 * @param signal - Optional cancellation of the owned socket probe.
 * @param port - Local loopback port to probe (defaults to 8080).
 * @returns Whether the port accepted a connection; cancellation rejects.
 */
export function desktopSearxngPortOpen(signal?: AbortSignal, port: number = SEARXNG_PORT): Promise<boolean> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    let settled = false
    const done = (open: boolean, cancelled = false) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      socket.removeListener('connect', connected)
      socket.once('close', () => {
        socket.removeListener('error', failed)
        if (cancelled) {
          const reason: unknown = signal?.reason
          reject(reason instanceof Error ? reason : new Error('desktop: SearXNG port probe cancelled', { cause: reason }))
        } else resolve(open)
      })
      socket.destroy()
    }
    const connected = () => { done(true) }
    const failed = () => { done(false) }
    const abort = () => { done(false, true) }
    socket.once('connect', connected)
    socket.on('error', failed)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

async function allocateLoopbackPort(): Promise<number> {
  const { createServer } = await import('node:net')
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close((closeError) => {
        if (closeError !== undefined) reject(closeError)
        else if (port > 0) resolve(port)
        else reject(new Error('desktop: failed to allocate a local loopback port for SearXNG'))
      })
    })
  })
}

async function loopbackPortBindable(port: number): Promise<boolean> {
  const { createServer } = await import('node:net')
  return new Promise((resolve) => {
    const server = createServer()
    server.unref()
    server.once('error', () => { resolve(false) })
    server.listen(port, '127.0.0.1', () => { server.close(() => { resolve(true) }) })
  })
}

/** Bundled interpreter next to a prepared primary runtime. */
export function desktopPythonExecutable(primaryRuntime: string): string {
  return join(primaryRuntime, 'dependencies', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
}

/** Importable SearXNG tree prepared beside the primary runtime. */
export function desktopSearxngPackages(primaryRuntime: string): string {
  return join(primaryRuntime, '..', 'searxng', 'packages')
}

export interface DesktopSearxngProcess {
  /** Local origin the running or reused SearXNG instance listens on. */
  readonly origin: string
  /** Terminate and await this launch's process, escalating after two seconds; reject if forced exit remains unobserved.
   * @returns Shared shutdown completion; an already-running external instance is left alone.
   */
  stop(this: void): Promise<void>
}

async function launchSearxngOnPort(options: {
  python: string
  packages: string
  settingsPath: string
  tempDirectory: string
  port: number
  startLimitMs: number
}): Promise<DesktopSearxngProcess> {
  const { python, packages, settingsPath, tempDirectory, port, startLimitMs } = options
  const origin = `http://127.0.0.1:${String(port)}`
  await writeFile(settingsPath, renderSearxngSettings(port))
  const child: ChildProcess = spawn(python, ['-B', '-m', 'searx.webapp'], {
    env: {
      ...process.env,
      PYTHONPATH: packages,
      PYTHONNOUSERSITE: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      SEARXNG_SETTINGS_PATH: settingsPath,
      SEARXNG_DISABLE_ETC_SETTINGS: '1',
      TMPDIR: tempDirectory,
      TEMP: tempDirectory,
      TMP: tempDirectory,
    },
    stdio: ['ignore', 'inherit', 'pipe'],
    windowsHide: true,
  })
  let stderrTail = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    process.stderr.write(chunk)
    stderrTail = (stderrTail + chunk).slice(-MAX_SEARXNG_STDERR_CHARS)
  })
  const exited = new Promise<void>((resolve, reject) => {
    child.once('exit', () => { resolve() })
    child.once('error', reject)
  })
  const readiness = new AbortController()
  const ready = (async () => {
    for (let attempt = 0; attempt * START_POLL_MS < startLimitMs; attempt += 1) {
      readiness.signal.throwIfAborted()
      if (await desktopSearxngPortOpen(readiness.signal, port)) return
      await delay(START_POLL_MS, undefined, { signal: readiness.signal })
    }
    throw new Error(`desktop: SearXNG did not listen on ${origin}`)
  })()
  // Startup reports readiness failures; shutdown only drains that already-observed operation.
  const readinessSettled = ready.then(() => undefined, () => undefined)
  const waitForExit = async (): Promise<boolean> => {
    const deadline = new AbortController()
    try { return await Promise.race([exited.then(() => true), delay(2000, false, { signal: deadline.signal })]) }
    finally { deadline.abort() }
  }
  let stopping: Promise<void> | undefined
  const stop = (): Promise<void> => stopping ??= (async () => {
    readiness.abort()
    try {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      if (await waitForExit()) return
      child.kill('SIGKILL')
      if (!await waitForExit()) throw new Error('desktop: SearXNG did not exit after SIGKILL')
    } finally { await readinessSettled }
  })()
  try {
    await Promise.race([
      ready,
      exited.then(() => {
        const detail = stderrTail.trim()
        throw new Error(detail === ''
          ? 'desktop: SearXNG exited before it accepted connections'
          : `desktop: SearXNG exited before it accepted connections: ${detail}`)
      }),
    ])
  } catch (error) {
    try { await stop() }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'desktop: SearXNG startup and shutdown failed') }
    throw error
  } finally {
    readiness.abort()
    await readinessSettled
  }
  console.log(`desktop: SearXNG listening at ${origin}`)
  return { origin, stop }
}

/**
 * Migrate saved search settings and run the bundled SearXNG instance.
 * Set `ORSUS_DESKTOP_SEARXNG=0` to skip, for tests that boot the shell without the runtime.
 * @param options - home, settings directory, primary runtime, optional port override (`0` picks an ephemeral port),
 *   `startLimitMs`, the time the instance has to listen (one minute when absent), and `onOrigin`, which receives
 *   the origin as soon as it is decided so that a caller needing only the address
 *   can start before the instance listens; a second call reports the replacement port after a bind failure.
 * @returns the listening local origin and a stop function.
 */
export async function startDesktopSearxng(options: {
  home: string
  dataDirectory: string
  primaryRuntime: string
  port?: number
  startLimitMs?: number
  onOrigin?: (origin: string) => void
}): Promise<DesktopSearxngProcess> {
  const announce = (port: number): void => { options.onOrigin?.(`http://127.0.0.1:${String(port)}`) }
  if (process.env.ORSUS_DESKTOP_SEARXNG === '0') {
    options.onOrigin?.(DESKTOP_SEARXNG_ORIGIN)
    return { origin: DESKTOP_SEARXNG_ORIGIN, stop: async () => {} }
  }
  const changed = await migrateDesktopWebSearchSettings(options.home)
  if (changed > 0) console.log(`desktop: migrated web search settings in ${String(changed)} profile(s)`)
  const requestedPort = options.port
  const initialPort = requestedPort === 0
    ? await allocateLoopbackPort()
    : (requestedPort ?? SEARXNG_PORT)
  if (requestedPort !== 0 && await desktopSearxngPortOpen(undefined, initialPort)) {
    const origin = `http://127.0.0.1:${String(initialPort)}`
    console.log(`desktop: SearXNG already listening at ${origin}`)
    announce(initialPort)
    return { origin, stop: async () => {} }
  }
  const { startLimitMs = DEFAULT_START_LIMIT_MS } = options
  const packages = desktopSearxngPackages(options.primaryRuntime)
  const python = desktopPythonExecutable(options.primaryRuntime)
  if (!existsSync(join(packages, 'searx', 'webapp.py')) || !existsSync(python)) {
    throw new Error('desktop: the bundled SearXNG runtime is missing. Prepare the desktop runtime before launching.')
  }
  const settingsDirectory = join(options.dataDirectory, 'searxng')
  const tempDirectory = join(settingsDirectory, 'tmp')
  await mkdir(tempDirectory, { recursive: true })
  const settingsPath = join(settingsDirectory, 'settings.yml')
  // A caller that starts on the announced address needs a port this computer lets a server bind.
  const port = options.onOrigin !== undefined && requestedPort === undefined && !await loopbackPortBindable(initialPort)
    ? await allocateLoopbackPort()
    : initialPort
  announce(port)
  try {
    return await launchSearxngOnPort({ python, packages, settingsPath, tempDirectory, port, startLimitMs })
  } catch (error) {
    if (requestedPort === undefined
      && error instanceof Error
      && PORT_BIND_ERROR_PATTERN.test(error.message)) {
      const fallbackPort = await allocateLoopbackPort()
      announce(fallbackPort)
      return launchSearxngOnPort({ python, packages, settingsPath, tempDirectory, port: fallbackPort, startLimitMs })
    }
    throw error
  }
}
