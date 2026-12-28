/** Opt-in cloud realtime WebSocket streaming STT provider reading credentials solely through `ctx.credentials`. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-credentials'
import { proxiedSocket } from '@moonweaveai/orsus-http-proxy'
import type {
  SpeechInput,
  SpeechProvider,
  SpeechProviderInfo,
  SpeechStream,
  SpeechStreamInput,
  Transcript,
} from '@moonweaveai/orsus-experimental-speech-to-text/types'
import WebSocket, { type RawData } from 'ws'
import { z } from 'zod'
import type { ResolvedConfig } from './config.ts'
import { abortErrorOf, BoundedSpeechEventQueue, transcribeWaveOverStream } from './event-queue.ts'
import { PcmResampler } from './resampler.ts'

const CLOUD_LANGUAGES = ['auto', 'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es'] as const
/** OpenAI Realtime API canonical PCM-16 wire sample rate (24 kHz mono). */
const CLOUD_WIRE_SAMPLE_RATE = 24000

const speechStartedEventSchema = z.object({
  type: z.literal('input_audio_buffer.speech_started'),
  audio_start_ms: z.number().nonnegative().optional(),
})

const speechStoppedEventSchema = z.object({
  type: z.literal('input_audio_buffer.speech_stopped'),
  audio_end_ms: z.number().nonnegative().optional(),
})

const transcriptDeltaEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.delta'),
  delta: z.string(),
})

const transcriptCompletedEventSchema = z.object({
  type: z.literal('conversation.item.input_audio_transcription.completed'),
  transcript: z.string(),
})

const serverErrorEventSchema = z.object({
  type: z.literal('error'),
  error: z.object({
    message: z.string().optional(),
  }).optional(),
})

const serverEventSchema = z.object({
  type: z.string(),
})

function int16ToBase64(samples: Int16Array): string {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64')
}

function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

/**
 * Opt-in cloud realtime WebSocket provider streaming mono PCM-16 frames in memory with zero disk writes.
 * Makes zero outbound network connections unless a caller explicitly invokes `openStream()` or `transcribe()`.
 */
export class CloudRealtimeSpeechProvider implements SpeechProvider {
  /** Public provider metadata advertising cloud streaming support. */
  readonly info: SpeechProviderInfo

  private readonly lifetime = new AbortController()
  private readonly activeStreams = new Set<SpeechStream>()

  constructor(private readonly ctx: Context, private readonly config: ResolvedConfig) {
    this.info = {
      id: config.cloudProviderId,
      name: `Cloud Realtime Streaming (${config.cloudModel})`,
      location: 'cloud',
      languages: CLOUD_LANGUAGES,
      streaming: true,
    }
  }

  /**
   * Open one live cloud realtime WebSocket transcription stream.
   * Resolves credentials exclusively via `ctx.credentials` per operation and fails closed if absent.
   * @param input - resolved language hint and input PCM-16 mono sample rate.
   * @param signal - caller or registration cancellation signal.
   * @returns disposable live {@link SpeechStream}.
   */
  openStream(input: SpeechStreamInput, signal: AbortSignal): SpeechStream {
    this.lifetime.signal.throwIfAborted()
    signal.throwIfAborted()
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    const queue = new BoundedSpeechEventQueue(this.config.maxEventQueueSize)
    const resampler = new PcmResampler(input.sampleRate, CLOUD_WIRE_SAMPLE_RATE)
    const pendingChunks: string[] = []

    let socket: WebSocket | undefined
    let socketOpen = false
    let finished = false
    let disposed = false
    let pushedSamples = 0
    let turnStartMs = 0
    let turnEndMs = 0
    let turnPartialText = ''
    let sawSpeechStart = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let disposalPromise: Promise<void> | undefined

    const pushedAudioMs = (): number => Math.round((pushedSamples * 1000) / input.sampleRate)

    const clearIdleTimer = (): void => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer)
        idleTimer = undefined
      }
    }

    const sendJson = (payload: object): void => {
      if (socket !== undefined && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload))
      }
    }

    const armIdleTimer = (): void => {
      clearIdleTimer()
      idleTimer = setTimeout(() => {
        if (disposed) return
        queue.fail(new Error(`Cloud realtime transcription timed out after ${this.config.cloudIdleTimeoutMs}ms`))
        socket?.close()
      }, this.config.cloudIdleTimeoutMs)
    }

    const handleServerMessage = (raw: RawData): void => {
      if (disposed || combined.aborted) return
      let parsed: unknown
      try {
        parsed = JSON.parse(rawDataToText(raw))
      } catch (_invalidJson) {
        queue.fail(new Error('Cloud realtime server sent malformed JSON'))
        socket?.close()
        return
      }
      const header = serverEventSchema.safeParse(parsed)
      if (!header.success) return

      switch (header.data.type) {
        case 'input_audio_buffer.speech_started': {
          const event = speechStartedEventSchema.safeParse(parsed)
          if (!event.success) return
          turnStartMs = event.data.audio_start_ms ?? pushedAudioMs()
          turnEndMs = turnStartMs
          turnPartialText = ''
          sawSpeechStart = true
          queue.push({ kind: 'speech-start' })
          return
        }
        case 'conversation.item.input_audio_transcription.delta': {
          const event = transcriptDeltaEventSchema.safeParse(parsed)
          if (!event.success) return
          if (!sawSpeechStart) {
            sawSpeechStart = true
            turnStartMs = pushedAudioMs()
            queue.push({ kind: 'speech-start' })
          }
          turnPartialText += event.data.delta
          const trimmed = turnPartialText.trim()
          if (trimmed.length > 0) queue.push({ kind: 'partial', text: trimmed })
          return
        }
        case 'input_audio_buffer.speech_stopped': {
          const event = speechStoppedEventSchema.safeParse(parsed)
          if (!event.success) return
          turnEndMs = Math.max(event.data.audio_end_ms ?? pushedAudioMs(), turnStartMs)
          queue.push({ kind: 'speech-end' })
          return
        }
        case 'conversation.item.input_audio_transcription.completed': {
          const event = transcriptCompletedEventSchema.safeParse(parsed)
          if (!event.success) return
          clearIdleTimer()
          const finalEnd = Math.max(turnEndMs, turnStartMs, pushedAudioMs())
          const finalText = event.data.transcript.trim() || turnPartialText.trim()
          queue.push({
            kind: 'final',
            text: finalText,
            startMs: turnStartMs,
            endMs: finalEnd,
          })
          turnPartialText = ''
          sawSpeechStart = false
          if (finished) {
            queue.close()
            socket?.close(1000, 'complete')
          }
          return
        }
        case 'error': {
          const event = serverErrorEventSchema.safeParse(parsed)
          const message = event.success && event.data.error?.message !== undefined
            ? event.data.error.message
            : 'Cloud realtime transcription error'
          clearIdleTimer()
          queue.fail(new Error(message))
          socket?.close()
          return
        }
        default:
          return
      }
    }

    const closeSocket = async (): Promise<void> => {
      clearIdleTimer()
      const current = socket
      if (current === undefined) return
      socket = undefined
      if (current.readyState === WebSocket.CLOSED) return
      await new Promise<void>((resolve) => {
        const done = (): void => { resolve() }
        current.once('close', done)
        if (current.readyState === WebSocket.CONNECTING) {
          current.terminate()
        } else {
          current.close(1000, 'disposed')
        }
        setTimeout(done, this.config.cloudCloseGraceMs).unref()
      })
    }

    const onAbort = (): void => {
      clearIdleTimer()
      queue.fail(abortErrorOf(combined))
      if (socket !== undefined) socket.terminate()
    }
    combined.addEventListener('abort', onAbort, { once: true })

    const connect = async (): Promise<void> => {
      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) {
        throw new Error('Cloud streaming speech requires the credentials service')
      }
      const resolved = await credentials.resolve(this.config.cloudCredentialRef)
      if (resolved === undefined || resolved.value.trim() === '') {
        throw new Error(`Missing required credential ${this.config.cloudCredentialName} for cloud streaming speech`)
      }
      const tunnel = await proxiedSocket(
        new URL(this.config.cloudRealtimeUrl), AbortSignal.any([combined, AbortSignal.timeout(this.config.cloudConnectTimeoutMs)]),
      )
      if (disposed || combined.aborted) {
        tunnel?.destroy()
        return
      }

      const ws = new WebSocket(this.config.cloudRealtimeUrl, {
        ...(tunnel === undefined ? {} : { createConnection: () => tunnel }),
        headers: {
          authorization: `Bearer ${resolved.value}`,
          'openai-beta': 'realtime=v1',
        },
        handshakeTimeout: this.config.cloudConnectTimeoutMs,
      })
      socket = ws

      ws.on('open', () => {
        if (disposed || combined.aborted) {
          ws.terminate()
          return
        }
        socketOpen = true
        sendJson({
          type: 'transcription_session.update',
          session: {
            input_audio_format: 'pcm16',
            input_audio_transcription: {
              model: this.config.cloudModel,
              ...(input.language === 'auto' ? {} : { language: input.language }),
            },
            turn_detection: {
              type: 'server_vad',
              threshold: this.config.vadThreshold,
              silence_duration_ms: this.config.endpointSilenceMs,
            },
          },
        })
        for (const chunk of pendingChunks.splice(0)) {
          sendJson({ type: 'input_audio_buffer.append', audio: chunk })
        }
        if (finished) {
          sendJson({ type: 'input_audio_buffer.commit' })
          armIdleTimer()
        }
      })

      ws.on('message', (data) => {
        handleServerMessage(data)
      })

      ws.on('error', (error) => {
        if (disposed || combined.aborted) return
        clearIdleTimer()
        queue.fail(error instanceof Error ? error : new Error(String(error)))
      })

      ws.on('close', (code) => {
        clearIdleTimer()
        if (disposed || combined.aborted) {
          queue.close()
          return
        }
        if (code === 1000 && finished) {
          queue.close()
          return
        }
        queue.fail(new Error(`Cloud realtime WebSocket closed unexpectedly (code ${code})`))
      })
    }

    void connect().catch((error: unknown) => {
      if (disposed || combined.aborted) return
      clearIdleTimer()
      queue.fail(error instanceof Error ? error : new Error(String(error)))
    })

    const sendPcmChunk = (pcm24k: Int16Array): void => {
      if (pcm24k.length === 0) return
      const encoded = int16ToBase64(pcm24k)
      if (socketOpen) {
        sendJson({ type: 'input_audio_buffer.append', audio: encoded })
        return
      }
      if (pendingChunks.length >= this.config.maxEventQueueSize) {
        throw new Error(`Cloud streaming pending audio buffer exceeded ${this.config.maxEventQueueSize} frames`)
      }
      pendingChunks.push(encoded)
    }

    const stream: SpeechStream = {
      push: (frame: Int16Array): void => {
        if (combined.aborted) throw abortErrorOf(combined)
        if (disposed || finished) throw new Error('Cannot push audio frames to a closed speech stream')
        if (frame.length > this.config.maxFrameSamples) {
          throw new Error(`Speech frame length ${frame.length} exceeds maxFrameSamples (${this.config.maxFrameSamples})`)
        }
        if (frame.length === 0) return
        pushedSamples += frame.length
        sendPcmChunk(resampler.pushToInt16(frame))
      },
      finish: (): void => {
        if (combined.aborted) throw abortErrorOf(combined)
        if (disposed || finished) return
        finished = true
        const tail = resampler.flushToInt16()
        if (tail.length > 0) sendPcmChunk(tail)
        if (socketOpen) {
          sendJson({ type: 'input_audio_buffer.commit' })
          armIdleTimer()
        }
      },
      results: queue.iterable,
      [Symbol.asyncDispose]: (): Promise<void> => {
        disposalPromise ??= (async () => {
          disposed = true
          combined.removeEventListener('abort', onAbort)
          resampler.reset()
          pendingChunks.length = 0
          queue.close()
          try {
            await closeSocket()
          } finally {
            this.activeStreams.delete(stream)
          }
        })()
        return disposalPromise
      },
    }

    this.activeStreams.add(stream)
    return stream
  }

  /**
   * Recognize one complete 16 kHz mono PCM16 WAV recording over the cloud realtime streaming protocol.
   * Audio remains strictly in memory and is never persisted to disk.
   * @param input - canonical WAV bytes and language hint.
   * @param signal - caller or registration cancellation signal.
   * @returns final transcript text and measured durations.
   */
  async transcribe(input: SpeechInput, signal: AbortSignal): Promise<Transcript> {
    return await transcribeWaveOverStream(this, input, this.config.maxAudioSeconds, signal)
  }

  /**
   * Dispose the cloud provider, aborting and closing every active WebSocket stream.
   * @returns after all active streams settle disposal.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('Cloud streaming speech provider disposed'))
    await Promise.allSettled([...this.activeStreams].map(stream => stream[Symbol.asyncDispose]()))
    this.activeStreams.clear()
  }
}
