/**
 * The worklet transfers 20 ms PCM frames to the renderer. Isolated preloads receive binary frames
 * and the end marker over one IPC channel. Same-world sinks can accept a dedicated port.
 */

import type { ScreenBarAudioFrameMetadata, ScreenBarAudioPortConfig, SpeechSampleRate } from '../types.ts'

/** Canonical target sample rate for Skydive-grade streaming speech capture (16 kHz). */
export const SCREEN_BAR_PCM_SAMPLE_RATE: SpeechSampleRate = 16000

/** Canonical frame duration in milliseconds (20 ms -> 320 samples / 640 bytes at 16 kHz). */
export const SCREEN_BAR_PCM_FRAME_MS = 20

/** One framed 20 ms mono PCM-16 packet with measured RMS energy `[0, 1]`. */
export interface FramedPcmPacket {
  readonly sequence: number
  readonly sampleRate: SpeechSampleRate
  readonly channels: 1
  readonly rms: number
  readonly pcm: Int16Array
}

/**
 * Resample mono floating-point audio from an arbitrary Web Audio `sampleRate` to `targetRate`
 * and emit fixed-duration signed 16-bit PCM frames (320 samples = 20 ms at 16 kHz).
 */
export class Pcm20msFramer {
  private readonly inputRate: number
  private readonly targetRate: SpeechSampleRate
  private readonly frameSamples: number
  private readonly ratio: number
  private phase = 0
  private pending: number[] = []
  private sequence = 0

  /**
   * @param inputRate - Native `AudioContext.sampleRate` in Hz.
   * @param targetRate - Target streaming sample rate in Hz (default `16000`).
   * @param frameMs - Target frame duration in milliseconds (default `20`).
   */
  constructor(
    inputRate: number,
    targetRate: SpeechSampleRate = SCREEN_BAR_PCM_SAMPLE_RATE,
    frameMs: number = SCREEN_BAR_PCM_FRAME_MS,
  ) {
    if (!Number.isFinite(inputRate) || inputRate <= 0) {
      throw new Error(`Pcm20msFramer: inputRate must be positive, received ${String(inputRate)}`)
    }
    this.inputRate = inputRate
    this.targetRate = targetRate
    this.frameSamples = Math.max(1, Math.round((targetRate * frameMs) / 1000))
    this.ratio = this.inputRate / this.targetRate
  }

  /** Number of signed 16-bit samples emitted per frame (320 at 16 kHz / 20 ms). */
  get samplesPerFrame(): number { return this.frameSamples }

  /**
   * Consume one mono Float32 quantum (`[-1, 1]`) and return zero or more complete PCM-16 frames.
   * @param input - Mono floating-point audio samples from the microphone.
   * @returns Complete fixed-size PCM-16 frames with measured RMS levels.
   */
  push(input: Float32Array): FramedPcmPacket[] {
    if (input.length === 0) return []
    let cursor = this.phase
    while (cursor < input.length) {
      const idx = Math.floor(cursor)
      const frac = cursor - idx
      const a = input[idx] ?? 0
      const b = idx + 1 < input.length ? (input[idx + 1] ?? a) : a
      const sample = Math.max(-1, Math.min(1, a + (b - a) * frac))
      this.pending.push(sample)
      cursor += this.ratio
    }
    this.phase = cursor - input.length

    const emitted: FramedPcmPacket[] = []
    while (this.pending.length >= this.frameSamples) {
      const chunk = this.pending.splice(0, this.frameSamples)
      const pcm = new Int16Array(this.frameSamples)
      let energySum = 0
      for (let i = 0; i < this.frameSamples; i++) {
        const s = chunk[i] ?? 0
        energySum += s * s
        pcm[i] = Math.round(s * (s < 0 ? 32768 : 32767))
      }
      const rms = Math.sqrt(energySum / this.frameSamples)
      emitted.push({
        sequence: this.sequence++,
        sampleRate: this.targetRate,
        channels: 1,
        rms,
        pcm,
      })
    }
    return emitted
  }

  /**
   * Flush any remaining partial samples zero-padded to a final frame, or return `undefined` if empty.
   * @returns Final padded PCM frame, or `undefined` when no samples are pending.
   */
  flush(): FramedPcmPacket | undefined {
    if (this.pending.length === 0) return undefined
    const pcm = new Int16Array(this.frameSamples)
    let energySum = 0
    for (let i = 0; i < this.pending.length; i++) {
      const s = this.pending[i] ?? 0
      energySum += s * s
      pcm[i] = Math.round(s * (s < 0 ? 32768 : 32767))
    }
    const rms = Math.sqrt(energySum / this.frameSamples)
    this.pending = []
    this.phase = 0
    return {
      sequence: this.sequence++,
      sampleRate: this.targetRate,
      channels: 1,
      rms,
      pcm,
    }
  }
}

/**
 * Self-contained `AudioWorkletProcessor` script registered as `'orsus-pcm-20ms-processor'`.
 * Downsamples Web Audio float quanta to 16 kHz mono Int16 20 ms frames (320 samples) and
 * transfers each `Int16Array.buffer` zero-copy across its `MessagePort`.
 */
export const SCREEN_BAR_AUDIO_WORKLET_SOURCE = `
class OrsusPcm20msProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const procOpts = (options && options.processorOptions) || {};
    this.targetRate = procOpts.targetRate || 16000;
    this.frameSamples = Math.max(1, Math.round((this.targetRate * (procOpts.frameMs || 20)) / 1000));
    this.ratio = sampleRate / this.targetRate;
    this.phase = 0;
    this.pending = [];
    this.sequence = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const mono = channels[0];
    if (!mono || mono.length === 0) return true;
    let cursor = this.phase;
    while (cursor < mono.length) {
      const idx = Math.floor(cursor);
      const frac = cursor - idx;
      const a = mono[idx] || 0;
      const b = idx + 1 < mono.length ? (mono[idx + 1] || a) : a;
      const clamped = Math.max(-1, Math.min(1, a + (b - a) * frac));
      this.pending.push(clamped);
      cursor += this.ratio;
    }
    this.phase = cursor - mono.length;
    while (this.pending.length >= this.frameSamples) {
      const chunk = this.pending.splice(0, this.frameSamples);
      const pcm = new Int16Array(this.frameSamples);
      let sum = 0;
      for (let i = 0; i < this.frameSamples; i++) {
        const s = chunk[i] || 0;
        sum += s * s;
        pcm[i] = Math.round(s * (s < 0 ? 32768 : 32767));
      }
      const rms = Math.sqrt(sum / this.frameSamples);
      this.port.postMessage(
        {
          type: 'pcm-frame',
          sequence: this.sequence++,
          sampleRate: this.targetRate,
          channels: 1,
          rms,
          pcm,
        },
        [pcm.buffer],
      );
    }
    return true;
  }
}
registerProcessor('orsus-pcm-20ms-processor', OrsusPcm20msProcessor);
`.trim()

/** Message posted from the `AudioWorkletProcessor` over its `MessagePort`. */
export interface WorkletPcmFrameMessage {
  readonly type: 'pcm-frame'
  readonly sequence: number
  readonly sampleRate: SpeechSampleRate
  readonly channels: number
  readonly rms: number
  readonly pcm: Int16Array | ArrayBuffer
}

/** Narrow binary audio transport matching `window.orsusScreenBar.audio.frames`. */
export interface ScreenBarAudioSink {
  send(frame: ArrayBuffer | Int16Array, metadata: ScreenBarAudioFrameMetadata): void
  attachPort?(port: MessagePort, config?: ScreenBarAudioPortConfig): void
}

/** Options controlling {@link ScreenBarVoiceCapture}. */
export interface ScreenBarVoiceCaptureOptions {
  /** Destination binary audio bridge (`window.orsusScreenBar.audio.frames`). */
  readonly sink: ScreenBarAudioSink
  /** Stream identifier stamped onto every `OAF1` audio frame. */
  readonly streamId: number
  /** Optional preferred audio input `deviceId` (`undefined` uses the system default microphone). */
  readonly deviceId?: string
  /** Target PCM sample rate in Hz (default `16000`). */
  readonly sampleRate?: SpeechSampleRate
  /** Target frame duration in milliseconds (default `20`). */
  readonly frameMs?: number
  /** Maximum waveform level update rate in Hz (default `30`). */
  readonly levelFps?: number
  /** Receives measured RMS audio level `[0, 1]` throttled to `levelFps` (30 Hz). */
  readonly onLevel?: (level: number) => void
  /** Invoked when a saved `deviceId` is no longer present and capture fell back to the default microphone. */
  readonly onDeviceFallback?: (missingDeviceId: string) => void
  /** Receives capture errors (permission denied, device missing, device busy, interrupted). */
  readonly onError?: (
    code: 'unavailable' | 'permission' | 'device-missing' | 'device-busy' | 'interrupted',
    message: string,
  ) => void
  /** Monotonic clock in ms; defaults to `performance.now`. */
  readonly now?: () => number
}

function isWorkletPcmMessage(value: unknown): value is WorkletPcmFrameMessage {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return record.type === 'pcm-frame'
    && typeof record.sequence === 'number'
    && typeof record.sampleRate === 'number'
    && typeof record.channels === 'number'
    && typeof record.rms === 'number'
    && (record.pcm instanceof Int16Array || record.pcm instanceof ArrayBuffer)
}

/**
 * Owns live microphone capture in the floating bar window: acquires echo-cancelled mono audio,
 * runs the 16 kHz / 20 ms `AudioWorklet`, forwards PCM frames via transferred `MessagePort` or
 * binary IPC, emits 30 Hz RMS levels for the waveform, and guarantees full cleanup on stop.
 */
export class ScreenBarVoiceCapture {
  private readonly sink: ScreenBarAudioSink
  private readonly streamId: number
  private readonly deviceId: string | undefined
  private readonly sampleRate: SpeechSampleRate
  private readonly frameMs: number
  private readonly minLevelIntervalMs: number
  private readonly onLevel: ((level: number) => void) | undefined
  private readonly onDeviceFallback: ((missingDeviceId: string) => void) | undefined
  private readonly onError: ScreenBarVoiceCaptureOptions['onError']
  private readonly now: () => number
  private stream: MediaStream | undefined
  private audioContext: AudioContext | undefined
  private workletNode: AudioWorkletNode | undefined
  private relayPort: MessagePort | undefined
  private workletUrl: string | undefined
  private lastLevelAt = -Infinity
  private lastSequence = 0
  private active = false
  private disposed = false

  /** @param options - Binary audio sink, stream id, framing rates, and level/error callbacks. */
  constructor(options: ScreenBarVoiceCaptureOptions) {
    this.sink = options.sink
    this.streamId = options.streamId
    this.deviceId = options.deviceId?.trim() || undefined
    this.sampleRate = options.sampleRate ?? SCREEN_BAR_PCM_SAMPLE_RATE
    this.frameMs = options.frameMs ?? SCREEN_BAR_PCM_FRAME_MS
    const fps = Math.max(1, options.levelFps ?? 30)
    this.minLevelIntervalMs = 1000 / fps
    this.onLevel = options.onLevel
    this.onDeviceFallback = options.onDeviceFallback
    this.onError = options.onError
    this.now = options.now ?? (() => performance.now())
  }

  /** Whether microphone capture is currently active. */
  get isActive(): boolean { return this.active }

  /**
   * Request microphone access and start streaming 16 kHz / 20 ms PCM-16 frames.
   * Rejects cleanly with a structured error callback if Web Audio or permissions are unavailable.
   * @returns Completion once capture is active or aborted.
   */
  async start(): Promise<void> {
    if (this.disposed || this.active) return
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
    if (mediaDevices?.getUserMedia === undefined || typeof AudioContext === 'undefined') {
      this.onError?.('unavailable', 'Microphone capture is unavailable in this environment')
      return
    }
    const baseAudioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    }
    let mediaStream: MediaStream
    try {
      mediaStream = await mediaDevices.getUserMedia({
        audio: this.deviceId === undefined
          ? baseAudioConstraints
          : { ...baseAudioConstraints, deviceId: { exact: this.deviceId } },
        video: false,
      })
    } catch (error) {
      const errorName = error instanceof DOMException ? error.name : (error instanceof Error ? error.name : '')
      if (this.deviceId !== undefined && (errorName === 'NotFoundError' || errorName === 'OverconstrainedError')) {
        try {
          mediaStream = await mediaDevices.getUserMedia({
            audio: baseAudioConstraints,
            video: false,
          })
          this.onDeviceFallback?.(this.deviceId)
        } catch (fallbackError) {
          this.reportGetUserMediaError(fallbackError)
          return
        }
      } else {
        this.reportGetUserMediaError(error)
        return
      }
    }
    if (this.isDisposed()) {
      for (const track of mediaStream.getTracks()) track.stop()
      return
    }
    this.stream = mediaStream
    for (const track of mediaStream.getTracks()) {
      track.addEventListener('ended', () => {
        if (!this.disposed && this.active) {
          this.onError?.('interrupted', 'Microphone track ended unexpectedly')
          void this.stop()
        }
      }, { once: true })
    }
    try {
      const context = new AudioContext({ sampleRate: this.sampleRate })
      this.audioContext = context
      if (!('audioWorklet' in context) || typeof AudioWorkletNode === 'undefined') {
        throw new Error('AudioWorklet is unavailable')
      }
      const blob = new Blob([SCREEN_BAR_AUDIO_WORKLET_SOURCE], { type: 'application/javascript' })
      const url = URL.createObjectURL(blob)
      this.workletUrl = url
      await context.audioWorklet.addModule(url)
      if (this.isDisposed()) {
        await this.cleanup(false)
        return
      }
      const source = context.createMediaStreamSource(mediaStream)
      const worklet = new AudioWorkletNode(context, 'orsus-pcm-20ms-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        processorOptions: {
          targetRate: this.sampleRate,
          frameMs: this.frameMs,
        },
      })
      this.workletNode = worklet

      if (typeof MessageChannel !== 'undefined' && this.sink.attachPort !== undefined) {
        const portConfig: ScreenBarAudioPortConfig = {
          streamId: this.streamId,
          sampleRate: this.sampleRate,
          channels: 1,
        }
        const channel = new MessageChannel()
        try {
          this.sink.attachPort(channel.port2, portConfig)
          this.relayPort = channel.port1
        } catch (_error) {
          // The sink still accepts binary frames when its port cannot be transferred.
          channel.port1.close()
          channel.port2.close()
          this.relayPort = undefined
        }
      }

      worklet.port.onmessage = (event: MessageEvent<unknown>) => {
        this.handleWorkletMessage(event.data)
      }
      source.connect(worklet)
      this.active = true
    } catch (error) {
      await this.cleanup(false)
      this.onError?.('unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Process one decoded worklet PCM frame message, updating 30 Hz levels and forwarding binary audio.
   * Exposed for deterministic unit tests without requiring a live hardware microphone.
   * @param data - Message payload emitted by the `AudioWorkletProcessor`.
   */
  handleWorkletMessage(data: unknown): void {
    if (this.disposed || !isWorkletPcmMessage(data)) return
    this.lastSequence = data.sequence + 1
    const timestamp = this.now()
    if (timestamp - this.lastLevelAt >= this.minLevelIntervalMs) {
      this.lastLevelAt = timestamp
      this.onLevel?.(Math.max(0, Math.min(1, data.rms)))
    }
    const metadata: ScreenBarAudioFrameMetadata = {
      streamId: this.streamId,
      sequence: data.sequence,
      sampleRate: data.sampleRate,
      channels: data.channels,
    }
    if (this.relayPort !== undefined) {
      const buffer = data.pcm instanceof Int16Array ? data.pcm.buffer : data.pcm
      this.relayPort.postMessage({ metadata, pcm: data.pcm }, [buffer])
      return
    }
    this.sink.send(data.pcm, metadata)
  }

  /**
   * Stop capture, send an `endOfStream` marker frame so recognition flushes, and release tracks.
   * @returns Completion once the `AudioContext` closes.
   */
  async stop(): Promise<void> {
    if (!this.active && this.stream === undefined && this.audioContext === undefined) return
    await this.cleanup(true)
  }

  /**
   * Permanently dispose this capture instance and release every audio resource.
   * @returns Completion after teardown finishes.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.cleanup(this.active)
  }

  private isDisposed(): boolean {
    return this.disposed
  }

  private reportGetUserMediaError(error: unknown): void {
    const name = error instanceof DOMException ? error.name : (error instanceof Error ? error.name : '')
    const message = error instanceof Error ? error.message : String(error)
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      this.onError?.('permission', message)
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
      this.onError?.('device-missing', message)
    } else if (name === 'NotReadableError' || name === 'TrackStartError') {
      this.onError?.('device-busy', message)
    } else {
      this.onError?.('unavailable', message)
    }
  }

  private async cleanup(sendEndOfStream: boolean): Promise<void> {
    this.active = false
    if (sendEndOfStream) {
      const eosMeta: ScreenBarAudioFrameMetadata = {
        streamId: this.streamId,
        sequence: this.lastSequence++,
        sampleRate: this.sampleRate,
        channels: 1,
        endOfStream: true,
      }
      if (this.relayPort !== undefined) {
        const empty = new Int16Array(0)
        this.relayPort.postMessage({ metadata: eosMeta, pcm: empty }, [empty.buffer])
      } else {
        this.sink.send(new Int16Array(0), eosMeta)
      }
    }
    if (this.workletNode !== undefined) {
      this.workletNode.port.onmessage = null
      try { this.workletNode.disconnect() } catch (_error) {
        // Disconnecting an already detached worklet node is safe to ignore during teardown.
      }
      this.workletNode = undefined
    }
    if (this.relayPort !== undefined) {
      this.relayPort.close()
      this.relayPort = undefined
    }
    if (this.stream !== undefined) {
      for (const track of this.stream.getTracks()) track.stop()
      this.stream = undefined
    }
    if (this.workletUrl !== undefined) {
      URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = undefined
    }
    const context = this.audioContext
    this.audioContext = undefined
    if (context !== undefined && context.state !== 'closed') {
      try { await context.close() } catch (_error) {
        // AudioContext close errors during teardown must not reject caller disposal.
      }
    }
    this.onLevel?.(0)
  }
}
