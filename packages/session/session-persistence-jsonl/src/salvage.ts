/** Lenient read of a log the strict reader refuses. It only reads: the stored bytes stay as they are. */

import type { SessionSalvage } from '@moonweaveai/orsus-session-persistence'
import { createZstdFrameDecoder, scanZstdFrames } from './zstd.ts'

/** Messages kept from one salvage; a longer log keeps its newest ones. */
const MESSAGE_LIMIT = 200
/** Characters kept of one salvaged message. */
const TEXT_LIMIT = 4000

/** Decompress the leading frames that still decode. */
function plaintext(bytes: Buffer): { readonly text: string; readonly lostFrames: number } {
  const frames: { start: number; end: number }[] = []
  let offset = 0
  let damagedTail = false
  while (offset < bytes.length) {
    try {
      const next = scanZstdFrames(bytes.subarray(offset), 1)
      const frame = next.frames[0]
      if (frame === undefined) {
        damagedTail = next.tornStart !== undefined
        break
      }
      frames.push({ start: offset + frame.start, end: offset + frame.end })
      offset += frame.end
    } catch (_damagedFrameHeader) {
      damagedTail = true
      break
    }
  }
  const decoder = createZstdFrameDecoder()
  const chunks: Buffer[] = []
  try {
    for (const chunk of decoder.decode(bytes, frames)) chunks.push(Buffer.from(chunk))
  } catch (_damagedFrame) {
    // Frames after a damaged one cannot be located reliably, so the readable part ends here.
    return { text: Buffer.concat(chunks).toString('utf8'), lostFrames: frames.length - chunks.length + (damagedTail ? 1 : 0) }
  } finally {
    decoder.close()
  }
  return { text: Buffer.concat(chunks).toString('utf8'), lostFrames: damagedTail ? 1 : 0 }
}

/** The text blocks of one stored message of any released format. */
function messageText(data: unknown): string {
  if (typeof data !== 'object' || data === null) return ''
  const record = data as { readonly message?: { readonly content?: unknown }; readonly content?: unknown }
  const content = record.message?.content ?? record.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block: unknown) => {
    const part = block as { readonly type?: unknown; readonly text?: unknown } | null
    return part?.type === 'text' && typeof part.text === 'string' ? part.text : ''
  }).join('')
}

/**
 * Recover the messages of a stored log line by line.
 * @param bytes - the raw artifact.
 * @param compressed - whether the artifact is a sequence of Zstandard frames.
 * @returns the readable messages and how many records were lost.
 */
export function salvageLog(bytes: Buffer, compressed: boolean): SessionSalvage {
  const source = compressed ? plaintext(bytes) : { text: bytes.toString('utf8'), lostFrames: 0 }
  const messages: { role: 'user' | 'assistant'; text: string }[] = []
  let unreadableRecords = source.lostFrames
  for (const line of source.text.replace(/^\uFEFF/u, '').split('\n')) {
    if (line.trim() === '') continue
    let row: unknown
    try {
      row = JSON.parse(line) as never
    } catch (_damagedLine) {
      unreadableRecords += 1
      continue
    }
    const event = row as { readonly type?: unknown; readonly data?: unknown } | null
    if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
    // Recalled memory and other injected context are recorded as user messages; nobody typed them.
    const source = (event.data as { readonly source?: { readonly kind?: unknown } } | undefined)?.source?.kind
    if (event.type === 'user/message' && source !== undefined && source !== 'user') continue
    const text = messageText(event.data).trim()
    if (text !== '') messages.push({ role: event.type === 'user/message' ? 'user' : 'assistant', text: text.slice(0, TEXT_LIMIT) })
  }
  return { messages: messages.slice(-MESSAGE_LIMIT), unreadableRecords }
}
