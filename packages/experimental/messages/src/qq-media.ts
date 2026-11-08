/** Reads only source-advertised, hash-verified files inside explicitly authorized media roots. */
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, isAbsolute, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { RustClient } from './rust-client.ts'

/** Host-authorized cache directories and per-file byte budget. */
export interface QQMediaConfig {
  /** Absolute cache directories authorized for reading QQ attachments. */
  roots: readonly string[]
  /** Maximum number of bytes read for a single attachment. */
  maxBytes: number
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('qq_media_invalid_record')
  return value as Record<string, unknown>
}
function mime(bytes: Buffer, kind: string): string {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (kind === 'audio') {
    const silk = bytes[0] === 2 ? 1 : 0
    if (bytes.subarray(silk, silk + 9).toString('ascii') === '#!SILK_V3') return 'audio/silk'
    if (bytes.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg'
    if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav'
  }
  if ((kind === 'video' || kind === 'file') && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii')
    if (brand === 'qt  ') return 'video/quicktime'
    if (['isom', 'iso2', 'mp41', 'mp42', 'avc1'].includes(brand)) return 'video/mp4'
  }
  return 'application/octet-stream'
}

async function existingRoot(root: string): Promise<string | undefined> {
  try {
    return await realpath(root)
  } catch (error) {
    // QQ can create a configured download directory on first use.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Registers verified existing files and optionally requests missing native downloads.
 * @param client - authorized Host control connection.
 * @param account - immutable source account.
 * @param messageId - ID computed from the committed native message identity.
 * @param elements - snapshotted native QQ elements.
 * @param config - optional file-read authorization; absent records unavailable descriptors only.
 * @param signal - capture lifetime cancellation.
 * @param download - native client download request for the observed element; returns its existing or completed path.
 */
export async function captureQQMedia(client: Pick<RustClient, 'control'>, account: string, messageId: string, elements: unknown[], config: QQMediaConfig | undefined, signal: AbortSignal, download?: (elementId: string) => Promise<string | undefined>): Promise<void> {
  for (let index = 0; index < elements.length; index++) {
    signal.throwIfAborted()
    const element = object(elements[index])
    if (element.media === undefined || element.media === null) continue
    const media = object(element.media)
    if (typeof media.kind !== 'string' || !['image', 'file', 'audio', 'video'].includes(media.kind)) throw new Error('qq_media_invalid_kind')
    const reportedSize = typeof media.size === 'string' && /^\d+$/.test(media.size) ? Number(media.size) : media.size
    const size = typeof reportedSize === 'number' && Number.isSafeInteger(reportedSize) && reportedSize >= 0 ? reportedSize : undefined
    const reportedName = typeof media.name === 'string' && media.name.length > 0 ? basename(media.name) : undefined
    const sourceHash = typeof media.md5 === 'string' && /^[0-9a-f]{32}$/i.test(media.md5) ? media.md5.toLowerCase() : null
    const elementId = typeof element.elementId === 'string' && element.elementId.length > 0 ? element.elementId : undefined
    const needsNativePath = config !== undefined && media.kind === 'file' && sourceHash === null && size !== undefined && size <= config.maxBytes && elementId !== undefined && download !== undefined
    const mediaPath = needsNativePath ? await download(elementId) : media.path
    let bytes: Buffer | undefined
    let source: { path: string; root: string; encoding: string; max_bytes: number } | undefined
    let reason: 'unsupported' | 'not_downloaded' | 'size_limit' | 'pending' = config !== undefined && size !== undefined
      && (sourceHash !== null || media.kind === 'file') ? size > config.maxBytes ? 'size_limit' : 'not_downloaded' : 'unsupported'
    if (config !== undefined && (sourceHash !== null || needsNativePath) && size !== undefined && typeof mediaPath === 'string' && isAbsolute(mediaPath)) {
      if (size > config.maxBytes) reason = 'size_limit'
      else {
        try {
          const path = await realpath(mediaPath)
          const roots = await Promise.all(config.roots.map(existingRoot))
          const root = roots.find(root => root !== undefined && path.startsWith(root + sep))
          if (root !== undefined) {
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
            try {
              const stat = await file.stat()
              if (!stat.isFile() || stat.size !== size) reason = 'not_downloaded'
              else {
                const buffer = Buffer.alloc(size)
                let offset = 0
                while (offset < size) {
                  signal.throwIfAborted()
                  const part = await file.read(buffer, offset, Math.min(131072, size - offset), offset)
                  if (part.bytesRead === 0) break
                  offset += part.bytesRead
                }
                if (offset === size && (sourceHash === null || createHash('md5').update(buffer).digest('hex') === sourceHash)) { bytes = buffer; source = { path, root, encoding: 'plain', max_bytes: config.maxBytes }; reason = 'pending' }
                else reason = 'not_downloaded'
              }
            } finally { await file.close() }
          }
        } catch (error) {
          if (signal.aborted) throw signal.reason
          if (!(error instanceof Error) || !('code' in error) || !['ENOENT', 'EACCES', 'EPERM', 'ELOOP'].includes(String(error.code))) throw error
          reason = 'not_downloaded'
        }
      }
    }
    if (bytes === undefined && config !== undefined && sourceHash !== null && size !== undefined && size <= config.maxBytes
      && download !== undefined && elementId !== undefined
      && (reason === 'not_downloaded' || typeof media.path !== 'string' || media.path.length === 0)) {
      reason = 'not_downloaded'
      const path = await download(elementId)
      if (path !== undefined) {
        await captureQQMedia(client, account, messageId, [{ ...element, media: { ...media, path } }], config, signal)
        continue
      }
    }
    const actualMime = bytes === undefined ? null : mime(bytes, media.kind)
    const audioExtension = actualMime === 'audio/silk' ? '.silk' : actualMime === 'audio/ogg' ? '.ogg' : actualMime === 'audio/wav' ? '.wav' : ''
    const name = reportedName ?? `attachment-${index}${audioExtension}`
    const kind = actualMime?.startsWith('image/') ? 'image' : actualMime?.startsWith('video/') ? 'video' : media.kind
    const result = object(await client.control('media_observe', { account, reason, descriptor: {
      source, message_id: messageId, element: typeof element.elementId === 'string' && element.elementId.length > 0 ? element.elementId : String(index),
      kind, name, size: size ?? 0, source_hash: sourceHash,
      sha256: bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex'), mime: actualMime,
    } }))
    if (typeof result.mediaId !== 'string') throw new Error('qq_media_invalid_reply')
    if (bytes === undefined || result.available === true) continue
    for (let offset = 0; offset < bytes.length; offset += 131072) {
      signal.throwIfAborted()
      await client.control('media_append', { account, mediaId: result.mediaId, offset, data: bytes.subarray(offset, offset + 131072).toString('base64') })
    }
    signal.throwIfAborted()
    await client.control('media_finish', { account, mediaId: result.mediaId })
  }
}
