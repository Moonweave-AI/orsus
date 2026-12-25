import type { RawData } from 'ws'

/**
 * Decode one WebSocket frame as UTF-8.
 * @param data - payload in any representation `ws` delivers.
 * @returns the frame text.
 */
export function frameText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}
