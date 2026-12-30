/**
 * Host-side bridge connecting binary `OAF1` audio frames from the screen bar window to
 * `ctx.speechToText.openStream` (`CU-7`) and emitting live transcript + provider metadata events back to the bar.
 * @module @moonweaveai/orsus-client-ui-screen-bar/voice-bridge
 */

import { Oaf1StreamDecoder, type Oaf1Frame } from './oaf1.ts'
import type {
  ScreenBarSpeechProviderMeta,
  ScreenBarSpeechStream,
  ScreenBarSpeechStreamEvent,
  ScreenBarSpeechStreamRequest,
  ScreenBarSpeechStreamSpec,
  ScreenBarVoiceEvent,
} from './types.ts'

/** Structural preparation state snapshot reported by `ctx.speechToText.snapshot()` and `follow()`. */
export interface ScreenBarSpeechPreparationSnapshot {
  readonly phase: string
  readonly completedBytes?: number
  readonly totalBytes?: number
  readonly message?: string
}

/** Structural provider view reported inside `ctx.speechToText.snapshot()`. */
export interface ScreenBarSpeechProviderSnapshot extends ScreenBarSpeechProviderMeta {
  readonly streaming?: boolean
  readonly setupEstimate?: {
    readonly recommendedDiskBytes?: number
  }
  readonly preparation: ScreenBarSpeechPreparationSnapshot
}

/** Structural roster and selection snapshot reported by `ctx.speechToText.snapshot()` and `follow()`. */
export interface ScreenBarSpeechSnapshot {
  readonly providers: readonly ScreenBarSpeechProviderSnapshot[]
  readonly selection: {
    readonly providerId: string
    readonly language: string
  }
}

/** Minimal Host `ctx.speechToText` surface consumed by {@link ScreenVoiceStreamBridge} and `DesktopScreenHostBridge`. */
export interface ScreenBarSpeechServiceFacade {
  resolveStream(request: ScreenBarSpeechStreamRequest): ScreenBarSpeechStreamSpec
  openStream(specOrRequest: ScreenBarSpeechStreamSpec | ScreenBarSpeechStreamRequest, signal?: AbortSignal): ScreenBarSpeechStream
  snapshot?(): ScreenBarSpeechSnapshot
  follow?(signal: AbortSignal): AsyncIterable<ScreenBarSpeechSnapshot>
  prepare?(providerId: string): void
  cancelPreparation?(providerId: string): Promise<void>
}

/** Options configuring {@link ScreenVoiceStreamBridge}. */
export interface ScreenVoiceStreamBridgeOptions {
  /** Host streaming speech service (`ctx.speechToText`). */
  readonly speechToText: ScreenBarSpeechServiceFacade
  /** Optional explicit provider id override; defaults to composition selection. */
  readonly providerId?: string
  /** Optional explicit language hint; defaults to composition selection. */
  readonly language?: string
  /** Receives provider metadata, interim partials, finals, and structured errors for the bar renderer. */
  readonly onVoiceEvent: (event: ScreenBarVoiceEvent) => void
}

interface ActiveVoiceStream {
  readonly streamId: number
  readonly stream: ScreenBarSpeechStream
  readonly provider: ScreenBarSpeechProviderMeta
  readonly abort: AbortController
  readonly pump: Promise<void>
  finished: boolean
}

function downmixToMono(pcm: Int16Array, channels: number): Int16Array {
  if (channels <= 1) return pcm
  const frames = Math.floor(pcm.length / channels)
  const mono = new Int16Array(frames)
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0
    for (let ch = 0; ch < channels; ch++) {
      sum += pcm[frame * channels + ch] ?? 0
    }
    mono[frame] = Math.round(sum / channels)
  }
  return mono
}

function mapSpeechEvent(event: ScreenBarSpeechStreamEvent): ScreenBarVoiceEvent {
  switch (event.kind) {
    case 'speech-start':
      return { kind: 'speech-start' }
    case 'partial':
      return { kind: 'partial', text: event.text }
    case 'speech-end':
      return { kind: 'speech-end' }
    case 'final':
      return { kind: 'final', text: event.text, startMs: event.startMs, endMs: event.endMs }
  }
}

/**
 * Decodes incoming `OAF1` binary audio packets, streams PCM-16 mono frames into
 * `ctx.speechToText.openStream`, reports the active provider location (local vs cloud),
 * and forwards incremental transcription events back to the bar window.
 */
export class ScreenVoiceStreamBridge {
  private readonly speechToText: ScreenBarSpeechServiceFacade
  private readonly providerId: string | undefined
  private readonly language: string | undefined
  private readonly onVoiceEvent: (event: ScreenBarVoiceEvent) => void
  private readonly decoder = new Oaf1StreamDecoder()
  private active: ActiveVoiceStream | undefined
  private failedStreamId: number | undefined
  private disposed = false

  /** @param options - Host speech service, optional selection overrides, and bar event sink. */
  constructor(options: ScreenVoiceStreamBridgeOptions) {
    this.speechToText = options.speechToText
    this.providerId = options.providerId
    this.language = options.language
    this.onVoiceEvent = options.onVoiceEvent
  }

  /** Currently active provider metadata (`location: 'host-local' | 'cloud'`), when a stream is open. */
  get activeProvider(): ScreenBarSpeechProviderMeta | undefined {
    return this.active?.provider
  }

  /** Active stream identifier when a stream is currently open. */
  get activeStreamId(): number | undefined {
    return this.active?.streamId
  }

  /**
   * Feed one raw binary `OAF1` packet or transport chunk into the bridge.
   * Lazily opens a `SpeechStream` on the first packet of a new `streamId` and closes on `endOfStream`.
   * @param chunk - Binary `OAF1` bytes received from Electron main.
   */
  pushPacket(chunk: Uint8Array): void {
    if (this.disposed) return
    let frames: Oaf1Frame[]
    try {
      frames = this.decoder.push(chunk)
    } catch (error) {
      this.emit({
        kind: 'error',
        code: 'audio-frame-invalid',
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }
    for (const frame of frames) {
      this.handleFrame(frame)
    }
  }

  /**
   * Stop and dispose the active recognition stream without disposing the bridge itself.
   * @returns Completion once underlying stream disposal settles.
   */
  async stopActiveStream(): Promise<void> {
    this.failedStreamId = undefined
    const current = this.active
    this.active = undefined
    if (current === undefined) return
    current.abort.abort(new Error('Screen bar voice stream closed'))
    await Promise.allSettled([current.stream[Symbol.asyncDispose](), current.pump])
  }

  /**
   * Dispose the bridge, aborting any live speech stream and clearing buffered bytes.
   * @returns Completion after the active speech stream finishes teardown.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.decoder.reset()
    await this.stopActiveStream()
  }

  private handleFrame(frame: Oaf1Frame): void {
    if (this.failedStreamId !== undefined && this.failedStreamId !== frame.streamId) {
      this.failedStreamId = undefined
    }
    if (this.failedStreamId === frame.streamId) {
      if (frame.endOfStream) this.failedStreamId = undefined
      return
    }
    if (this.active !== undefined && this.active.streamId !== frame.streamId) {
      const previous = this.active
      this.active = undefined
      previous.abort.abort(new Error('Superseded by newer screen bar audio stream'))
      void Promise.resolve(previous.stream[Symbol.asyncDispose]()).catch(() => undefined)
    }
    if (this.active === undefined) {
      if (frame.endOfStream && frame.pcm.length === 0) return
      const opened = this.openStreamForFrame(frame)
      if (opened === undefined) {
        if (!frame.endOfStream) this.failedStreamId = frame.streamId
        return
      }
      this.active = opened
      this.emit({ kind: 'provider', provider: opened.provider })
    }
    const current = this.active
    if (current.finished) return
    try {
      if (frame.pcm.length > 0) {
        current.stream.push(downmixToMono(frame.pcm, frame.channels))
      }
      if (frame.endOfStream) {
        current.finished = true
        current.stream.finish()
      }
    } catch (error) {
      this.emit({
        kind: 'error',
        code: 'speech-stream-push-failed',
        message: error instanceof Error ? error.message : String(error),
      })
      void this.stopActiveStream()
    }
  }

  private openStreamForFrame(frame: Oaf1Frame): ActiveVoiceStream | undefined {
    try {
      const request: ScreenBarSpeechStreamRequest = {
        sampleRate: frame.sampleRate,
        ...(this.providerId === undefined ? {} : { providerId: this.providerId }),
        ...(this.language === undefined ? {} : { language: this.language }),
      }
      const spec = this.speechToText.resolveStream(request)
      const abort = new AbortController()
      const stream = this.speechToText.openStream(spec, abort.signal)
      const provider: ScreenBarSpeechProviderMeta = {
        id: spec.provider.info.id,
        name: spec.provider.info.name,
        location: spec.provider.info.location,
      }
      const entry: ActiveVoiceStream = {
        streamId: frame.streamId,
        stream,
        provider,
        abort,
        finished: false,
        pump: Promise.resolve(),
      }
      const pump = this.pumpResults(entry)
      return { ...entry, pump }
    } catch (error) {
      this.emit({
        kind: 'error',
        code: 'speech-stream-unavailable',
        message: error instanceof Error ? error.message : String(error),
      })
      return undefined
    }
  }

  private async pumpResults(entry: ActiveVoiceStream): Promise<void> {
    try {
      for await (const event of entry.stream.results) {
        if (this.disposed || this.active?.streamId !== entry.streamId) break
        this.emit(mapSpeechEvent(event))
      }
    } catch (error) {
      if (!entry.abort.signal.aborted && !this.disposed) {
        this.emit({
          kind: 'error',
          code: 'speech-stream-failed',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    } finally {
      await Promise.resolve(entry.stream[Symbol.asyncDispose]()).catch(() => undefined)
      if (this.active?.streamId === entry.streamId) {
        this.active = undefined
      }
    }
  }

  private emit(event: ScreenBarVoiceEvent): void {
    try {
      this.onVoiceEvent(event)
    } catch (error) {
      console.error('screen-bar voice bridge: listener failed', error)
    }
  }
}
