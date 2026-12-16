/** Bounded async event queue and WAV streaming bridge shared by local and cloud streaming sessions. */
import type {
  SpeechInput,
  SpeechStream,
  SpeechStreamEvent,
  SpeechStreamInput,
  Transcript,
} from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { validateWave } from '@moonweaveai/orsus-experimental-speech-to-text/wave'

/** Canonical 20 ms mono frame length at 16 kHz PCM-16. */
const BATCH_FRAME_SAMPLES_16K = 320

/**
 * Convert an aborted signal's reason into a concrete Error instance.
 * @param signal - aborted signal whose reason should be reported.
 * @returns normalized Error describing the abort cause.
 */
export function abortErrorOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason)
  return new Error('Speech stream aborted')
}

/**
 * Transcribe one canonical 16 kHz mono PCM16 WAV buffer entirely in memory by streaming 20 ms frames
 * through a provider's live streaming path.
 * @param openStream - stream opener bound to the owning provider.
 * @param input - canonical WAV bytes and language hint.
 * @param maxAudioSeconds - configured recording duration limit in seconds.
 * @param signal - caller or registration cancellation signal.
 * @returns final combined transcript text and measured durations.
 */
export async function transcribeWaveOverStream(
  openStream: (streamInput: SpeechStreamInput, streamSignal: AbortSignal) => SpeechStream,
  input: SpeechInput,
  maxAudioSeconds: number,
  signal: AbortSignal,
): Promise<Transcript> {
  signal.throwIfAborted()
  const audioSeconds = validateWave(input.audio, maxAudioSeconds)
  const started = performance.now()
  const stream = openStream({ language: input.language, sampleRate: 16000 }, signal)
  const finals: string[] = []
  try {
    const pcmView = new DataView(input.audio.buffer, input.audio.byteOffset + 44, input.audio.byteLength - 44)
    const totalSamples = pcmView.byteLength / 2
    const samples = new Int16Array(totalSamples)
    for (let i = 0; i < totalSamples; i++) {
      samples[i] = pcmView.getInt16(i * 2, true)
    }
    const reader = (async (): Promise<void> => {
      for await (const event of stream.results) {
        if (event.kind === 'final' && event.text.length > 0) {
          finals.push(event.text)
        }
      }
    })()
    for (let offset = 0; offset < samples.length; offset += BATCH_FRAME_SAMPLES_16K) {
      signal.throwIfAborted()
      stream.push(samples.subarray(offset, Math.min(offset + BATCH_FRAME_SAMPLES_16K, samples.length)))
    }
    stream.finish()
    await reader
    return {
      text: finals.join(' ').trim(),
      audioSeconds,
      inferenceSeconds: (performance.now() - started) / 1000,
    }
  } finally {
    await stream[Symbol.asyncDispose]()
  }
}

/** Bounded single-consumer async queue for {@link SpeechStreamEvent} values. */
export class BoundedSpeechEventQueue {
  private readonly items: SpeechStreamEvent[] = []
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<SpeechStreamEvent>) => void
    reject: (error: unknown) => void
  }> = []
  private ended = false
  private hasFailure = false
  private failure: Error | undefined

  constructor(private readonly maxQueueSize: number) {}

  /**
   * Enqueue one recognition event; when full, drops the oldest superseded `partial` before failing overflow.
   * @param event - stream recognition event to deliver.
   */
  push(event: SpeechStreamEvent): void {
    if (this.ended || this.hasFailure) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter.resolve({ done: false, value: event })
      return
    }
    if (this.items.length >= this.maxQueueSize) {
      const stalePartialIndex = this.items.findIndex(queued => queued.kind === 'partial')
      if (stalePartialIndex >= 0) {
        this.items.splice(stalePartialIndex, 1)
      } else {
        this.fail(new Error(`Speech stream event queue exceeded ${this.maxQueueSize} buffered events`))
        return
      }
    }
    this.items.push(event)
  }

  /** Complete the queue cleanly after all buffered events are read. */
  close(): void {
    if (this.ended || this.hasFailure) return
    this.ended = true
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined })
    }
  }

  /**
   * Fail the queue so the active or next consumer read observes the error without unhandled rejections.
   * @param error - failure cause to surface to the consumer.
   */
  fail(error: Error): void {
    if (this.ended || this.hasFailure) return
    this.hasFailure = true
    this.failure = error
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error)
    }
  }

  /** Async iterable view consumed by callers reading `SpeechStream.results`. */
  readonly iterable: AsyncIterable<SpeechStreamEvent> = {
    [Symbol.asyncIterator]: (): AsyncIterator<SpeechStreamEvent> => ({
      next: (): Promise<IteratorResult<SpeechStreamEvent>> => {
        const value = this.items.shift()
        if (value !== undefined) {
          return Promise.resolve({ done: false, value })
        }
        if (this.hasFailure) {
          const error = this.failure ?? new Error('Speech stream failed')
          this.hasFailure = false
          this.ended = true
          return Promise.reject(error)
        }
        if (this.ended) {
          return Promise.resolve({ done: true, value: undefined })
        }
        return new Promise<IteratorResult<SpeechStreamEvent>>((resolve, reject) => {
          this.waiters.push({ resolve, reject })
        })
      },
      return: (): Promise<IteratorResult<SpeechStreamEvent>> => {
        this.close()
        return Promise.resolve({ done: true, value: undefined })
      },
    }),
  }
}
