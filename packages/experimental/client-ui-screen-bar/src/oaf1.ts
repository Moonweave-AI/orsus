/**
 * Binary `OAF1` PCM-S16LE wire codec matching `apps/desktop/src/host-protocol.ts` byte-for-byte.
 * Shared by the Host voice-stream bridge and deterministic binary audio tests.
 * @module @moonweaveai/orsus-experimental-client-ui-screen-bar/oaf1
 */

import type { SpeechSampleRate } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import type { ScreenBarAudioFrameMetadata } from './types.ts'

/** 4-byte ASCII magic header (`OAF1`) for binary screen audio frames. */
export const OAF1_MAGIC = new Uint8Array([0x4f, 0x41, 0x46, 0x31])

/** Binary audio frame wire header version. */
export const OAF1_VERSION = 1

/** Fixed 24-byte header size preceding raw PCM-S16LE bytes. */
export const OAF1_HEADER_BYTES = 24

/** Maximum PCM payload bytes permitted in one binary audio frame (1 MiB). */
export const OAF1_MAX_PAYLOAD_BYTES = 1024 * 1024

const OAF1_FORMAT_PCM_S16LE = 1
const OAF1_FLAG_END_OF_STREAM = 1 << 0
const VALID_SAMPLE_RATES = new Set<number>([16000, 24000, 48000])

/** Input payload for encoding one binary `OAF1` audio frame. */
export interface Oaf1FrameInput extends ScreenBarAudioFrameMetadata {
  /** Signed 16-bit PCM sample buffer or raw little-endian PCM bytes. */
  readonly pcm: Int16Array | Uint8Array
}

/** Decoded binary `OAF1` audio frame with raw mono/multi-channel signed 16-bit PCM samples. */
export interface Oaf1Frame extends ScreenBarAudioFrameMetadata {
  /** True when this frame terminates the audio stream. */
  readonly endOfStream: boolean
  /** Decoded signed 16-bit PCM samples. */
  readonly pcm: Int16Array
}

/** Machine-readable failure codes for `OAF1` encoding and decoding. */
export type Oaf1ErrorCode =
  | 'invalid-metadata'
  | 'invalid-magic'
  | 'unsupported-version'
  | 'unsupported-format'
  | 'invalid-length'
  | 'truncated-frame'
  | 'frame-too-large'

/** Structured error raised when an `OAF1` packet violates header or payload invariants. */
export class Oaf1FrameError extends Error {
  /** Machine-readable failure discriminant. */
  readonly code: Oaf1ErrorCode

  /**
   * @param code - Structured error code.
   * @param message - Actionable diagnostic describing the violated wire rule.
   */
  constructor(code: Oaf1ErrorCode, message: string) {
    super(message)
    this.name = 'Oaf1FrameError'
    this.code = code
  }
}

function isUint32(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff
}

function isLittleEndianHost(): boolean {
  const probe = new Uint16Array([0x0102])
  return new Uint8Array(probe.buffer)[0] === 0x02
}

const LITTLE_ENDIAN_HOST = isLittleEndianHost()

/**
 * Encode one PCM-S16LE audio frame into a length-prefixed `OAF1` binary packet.
 * @param frame - Validated stream metadata and PCM sample payload.
 * @returns Binary packet bytes starting with `OAF1`.
 */
export function encodeOaf1Frame(frame: Oaf1FrameInput): Uint8Array {
  if (!isUint32(frame.streamId)
    || !isUint32(frame.sequence)
    || !VALID_SAMPLE_RATES.has(frame.sampleRate)
    || !Number.isSafeInteger(frame.channels)
    || frame.channels < 1
    || frame.channels > 8) {
    throw new Oaf1FrameError('invalid-metadata', 'OAF1 frame: invalid stream metadata')
  }
  const byteLength = frame.pcm.byteLength
  if (byteLength > OAF1_MAX_PAYLOAD_BYTES) {
    throw new Oaf1FrameError('frame-too-large', `OAF1 frame: payload ${byteLength} exceeds ${OAF1_MAX_PAYLOAD_BYTES} bytes`)
  }
  if (byteLength % 2 !== 0) {
    throw new Oaf1FrameError('invalid-length', `OAF1 frame: PCM-S16LE payload length ${byteLength} must be even`)
  }
  const packet = new Uint8Array(OAF1_HEADER_BYTES + byteLength)
  packet.set(OAF1_MAGIC, 0)
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  view.setUint8(4, OAF1_VERSION)
  view.setUint8(5, frame.channels)
  view.setUint8(6, OAF1_FORMAT_PCM_S16LE)
  view.setUint8(7, frame.endOfStream === true ? OAF1_FLAG_END_OF_STREAM : 0)
  view.setUint32(8, frame.streamId, true)
  view.setUint32(12, frame.sequence, true)
  view.setUint32(16, frame.sampleRate, true)
  view.setUint32(20, byteLength, true)
  if (frame.pcm instanceof Uint8Array) {
    packet.set(frame.pcm, OAF1_HEADER_BYTES)
  } else if (LITTLE_ENDIAN_HOST) {
    packet.set(new Uint8Array(frame.pcm.buffer, frame.pcm.byteOffset, frame.pcm.byteLength), OAF1_HEADER_BYTES)
  } else {
    for (let index = 0; index < frame.pcm.length; index++) {
      view.setInt16(OAF1_HEADER_BYTES + index * 2, frame.pcm[index] ?? 0, true)
    }
  }
  return packet
}

interface ParsedOaf1Header {
  readonly streamId: number
  readonly sequence: number
  readonly sampleRate: SpeechSampleRate
  readonly channels: number
  readonly endOfStream: boolean
  readonly byteLength: number
}

function parseOaf1Header(bytes: Uint8Array, offset: number): ParsedOaf1Header {
  for (let index = 0; index < OAF1_MAGIC.length; index++) {
    if (bytes[offset + index] !== OAF1_MAGIC[index]) {
      throw new Oaf1FrameError('invalid-magic', 'OAF1 frame: invalid magic header')
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, OAF1_HEADER_BYTES)
  const version = view.getUint8(4)
  if (version !== OAF1_VERSION) {
    throw new Oaf1FrameError('unsupported-version', `OAF1 frame: unsupported version ${version}`)
  }
  const channels = view.getUint8(5)
  const format = view.getUint8(6)
  const flags = view.getUint8(7)
  if (format !== OAF1_FORMAT_PCM_S16LE) {
    throw new Oaf1FrameError('unsupported-format', `OAF1 frame: unsupported format ${format}`)
  }
  const streamId = view.getUint32(8, true)
  const sequence = view.getUint32(12, true)
  const sampleRate = view.getUint32(16, true)
  const byteLength = view.getUint32(20, true)
  if (channels < 1 || channels > 8 || !VALID_SAMPLE_RATES.has(sampleRate)) {
    throw new Oaf1FrameError('invalid-metadata', 'OAF1 frame: unsupported channel count or sample rate')
  }
  if (byteLength > OAF1_MAX_PAYLOAD_BYTES) {
    throw new Oaf1FrameError('frame-too-large', `OAF1 frame: payload ${byteLength} exceeds ${OAF1_MAX_PAYLOAD_BYTES} bytes`)
  }
  if (byteLength % 2 !== 0) {
    throw new Oaf1FrameError('invalid-length', `OAF1 frame: payload length ${byteLength} must be even`)
  }
  return {
    streamId,
    sequence,
    sampleRate: sampleRate as SpeechSampleRate,
    channels,
    endOfStream: (flags & OAF1_FLAG_END_OF_STREAM) !== 0,
    byteLength,
  }
}

function decodePcmPayload(bytes: Uint8Array, offset: number, byteLength: number): Int16Array {
  const sampleCount = byteLength / 2
  const pcm = new Int16Array(sampleCount)
  if (LITTLE_ENDIAN_HOST) {
    new Uint8Array(pcm.buffer).set(bytes.subarray(offset, offset + byteLength))
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, byteLength)
    for (let index = 0; index < sampleCount; index++) pcm[index] = view.getInt16(index * 2, true)
  }
  return pcm
}

/**
 * Decode one complete binary `OAF1` audio frame packet.
 * @param bytes - Complete framed binary packet.
 * @returns Decoded header metadata and PCM-S16LE sample buffer.
 */
export function decodeOaf1Frame(bytes: Uint8Array): Oaf1Frame {
  if (bytes.byteLength < OAF1_HEADER_BYTES) {
    throw new Oaf1FrameError('truncated-frame', 'OAF1 frame: packet shorter than header')
  }
  const header = parseOaf1Header(bytes, 0)
  const expectedLength = OAF1_HEADER_BYTES + header.byteLength
  if (bytes.byteLength < expectedLength) {
    throw new Oaf1FrameError('truncated-frame', `OAF1 frame: expected ${expectedLength} bytes, got ${bytes.byteLength}`)
  }
  if (bytes.byteLength > expectedLength) {
    throw new Oaf1FrameError('invalid-length', `OAF1 frame: trailing bytes after frame (${bytes.byteLength} > ${expectedLength})`)
  }
  return {
    streamId: header.streamId,
    sequence: header.sequence,
    sampleRate: header.sampleRate,
    channels: header.channels,
    endOfStream: header.endOfStream,
    pcm: decodePcmPayload(bytes, OAF1_HEADER_BYTES, header.byteLength),
  }
}

/** Incremental decoder extracting `OAF1` binary audio frames from arbitrary transport chunks. */
export class Oaf1StreamDecoder {
  private buffer: Uint8Array = new Uint8Array(0)

  /** Pending buffered bytes awaiting completion of the next frame. */
  get bufferedBytes(): number { return this.buffer.byteLength }

  /**
   * Append one incoming binary chunk and extract every complete `OAF1` frame in arrival order.
   * Discards corrupted buffered bytes if header validation fails.
   * @param chunk - Incoming raw binary bytes.
   * @returns Decoded `OAF1` frames extracted from the chunk.
   */
  push(chunk: Uint8Array): Oaf1Frame[] {
    if (chunk.byteLength === 0) return []
    const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength)
    combined.set(this.buffer, 0)
    combined.set(chunk, this.buffer.byteLength)
    let offset = 0
    const frames: Oaf1Frame[] = []
    try {
      while (combined.byteLength - offset >= OAF1_HEADER_BYTES) {
        const header = parseOaf1Header(combined, offset)
        const total = OAF1_HEADER_BYTES + header.byteLength
        if (combined.byteLength - offset < total) break
        frames.push({
          streamId: header.streamId,
          sequence: header.sequence,
          sampleRate: header.sampleRate,
          channels: header.channels,
          endOfStream: header.endOfStream,
          pcm: decodePcmPayload(combined, offset + OAF1_HEADER_BYTES, header.byteLength),
        })
        offset += total
      }
      this.buffer = offset === combined.byteLength ? new Uint8Array(0) : combined.slice(offset)
      return frames
    } catch (error) {
      this.buffer = new Uint8Array(0)
      throw error
    }
  }

  /** Discard any partial buffered bytes. */
  reset(): void {
    this.buffer = new Uint8Array(0)
  }
}
