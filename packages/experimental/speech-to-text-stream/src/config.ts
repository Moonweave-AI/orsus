/** Deployment configuration and explicit validation for local and cloud streaming STT. */
import { isAbsolute } from 'node:path'
import z from '@moonweaveai/schemastery'
import { credentialRef, isCredentialRefName, type CredentialRef } from '@moonweaveai/orsus-credentials'
import type { SpeechProviderId } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'

const ORIGIN_PATTERN = /^https?:\/\/[^/\s?#@]+\/?$/

/** Configurable deployment settings for local streaming Zipformer+VAD and opt-in cloud realtime STT. */
export interface Config {
  /** Absolute root directory for downloaded and verified streaming model caches. */
  dataRoot: string
  /** Registered provider id for the local streaming recognizer. */
  localProviderId: string
  /** Registered provider id for the opt-in cloud realtime WebSocket recognizer. */
  cloudProviderId: string
  /** Whether to register the opt-in cloud realtime streaming provider. */
  enableCloudProvider: boolean
  /** Credential reference name resolved through `ctx.credentials` for cloud realtime authentication. */
  cloudCredentialName: string
  /** WebSocket URL for cloud realtime transcription sessions. */
  cloudRealtimeUrl: string
  /** Transcription model identifier sent in cloud realtime session updates. */
  cloudModel: string
  /** Continuous trailing silence window in milliseconds before endpointing a spoken utterance. */
  endpointSilenceMs: number
  /** Voice activity probability threshold in `[0, 1]`. */
  vadThreshold: number
  /** Minimum contiguous speech onset duration in milliseconds required before emitting `speech-start`. */
  minSpeechDurationMs: number
  /** Minimum audio interval in milliseconds between progressive `partial` updates. */
  partialEmitIntervalMs: number
  /** Intra-operation CPU threads allocated to local ONNX inference. */
  threads: number
  /** Local transducer hypotheses per frame. One selects greedy decoding. */
  decoderPaths: number
  /** Use the verified offline recognizer for complete utterances on managed installations. */
  refineFinals: boolean
  /** Candidate Hugging Face-compatible model download origins compared before each missing download. */
  modelOrigins: string[]
  /** Optional explicit download origin pinning downloads without probing or fallback. */
  modelOrigin?: string | undefined
  /** Maximum mono PCM-16 samples accepted in one `push()` frame. */
  maxFrameSamples: number
  /** Optional pre-installed absolute directory containing streaming encoder, decoder, joiner, and tokens files. */
  modelDirectory?: string | undefined
  /** Optional pre-installed absolute file path to `silero_vad.onnx`. */
  vadModelPath?: string | undefined
  /** Maximum duration in milliseconds for concurrent HEAD source probes. */
  modelProbeTimeoutMs: number
  /** Deadline in milliseconds for preparing and loading local models. */
  prepareTimeoutMs: number
  /** Minimum wall-clock interval in milliseconds between intermediate download progress snapshots. */
  progressIntervalMs: number
  /** Internal Silero VAD circular buffer capacity in seconds. */
  vadBufferSeconds: number
  /** Maximum single utterance length in milliseconds before forcing a final segment. */
  maxSpeechDurationMs: number
  /** WebSocket handshake timeout in milliseconds for cloud realtime streams. */
  cloudConnectTimeoutMs: number
  /** Idle deadline in milliseconds waiting for final cloud events after `finish()`. */
  cloudIdleTimeoutMs: number
  /** Grace period in milliseconds waiting for WebSocket close acknowledgement during disposal. */
  cloudCloseGraceMs: number
  /** Maximum WAV recording duration in seconds accepted by batch `transcribe()`. */
  maxAudioSeconds: number
  /** Maximum buffered recognition events queued per live stream before backpressure drops stale partials. */
  maxEventQueueSize: number
  /** Maximum concurrent live local streaming sessions. */
  maxLocalStreams: number
}

/** Validated and normalized configuration consumed by local and cloud streaming providers. */
export interface ResolvedConfig extends Omit<Config, 'localProviderId' | 'cloudProviderId' | 'modelOrigins'> {
  /** Branded local streaming provider id. */
  readonly localProviderId: SpeechProviderId
  /** Branded cloud realtime provider id. */
  readonly cloudProviderId: SpeechProviderId
  /** Validated credential reference resolved per cloud stream via `ctx.credentials`. */
  readonly cloudCredentialRef: CredentialRef
  /** Deduplicated normalized HTTP(S) model origins. */
  readonly modelOrigins: readonly string[]
  /** Advertised preparation download origins; empty when all paths are externally supplied. */
  readonly downloadSources: readonly string[]
}

/** Schemastery schema validating deployment-varying streaming STT choices at plugin activation. */
export const Config: z<Partial<Config>, Config> = z.object({
  dataRoot: z.string().min(1).required(),
  localProviderId: z.string().min(1).default('sherpa-streaming-local'),
  cloudProviderId: z.string().min(1).default('cloud-realtime-stream'),
  enableCloudProvider: z.boolean().default(true),
  cloudCredentialName: z.string().min(1).default('OPENAI_API_KEY'),
  cloudRealtimeUrl: z.string().min(1).default('wss://api.openai.com/v1/realtime?intent=transcription'),
  cloudModel: z.string().min(1).default('gpt-4o-mini-transcribe'),
  endpointSilenceMs: z.natural().min(50).max(MAX_TIMER_DELAY_MS).default(600),
  vadThreshold: z.number().min(0).max(1).default(0.5),
  minSpeechDurationMs: z.natural().min(20).max(MAX_TIMER_DELAY_MS).default(120),
  partialEmitIntervalMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60),
  threads: z.natural().min(1).default(2),
  decoderPaths: z.natural().min(1).max(8).default(1),
  refineFinals: z.boolean().default(true),
  modelOrigins: z.array(z.string().pattern(ORIGIN_PATTERN)).min(1)
    .default(['https://huggingface.co', 'https://hf-mirror.com']),
  modelOrigin: z.union([z.string().pattern(ORIGIN_PATTERN), z.const(undefined)]),
  maxFrameSamples: z.natural().min(160).default(4800),
  modelDirectory: z.union([z.string().min(1), z.const(undefined)]),
  vadModelPath: z.union([z.string().min(1), z.const(undefined)]),
  modelProbeTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3000),
  prepareTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3_600_000),
  progressIntervalMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(100),
  vadBufferSeconds: z.number().min(1).max(120).default(30),
  maxSpeechDurationMs: z.natural().min(500).max(MAX_TIMER_DELAY_MS).default(30_000),
  cloudConnectTimeoutMs: z.natural().min(100).max(MAX_TIMER_DELAY_MS).default(10_000),
  cloudIdleTimeoutMs: z.natural().min(100).max(MAX_TIMER_DELAY_MS).default(30_000),
  cloudCloseGraceMs: z.natural().min(10).max(MAX_TIMER_DELAY_MS).default(250),
  maxAudioSeconds: z.number().min(1).default(120),
  maxEventQueueSize: z.natural().min(16).default(256),
  maxLocalStreams: z.natural().min(1).default(4),
})

function normalizeHttpOrigin(raw: string): string {
  const url = new URL(raw)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Streaming speech model origin must use http or https: ${raw}`)
  }
  return url.origin
}

/**
 * Validate and normalize raw plugin configuration before registering streaming providers.
 * @param input - raw partial configuration from composition or tests.
 * @returns validated configuration with normalized origins, branded ids, and credential reference.
 */
export function resolveConfig(input: Partial<Config>): ResolvedConfig {
  const parsed = Config(input)
  for (const path of [parsed.dataRoot, parsed.modelDirectory, parsed.vadModelPath]) {
    if (path !== undefined && !isAbsolute(path)) {
      throw new Error(`Streaming speech paths must be absolute: ${path}`)
    }
  }
  if (parsed.enableCloudProvider && parsed.localProviderId === parsed.cloudProviderId) {
    throw new Error(`Local and cloud streaming provider ids must differ: ${parsed.localProviderId}`)
  }
  if (!isCredentialRefName(parsed.cloudCredentialName)) {
    throw new Error(`Invalid cloud credential reference name: ${parsed.cloudCredentialName}`)
  }
  const realtimeUrl = new URL(parsed.cloudRealtimeUrl)
  if (realtimeUrl.protocol !== 'ws:' && realtimeUrl.protocol !== 'wss:') {
    throw new Error(`Cloud realtime URL must use ws or wss protocol: ${parsed.cloudRealtimeUrl}`)
  }
  const rawOrigins = parsed.modelOrigin === undefined ? parsed.modelOrigins : [parsed.modelOrigin]
  const modelOrigins = [...new Set(rawOrigins.map(normalizeHttpOrigin))]
  const downloadSources = parsed.modelDirectory !== undefined && parsed.vadModelPath !== undefined
    ? []
    : modelOrigins
  return {
    dataRoot: parsed.dataRoot,
    localProviderId: parsed.localProviderId as SpeechProviderId,
    cloudProviderId: parsed.cloudProviderId as SpeechProviderId,
    enableCloudProvider: parsed.enableCloudProvider,
    cloudCredentialName: parsed.cloudCredentialName,
    cloudCredentialRef: credentialRef(parsed.cloudCredentialName),
    cloudRealtimeUrl: parsed.cloudRealtimeUrl,
    cloudModel: parsed.cloudModel,
    endpointSilenceMs: parsed.endpointSilenceMs,
    vadThreshold: parsed.vadThreshold,
    minSpeechDurationMs: parsed.minSpeechDurationMs,
    partialEmitIntervalMs: parsed.partialEmitIntervalMs,
    threads: parsed.threads,
    decoderPaths: parsed.decoderPaths,
    refineFinals: parsed.refineFinals,
    modelOrigins,
    modelOrigin: parsed.modelOrigin,
    downloadSources,
    maxFrameSamples: parsed.maxFrameSamples,
    modelDirectory: parsed.modelDirectory,
    vadModelPath: parsed.vadModelPath,
    modelProbeTimeoutMs: parsed.modelProbeTimeoutMs,
    prepareTimeoutMs: parsed.prepareTimeoutMs,
    progressIntervalMs: parsed.progressIntervalMs,
    vadBufferSeconds: parsed.vadBufferSeconds,
    maxSpeechDurationMs: parsed.maxSpeechDurationMs,
    cloudConnectTimeoutMs: parsed.cloudConnectTimeoutMs,
    cloudIdleTimeoutMs: parsed.cloudIdleTimeoutMs,
    cloudCloseGraceMs: parsed.cloudCloseGraceMs,
    maxAudioSeconds: parsed.maxAudioSeconds,
    maxEventQueueSize: parsed.maxEventQueueSize,
    maxLocalStreams: parsed.maxLocalStreams,
  }
}
