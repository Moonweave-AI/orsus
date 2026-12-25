/** Named transcription providers with disposable registration and explicit routing. */
import { Context, Service, type Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
// Type-only: the `settings` service that persists `configure()` into this plugin's profile entry, and the Loader's
// entry and `loader/volatile-update` merges.
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/cordis-plugin-loader'
import type {
  SpeechPreparationOptions,
  SpeechProvider,
  SpeechProviderId,
  SpeechProviderInfo,
  SpeechRequest,
  SpeechSelectionPatch,
  SpeechSnapshot,
  SpeechSpec,
  SpeechStream,
  SpeechStreamEvent,
  SpeechStreamRequest,
  SpeechStreamSpec,
  Transcript,
} from './types.ts'

export type * from './types.ts'
export { classifyDownloadFailure, orderSourceUrls } from './download.ts'
export {
  isSettledPreparationPhase,
  SpeechPreparationProgress,
  type SpeechPreparationPlan,
  type SteppedSpeechPreparationState,
} from './preparation.ts'
export {
  FakeSpeechStreamProvider,
  type FakeSpeechStreamController,
  type FakeSpeechStreamCue,
  type FakeSpeechStreamOptions,
} from './fake-stream.ts'

const SUPPORTED_SAMPLE_RATES: ReadonlySet<number> = new Set([16000, 24000, 48000])

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Experimental speech recognition provider registry. */
    speechToText: SpeechToText
  }
}

/** Live selection read before a transcription starts; `configure()` writes it through the profile. */
export interface Config {
  /** Registered provider selected when the caller omits an id. */
  defaultProvider: Volatile<string>
  /** Provider language hint selected when the caller omits one. */
  language: Volatile<string>
}

interface TrackedStream {
  dispose(): Promise<void>
}

interface Registration {
  readonly provider: SpeechProvider
  readonly lifetime: AbortController
  readonly pending: Set<Promise<Transcript>>
  readonly streams: Set<TrackedStream>
  readonly unsubscribe: () => void
}

/** Registry shared by all transcription consumers in one Host composition. */
export default class SpeechToText extends Service {
  static Config = z.object({
    defaultProvider: z.string().min(1).required().volatile(),
    language: z.string().min(1).default('auto').volatile(),
  })

  private readonly providers = new Map<SpeechProviderId, Registration>()
  private readonly listeners = new Set<() => void>()
  private readonly lifetime = new AbortController()
  /** Profile-local entry id used by Settings; absent when the plugin was mounted without Loader. */
  private readonly entryId: string | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'speechToText')
    this.entryId = ctx.fiber.entry?.options.id
    ctx.on('loader/volatile-update', () => { this.changed() })
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('Speech service disposed'))
      await Promise.all([...this.providers.values()].map(registration => this.remove(registration)))
      this.listeners.clear()
    })
  }

  /**
   * Register one recognizer; duplicate ids fail without replacing the original.
   * @param provider - recognizer owned by the contributing fiber.
   * @returns idempotent disposer which rejects admission, cancels, and joins accepted work.
   */
  register(provider: SpeechProvider): () => Promise<void> {
    this.lifetime.signal.throwIfAborted()
    if (this.providers.has(provider.info.id)) throw new Error(`Speech provider already registered: ${provider.info.id}`)
    const registration: Registration = { provider, lifetime: new AbortController(), pending: new Set(), streams: new Set(),
      unsubscribe: provider.preparation?.subscribe(() => { this.changed() }) ?? (() => {}) }
    this.providers.set(provider.info.id, registration)
    this.changed()
    return async () => { await this.remove(registration) }
  }

  private async remove(registration: Registration): Promise<void> {
    if (this.providers.get(registration.provider.info.id) !== registration) return
    this.providers.delete(registration.provider.info.id)
    registration.unsubscribe()
    this.changed()
    registration.lifetime.abort(new Error('Speech provider unloaded'))
    await Promise.allSettled([
      ...registration.pending,
      ...[...registration.streams].map(stream => stream.dispose()),
    ])
  }

  /**
   * Read the current recognizer roster.
   * @returns available provider facts in registration order.
   */
  listProviders(): readonly SpeechProviderInfo[] {
    return [...this.providers.values()].map(({ provider }) => provider.info)
  }

  private changed(): void { for (const listener of this.listeners) listener() }

  /**
   * Observe complete readiness snapshots; a slow reader coalesces intermediate progress.
   * @param caller - observer lifetime, independent of any preparation task.
   * @returns an initial snapshot followed by the latest provider states.
   */
  async *follow(caller: AbortSignal): AsyncIterable<SpeechSnapshot> {
    const signal = AbortSignal.any([caller, this.lifetime.signal])
    signal.throwIfAborted()
    let wake = Promise.withResolvers<undefined>()
    let changed = true
    const aborted = (): boolean => signal.aborted
    const notify = (): void => { changed = true; wake.resolve(undefined) }
    this.listeners.add(notify)
    signal.addEventListener('abort', notify, { once: true })
    try {
      while (!aborted()) {
        if (!changed) await wake.promise
        if (aborted()) break
        wake = Promise.withResolvers<undefined>(); changed = false
        yield this.snapshot()
      }
    } finally {
      this.listeners.delete(notify)
      signal.removeEventListener('abort', notify)
    }
  }

  /**
   * Read provider readiness and current user preferences together.
   * @returns one detached complete observation.
   */
  snapshot(): SpeechSnapshot {
    return { providers: [...this.providers.values()].map(({ provider }) => ({ ...provider.info,
      preparation: provider.preparation?.snapshot() ?? { phase: 'ready' },
    })), selection: { providerId: this.config.defaultProvider.get() as SpeechProviderId, language: this.config.language.get() } }
  }

  /**
   * Persist changed selection fields into this plugin's profile entry; the resulting language must be accepted by the selected provider.
   * @param patch - explicit provider or language changes.
   * @returns after the profile write and the live update it applies.
   */
  async configure(patch: SpeechSelectionPatch): Promise<void> {
    const settings = this.ctx.get('settings')
    const entry = this.entryId
    if (settings === undefined || entry === undefined) throw new Error('Speech selection requires the settings service and a profile entry')
    const id = patch.providerId ?? this.config.defaultProvider.get() as SpeechProviderId
    this.selectedProvider(id, patch.language ?? this.config.language.get())
    await settings.update(entry, { ...patch.providerId === undefined ? {} : { defaultProvider: patch.providerId },
      ...patch.language === undefined ? {} : { language: patch.language } })
  }

  private selectedProvider(id: SpeechProviderId, language: string): SpeechProvider {
    const registration = this.providers.get(id)
    if (!registration) throw new Error(`Speech provider is unavailable: ${id}`)
    if (!registration.provider.info.languages.includes(language)) {
      throw new Error(`Speech provider ${id} does not support language: ${language}`)
    }
    return registration.provider
  }

  /**
   * Start or join provider-owned preparation.
   * @param id - exact registered provider identity.
   * @param options - task-local source selection validated by the provider.
   */
  prepare(id: SpeechProviderId, options?: SpeechPreparationOptions): void {
    const registration = this.providers.get(id)
    if (!registration) throw new Error(`Speech provider is unavailable: ${id}`)
    registration.provider.preparation?.prepare(options)
  }

  /**
   * Explicitly cancel provider preparation without tying it to a browser connection.
   * @param id - exact registered provider identity.
   * @returns after the preparation task settles.
   */
  async cancelPreparation(id: SpeechProviderId): Promise<void> {
    const registration = this.providers.get(id)
    if (!registration) throw new Error(`Speech provider is unavailable: ${id}`)
    await registration.provider.preparation?.cancel()
  }

  /**
   * Apply composition defaults and capture the selected provider. Missing providers and unsupported languages fail explicitly.
   * @param request - complete recording and optional selection.
   * @returns provider-pinned input for transcribe().
   */
  resolve(request: SpeechRequest): SpeechSpec {
    const id = request.providerId ?? this.config.defaultProvider.get() as SpeechProviderId
    const language = request.language ?? this.config.language.get()
    return { provider: this.selectedProvider(id, language), audio: request.audio, language }
  }

  /**
   * Execute exactly the resolved provider; no fallback sends audio elsewhere.
   * @param spec - resolved input; a withdrawn or replaced registration is rejected.
   * @param signal - caller cancellation.
   * @returns final transcript after provider settlement.
   */
  async transcribe(spec: SpeechSpec, signal: AbortSignal): Promise<Transcript> {
    signal.throwIfAborted()
    const registration = this.providers.get(spec.provider.info.id)
    if (registration?.provider !== spec.provider) throw new Error('Resolved speech provider is no longer registered')
    const combined = AbortSignal.any([signal, registration.lifetime.signal])
    const pending = Promise.resolve().then(() => {
      combined.throwIfAborted()
      return spec.provider.transcribe({ audio: spec.audio, language: spec.language }, combined)
    })
    registration.pending.add(pending)
    try {
      const result = await pending
      combined.throwIfAborted()
      return result
    } finally {
      registration.pending.delete(pending)
    }
  }

  /**
   * Apply composition defaults and capture the selected provider for real-time streaming.
   * Missing providers, unsupported languages, invalid sample rates, and non-streaming providers fail explicitly.
   * @param request - stream sample rate and optional provider/language selection.
   * @returns provider-pinned input for openStream().
   */
  resolveStream(request: SpeechStreamRequest): SpeechStreamSpec {
    if (!SUPPORTED_SAMPLE_RATES.has(request.sampleRate)) {
      throw new Error(`Unsupported speech stream sample rate: ${request.sampleRate}`)
    }
    const id = request.providerId ?? this.config.defaultProvider.get() as SpeechProviderId
    const language = request.language ?? this.config.language.get()
    const provider = this.selectedProvider(id, language)
    if (provider.openStream === undefined) {
      throw new Error(`Speech provider ${id} does not support streaming`)
    }
    return { provider, language, sampleRate: request.sampleRate }
  }

  /**
   * Open a real-time speech recognition stream on the resolved provider without fallback.
   * Provider removal or service disposal aborts and awaits clean teardown of every live stream.
   * @param specOrRequest - pre-resolved stream spec or raw stream request resolved via resolveStream().
   * @param signal - optional caller cancellation signal combined with the provider's lifetime.
   * @returns disposable live speech stream.
   */
  openStream(specOrRequest: SpeechStreamSpec | SpeechStreamRequest, signal?: AbortSignal): SpeechStream {
    signal?.throwIfAborted()
    const spec = 'provider' in specOrRequest ? specOrRequest : this.resolveStream(specOrRequest)
    if (!SUPPORTED_SAMPLE_RATES.has(spec.sampleRate)) {
      throw new Error(`Unsupported speech stream sample rate: ${spec.sampleRate}`)
    }
    const registration = this.providers.get(spec.provider.info.id)
    if (registration?.provider !== spec.provider) throw new Error('Resolved speech provider is no longer registered')
    if (spec.provider.openStream === undefined) {
      throw new Error(`Speech provider ${spec.provider.info.id} does not support streaming`)
    }
    const combined = signal === undefined
      ? registration.lifetime.signal
      : AbortSignal.any([signal, registration.lifetime.signal])
    combined.throwIfAborted()
    const raw = spec.provider.openStream({ language: spec.language, sampleRate: spec.sampleRate }, combined)
    let disposal: Promise<void> | undefined
    const dispose = (): Promise<void> => {
      disposal ??= Promise.resolve()
        .then(() => raw[Symbol.asyncDispose]())
        .finally(() => { registration.streams.delete(tracked) })
      return disposal
    }
    const tracked: TrackedStream = { dispose }
    registration.streams.add(tracked)
    const results: AsyncIterable<SpeechStreamEvent> = {
      [Symbol.asyncIterator](): AsyncIterator<SpeechStreamEvent> {
        const inner = raw.results[Symbol.asyncIterator]()
        let closed = false
        const close = async (): Promise<void> => {
          if (closed) return
          closed = true
          await dispose()
        }
        return {
          async next(): Promise<IteratorResult<SpeechStreamEvent>> {
            try {
              const step = await inner.next()
              if (step.done === true) await close()
              return step
            } catch (error) {
              await close()
              throw error
            }
          },
          async return(): Promise<IteratorResult<SpeechStreamEvent>> {
            try {
              if (inner.return !== undefined) await inner.return()
            } finally {
              await close()
            }
            return { done: true, value: undefined }
          },
          async throw(error?: unknown): Promise<IteratorResult<SpeechStreamEvent>> {
            try {
              if (inner.throw !== undefined) return await inner.throw(error)
              throw error
            } finally {
              await close()
            }
          },
        }
      },
    }
    return {
      push(frame: Int16Array): void {
        combined.throwIfAborted()
        raw.push(frame)
      },
      finish(): void {
        combined.throwIfAborted()
        raw.finish()
      },
      results,
      [Symbol.asyncDispose](): Promise<void> {
        return dispose()
      },
    }
  }
}
