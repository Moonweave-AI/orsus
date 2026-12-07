/**
 * Frame format of the egress tunnel between the Host and the in-image relay (`egress-relay.mjs --tunnel`). The relay
 * keeps its own copy of this code, and a test runs the real relay against it.
 * @module @moonweaveai/cantilune-experimental-environment-docker/tunnel-frames
 */

/** Frame types; each frame is a type byte, a 4-byte big-endian stream id, a 4-byte big-endian payload length, and the payload. */
export const FRAME = {
  /** Relay to Host: open a stream; the payload is the route index (2 bytes, big-endian). */
  OPEN: 1,
  /** Either direction: stream bytes, within the sender's credit. */
  DATA: 2,
  /** Either direction: the sender writes no more on the stream. */
  END: 3,
  /** Either direction: abort the stream. */
  RESET: 4,
  /** Either direction: bytes consumed (4 bytes, big-endian), returned to the sender as credit. */
  WINDOW: 5,
  /** Relay to Host: every listener is bound; stream id 0. */
  READY: 6,
} as const

/** Bytes of a frame header. */
export const FRAME_HEADER_BYTES = 9

/** Largest payload of any frame, in bytes; also the smallest usable per-stream window. */
export const FRAME_MAX_PAYLOAD_BYTES = 16 * 1024

/**
 * Encode one frame.
 * @param type - frame type.
 * @param id - stream id; 0 for {@link FRAME.READY}.
 * @param payload - at most {@link FRAME_MAX_PAYLOAD_BYTES} bytes.
 * @returns the frame bytes.
 */
export function encodeFrame(type: number, id: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length)
  frame.writeUInt8(type, 0)
  frame.writeUInt32BE(id, 1)
  frame.writeUInt32BE(payload.length, 5)
  payload.copy(frame, FRAME_HEADER_BYTES)
  return frame
}

/** Incremental frame parser; it buffers at most one header and one maximum payload. */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  /**
   * Feed bytes and report each complete frame.
   * @param chunk - received bytes.
   * @param onFrame - called once per complete frame, in order.
   * @returns `'oversized'` when a header announces a payload over {@link FRAME_MAX_PAYLOAD_BYTES}, after which the decoder is
   *   unusable; otherwise `undefined`.
   */
  push(chunk: Buffer, onFrame: (type: number, id: number, payload: Buffer) => void): 'oversized' | undefined {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= FRAME_HEADER_BYTES) {
      const length = this.buffer.readUInt32BE(5)
      if (length > FRAME_MAX_PAYLOAD_BYTES) return 'oversized'
      if (this.buffer.length < FRAME_HEADER_BYTES + length) return undefined
      const type = this.buffer.readUInt8(0)
      const id = this.buffer.readUInt32BE(1)
      const payload = Buffer.from(this.buffer.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + length))
      this.buffer = this.buffer.subarray(FRAME_HEADER_BYTES + length)
      onFrame(type, id, payload)
    }
    return undefined
  }
}
