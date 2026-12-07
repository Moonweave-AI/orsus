/**
 * The catalog service: registered sources, shared refresh runs, and the last good snapshot.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/service
 */

import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import { CapabilityError, failureOf } from './errors.ts'
import type { CapabilityEntryId } from './ids.ts'
import { rankEntries } from './rank.ts'
import type {
  CapabilityCatalogService,
  CapabilityEntry,
  CapabilityQuery,
  CapabilitySnapshot,
  CapabilitySource,
  RankedCapability,
  RankingSettings,
  RejectedItem,
  SourceFailure,
  SourceReading,
  SourceReport,
} from './types.ts'

/** Validated settings of {@link CapabilityCatalog}. */
export interface CatalogSettings {
  /** Ranking weights and publisher trust. */
  readonly ranking: RankingSettings
  /** Milliseconds between scheduled refreshes. */
  readonly refreshIntervalMs: number
  /** Milliseconds one source read may last before it is aborted. */
  readonly sourceTimeoutMs: number
}

interface SourceState {
  /** The latest successful read, kept while later reads fail. */
  readonly last: { readonly reading: SourceReading; readonly readAt: number } | undefined
  /** Failure of the latest attempt; absent after a success. */
  readonly failure: SourceFailure | undefined
}

type ReadOutcome =
  | { readonly source: CapabilitySource; readonly reading: SourceReading }
  | { readonly source: CapabilitySource; readonly failure: SourceFailure }

function closedError(): CapabilityError {
  return new CapabilityError('The capability catalog is closed.', 'CAPABILITY_CLOSED')
}

/** Catalog over registered sources; owns the refresh timer and every read in flight. */
export class CapabilityCatalog implements CapabilityCatalogService {
  readonly #clock: Clock
  readonly #settings: CatalogSettings
  readonly #sources = new Map<string, CapabilitySource>()
  readonly #states = new Map<string, SourceState>()
  readonly #lifetime = new AbortController()
  #snapshot: CapabilitySnapshot
  #inflight: Promise<CapabilitySnapshot> | undefined
  #kickQueued = false
  #timer: TimerHandle | undefined
  #closed = false

  /**
   * @param clock - time source for timestamps, the refresh timer, and source timeouts.
   * @param settings - validated settings.
   */
  constructor(clock: Clock, settings: CatalogSettings) {
    this.#clock = clock
    this.#settings = settings
    this.#snapshot = { generation: 0, builtAt: clock.now().getTime(), entries: [], reports: [] }
  }

  /** Start the scheduled refresh; `dispose()` stops it. */
  start(): void {
    this.#timer = this.#clock.setInterval(() => { this.#background() }, this.#settings.refreshIntervalMs)
  }

  /**
   * Stop the timer, abort reads in flight, and wait until the running refresh has ended. Idempotent.
   * @returns a promise that resolves when no timer or read of this catalog remains.
   */
  async dispose(): Promise<void> {
    this.#closed = true
    if (this.#timer !== undefined) this.#clock.clearInterval(this.#timer)
    this.#timer = undefined
    this.#lifetime.abort(closedError())
    await Promise.allSettled([this.#inflight])
  }

  registerSource(source: CapabilitySource): () => void {
    if (this.#closed) throw closedError()
    if (this.#sources.has(source.name)) {
      throw new CapabilityError(`A capability source named "${source.name}" is registered already.`, 'CAPABILITY_SOURCE_DUPLICATE')
    }
    this.#sources.set(source.name, source)
    this.#rebuild()
    this.#queueKick()
    return () => {
      if (this.#sources.get(source.name) !== source) return
      this.#sources.delete(source.name)
      this.#states.delete(source.name)
      this.#rebuild()
    }
  }

  snapshot(): CapabilitySnapshot {
    return this.#snapshot
  }

  refresh(): Promise<CapabilitySnapshot> {
    if (this.#closed) return Promise.reject(closedError())
    this.#inflight ??= this.#chain()
    return this.#inflight
  }

  find(query: CapabilityQuery): readonly RankedCapability[] {
    return rankEntries(this.#snapshot.entries, query, this.#settings.ranking)
  }

  get(id: CapabilityEntryId): CapabilityEntry | undefined {
    return this.#snapshot.entries.find(entry => entry.id === id)
  }

  require(id: CapabilityEntryId): CapabilityEntry {
    const entry = this.get(id)
    if (entry === undefined) throw new CapabilityError(`No capability entry has the id ${id}.`, 'CAPABILITY_NOT_FOUND')
    return entry
  }

  /** Starts one background refresh after the current synchronous registrations, so a burst of sources shares one run. */
  #queueKick(): void {
    if (this.#kickQueued) return
    this.#kickQueued = true
    queueMicrotask(() => {
      this.#kickQueued = false
      if (!this.#closed && this.#inflight === undefined && this.#unread()) this.#background()
    })
  }

  /** Whether a registered source has not been read yet, so the running or next refresh must still cover it. */
  #unread(): boolean {
    return [...this.#sources.keys()].some(name => !this.#states.has(name))
  }

  #background(): void {
    this.refresh().catch(() => {
      // Only CAPABILITY_CLOSED rejects a refresh: disposal ended the run and nothing is left to report.
    })
  }

  async #chain(): Promise<CapabilitySnapshot> {
    try {
      do {
        await this.#runOnce()
      } while (this.#unread())
      return this.#snapshot
    } finally {
      this.#inflight = undefined
    }
  }

  async #runOnce(): Promise<void> {
    const outcomes = await Promise.all([...this.#sources.values()].map(source => this.#readOne(source)))
    if (this.#closed) throw closedError()
    const readAt = this.#clock.now().getTime()
    for (const outcome of outcomes) {
      const name = outcome.source.name
      if (this.#sources.get(name) !== outcome.source) continue
      const previous = this.#states.get(name)
      this.#states.set(name, 'reading' in outcome
        ? { last: { reading: outcome.reading, readAt }, failure: undefined }
        : { last: previous?.last, failure: outcome.failure })
    }
    this.#rebuild()
  }

  async #readOne(source: CapabilitySource): Promise<ReadOutcome> {
    const timeout = new AbortController()
    const signal = AbortSignal.any([this.#lifetime.signal, timeout.signal])
    const timer = this.#clock.setTimeout(() => {
      timeout.abort(new CapabilityError(`Capability source "${source.name}" did not finish in time.`, 'CAPABILITY_SOURCE_TIMEOUT'))
    }, this.#settings.sourceTimeoutMs)
    const aborted = Promise.withResolvers<{ readonly reason: unknown }>()
    const onAbort = (): void => { aborted.resolve({ reason: signal.reason }) }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      signal.throwIfAborted()
      const outcome = await Promise.race([source.read(signal).then(reading => ({ reading })), aborted.promise])
      return 'reading' in outcome ? { source, reading: outcome.reading } : { source, failure: failureOf(source.name, outcome.reason) }
    } catch (error: unknown) {
      return { source, failure: failureOf(source.name, error) }
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.#clock.clearTimeout(timer)
    }
  }

  #rebuild(): void {
    const entries = new Map<CapabilityEntryId, { entry: CapabilityEntry; source: string }>()
    const reports: SourceReport[] = []
    for (const [name] of this.#sources) {
      const state = this.#states.get(name)
      if (state?.last === undefined) {
        reports.push({
          source: name,
          status: state?.failure === undefined ? 'pending' : 'failed',
          entries: 0,
          rejected: [],
          ...state?.failure === undefined ? {} : { failure: state.failure },
          stale: false,
        })
        continue
      }
      const rejected: RejectedItem[] = [...state.last.reading.rejected]
      let accepted = 0
      for (const entry of state.last.reading.entries) {
        const kept = entries.get(entry.id)
        if (kept === undefined) {
          entries.set(entry.id, { entry, source: name })
          accepted += 1
        } else {
          rejected.push({ item: entry.id, reason: `duplicate id; the entry of source "${kept.source}" is kept` })
        }
      }
      reports.push({
        source: name,
        status: state.failure === undefined ? 'ok' : 'failed',
        entries: accepted,
        rejected,
        ...state.failure === undefined ? {} : { failure: state.failure },
        stale: state.failure !== undefined,
        readAt: state.last.readAt,
      })
    }
    this.#snapshot = {
      generation: this.#snapshot.generation + 1,
      builtAt: this.#clock.now().getTime(),
      entries: [...entries.values()].map(kept => kept.entry).sort((a, b) => (a.id < b.id ? -1 : 1)),
      reports,
    }
  }
}
