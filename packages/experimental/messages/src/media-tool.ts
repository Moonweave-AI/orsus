/** Promotes verified native media bytes to durable Cantilune attachments before returning tool content. */
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import type { AttachmentStore, ImageAttachmentRef, FileAttachmentRef, ImageMediaType } from '@moonweaveai/cantilune-attachment'
import type { ToolOutputDefinition } from '@moonweaveai/cantilune-tools'
import type { ContentBlock } from '@moonweaveai/cantilune-llm'
import type { ServiceCall } from './service.ts'
import { MessageError } from './errors.ts'

type MediaOutput = { text: string; kind: 'image'; attachment: ImageAttachmentRef }
  | { text: string; kind: 'file'; attachment: FileAttachmentRef }
  | { text: string; kind: 'unavailable'; attachment: null }

/** Canonical output retains durable attachment references and source metadata, never base64 bytes. */
export const MEDIA_OUTPUT: ToolOutputDefinition = {
  schema: { type: 'object' as const, properties: { text: { type: 'string' as const }, kind: { type: 'string' as const, enum: ['image', 'file', 'unavailable'] }, attachment: {} }, required: ['text', 'kind', 'attachment'], additionalProperties: false },
  render(_args, raw): ContentBlock[] {
    const value = raw as MediaOutput
    const text: ContentBlock = { type: 'text', text: value.text }
    if (value.kind === 'image') return [text, { type: 'image', attachment: value.attachment }]
    if (value.kind === 'file') return [text, { type: 'file', attachment: value.attachment }]
    return [text]
  },
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MessageError('decode_failed', 'Invalid native media reply.')
  return value as Record<string, unknown>
}
function imageType(mime: unknown): ImageMediaType | undefined {
  return mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/gif' || mime === 'image/webp' ? mime : undefined
}

async function voiceWav(silk: Buffer): Promise<Buffer> {
  const { decode, getDuration, isSilk } = await import('silk-wasm')
  if (!isSilk(silk) || getDuration(silk) > 180000) {
    throw new MessageError('media_unavailable', 'This voice cannot be converted within the playback limits.')
  }
  const sampleRate = 24000
  const { data } = await decode(silk, sampleRate)
  if (data.length === 0 || data.length % 2 !== 0 || data.length > sampleRate * 2 * 180) {
    throw new MessageError('decode_failed', 'Invalid decoded voice audio.')
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(data.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/**
 * Reads scoped sealed chunks, verifies their digest, and admits a replayable image or file.
 * Cancellation during attachment admission prevents publication; committed cached bytes may remain.
 * @param service - active account-scoped query owner.
 * @param attachments - optional attachment provider owned by the current plugin lifetime.
 * @param args - untrusted tool arguments; only a stored media ID is accepted.
 * @param signal - caller cancellation checked before reads and publication.
 * @returns durable attachment output or a content-free availability error.
 */
export async function readStoredMedia(
  service: { call: (call: ServiceCall) => unknown }, attachments: AttachmentStore | undefined,
  args: unknown, signal: AbortSignal,
): Promise<MediaOutput> {
  try {
    const params = object(args)
    if (typeof params.mediaId !== 'string' || params.mediaId.length === 0
      || Object.keys(params).some(key => key !== 'mediaId' && key !== 'format')
      || (params.format !== undefined && params.format !== 'original' && params.format !== 'wav')) {
      throw new MessageError('invalid_argument', 'Supply a mediaId and an optional original or wav format.')
    }
    if (attachments === undefined) throw new MessageError('media_unavailable', 'The attachment storage plugin is unavailable.')
    const read = async (offset: number) => {
      signal.throwIfAborted()
      const response = object(await service.call({ role: 'query', method: 'get_media', params: { mediaId: params.mediaId, offset } }))
      if (!Array.isArray(response.accounts) || response.accounts.length !== 1) throw new MessageError('media_unavailable', 'No authorized native media record was returned.')
      return object(response.accounts[0])
    }
    const first = await read(0)
    if (first.state !== 'available') return { kind: 'unavailable', attachment: null, text: JSON.stringify({ mediaId: params.mediaId, state: first.state }) }
    if (typeof first.size !== 'number' || !Number.isSafeInteger(first.size) || first.size < 0 || typeof first.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(first.sha256) || typeof first.name !== 'string') throw new MessageError('decode_failed', 'Invalid native media metadata.')
    const mediaType = imageType(first.mime)
    if (mediaType !== undefined && first.size > attachments.imageLimits.maxImageBytes) throw new MessageError('media_unavailable', 'This image exceeds the configured attachment limit.')
    async function* chunks() {
      let row = first, offset = 0
      const hash = createHash('sha256')
      while (true) {
        signal.throwIfAborted()
        if (row.state !== 'available' || row.mediaId !== params.mediaId || row.sha256 !== first.sha256 || row.size !== first.size || row.offset !== offset || typeof row.data !== 'string') throw new MessageError('decode_failed', 'Media changed while it was being read.')
        const bytes = Buffer.from(row.data, 'base64')
        if (bytes.toString('base64') !== row.data || bytes.length > 131072 || (bytes.length === 0 && first.size !== 0)) throw new MessageError('decode_failed', 'Invalid media chunk.')
        hash.update(bytes); offset += bytes.length
        if (offset > Number(first.size)) throw new MessageError('decode_failed', 'Media exceeds its declared length.')
        yield bytes
        if (row.nextOffset === null) {
          if (offset !== first.size || hash.digest('hex') !== first.sha256) throw new MessageError('decode_failed', 'Media failed its stored digest check.')
          break
        }
        if (row.nextOffset !== offset) throw new MessageError('decode_failed', 'Media chunks are not contiguous.')
        row = await read(offset)
      }
      signal.throwIfAborted()
    }
    if (params.format === 'wav') {
      if (first.mime !== 'audio/silk' || first.size > 524288) {
        throw new MessageError('media_unavailable', 'WAV conversion requires a SILK voice of at most 512 KiB. The original remains available.')
      }
      const parts: Buffer[] = []
      for await (const part of chunks()) parts.push(part)
      const wav = await voiceWav(Buffer.concat(parts))
      signal.throwIfAborted()
      const attachment = await attachments.saveFileStream({ data: Readable.from([wav]), name: first.name.replace(/(?:\.[^.]+)?$/, '.wav'), signal })
      signal.throwIfAborted()
      return { kind: 'file', attachment, text: JSON.stringify({
        mediaId: params.mediaId, mime: 'audio/wav', size: wav.length, sha256: createHash('sha256').update(wav).digest('hex'),
        sourceSha256: first.sha256,
      }) }
    }
    const text = JSON.stringify({
      mediaId: params.mediaId, mime: first.mime, size: first.size, sha256: first.sha256, sourcePath: first.sourcePath,
      representation: first.representation === 'preview' ? 'preview' : undefined,
    })
    if (mediaType !== undefined) {
      const parts: Buffer[] = []
      for await (const part of chunks()) parts.push(part)
      signal.throwIfAborted()
      const attachment = await attachments.saveImage({ data: Buffer.concat(parts), mediaType, name: first.name })
      signal.throwIfAborted()
      return { kind: 'image', attachment, text }
    }
    const attachment = await attachments.saveFileStream({ data: chunks(), name: first.name, signal })
    signal.throwIfAborted()
    return { kind: 'file', attachment, text }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    const failure = error instanceof MessageError ? error : new MessageError('decode_failed', 'The stored attachment could not be read.')
    return { kind: 'unavailable', attachment: null, text: JSON.stringify({ error: { code: failure.code, message: failure.message } }) }
  }
}
