/** Page watcher for pages without feeds: fetch inside the resident's life environment and admit changes. */

import { createHash } from 'node:crypto'
import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { createCloudEventParser } from '../cloud-event.ts'
import type { TriggerEvent, TriggerSource } from '../types.ts'
import { DutyFeedError, requireInteger, type Resolved } from './feed.ts'

/** One page watched for one resident, as written in configuration. */
export interface PageWatchInput {
  /** Watch id, unique inside the source. */
  readonly id: string
  /** Resident that receives changes and whose life environment fetches the page. */
  readonly resident: string
  /** `http` or `https` URL without credentials. */
  readonly url: string
  /** Seconds between fetches of this page. */
  readonly intervalSeconds?: number | undefined
}

/** Page watcher settings as written in `cordis.yml`; omitted tunables are filled by {@link resolvePageWatchConfig}. */
export interface PageWatchConfigInput {
  /** Adapter instance name; it is the CloudEvents source instance. */
  readonly instance: string
  /** Watched pages. */
  readonly watches: readonly PageWatchInput[]
  /** Seconds one fetch may take before it is aborted. */
  readonly fetchTimeoutSeconds?: number | undefined
  /** Largest accepted page body in UTF-8 bytes. */
  readonly maxPageBytes?: number | undefined
  /** Largest count of added and of removed lines carried in one event. */
  readonly maxChangedLines?: number | undefined
  /** Longest carried line in characters; longer lines are cut. */
  readonly maxLineChars?: number | undefined
  /** Regular expressions whose matches are removed from every line before comparison, such as clocks or counters. */
  readonly ignorePatterns?: readonly string[] | undefined
  /** Largest size in UTF-8 bytes of one event's serialized `data`. */
  readonly maxDataBytes?: number | undefined
}

/** One validated page watch. */
export interface ResolvedPageWatch {
  /** Watch id. */
  readonly id: string
  /** Resident that receives changes. */
  readonly resident: ResidentId
  /** Normalized URL. */
  readonly url: string
  /** Seconds between fetches. */
  readonly intervalSeconds: number
}

/** Validated page watcher settings with every tunable present. */
export interface PageWatchConfig extends Resolved<Omit<PageWatchConfigInput, 'watches' | 'ignorePatterns'>> {
  /** Watched pages. */
  readonly watches: readonly ResolvedPageWatch[]
  /** Compiled ignore patterns. */
  readonly ignorePatterns: readonly RegExp[]
}

/**
 * Validate page watcher settings and fill the tunables the owner left out.
 * @param input - settings from configuration.
 * @returns settings with every tunable present.
 * @throws TypeError when a setting is out of range, a URL is not `http` or `https` or carries credentials, a watch id
 * repeats, or an ignore pattern is not a valid regular expression.
 */
export function resolvePageWatchConfig(input: PageWatchConfigInput): PageWatchConfig {
  if (input.instance.trim() === '') throw new TypeError('page watcher instance must not be blank')
  if (input.watches.length === 0) throw new TypeError('page watcher needs at least one watch')
  const ids = new Set<string>()
  const watches = input.watches.map((watch) => {
    if (watch.id.trim() === '' || watch.resident.trim() === '') throw new TypeError('page watch needs an id and a resident')
    if (ids.has(watch.id)) throw new TypeError('page watch ids must be unique')
    ids.add(watch.id)
    const url = URL.parse(watch.url)
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
      throw new TypeError('page watch url must be an http or https URL without credentials')
    }
    return {
      id: watch.id,
      resident: ResidentId(watch.resident),
      url: url.href,
      intervalSeconds: requireInteger('page watch intervalSeconds', watch.intervalSeconds ?? 3600, 1),
    }
  })
  return {
    instance: input.instance,
    watches,
    fetchTimeoutSeconds: requireInteger('page watcher fetchTimeoutSeconds', input.fetchTimeoutSeconds ?? 30, 1),
    maxPageBytes: requireInteger('page watcher maxPageBytes', input.maxPageBytes ?? 1_048_576, 1),
    maxChangedLines: requireInteger('page watcher maxChangedLines', input.maxChangedLines ?? 20, 1),
    maxLineChars: requireInteger('page watcher maxLineChars', input.maxLineChars ?? 200, 1),
    maxDataBytes: requireInteger('page watcher maxDataBytes', input.maxDataBytes ?? 65_536, 1),
    ignorePatterns: (input.ignorePatterns ?? []).map((pattern) => {
      try {
        return new RegExp(pattern, 'gu')
      } catch (error) {
        throw new TypeError('page watcher ignorePatterns must be valid regular expressions', { cause: error })
      }
    }),
  }
}

/** Page content returned by a {@link PageFetcher}. */
export interface FetchedPage {
  /** HTTP status. */
  readonly status: number
  /** `Content-Type` header value, when present. */
  readonly contentType?: string | undefined
  /** Response body as text. */
  readonly body: string
}

/**
 * Fetches a page inside the resident's life environment, never on the Host process. Implementations enforce the
 * environment's egress policy and must stop work when `signal` aborts.
 * @param resident - resident whose life environment performs the request.
 * @param url - the watched URL.
 * @param signal - aborted at timeout or when the source stops.
 * @returns the response.
 */
export type PageFetcher = (resident: ResidentId, url: string, signal: AbortSignal) => Promise<FetchedPage>

/** Options for {@link createDutyPageWatchSource}. */
export interface DutyPageWatchOptions {
  /** Validated settings from {@link resolvePageWatchConfig}. */
  readonly config: PageWatchConfig
  readonly clock: Clock
  readonly fetchPage: PageFetcher
  /** Current non-archived residents; read at every fetch. */
  residents(): readonly ResidentId[]
  /**
   * Report a failed fetch. The watch keeps its last content and fetches again at its interval. A throw is swallowed.
   * @param error - the failure.
   */
  onError(error: unknown): void
}

const BLOCK_TAG = /<\/?(?:p|div|br|li|ul|ol|tr|td|th|table|section|article|header|footer|h[1-6]|pre|blockquote)\b[^>]*>/giu
const HIDDEN = /<(script|style|noscript)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/giu
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/**
 * Reduce a page to comparable text lines. HTML loses scripts, styles, comments, and tags; text and JSON are kept as is.
 * @param page - fetched page.
 * @param ignore - patterns removed from every line.
 * @returns non-empty whitespace-collapsed lines in document order.
 */
export function pageLines(page: FetchedPage, ignore: readonly RegExp[]): readonly string[] {
  const html = page.contentType === undefined ? /<\w+[^>]*>/u.test(page.body) : /html/iu.test(page.contentType)
  const text = html
    ? page.body.replace(HIDDEN, '').replace(BLOCK_TAG, '\n').replace(/<[^>]*>/gu, '')
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/giu, (whole, name: string) => {
        if (name.startsWith('#')) {
          const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
          return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
        }
        return ENTITIES[name.toLowerCase()] ?? whole
      })
    : page.body
  return text.split(/\r?\n/u)
    .map(line => ignore.reduce((value, pattern) => value.replace(pattern, ''), line).replace(/\s+/gu, ' ').trim())
    .filter(line => line !== '')
}

/**
 * Compare two line lists as multisets.
 * @param before - previous lines.
 * @param after - current lines.
 * @returns lines only in `after` and lines only in `before`, in document order.
 */
export function diffLines(before: readonly string[], after: readonly string[]): { readonly added: string[]; readonly removed: string[] } {
  const take = (from: readonly string[], other: readonly string[]): string[] => {
    const counts = new Map<string, number>()
    for (const line of other) counts.set(line, (counts.get(line) ?? 0) + 1)
    return from.filter((line) => {
      const count = counts.get(line) ?? 0
      if (count === 0) return true
      counts.set(line, count - 1)
      return false
    })
  }
  return { added: take(after, before), removed: take(before, after) }
}

interface WatchState {
  lines: readonly string[] | undefined
  hash: string | undefined
  timer: TimerHandle | undefined
}

/**
 * Create the page watcher for registration with `ctx.duties.registerSource`. The first fetch of a watch records a
 * baseline and admits nothing; each later fetch whose normalized text differs admits one `untrusted` event that
 * carries the changed lines. The baseline is in memory, so a restart records a new baseline and a change made while
 * the Host was stopped is not reported.
 * @param options - settings, clock, environment fetcher, and error sink.
 * @returns a trigger source of kind `page`.
 */
export function createDutyPageWatchSource(options: DutyPageWatchOptions): TriggerSource {
  const { config, clock } = options
  const parser = createCloudEventParser({ maxDataBytes: config.maxDataBytes })
  const states = new Map<string, WatchState>()
  let generation = 0
  let controller = new AbortController()

  function report(error: unknown): void {
    try {
      options.onError(error)
    } catch (sinkError) {
      // The error sink itself failed; the watch chain must keep running.
      void sinkError
    }
  }

  async function fetchWithTimeout(resident: ResidentId, url: string): Promise<FetchedPage> {
    const request = new AbortController()
    const abort = () =>{  request.abort() }
    controller.signal.addEventListener('abort', abort, { once: true })
    const timer = clock.setTimeout(abort, config.fetchTimeoutSeconds * 1000)
    try {
      return await options.fetchPage(resident, url, request.signal)
    } finally {
      clock.clearTimeout(timer)
      controller.signal.removeEventListener('abort', abort)
    }
  }

  async function check(watch: ResolvedPageWatch, state: WatchState, emit: (event: TriggerEvent) => void): Promise<void> {
    if (!options.residents().includes(watch.resident)) {
      throw new DutyFeedError(`page watch ${JSON.stringify(watch.id)} names a resident that is not active`, 'DUTY_FEED_OWNERSHIP')
    }
    const page = await fetchWithTimeout(watch.resident, watch.url)
    if (page.status < 200 || page.status > 299 || Buffer.byteLength(page.body) > config.maxPageBytes) {
      throw new DutyFeedError(`page watch ${JSON.stringify(watch.id)} received an unusable response`, 'DUTY_PAGE_FETCH')
    }
    const lines = pageLines(page, config.ignorePatterns)
    const hash = createHash('sha256').update(lines.join('\n')).digest('hex')
    const previous = state.lines
    const previousHash = state.hash
    state.lines = lines
    state.hash = hash
    if (previous === undefined || previousHash === hash) return
    const { added, removed } = diffLines(previous, lines)
    const carry = (values: string[]) => values.slice(0, config.maxChangedLines).map(line => line.slice(0, config.maxLineChars))
    const { trigger } = parser.page({
      source: config.instance,
      changeId: `${watch.id}:${hash.slice(0, 16)}`,
      url: watch.url,
      observedAt: clock.now().getTime(),
      data: {
        watch: watch.id,
        previousHash: previousHash ?? null,
        hash,
        added: carry(added),
        removed: carry(removed),
        addedCount: added.length,
        removedCount: removed.length,
      },
    })
    emit({ ...trigger, targets: [watch.resident] })
  }

  function arm(watch: ResolvedPageWatch, state: WatchState, emit: (event: TriggerEvent) => void, run: number): void {
    state.timer = clock.setTimeout(async () => {
      state.timer = undefined
      try {
        await check(watch, state, emit)
      } catch (error) {
        if (run === generation) report(error)
      }
      if (run === generation) arm(watch, state, emit, run)
    }, watch.intervalSeconds * 1000)
  }

  return {
    kind: 'page',
    describe: () => `Page watcher ${JSON.stringify(config.instance)}: ${config.watches.length} pages`,
    start(emit) {
      generation += 1
      controller = new AbortController()
      for (const watch of config.watches) {
        const state: WatchState = { lines: undefined, hash: undefined, timer: undefined }
        states.set(watch.id, state)
        arm(watch, state, emit, generation)
      }
      return () => {
        generation += 1
        controller.abort()
        for (const state of states.values()) if (state.timer !== undefined) clock.clearTimeout(state.timer)
        states.clear()
      }
    },
  }
}
