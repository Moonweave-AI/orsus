/** Deterministic streaming speech provider for keyless voice, speculative-start, and steering tests. */
import type {
  SpeechInput,
  SpeechProvider,
  SpeechProviderId,
  SpeechProviderInfo,
  SpeechStream,
  SpeechStreamEvent,
  SpeechStreamInput,
  Transcript,
} from './types.ts'

/** One scripted event emitted by {@link FakeSpeechStreamProvider} when its trigger is met. */
export interface FakeSpeechStreamCue {
  /** Emit once at least this many frames have been pushed into the stream. */
  readonly afterFrames?: number
  /** Emit once at least this many milliseconds of pushed PCM audio have elapsed. */
  readonly afterAudioMs?: number
  /** Emit after this many milliseconds from stream open using timers. */
  readonly afterDelayMs?: number
  /** Emit when `finish()` is called if not already emitted. */
  readonly onFinish?: boolean
  /** Stream recognition event delivered to consumers. */
  readonly event: SpeechStreamEvent
}

/** Imperative handle passed to {@link FakeSpeechStreamOptions.onStreamOpen} for interactive test control. */
export interface FakeSpeechStreamController {
  /**
   * Deliver one recognition event immediately to the stream consumer.
   * @param event - event to enqueue.
   */
  emit(event: SpeechStreamEvent): void
  /** End the stream cleanly after draining queued events. */
  complete(): void
  /**
   * Terminate the stream with an error visible to the consumer.
   * @param error - failure reported on the next iterator read.
   */
  fail(error: Error): void
  /** Frames pushed into this stream so far, copied so callers cannot alias internal buffers. */
  readonly frames: readonly Int16Array[]
  /** Cumulative pushed audio duration in milliseconds at the stream's sample rate. */
  readonly pushedAudioMs: number
  /** Whether the caller has invoked `finish()`. */
  readonly finished: boolean
  /** Combined abort signal governing this stream. */
  readonly signal: AbortSignal
}

/** Configuration for {@link FakeSpeechStreamProvider}. */
export interface FakeSpeechStreamOptions {
  /** Registered provider id; defaults to `'fake-stream'`. */
  readonly id?: SpeechProviderId
  /** Human-readable display name; defaults to `'Fake Streaming Recognizer'`. */
  readonly name?: string
  /** Processing location reported in provider metadata; defaults to `'host-local'`. */
  readonly location?: 'host-local' | 'cloud'
  /** Accepted language hints; defaults to `['auto', 'zh', 'en']`. */
  readonly languages?: readonly string[]
  /** Ordered scripted cues driven by pushed frames, audio time, timers, or `finish()`. */
  readonly script?: readonly FakeSpeechStreamCue[]
  /** Optional hook invoked synchronously when each stream opens. */
  readonly onStreamOpen?: (controller: FakeSpeechStreamController, input: SpeechStreamInput) => void
  /** Optional cleanup hook invoked when a stream is disposed. */
  readonly onDispose?: () => Promise<void> | void
  /** Optional fixed batch transcript; when omitted, joins `final` cues in `script`. */
  readonly transcribeResult?: Transcript
}

interface PendingCue {
  readonly cue: FakeSpeechStreamCue
  emitted: boolean
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason)
  return new Error('Speech stream aborted')
}

class AsyncEventQueue<T> {
  private readonly items: T[] = []
  private readonly waiters: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (error: unknown) => void }> = []
  private ended = false
  private failure: unknown = undefined
  private hasFailure = false

  push(item: T): void {
    if (this.ended || this.hasFailure) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter.resolve({ done: false, value: item })
      return
    }
    this.items.push(item)
  }

  close(): void {
    if (this.ended || this.hasFailure) return
    this.ended = true
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined })
    }
  }

  fail(error: unknown): void {
    if (this.ended || this.hasFailure) return
    this.hasFailure = true
    this.failure = error
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error)
    }
  }

  readonly iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]: (): AsyncIterator<T> => ({
      next: (): Promise<IteratorResult<T>> => {
        const value = this.items.shift()
        if (value !== undefined) {
          return Promise.resolve({ done: false, value })
        }
        if (this.hasFailure) {
          const error = this.failure
          this.hasFailure = false
          this.ended = true
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        if (this.ended) {
          return Promise.resolve({ done: true, value: undefined })
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.waiters.push({ resolve, reject })
        })
      },
      return: (): Promise<IteratorResult<T>> => {
        this.close()
        return Promise.resolve({ done: true, value: undefined })
      },
    }),
  }
}

/** Deterministic in-memory streaming provider for offline tests without models or network I/O. */
export class FakeSpeechStreamProvider implements SpeechProvider {
  /** Public provider metadata advertising streaming support. */
  readonly info: SpeechProviderInfo
  /** Inputs passed to each opened stream in call order. */
  readonly openedInputs: SpeechStreamInput[] = []
  /** Every PCM frame pushed across all streams in arrival order. */
  readonly pushedFrames: Int16Array[] = []
  /** Number of currently undisposed streams. */
  activeCount = 0
  /** Total number of streams whose async disposal has completed. */
  disposedCount = 0

  private readonly script: readonly FakeSpeechStreamCue[]
  private readonly onStreamOpen: FakeSpeechStreamOptions['onStreamOpen']
  private readonly onDispose: FakeSpeechStreamOptions['onDispose']
  private readonly transcribeResult: Transcript | undefined

  constructor(options: FakeSpeechStreamOptions = {}) {
    this.info = {
      id: options.id ?? ('fake-stream' as SpeechProviderId),
      name: options.name ?? 'Fake Streaming Recognizer',
      location: options.location ?? 'host-local',
      languages: options.languages ?? ['auto', 'zh', 'en'],
      streaming: true,
    }
    this.script = options.script ?? []
    this.onStreamOpen = options.onStreamOpen
    this.onDispose = options.onDispose
    this.transcribeResult = options.transcribeResult
  }

  /**
   * Recognize one complete recording using the configured transcript or final scripted events.
   * @param _input - complete WAV recording and language hint.
   * @param signal - caller or registration cancellation.
   * @returns deterministic transcript after checking cancellation.
   */
  transcribe(_input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    if (signal.aborted) return Promise.reject(abortError(signal))
    if (this.transcribeResult !== undefined) return Promise.resolve(this.transcribeResult)
    const text = this.script
      .flatMap(cue => cue.event.kind === 'final' ? [cue.event.text] : [])
      .join(' ')
      .trim()
    return Promise.resolve({ text, audioSeconds: 0, inferenceSeconds: 0 })
  }

  /**
   * Open a deterministic scripted or interactively controlled speech stream.
   * @param input - resolved language hint and PCM-16 sample rate.
   * @param signal - caller or registration cancellation signal.
   * @returns live disposable speech stream.
   */
  openStream(input: SpeechStreamInput, signal: AbortSignal): SpeechStream {
    signal.throwIfAborted()
    this.openedInputs.push(input)
    this.activeCount++

    const queue = new AsyncEventQueue<SpeechStreamEvent>()
    const pending: PendingCue[] = this.script.map(cue => ({ cue, emitted: false }))
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const streamFrames: Int16Array[] = []
    let pushedSamples = 0
    let finished = false
    let disposed = false
    let disposalPromise: Promise<void> | undefined

    const pushedAudioMs = (): number => Math.round((pushedSamples * 1000) / input.sampleRate)

    const clearTimers = (): void => {
      for (const timer of timers.splice(0)) clearTimeout(timer)
    }

    const evaluateFrameCues = (): void => {
      const frameCount = streamFrames.length
      const audioMs = pushedAudioMs()
      for (const entry of pending) {
        if (entry.emitted) continue
        const frameMatch = entry.cue.afterFrames !== undefined && frameCount >= entry.cue.afterFrames
        const audioMatch = entry.cue.afterAudioMs !== undefined && audioMs >= entry.cue.afterAudioMs
        if (frameMatch || audioMatch) {
          entry.emitted = true
          queue.push(entry.cue.event)
        }
      }
    }

    const onAbort = (): void => {
      clearTimers()
      queue.fail(abortError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })

    for (const entry of pending) {
      if (entry.cue.afterDelayMs !== undefined) {
        const timer = setTimeout(() => {
          if (disposed || signal.aborted || entry.emitted) return
          entry.emitted = true
          queue.push(entry.cue.event)
        }, entry.cue.afterDelayMs)
        timers.push(timer)
      }
    }

    const controller: FakeSpeechStreamController = {
      emit: (event: SpeechStreamEvent): void => {
        if (disposed || signal.aborted) return
        queue.push(event)
      },
      complete: (): void => {
        clearTimers()
        queue.close()
      },
      fail: (error: Error): void => {
        clearTimers()
        queue.fail(error)
      },
      get frames(): readonly Int16Array[] {
        return streamFrames
      },
      get pushedAudioMs(): number {
        return pushedAudioMs()
      },
      get finished(): boolean {
        return finished
      },
      signal,
    }

    const dispose = (): Promise<void> => {
      disposalPromise ??= (async () => {
        if (disposed) return
        disposed = true
        signal.removeEventListener('abort', onAbort)
        clearTimers()
        queue.close()
        try {
          if (this.onDispose !== undefined) await this.onDispose()
        } finally {
          this.activeCount--
          this.disposedCount++
        }
      })()
      return disposalPromise
    }

    if (this.onStreamOpen !== undefined) {
      this.onStreamOpen(controller, input)
    }

    return {
      push: (frame: Int16Array): void => {
        if (signal.aborted) throw abortError(signal)
        if (disposed || finished) throw new Error('Cannot push audio frames to a closed speech stream')
        const copy = Int16Array.from(frame)
        streamFrames.push(copy)
        this.pushedFrames.push(copy)
        pushedSamples += copy.length
        evaluateFrameCues()
      },
      finish: (): void => {
        if (signal.aborted) throw abortError(signal)
        if (disposed || finished) return
        finished = true
        clearTimers()
        for (const entry of pending) {
          if (!entry.emitted && entry.cue.onFinish === true) {
            entry.emitted = true
            queue.push(entry.cue.event)
          }
        }
        if (this.onStreamOpen === undefined) {
          queue.close()
        }
      },
      results: queue.iterable,
      [Symbol.asyncDispose]: (): Promise<void> => dispose(),
    }
  }
}
