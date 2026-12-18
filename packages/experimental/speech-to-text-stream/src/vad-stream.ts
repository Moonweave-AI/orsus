/** Streaming VAD and endpointing state machine driving low-latency partial and final recognition events. */
import type {
  SpeechStream,
  SpeechStreamEvent,
  SpeechStreamInput,
} from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ResolvedConfig } from './config.ts'
import { abortErrorOf, BoundedSpeechEventQueue } from './event-queue.ts'
import { PcmResampler } from './resampler.ts'

const TARGET_SAMPLE_RATE = 16000

/** Voice-activity detector session operating on 16 kHz mono `Float32Array` chunks in `[-1, 1]`. */
export interface StreamingVadSession {
  /**
   * Evaluate one 16 kHz mono float32 chunk and indicate whether voice is currently active.
   * @param samples - resampled 16 kHz mono audio samples.
   * @returns `true` while speech is detected.
   */
  process(samples: Float32Array): boolean
  /** Clear internal detector state between utterances. */
  reset(): void
}

/** Incremental ASR decoder session operating on 16 kHz mono `Float32Array` chunks. */
export interface StreamingDecoderSession {
  /**
   * Feed 16 kHz mono samples into the incremental recognizer stream.
   * @param samples - resampled 16 kHz mono audio samples.
   */
  acceptWaveform(samples: Float32Array): void
  /** Notify the decoder that no further audio will arrive for the current utterance. */
  inputFinished(): void
  /**
   * Capture the completed utterance before reset. The single consumer decodes it in event order.
   * @returns Deferred local recognition, or undefined for incremental-only decoding.
   */
  finalPass?(): (() => Promise<string>) | undefined
  /**
   * Advance incremental decoding and read the current hypothesis.
   * @returns current recognized text and whether the recognizer itself flagged an endpoint.
   */
  decode(): { readonly text: string; readonly isEndpoint: boolean }
  /** Reset incremental decoding state for the next utterance. */
  reset(): void
}

/** Injectable streaming recognizer backend pairing one VAD session and one incremental decoder per stream. */
export interface StreamingRecognizerBackend {
  /**
   * Create isolated per-stream VAD and decoder sessions.
   * @param input - resolved language hint and input sample rate.
   * @returns isolated VAD and incremental decoder sessions.
   */
  createSession(input: SpeechStreamInput): {
    readonly vad: StreamingVadSession
    readonly decoder: StreamingDecoderSession
  }
}

/** Tunable parameters governing {@link VadSpeechStream} onset, partial throttling, endpointing, and queue bounds. */
export type VadSpeechStreamConfig = Pick<
  ResolvedConfig,
  | 'endpointSilenceMs'
  | 'minSpeechDurationMs'
  | 'maxSpeechDurationMs'
  | 'partialEmitIntervalMs'
  | 'maxFrameSamples'
  | 'maxEventQueueSize'
>

type QueuedEvent = SpeechStreamEvent & { readonly refine?: () => Promise<string> }

type VadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'onset'; readonly startSamples: number; voicedSamples: number; readonly chunks: Float32Array[] }
  | {
    readonly kind: 'speaking'
    readonly startSamples: number
    lastVoiceEndSamples: number
    lastPartialText: string
    lastPartialAudioMs: number
  }
  | {
    readonly kind: 'trailing-silence'
    readonly startSamples: number
    readonly lastVoiceEndSamples: number
    silenceSamples: number
    lastPartialText: string
    lastPartialAudioMs: number
  }

function samplesToMs(samples: number): number {
  return Math.round((samples * 1000) / TARGET_SAMPLE_RATE)
}

/**
 * Create a lightweight deterministic RMS-energy VAD session useful for tests and synthetic PCM fixtures.
 * @param threshold - RMS amplitude threshold in `[0, 1]` above which a chunk counts as speech.
 * @returns deterministic {@link StreamingVadSession}.
 */
export function createEnergyVadSession(threshold: number): StreamingVadSession {
  return {
    process(samples: Float32Array): boolean {
      if (samples.length === 0) return false
      let sumSquares = 0
      for (let i = 0; i < samples.length; i++) {
        const value = samples[i] ?? 0
        sumSquares += value * value
      }
      const rms = Math.sqrt(sumSquares / samples.length)
      return rms >= threshold
    },
    reset(): void {},
  }
}

/**
 * Live streaming speech recognizer combining phase-continuous resampling, VAD onset/endpointing,
 * throttled monotonic partials, and clean `finish()` / abort / async-dispose handling.
 */
export class VadSpeechStream implements SpeechStream {
  /** Incremental recognition events emitted until finish, disposal, or cancellation. */
  readonly results: AsyncIterable<SpeechStreamEvent>

  private readonly resampler: PcmResampler
  private readonly vad: StreamingVadSession
  private readonly decoder: StreamingDecoderSession
  private readonly queue: BoundedSpeechEventQueue<QueuedEvent>
  private readonly onAbort: () => void
  private state: VadState = { kind: 'idle' }
  private totalSamples16k = 0
  private finished = false
  private disposed = false
  private closedNotified = false

  constructor(
    input: SpeechStreamInput,
    private readonly config: VadSpeechStreamConfig,
    backend: StreamingRecognizerBackend,
    private readonly signal: AbortSignal,
    private readonly onClosed?: () => void,
  ) {
    signal.throwIfAborted()
    this.resampler = new PcmResampler(input.sampleRate, TARGET_SAMPLE_RATE)
    const session = backend.createSession(input)
    this.vad = session.vad
    this.decoder = session.decoder
    this.queue = new BoundedSpeechEventQueue(config.maxEventQueueSize)
    this.results = this.decoder.finalPass === undefined ? this.queue.iterable : this.readFinals()
    this.onAbort = (): void => {
      this.resampler.reset()
      this.vad.reset()
      this.decoder.reset()
      this.state = { kind: 'idle' }
      this.queue.fail(abortErrorOf(this.signal))
      this.notifyClosed()
    }
    this.signal.addEventListener('abort', this.onAbort, { once: true })
  }

  /**
   * Feed one mono PCM-16 frame into the resampler, VAD, and incremental decoder.
   * @param frame - signed 16-bit mono PCM samples at the stream's configured sample rate.
   */
  push(frame: Int16Array): void {
    if (this.signal.aborted) throw abortErrorOf(this.signal)
    if (this.disposed || this.finished) throw new Error('Cannot push audio frames to a closed speech stream')
    if (frame.length > this.config.maxFrameSamples) {
      throw new Error(`Speech frame length ${frame.length} exceeds maxFrameSamples (${this.config.maxFrameSamples})`)
    }
    if (frame.length === 0) return
    const samples16k = this.resampler.pushToFloat32(frame)
    if (samples16k.length === 0) return
    this.processSamples16k(samples16k)
  }

  /** Flush buffered resampler tail and finalize any active spoken utterance immediately. */
  finish(): void {
    if (this.signal.aborted) throw abortErrorOf(this.signal)
    if (this.disposed || this.finished) return
    this.finished = true
    const tail = this.resampler.flushToFloat32()
    if (tail.length > 0) this.processSamples16k(tail)
    switch (this.state.kind) {
      case 'idle':
      case 'onset':
        this.state = { kind: 'idle' }
        break
      case 'speaking':
      case 'trailing-silence':
        this.finalizeUtterance(this.state.startSamples, this.state.lastVoiceEndSamples, this.state.lastPartialText)
        break
      default:
        assertNever(this.state, 'VadState')
    }
    this.queue.close()
    this.notifyClosed()
  }

  /** Release listeners, reset VAD and decoder state, and close the event queue. */
  [Symbol.asyncDispose](): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      this.signal.removeEventListener('abort', this.onAbort)
      this.resampler.reset()
      this.vad.reset()
      this.decoder.reset()
      this.state = { kind: 'idle' }
      this.queue.close()
      this.notifyClosed()
    }
    return Promise.resolve()
  }

  private async *readFinals(): AsyncGenerator<SpeechStreamEvent> {
    for await (const event of this.queue.iterable) {
      this.signal.throwIfAborted()
      if (this.disposed) return
      if (event.kind !== 'final' || event.refine === undefined) {
        yield event
        continue
      }
      const { refine, ...timed } = event
      const text = await refine()
      this.signal.throwIfAborted()
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposal can run while the decoder is awaiting the final text
      if (!this.disposed) yield { ...timed, text: text.trim() || timed.text }
    }
  }

  private notifyClosed(): void {
    if (this.closedNotified) return
    this.closedNotified = true
    this.onClosed?.()
  }

  private processSamples16k(samples: Float32Array): void {
    const frameStart = this.totalSamples16k
    const frameEnd = frameStart + samples.length
    this.totalSamples16k = frameEnd
    const isVoice = this.vad.process(samples)

    switch (this.state.kind) {
      case 'idle': {
        if (!isVoice) return
        const onset: VadState = {
          kind: 'onset',
          startSamples: frameStart,
          voicedSamples: samples.length,
          chunks: [samples],
        }
        this.state = onset
        if (samplesToMs(onset.voicedSamples) >= this.config.minSpeechDurationMs) {
          this.promoteOnsetToSpeaking(onset, frameEnd)
        }
        return
      }
      case 'onset': {
        if (!isVoice) {
          this.state = { kind: 'idle' }
          return
        }
        this.state.chunks.push(samples)
        this.state.voicedSamples += samples.length
        if (samplesToMs(this.state.voicedSamples) >= this.config.minSpeechDurationMs) {
          this.promoteOnsetToSpeaking(this.state, frameEnd)
        }
        return
      }
      case 'speaking': {
        this.decoder.acceptWaveform(samples)
        const decoded = this.decoder.decode()
        this.maybeEmitPartial(this.state, decoded.text.trim(), samplesToMs(frameEnd))
        if (isVoice) {
          this.state.lastVoiceEndSamples = frameEnd
          if (samplesToMs(frameEnd - this.state.startSamples) >= this.config.maxSpeechDurationMs) {
            this.finalizeUtterance(this.state.startSamples, frameEnd, this.state.lastPartialText)
          }
          return
        }
        const trailing: VadState = {
          kind: 'trailing-silence',
          startSamples: this.state.startSamples,
          lastVoiceEndSamples: this.state.lastVoiceEndSamples,
          silenceSamples: samples.length,
          lastPartialText: this.state.lastPartialText,
          lastPartialAudioMs: this.state.lastPartialAudioMs,
        }
        this.state = trailing
        if (samplesToMs(trailing.silenceSamples) >= this.config.endpointSilenceMs) {
          this.finalizeUtterance(trailing.startSamples, trailing.lastVoiceEndSamples, trailing.lastPartialText)
        }
        return
      }
      case 'trailing-silence': {
        this.decoder.acceptWaveform(samples)
        const decoded = this.decoder.decode()
        this.maybeEmitPartial(this.state, decoded.text.trim(), samplesToMs(frameEnd))
        if (isVoice) {
          this.state = {
            kind: 'speaking',
            startSamples: this.state.startSamples,
            lastVoiceEndSamples: frameEnd,
            lastPartialText: this.state.lastPartialText,
            lastPartialAudioMs: this.state.lastPartialAudioMs,
          }
          if (samplesToMs(frameEnd - this.state.startSamples) >= this.config.maxSpeechDurationMs) {
            this.finalizeUtterance(this.state.startSamples, frameEnd, this.state.lastPartialText)
          }
          return
        }
        this.state.silenceSamples += samples.length
        if (samplesToMs(this.state.silenceSamples) >= this.config.endpointSilenceMs) {
          this.finalizeUtterance(this.state.startSamples, this.state.lastVoiceEndSamples, this.state.lastPartialText)
        }
        return
      }
      default:
        assertNever(this.state, 'VadState')
    }
  }

  private promoteOnsetToSpeaking(
    onset: Extract<VadState, { readonly kind: 'onset' }>,
    frameEnd: number,
  ): void {
    this.queue.push({ kind: 'speech-start' })
    for (const chunk of onset.chunks) {
      this.decoder.acceptWaveform(chunk)
    }
    const decoded = this.decoder.decode()
    const speaking: Extract<VadState, { readonly kind: 'speaking' }> = {
      kind: 'speaking',
      startSamples: onset.startSamples,
      lastVoiceEndSamples: frameEnd,
      lastPartialText: '',
      lastPartialAudioMs: samplesToMs(onset.startSamples),
    }
    this.maybeEmitPartial(speaking, decoded.text.trim(), samplesToMs(frameEnd))
    this.state = speaking
  }

  private maybeEmitPartial(
    active: { lastPartialText: string; lastPartialAudioMs: number },
    candidate: string,
    currentAudioMs: number,
  ): void {
    if (candidate.length === 0 || candidate === active.lastPartialText) return
    if (candidate.length < active.lastPartialText.length && active.lastPartialText.startsWith(candidate)) return
    const firstPartial = active.lastPartialText === ''
    if (!firstPartial && currentAudioMs - active.lastPartialAudioMs < this.config.partialEmitIntervalMs) return
    active.lastPartialText = candidate
    active.lastPartialAudioMs = currentAudioMs
    this.queue.push({ kind: 'partial', text: candidate })
  }

  private finalizeUtterance(startSamples: number, endSamples: number, fallbackText: string): void {
    this.queue.push({ kind: 'speech-end' })
    this.decoder.inputFinished()
    const finalDecoded = this.decoder.decode()
    const finalText = finalDecoded.text.trim() || fallbackText
    const refine = this.decoder.finalPass?.()
    this.queue.push({
      kind: 'final',
      text: finalText,
      ...(refine === undefined ? {} : { refine }),
      startMs: samplesToMs(startSamples),
      endMs: Math.max(samplesToMs(endSamples), samplesToMs(startSamples)),
    })
    this.decoder.reset()
    this.vad.reset()
    this.state = { kind: 'idle' }
  }
}
