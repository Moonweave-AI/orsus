/**
 * Browser takeover summary: while a human controls the Agent's browser, this module records the page addresses it
 * visits, the cookies that appear or change, and the workspace files that change. When control returns it renders them
 * as bounded text for the Session log. Cookie values, query strings, and Host paths never reach the text.
 * @module
 */

import { posix } from 'node:path'
import type { Agent } from '@moonweaveai/dsh-agent'
import { diffWorkspace, listWorkspace, type WorkspaceListing } from '@moonweaveai/dsh-experimental-environment'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { Config } from './config.ts'
import type { BrowserProbe, CookieFact, ProbeOpener } from './takeover-probe.ts'
import type { BrowserEnvironmentService } from './index.ts'

/** The facts of a takeover this module reads; the environment view's takeover record has them all. */
export interface TakeoverFacts {
  /** Identity of the takeover. */
  readonly id: string
  /** Session whose environment the human controls. */
  readonly sessionId: SessionId
  /** Environment bound to the Session when the takeover started. */
  readonly environmentId: EnvironmentId
  /** Surface the human took over. */
  readonly surface: string
}

/** The part of the environment view's takeover service this module uses. */
export interface TakeoverSummarySeam {
  /**
   * Add a summary producer.
   * @param summarizer - runs when control returns.
   * @returns a disposer.
   */
  registerSummarizer(
    summarizer: (takeover: TakeoverFacts, signal: AbortSignal) => string | undefined | Promise<string | undefined>,
  ): () => void
  /**
   * Add a listener that runs when a takeover starts.
   * @param listener - receives the new takeover.
   * @returns a disposer.
   */
  onStart(listener: (takeover: TakeoverFacts) => void): () => void
}

/**
 * Check that a service read by name offers the takeover seam.
 * @param value - the service as the Cordis store returns it.
 * @returns whether it has `registerSummarizer` and `onStart`.
 */
export function isTakeoverSummarySeam(value: unknown): value is TakeoverSummarySeam {
  return typeof value === 'object' && value !== null
    && 'registerSummarizer' in value && typeof value.registerSummarizer === 'function'
    && 'onStart' in value && typeof value.onStart === 'function'
}

/** Summary limits taken from {@link Config}. */
export type SummaryLimits = Pick<Config,
  | 'summaryMaxChars' | 'summaryMaxUrls' | 'summaryMaxCookieDomains' | 'summaryMaxNamesPerDomain' | 'summaryMaxFiles'
  | 'summaryMaxScanEntries' | 'summaryScanDepth' | 'summaryIgnoredDirectories'>

/** What was seen between the start and the return of one takeover. */
export interface TakeoverObservation {
  /** Page addresses visited, as the browser reported them. */
  readonly urls: readonly string[]
  /** Cookies present before the takeover. */
  readonly cookiesBefore: readonly CookieFact[]
  /** Cookies present at the return. */
  readonly cookiesAfter: readonly CookieFact[]
  /** Workspace files before and after, when the environment's filesystem was readable. */
  readonly files: { readonly before: WorkspaceListing; readonly after: WorkspaceListing } | undefined
}

const CONTROL = /[\u0000-\u001f\u007f]/gu
const OPAQUE_SEGMENT = /^[A-Za-z0-9_\-.~%]{24,}$/u
const MAX_FIELD_CHARS = 80

function clean(value: string): string {
  const flat = value.replace(CONTROL, '?')
  return flat.length > MAX_FIELD_CHARS ? `${flat.slice(0, MAX_FIELD_CHARS)}...` : flat
}

/**
 * Reduce a page address to what is safe to log: scheme, host, and path without query, fragment, or user information;
 * a long opaque path segment, which can be a token, becomes `:token`.
 * @param raw - the address as the browser reports it.
 * @returns the reduced address, or `undefined` when it is not an http or https address.
 */
export function redactUrl(raw: string): string | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    // A page address that does not parse has no origin to report.
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const path = url.pathname.split('/').map(segment => OPAQUE_SEGMENT.test(segment) ? ':token' : segment).join('/')
  return clean(`${url.protocol}//${url.host}${path}`)
}

function cookieKey(cookie: CookieFact): string {
  return `${cookie.domain}\u0000${cookie.path}\u0000${cookie.name}`
}

function cookiesSet(before: readonly CookieFact[], after: readonly CookieFact[]): Map<string, string[]> {
  const known = new Map(before.map(cookie => [cookieKey(cookie), cookie.digest]))
  const byDomain = new Map<string, Set<string>>()
  for (const cookie of after) {
    if (known.get(cookieKey(cookie)) === cookie.digest) continue
    const domain = clean(cookie.domain.replace(/^\./u, '').toLowerCase())
    const names = byDomain.get(domain) ?? new Set<string>()
    names.add(clean(cookie.name))
    byDomain.set(domain, names)
  }
  return new Map([...byDomain].sort(([a], [b]) => a.localeCompare(b)).map(([domain, names]) => [domain, [...names].sort()]))
}

function listed(items: readonly string[], max: number): string {
  const shown = items.slice(0, max).join(', ')
  return items.length > max ? `${shown} (+${items.length - max} more)` : shown
}

/**
 * Render the observation as summary text.
 * @param observation - what the recorder saw.
 * @param limits - item and length limits.
 * @returns the text, never longer than `summaryMaxChars`; it names page addresses without query strings, cookie names
 *   by domain, and workspace-relative file paths, and no cookie value.
 */
export function renderTakeoverSummary(observation: TakeoverObservation, limits: SummaryLimits): string {
  const urls = [...new Set(observation.urls.map(redactUrl).filter((url): url is string => url !== undefined))]
  const cookies = cookiesSet(observation.cookiesBefore, observation.cookiesAfter)
  const lines = ['Browser takeover summary (cookie values are never shown).']
  lines.push(urls.length === 0 ? 'Pages visited: none recorded.' : `Pages visited (${urls.length}): ${listed(urls, limits.summaryMaxUrls)}`)
  const domains = [...cookies].map(([domain, names]) => `${domain}: ${listed(names, limits.summaryMaxNamesPerDomain)}`)
  lines.push(domains.length === 0 ? 'Cookies set: none.' : `Cookies set by domain (${domains.length}): ${listed(domains, limits.summaryMaxCookieDomains)}`)
  if (observation.files === undefined) {
    lines.push('Workspace files touched: not recorded.')
  } else {
    const changes = diffWorkspace(observation.files.before, observation.files.after)
    const paths = [
      ...changes.created.map(path => `created ${clean(path)}`),
      ...changes.changed.map(path => `changed ${clean(path)}`),
      ...changes.removed.map(path => `removed ${clean(path)}`),
    ]
    const note = changes.truncated ? ' (the listing was cut short, so more may exist)' : ''
    lines.push(paths.length === 0 ? `Workspace files touched: none${note}.` : `Workspace files touched (${paths.length}): ${listed(paths, limits.summaryMaxFiles)}${note}`)
  }
  const joined = lines.join('\n')
  return joined.length > limits.summaryMaxChars ? `${joined.slice(0, limits.summaryMaxChars - 3)}...` : joined
}

/** A takeover whose start state is being or has been recorded. */
interface Recording {
  readonly probe: Promise<BrowserProbe | undefined>
  readonly cookiesBefore: Promise<readonly CookieFact[] | undefined>
  readonly filesBefore: Promise<WorkspaceListing | undefined>
  readonly abort: AbortController
}

/** Collaborators of {@link TakeoverRecorder}. */
export interface TakeoverRecorderDeps {
  /** Host context supplying agents and environment bindings. */
  readonly agents: { get(id: SessionId): Agent | undefined }
  /** Environment bindings, for the Agent's filesystem and workspace. */
  readonly bindings: {
    current(agent: Agent): { readonly data: { readonly workspacePath: string } } | undefined
    filesystemOf(agent: Agent): Parameters<typeof listWorkspace>[0] | undefined
  }
  /** The Agent's browser endpoints. */
  readonly browsers: Pick<BrowserEnvironmentService, 'open'>
  /** Opens a DevTools probe on an endpoint. */
  readonly probes: ProbeOpener
  /** Resolved settings. */
  readonly config: Readonly<Config>
  /** Reports a recording failure that has no caller to receive it. */
  readonly warn: (message: string, error: unknown) => void
}

/** Records the start state of browser takeovers and summarizes them at the return. */
export class TakeoverRecorder {
  private readonly recordings = new Map<string, Recording>()

  /** @param deps - collaborators. */
  constructor(private readonly deps: TakeoverRecorderDeps) {}

  /**
   * Begin recording a takeover; a takeover of another surface or of an unknown Agent is ignored.
   * @param takeover - the takeover that started.
   */
  begin(takeover: TakeoverFacts): void {
    if (takeover.surface !== 'browser') return
    const agent = this.deps.agents.get(takeover.sessionId)
    if (agent === undefined) return
    const abort = new AbortController()
    const probe = this.attach(agent, abort.signal)
    const cookiesBefore = probe.then(opened => this.readCookies(opened))
    const filesBefore = this.list(agent, abort.signal)
    this.recordings.set(takeover.id, { probe, cookiesBefore, filesBefore, abort })
  }

  /**
   * Produce the summary of a returning takeover and release its recording.
   * @param takeover - the takeover that returns.
   * @param signal - aborts when the summary timeout elapses.
   * @returns the text, or `undefined` for a takeover this recorder did not record.
   */
  async summarize(takeover: TakeoverFacts, signal: AbortSignal): Promise<string | undefined> {
    const recording = this.recordings.get(takeover.id)
    if (recording === undefined) return undefined
    this.recordings.delete(takeover.id)
    const agent = this.deps.agents.get(takeover.sessionId)
    const stop = (): void => { recording.abort.abort(signal.reason) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const probe = await recording.probe
      const [cookiesBefore, cookiesAfter, filesBefore, filesAfter] = await Promise.all([
        recording.cookiesBefore, this.readCookies(probe), recording.filesBefore, agent === undefined ? undefined : this.list(agent, signal),
      ])
      return renderTakeoverSummary({
        urls: probe?.visited() ?? [],
        cookiesBefore: cookiesBefore ?? [],
        cookiesAfter: cookiesAfter ?? [],
        files: filesBefore === undefined || filesAfter === undefined ? undefined : { before: filesBefore, after: filesAfter },
      }, this.deps.config)
    } finally {
      signal.removeEventListener('abort', stop)
      await this.release(recording)
    }
  }

  /**
   * Release every recording that no return consumed.
   * @returns resolution once every probe is closed.
   */
  async dispose(): Promise<void> {
    const open = [...this.recordings.values()]
    this.recordings.clear()
    await Promise.all(open.map(recording => this.release(recording)))
  }

  private async release(recording: Recording): Promise<void> {
    recording.abort.abort()
    const probe = await recording.probe
    await probe?.close()
  }

  private async readCookies(probe: BrowserProbe | undefined): Promise<readonly CookieFact[] | undefined> {
    try {
      return await probe?.cookies()
    } catch (error) {
      this.deps.warn('A takeover recorder could not read the cookies of the Agent browser; its summary omits them.', error)
      return undefined
    }
  }

  private async attach(agent: Agent, signal: AbortSignal): Promise<BrowserProbe | undefined> {
    try {
      const endpoint = await this.deps.browsers.open(agent, signal)
      await endpoint.ready()
      return await this.deps.probes(endpoint.endpoint, signal)
    } catch (error) {
      this.deps.warn('A takeover recorder could not attach to the Agent browser; its summary omits pages and cookies.', error)
      return undefined
    }
  }

  private async list(agent: Agent, signal: AbortSignal): Promise<WorkspaceListing | undefined> {
    const fs = this.deps.bindings.filesystemOf(agent)
    const binding = this.deps.bindings.current(agent)
    if (fs === undefined || binding === undefined) return undefined
    const { workspacePath } = binding.data
    const profile = posix.relative(workspacePath, this.deps.config.profileDir)
    const profileRoot = profile === '' || profile.startsWith('..') ? undefined : profile.split('/')[0]
    const { summaryMaxScanEntries: maxEntries, summaryScanDepth: maxDepth, summaryIgnoredDirectories } = this.deps.config
    try {
      return await listWorkspace(fs, workspacePath, {
        maxEntries, maxDepth,
        ignoredDirectories: profileRoot === undefined ? summaryIgnoredDirectories : [...summaryIgnoredDirectories, profileRoot],
      }, signal)
    } catch (error) {
      this.deps.warn('A takeover recorder could not list the workspace; its summary omits files.', error)
      return undefined
    }
  }
}
