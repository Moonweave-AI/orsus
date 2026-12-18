/** Local sherpa-onnx-node bilingual Zipformer streaming recognizer + Silero VAD provider with SpeechPreparation. */
import { createRequire } from 'node:module'
import type {
  SpeechInput,
  SpeechPreparation,
  SpeechPreparationOptions,
  SpeechPreparationState,
  SpeechPreparationStep,
  SpeechPreparationStepKind,
  SpeechProvider,
  SpeechProviderInfo,
  SpeechStream,
  SpeechStreamInput,
  Transcript,
} from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { deadline } from '@moonweaveai/orsus-timeout'
import type { ResolvedConfig } from './config.ts'
import { transcribeWaveOverStream } from './event-queue.ts'
import {
  inspectModels,
  loadModelManifest,
  prepareModels,
  removeModels,
  SpeechStreamDownloadError,
  type LocalModelPaths,
  type StreamingModelManifest,
} from './manifest.ts'
import {
  VadSpeechStream,
  type StreamingDecoderSession,
  type StreamingRecognizerBackend,
  type StreamingVadSession,
} from './vad-stream.ts'

const LOCAL_LANGUAGES = ['auto', 'zh', 'en'] as const
/** Silero VAD v4/v5 fixed frame size at 16 kHz (32 ms per window). */
const SILERO_WINDOW_SAMPLES = 512
const SAMPLE_RATE = 16000
/** The pinned encoder consumes 32 feature frames with a 10 ms frame shift. */
const ZIPFORMER_CHUNK_SAMPLES = 32 * (SAMPLE_RATE / 100)
/** Approximate on-disk and in-memory footprint estimates for Zipformer and Silero VAD. */
const ESTIMATED_DISK_BYTES = 230_000_000
const ESTIMATED_MEMORY_BYTES = 350_000_000

interface SherpaOnlineStream {
  acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void
  inputFinished(): void
  setOption?(key: string, value: string): void
}

interface SherpaOnlineRecognizer {
  createStream(): SherpaOnlineStream
  isReady(stream: SherpaOnlineStream): boolean
  decode(stream: SherpaOnlineStream): void
  isEndpoint(stream: SherpaOnlineStream): boolean
  getResult(stream: SherpaOnlineStream): { text: string }
}

interface SherpaVad {
  acceptWaveform(samples: Float32Array): void
  isEmpty(): boolean
  isDetected(): boolean
  pop(): void
  reset(): void
}

interface OfflineStream {
  acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void
}

interface OfflineRecognizer {
  createStream(): OfflineStream
  decodeAsync(stream: OfflineStream): Promise<{ text: string }>
}

interface SherpaModule {
  OfflineRecognizer: { createAsync(config: object): Promise<OfflineRecognizer> }
  OnlineRecognizer: new (config: object) => SherpaOnlineRecognizer
  Vad: new (config: object, bufferSeconds: number) => SherpaVad
}

/** Optional test and deployment hooks for {@link LocalStreamingSpeechProvider}. */
export interface LocalStreamingProviderOptions {
  /** Override the bundled pinned model manifest (for loopback HTTP preparation tests). */
  readonly manifest?: StreamingModelManifest
  /** Override native `sherpa-onnx-node` loading once model files are verified on disk. */
  readonly backendFactory?: (paths: LocalModelPaths, config: ResolvedConfig) => StreamingRecognizerBackend
  /** Supply a pre-built in-memory streaming backend (marks provider immediately ready without disk models). */
  readonly prebuiltBackend?: StreamingRecognizerBackend
}

/**
 * Create a real native `sherpa-onnx-node` `OnlineRecognizer` + Silero `Vad` streaming backend.
 * Call only after model files are verified on disk; never call during plugin activation.
 * @param paths - verified filesystem paths for transducer encoder, decoder, joiner, tokens, and Silero VAD.
 * @param config - validated runtime threading and VAD settings.
 * @returns streaming recognizer backend backed by ONNX Runtime CPU execution.
 */
export function createSherpaStreamingBackend(
  paths: LocalModelPaths,
  config: ResolvedConfig,
): StreamingRecognizerBackend {
  // sherpa-onnx-node publishes a CommonJS Node-API binding without TypeScript declarations.
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaModule
  const recognizer = new sherpa.OnlineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: paths.encoder,
        decoder: paths.decoder,
        joiner: paths.joiner,
      },
      tokens: paths.tokens,
      numThreads: config.threads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: config.decoderPaths === 1 ? 'greedy_search' : 'modified_beam_search',
    maxActivePaths: config.decoderPaths,
    enableEndpoint: 1,
    rule1MinTrailingSilence: Math.max(config.endpointSilenceMs / 1000, 0.2),
    rule2MinTrailingSilence: Math.max(config.endpointSilenceMs / 1000, 0.2),
    rule3MinUtteranceLength: Math.max(config.maxSpeechDurationMs / 1000, 1),
  })
  const vadConfig = {
    sileroVad: {
      model: paths.vad,
      threshold: config.vadThreshold,
      // VadSpeechStream owns both duration thresholds. Silero evaluates one window at a time.
      minSilenceDuration: SILERO_WINDOW_SAMPLES / SAMPLE_RATE,
      minSpeechDuration: SILERO_WINDOW_SAMPLES / SAMPLE_RATE,
      maxSpeechDuration: config.maxSpeechDurationMs / 1000,
      windowSize: SILERO_WINDOW_SAMPLES,
    },
    sampleRate: SAMPLE_RATE,
    numThreads: config.threads,
    provider: 'cpu',
    debug: 0,
  }
  const files = paths.finalRecognizer
  let loaded: { language: SpeechStreamInput['language']; model: Promise<OfflineRecognizer> } | undefined
  const recognizeFinal = files === undefined ? undefined : async (language: SpeechStreamInput['language'], samples: Float32Array) => {
    if (loaded?.language !== language) {
      const model = sherpa.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
        modelConfig: {
          senseVoice: { model: files.model, language, useInverseTextNormalization: 1 },
          tokens: files.tokens, numThreads: config.threads, provider: 'cpu', debug: 0,
        },
      })
      loaded = { language, model }
      void model.catch(() => { if (loaded?.model === model) loaded = undefined })
    }
    const offline = await loaded.model
    const utterance = offline.createStream()
    utterance.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
    return (await offline.decodeAsync(utterance)).text
  }
  const silence = new Float32Array(ZIPFORMER_CHUNK_SAMPLES)
  const bufferSeconds = Math.max(config.vadBufferSeconds, config.maxSpeechDurationMs / 1000 + 1)

  return {
    createSession(input: SpeechStreamInput): { readonly vad: StreamingVadSession; readonly decoder: StreamingDecoderSession } {
      const nativeVad = new sherpa.Vad(vadConfig, bufferSeconds)
      let pending = new Float32Array(0)
      const leadIn = new Float32Array(ZIPFORMER_CHUNK_SAMPLES)
      let retained = 0
      let stream: SherpaOnlineStream | undefined
      let chunks: Float32Array[] = []

      function openUtterance(): SherpaOnlineStream {
        const next = recognizer.createStream()
        if (input.language !== 'auto') next.setOption?.('language', input.language)
        next.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: silence })
        if (retained > 0) {
          const onset = leadIn.slice(-retained)
          next.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: onset })
          if (recognizeFinal !== undefined) chunks.push(onset)
        }
        return next
      }

      const vad: StreamingVadSession = {
        process(samples: Float32Array): boolean {
          const combined = new Float32Array(pending.length + samples.length)
          combined.set(pending)
          combined.set(samples, pending.length)
          let offset = 0
          while (offset + SILERO_WINDOW_SAMPLES <= combined.length) {
            nativeVad.acceptWaveform(combined.subarray(offset, offset + SILERO_WINDOW_SAMPLES))
            while (!nativeVad.isEmpty()) nativeVad.pop()
            offset += SILERO_WINDOW_SAMPLES
          }
          pending = combined.slice(offset)
          const detected = nativeVad.isDetected()
          if (!detected && stream === undefined) {
            // Keep one encoder chunk before Silero confirms speech so the first syllable survives.
            const tail = samples.subarray(-leadIn.length)
            leadIn.copyWithin(0, tail.length)
            leadIn.set(tail, leadIn.length - tail.length)
            retained = Math.min(leadIn.length, retained + tail.length)
          }
          return detected
        },
        reset(): void {
          pending = new Float32Array(0)
          retained = 0
          nativeVad.reset()
        },
      }

      const decoder: StreamingDecoderSession = {
        acceptWaveform(samples: Float32Array): void {
          stream ??= openUtterance()
          if (recognizeFinal !== undefined) chunks.push(samples)
          stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples })
        },
        inputFinished(): void {
          if (stream === undefined) return
          // Supply the incomplete chunk and its right context even on immediate push-to-talk release.
          stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: silence })
          stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: silence })
          stream.inputFinished()
        },
        decode(): { readonly text: string; readonly isEndpoint: boolean } {
          if (stream === undefined) return { text: '', isEndpoint: false }
          while (recognizer.isReady(stream)) {
            recognizer.decode(stream)
          }
          return {
            text: recognizer.getResult(stream).text.trim(),
            isEndpoint: recognizer.isEndpoint(stream),
          }
        },
        ...(recognizeFinal === undefined ? {} : {
          finalPass() {
            const samples = new Float32Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
            let offset = 0
            for (const chunk of chunks) {
              samples.set(chunk, offset)
              offset += chunk.length
            }
            return () => recognizeFinal(input.language, samples)
          },
        }),
        reset(): void {
          chunks = []
          stream = undefined
        },
      }

      return { vad, decoder }
    },
  }
}

/**
 * Local bilingual Chinese-English streaming provider owning disk-only boot inspection,
 * on-demand checksummed model downloads, lazy ONNX loading, and bounded concurrent streams.
 */
export class LocalStreamingSpeechProvider implements SpeechProvider, SpeechPreparation {
  /** Public provider metadata advertising local streaming support and available download origins. */
  readonly info: SpeechProviderInfo
  /** Preparation controller exposed on the registered provider. */
  readonly preparation: SpeechPreparation

  private readonly manifest: StreamingModelManifest
  private readonly backendFactory: (paths: LocalModelPaths, config: ResolvedConfig) => StreamingRecognizerBackend
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<() => void>()
  private state: SpeechPreparationState & { readonly steps: readonly SpeechPreparationStep[] }
  private cachedPaths: LocalModelPaths | undefined
  private backend: StreamingRecognizerBackend | undefined
  private preparing: {
    readonly abort: AbortController
    settled: Promise<void>
    completed: boolean
    readonly downloadSource: string | undefined
  } | undefined
  private lastProgressAt = 0
  private activeStreams = 0

  constructor(private readonly config: ResolvedConfig, options: LocalStreamingProviderOptions = {}) {
    this.manifest = options.manifest ?? loadModelManifest()
    this.backendFactory = options.backendFactory ?? createSherpaStreamingBackend
    this.backend = options.prebuiltBackend
    this.preparation = this
    const final = config.refineFinals && config.modelDirectory === undefined ? this.manifest.finalRecognizer : undefined
    const finalBytes = final === undefined ? 0 : final.model.bytes + final.tokens.bytes
    this.info = {
      id: config.localProviderId,
      name: 'Zipformer Bilingual Streaming',
      location: 'host-local',
      languages: LOCAL_LANGUAGES,
      streaming: true,
      downloadSources: config.downloadSources,
      setupEstimate: {
        recommendedDiskBytes: ESTIMATED_DISK_BYTES + finalBytes,
        expectedMemoryBytes: ESTIMATED_MEMORY_BYTES + finalBytes,
        minimumMinutes: 1,
        maximumMinutes: 5,
      },
    }
    const kinds: SpeechPreparationStepKind[] = ['check']
    if (config.modelDirectory === undefined) kinds.push('model')
    if (config.vadModelPath === undefined) kinds.push('vad')
    kinds.push('verify', 'load')
    this.state = options.prebuiltBackend !== undefined
      ? { phase: 'ready', steps: kinds.map(kind => ({ kind, status: 'complete' })) }
      : { phase: 'unprepared', steps: kinds.map(kind => ({ kind, status: 'pending' })) }
  }

  /**
   * Read the latest Host-owned preparation state snapshot.
   * @returns current preparation state including ordered step statuses.
   */
  snapshot(): SpeechPreparationState {
    return this.state
  }

  /**
   * Observe preparation state changes.
   * @param listener - invalidation callback invoked when state transitions.
   * @returns subscription disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Inspect disk caches on activation without downloading files or loading ONNX weights. */
  inspect(): void {
    if (this.backend !== undefined) return
    this.startTask(async (signal) => {
      using inspection = deadline(signal, this.config.prepareTimeoutMs, 'SPEECH_STREAM_PREPARE_TIMEOUT')
      this.publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
      const paths = await inspectModels(this.config, inspection.signal, this.manifest)
      inspection.signal.throwIfAborted()
      this.cachedPaths = paths
      this.publish({
        phase: paths !== undefined ? 'standby' : 'unprepared',
        steps: this.state.steps.map(({ kind }) => ({
          kind,
          status: kind === 'check' || (paths !== undefined && kind !== 'load') ? 'complete' : 'pending',
        })),
      })
    })
  }

  /**
   * Start or join an on-demand preparation task downloading missing verified models and loading the streaming engine.
   * @param options - optional manual origin choice validated against configured `downloadSources`.
   */
  prepare(options: SpeechPreparationOptions = {}): void {
    const source = options.downloadSource
    if (source !== undefined && !this.config.downloadSources.includes(source)) {
      throw new Error('Speech download source is unavailable')
    }
    this.startTask(async (signal) => {
      using setup = deadline(signal, this.config.prepareTimeoutMs, 'SPEECH_STREAM_PREPARE_TIMEOUT')
      const hadCache = this.cachedPaths !== undefined
      if (!hadCache) this.publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
      const paths = this.cachedPaths ?? await prepareModels(
        this.config,
        setup.signal,
        (state) => { this.publish(state) },
        { ...(source === undefined ? {} : { downloadSource: source }), manifest: this.manifest },
      )
      this.cachedPaths = paths
      setup.signal.throwIfAborted()
      this.publish({ phase: hadCache ? 'waking' : 'loading', step: 'load', startedAt: Date.now() })
      this.backend = this.backendFactory(paths, this.config)
      this.publish({ phase: 'ready' })
    }, source)
  }

  /**
   * Cancel active preparation; completed readiness is preserved.
   * @returns after queued or in-flight preparation settles.
   */
  async cancel(): Promise<void> {
    const task = this.preparing
    if (task === undefined) return
    if (!task.completed) {
      this.publish({ phase: 'cancelling', startedAt: Date.now() })
      task.abort.abort(new Error('Speech preparation cancelled'))
    }
    await task.settled
  }

  /**
   * Cancel any active preparation, unload the native backend, and remove all managed model files and `.part` caches.
   * @returns after disk cleanup completes and readiness returns to `unprepared`.
   */
  async removeModels(): Promise<void> {
    await this.cancel()
    this.backend = undefined
    this.cachedPaths = undefined
    await removeModels(this.config, this.manifest)
    this.publish({
      phase: 'unprepared',
      steps: this.state.steps.map(({ kind }) => ({ kind, status: 'pending' })),
    })
  }

  /**
   * Open one real-time local streaming recognition session using the prepared or cached streaming backend.
   * Opening a stream never downloads models. A failed open leaves the concurrency slot free for a retry.
   * @param input - resolved language hint and PCM-16 mono sample rate (`16000`, `24000`, or `48000` Hz).
   * @param signal - caller or registration cancellation signal.
   * @returns disposable live {@link SpeechStream}.
   */
  openStream(input: SpeechStreamInput, signal: AbortSignal): SpeechStream {
    this.lifetime.signal.throwIfAborted()
    signal.throwIfAborted()
    if (this.activeStreams >= this.config.maxLocalStreams) {
      throw new Error(`Local streaming speech concurrency limit reached (${this.config.maxLocalStreams})`)
    }
    const backend = this.ensureReadyBackend()
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    const stream = new VadSpeechStream(input, this.config, backend, combined, () => {
      this.activeStreams--
    })
    this.activeStreams++
    return stream
  }

  /**
   * Recognize one complete 16 kHz mono PCM16 WAV recording through the streaming VAD + transducer pipeline.
   * Audio remains strictly in memory and is never persisted to disk.
   * @param input - complete canonical WAV recording and language hint.
   * @param signal - caller or registration cancellation signal.
   * @returns final transcript text and measured durations.
   */
  async transcribe(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    return await transcribeWaveOverStream(
      (streamInput, streamSignal) => this.openStream(streamInput, streamSignal),
      input,
      this.config.maxAudioSeconds,
      signal,
    )
  }

  /**
   * Dispose the provider, aborting active streams and settling any pending preparation.
   * @returns after preparation work settles and resources are released.
   */
  async dispose(): Promise<void> {
    this.listeners.clear()
    this.lifetime.abort(new Error('Local streaming speech provider disposed'))
    await this.preparing?.settled
    this.backend = undefined
  }

  private ensureReadyBackend(): StreamingRecognizerBackend {
    if (this.backend !== undefined) return this.backend
    if (this.cachedPaths !== undefined && this.state.phase === 'standby') {
      this.publish({ phase: 'waking', step: 'load', startedAt: Date.now() })
      try {
        this.backend = this.backendFactory(this.cachedPaths, this.config)
        this.publish({ phase: 'ready' })
        return this.backend
      } catch (error) {
        this.publish({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
        throw error
      }
    }
    throw new Error('Prepare the local streaming speech provider before opening a stream')
  }

  private startTask(run: (signal: AbortSignal) => Promise<void>, downloadSource?: string): void {
    if (this.preparing !== undefined && this.preparing.downloadSource !== downloadSource) {
      throw new Error('Cancel preparation before changing its download source')
    }
    if (this.preparing !== undefined || this.backend !== undefined) return
    this.lifetime.signal.throwIfAborted()
    const abort = new AbortController()
    const combined = AbortSignal.any([abort.signal, this.lifetime.signal])
    const task = { abort, settled: Promise.resolve(), completed: false, downloadSource }
    this.preparing = task
    task.settled = run(combined)
      .catch((error: unknown) => {
        if (this.lifetime.signal.aborted) return
        this.publish(abort.signal.aborted
          ? { phase: 'cancelled' }
          : {
            phase: 'failed',
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof SpeechStreamDownloadError ? { download: error.download } : {}),
          })
      })
      .finally(() => {
        if (this.preparing === task) this.preparing = undefined
      })
  }

  private publish(state: SpeechPreparationState): void {
    if (this.preparing !== undefined && ['ready', 'standby', 'unprepared', 'failed', 'cancelled'].includes(state.phase)) {
      this.preparing.completed = true
    }
    const previous = this.state
    const steps = state.steps ?? previous.steps.map((item): SpeechPreparationStep => {
      if (state.phase === 'ready') return { ...item, status: 'complete' }
      if (state.step === 'check' && item.kind !== 'check') return { kind: item.kind, status: 'pending' }
      if (state.step === item.kind) {
        return item.status === 'running' ? item : { kind: item.kind, status: 'running', startedAt: Date.now() }
      }
      if (item.status !== 'running') return item
      if (state.phase === 'standby') return { ...item, status: 'cancelled' }
      if (state.phase === 'failed' || state.phase === 'cancelled') return { ...item, status: state.phase }
      return state.step === undefined ? item : { ...item, status: 'complete' }
    })
    this.state = { ...state, steps }
    const now = performance.now()
    if (
      state.phase === 'downloading'
      && previous.phase === 'downloading'
      && state.resource === previous.resource
      && state.completedBytes !== state.totalBytes
      && now - this.lastProgressAt < this.config.progressIntervalMs
    ) {
      return
    }
    this.lastProgressAt = now
    for (const listener of this.listeners) listener()
  }
}
