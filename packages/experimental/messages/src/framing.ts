/**
 * 4-byte big-endian length prefix around one UTF-8 JSON-RPC message.
 * Logs never belong on this stream.
 */

import { MessageError } from './errors.ts'

export const MAX_FRAME_BYTES = 1_048_576

/**
 * Encode one JSON value as a frame.
 * @param payload - JSON-RPC message.
 * @returns the length prefix and the UTF-8 body.
 */
export function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  if (body.length > MAX_FRAME_BYTES) throw new MessageError('invalid_argument', 'The frame exceeds the size limit.')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header, body])
}

/** Incremental frame parser. */
export class FrameDecoder {
  private readonly pending: Buffer[] = []
  private pendingBytes = 0

  /**
   * Accept bytes and return every complete payload.
   * @param chunk - newly read bytes.
   * @returns decoded JSON values.
   */
  push(chunk: Buffer): unknown[] {
    this.pending.push(chunk)
    this.pendingBytes += chunk.length
    const values: unknown[] = []
    for (;;) {
      if (this.pendingBytes < 4) return values
      const buffered = Buffer.concat(this.pending)
      const length = buffered.readUInt32BE(0)
      if (length > MAX_FRAME_BYTES) throw new MessageError('invalid_argument', 'The frame exceeds the size limit.')
      if (buffered.length < 4 + length) {
        this.pending.splice(0, this.pending.length, buffered)
        this.pendingBytes = buffered.length
        return values
      }
      const body = buffered.subarray(4, 4 + length)
      const rest = buffered.subarray(4 + length)
      this.pending.splice(0, this.pending.length, rest)
      this.pendingBytes = rest.length
      try {
        values.push(JSON.parse(body.toString('utf8')))
      } catch {
        throw new MessageError('decode_failed', 'The frame is not JSON.')
      }
    }
  }
}

/**
 * Run the JSON-RPC loop on a pair of streams.
 * @param input - request bytes.
 * @param output - response bytes.
 * @param handle - one method call.
 * @returns resolves when the input ends.
 */
export async function runFrames(
  input: AsyncIterable<Buffer | string>,
  output: { write(chunk: Buffer): unknown },
  handle: (message: { id?: unknown; method?: unknown; params?: unknown }) => unknown,
): Promise<void> {
  const decoder = new FrameDecoder()
  for await (const chunk of input) {
    const text = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    for (const message of decoder.push(text)) {
      const record = message as { id?: unknown; method?: unknown; params?: unknown }
      const id = record.id ?? null
      try {
        if (typeof record.method !== 'string') throw new MessageError('invalid_argument', 'A method name is required.')
        const result = handle({ ...record, method: record.method, params: record.params ?? {} })
        output.write(encodeFrame({ jsonrpc: '2.0', id, result }))
      } catch (error) {
        const coded = error instanceof MessageError ? error : new MessageError('decode_failed', 'The request failed.')
        output.write(encodeFrame({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: coded.message, data: { code: coded.code, retryable: coded.retryable } },
        }))
      }
    }
  }
}
