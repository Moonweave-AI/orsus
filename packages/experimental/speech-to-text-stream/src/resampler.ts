/** Deterministic phase-continuous linear resampler for mono PCM-16 streaming frames. */
import type { SpeechSampleRate } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { assertNever } from '@moonweaveai/orsus-util-values'

const INT16_SCALE = 32768
const INT16_MIN = -32768
const INT16_MAX = 32767

function validatedRate(rate: SpeechSampleRate): number {
  switch (rate) {
    case 16000:
      return 16000
    case 24000:
      return 24000
    case 48000:
      return 48000
    default:
      return assertNever(rate, 'SpeechSampleRate')
  }
}

function clampFloatSample(value: number): number {
  if (value > 1) return 1
  if (value < -1) return -1
  return value
}

function clampInt16Sample(value: number): number {
  const rounded = Math.round(value)
  if (rounded > INT16_MAX) return INT16_MAX
  if (rounded < INT16_MIN) return INT16_MIN
  return rounded
}

/**
 * Phase-continuous streaming linear resampler converting `16000`, `24000`, or `48000` Hz mono PCM-16
 * frames to `16000` Hz `Float32Array` (for local Zipformer/Silero) or another target PCM-16 rate.
 */
export class PcmResampler {
  private readonly inputRate: number
  private readonly outputRate: number
  private readonly step: number
  private hasPrev = false
  private prevSample = 0
  private offset = 0

  constructor(inputSampleRate: SpeechSampleRate, outputSampleRate: SpeechSampleRate = 16000) {
    this.inputRate = validatedRate(inputSampleRate)
    this.outputRate = validatedRate(outputSampleRate)
    this.step = this.inputRate / this.outputRate
  }

  /**
   * Resample one mono PCM-16 frame into normalized `Float32Array` samples in `[-1, 1]`.
   * @param frame - input mono PCM-16 audio samples at the configured input sample rate.
   * @returns resampled mono float32 audio samples at the configured output sample rate.
   */
  pushToFloat32(frame: Int16Array): Float32Array {
    const length = frame.length
    if (length === 0) return new Float32Array(0)
    if (this.inputRate === this.outputRate) {
      const output = new Float32Array(length)
      for (let i = 0; i < length; i++) {
        output[i] = clampFloatSample((frame[i] ?? 0) / INT16_SCALE)
      }
      this.prevSample = frame[length - 1] ?? 0
      this.hasPrev = true
      return output
    }
    const maxPos = length - 1
    const count = this.offset <= maxPos ? Math.floor((maxPos - this.offset) / this.step) + 1 : 0
    const output = new Float32Array(count)
    let pos = this.offset
    for (let outIndex = 0; outIndex < count; outIndex++) {
      const sample = this.interpolate(frame, pos)
      output[outIndex] = clampFloatSample(sample / INT16_SCALE)
      pos += this.step
    }
    this.prevSample = frame[length - 1] ?? 0
    this.hasPrev = true
    this.offset = pos - length
    return output
  }

  /**
   * Resample one mono PCM-16 frame into mono PCM-16 samples at the configured output sample rate.
   * Returns the input array directly without copying when input and output sample rates match.
   * @param frame - input mono PCM-16 audio samples at the configured input sample rate.
   * @returns mono PCM-16 samples at the configured output sample rate.
   */
  pushToInt16(frame: Int16Array): Int16Array {
    const length = frame.length
    if (length === 0) return new Int16Array(0)
    if (this.inputRate === this.outputRate) {
      this.prevSample = frame[length - 1] ?? 0
      this.hasPrev = true
      return frame
    }
    const maxPos = length - 1
    const count = this.offset <= maxPos ? Math.floor((maxPos - this.offset) / this.step) + 1 : 0
    const output = new Int16Array(count)
    let pos = this.offset
    for (let outIndex = 0; outIndex < count; outIndex++) {
      output[outIndex] = clampInt16Sample(this.interpolate(frame, pos))
      pos += this.step
    }
    this.prevSample = frame[length - 1] ?? 0
    this.hasPrev = true
    this.offset = pos - length
    return output
  }

  /**
   * Emit any trailing straddling sample buffered across frame boundaries as `Float32Array` and reset state.
   * @returns zero or one trailing float32 sample.
   */
  flushToFloat32(): Float32Array {
    if (this.inputRate === this.outputRate || !this.hasPrev || this.offset >= 0) {
      this.reset()
      return new Float32Array(0)
    }
    const sample = clampFloatSample(this.prevSample / INT16_SCALE)
    this.reset()
    return new Float32Array([sample])
  }

  /**
   * Emit any trailing straddling sample buffered across frame boundaries as `Int16Array` and reset state.
   * @returns zero or one trailing PCM-16 sample.
   */
  flushToInt16(): Int16Array {
    if (this.inputRate === this.outputRate || !this.hasPrev || this.offset >= 0) {
      this.reset()
      return new Int16Array(0)
    }
    const sample = clampInt16Sample(this.prevSample)
    this.reset()
    return new Int16Array([sample])
  }

  /** Clear cross-frame interpolation state. */
  reset(): void {
    this.hasPrev = false
    this.prevSample = 0
    this.offset = 0
  }

  private interpolate(frame: Int16Array, pos: number): number {
    const base = Math.floor(pos)
    const frac = pos - base
    const s0 = base < 0 ? (this.hasPrev ? this.prevSample : (frame[0] ?? 0)) : (frame[base] ?? 0)
    if (frac === 0) return s0
    const nextIndex = base + 1
    const s1 = nextIndex < frame.length ? (frame[nextIndex] ?? s0) : s0
    return s0 + (s1 - s0) * frac
  }
}

/**
 * Resample one complete mono PCM-16 buffer into 16 kHz `Float32Array` samples.
 * @param frame - complete mono PCM-16 samples.
 * @param inputSampleRate - sample rate of `frame` in Hz.
 * @returns resampled 16 kHz float32 audio samples in `[-1, 1]`.
 */
export function resamplePcm16ToFloat32(frame: Int16Array, inputSampleRate: SpeechSampleRate): Float32Array {
  const resampler = new PcmResampler(inputSampleRate, 16000)
  const main = resampler.pushToFloat32(frame)
  const tail = resampler.flushToFloat32()
  if (tail.length === 0) return main
  const combined = new Float32Array(main.length + tail.length)
  combined.set(main)
  combined.set(tail, main.length)
  return combined
}

/**
 * Resample one complete mono PCM-16 buffer to another supported PCM-16 sample rate.
 * @param frame - complete mono PCM-16 samples.
 * @param inputSampleRate - sample rate of `frame` in Hz.
 * @param outputSampleRate - target sample rate in Hz.
 * @returns resampled mono PCM-16 audio samples.
 */
export function resamplePcm16(
  frame: Int16Array,
  inputSampleRate: SpeechSampleRate,
  outputSampleRate: SpeechSampleRate,
): Int16Array {
  const resampler = new PcmResampler(inputSampleRate, outputSampleRate)
  const main = resampler.pushToInt16(frame)
  const tail = resampler.flushToInt16()
  if (tail.length === 0) return main
  const combined = new Int16Array(main.length + tail.length)
  combined.set(main)
  combined.set(tail, main.length)
  return combined
}
