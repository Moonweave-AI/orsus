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
const RETIRED_SEARCH_PROVIDERS = new Set(['cantilune-official', 'cantilune-search-api'])

/** Local origin. The search provider uses this when its base URL is blank. */
export const DESKTOP_SEARXNG_ORIGIN = 'http://127.0.0.1:8080'

const SEARXNG_PORT = 8080

const JsExpr = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  resolve: data => typeof data === 'string',
  construct: (data: string) => ({ __jsExpr: data }),
  predicate: (data: unknown) => typeof data === 'object' && data !== null && '__jsExpr' in data,
  represent: (data: unknown) => (typeof data === 'object' && data !== null && '__jsExpr' in data
    && typeof data.__jsExpr === 'string' ? data.__jsExpr : ''),
})

const patchSchema = yaml.JSON_SCHEMA.extend(JsExpr)

/** Settings written into the desktop data directory, not the signed resources. */
export const DESKTOP_SEARXNG_SETTINGS = `use_default_settings: true
general:
  instance_name: Cantilune
server:
  bind_address: 127.0.0.1
  port: ${String(SEARXNG_PORT)}
  secret_key: cantilune-desktop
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
  - name: ahmia
    disabled: true
  - name: torch
    disabled: true
`

/**
 * Rewrite a profile patch so a saved Cantilune search selection cannot override SearXNG.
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
    if (record.id === 'web-search-cantilune') {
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
 * @param home - `$DSH_HOME`.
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

/** Check the fixed local port and close the probe socket before settling.
 * @param signal - Optional cancellation of the owned socket probe.
 * @returns Whether the port accepted a connection; cancellation rejects.
 */
export function desktopSearxngPortOpen(signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: SEARXNG_PORT })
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

/** Bundled interpreter next to a prepared primary runtime. */
export function desktopPythonExecutable(primaryRuntime: string): string {
  return join(primaryRuntime, 'dependencies', 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
}

/** Importable SearXNG tree prepared beside the primary runtime. */
export function desktopSearxngPackages(primaryRuntime: string): string {
  return join(primaryRuntime, '..', 'searxng', 'packages')
}

export interface DesktopSearxngProcess {
  /** Terminate and await this launch's process, escalating after two seconds; reject if forced exit remains unobserved.
   * @returns Shared shutdown completion; an already-running external instance is left alone.
   */
  stop(this: void): Promise<void>
}

/**
 * Migrate saved search settings and run the bundled SearXNG instance.
 * Set `DSH_DESKTOP_SEARXNG=0` to skip, for tests that boot the shell without the runtime.
 * @param options - home, writable settings directory, and the prepared primary runtime.
 * @returns a stop function.
 */
export async function startDesktopSearxng(options: {
  home: string
  dataDirectory: string
  primaryRuntime: string
}): Promise<DesktopSearxngProcess> {
  if (process.env.DSH_DESKTOP_SEARXNG === '0') return { stop: async () => {} }
  const changed = await migrateDesktopWebSearchSettings(options.home)
  if (changed > 0) console.log(`desktop: migrated web search settings in ${String(changed)} profile(s)`)
  if (await desktopSearxngPortOpen()) {
    console.log(`desktop: SearXNG already listening at ${DESKTOP_SEARXNG_ORIGIN}`)
    return { stop: async () => {} }
  }
  const packages = desktopSearxngPackages(options.primaryRuntime)
  const python = desktopPythonExecutable(options.primaryRuntime)
  if (!existsSync(join(packages, 'searx', 'webapp.py')) || !existsSync(python)) {
    throw new Error('desktop: the bundled SearXNG runtime is missing. Prepare the desktop runtime before launching.')
  }
  const settingsDirectory = join(options.dataDirectory, 'searxng')
  await mkdir(settingsDirectory, { recursive: true })
  const settingsPath = join(settingsDirectory, 'settings.yml')
  await writeFile(settingsPath, DESKTOP_SEARXNG_SETTINGS)
  const child: ChildProcess = spawn(python, ['-B', '-m', 'searx.webapp'], {
    env: {
      ...process.env,
      PYTHONPATH: packages,
      PYTHONNOUSERSITE: '1',
      SEARXNG_SETTINGS_PATH: settingsPath,
    },
    stdio: 'inherit',
  })
  const exited = new Promise<void>((resolve, reject) => {
    child.once('exit', () => { resolve() })
    child.once('error', reject)
  })
  const readiness = new AbortController()
  const ready = (async () => {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      readiness.signal.throwIfAborted()
      if (await desktopSearxngPortOpen(readiness.signal)) return
      await delay(500, undefined, { signal: readiness.signal })
    }
    throw new Error(`desktop: SearXNG did not listen on ${DESKTOP_SEARXNG_ORIGIN}`)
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
      exited.then(() => { throw new Error('desktop: SearXNG exited before it accepted connections') }),
    ])
  } catch (error) {
    try { await stop() }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'desktop: SearXNG startup and shutdown failed') }
    throw error
  } finally {
    readiness.abort()
    await readinessSettled
  }
  console.log(`desktop: SearXNG listening at ${DESKTOP_SEARXNG_ORIGIN}`)
  return { stop }
}
