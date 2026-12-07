/**
 * In-memory attachment store for the integration tests: keeps bytes in memory and reads PNG dimensions from the header.
 * @module
 */

import { createHash } from 'node:crypto'
import {
  AttachmentError, AttachmentId, AttachmentStore,
  type FileAttachmentRef, type ImageAttachmentLimits, type ImageAttachmentRef, type SaveFileAttachment, type SaveImageAttachment,
  type StoredImageAttachment,
} from '@moonweaveai/cantilune-attachment'

/** Attachment store held in memory. */
export class MemoryAttachments extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = {
    maxImageBytes: 1 << 20, maxImagesPerMessage: 8, maxMessageImageBytes: 8 << 20, maxImagePixels: 1 << 24,
    maxImageDimension: 4096, mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  }

  readonly images = new Map<string, { ref: ImageAttachmentRef; data: Uint8Array }>()
  readonly files = new Map<string, { ref: FileAttachmentRef; data: Uint8Array }>()

  validateImage(): Promise<void> {
    return Promise.resolve()
  }

  saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const view = new DataView(input.data.buffer, input.data.byteOffset, input.data.byteLength)
    const ref: ImageAttachmentRef = {
      attachmentId: AttachmentId(createHash('sha256').update(input.data).digest('hex')),
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: view.getUint32(16),
      height: view.getUint32(20),
    }
    this.images.set(ref.attachmentId, { ref, data: input.data })
    return Promise.resolve(ref)
  }

  readImage(ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    const found = this.images.get(ref.attachmentId)
    if (found === undefined) return Promise.reject(new AttachmentError('missing', 'ATTACHMENT_NOT_FOUND'))
    return Promise.resolve({ ref: found.ref, data: found.data })
  }

  override saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    const ref: FileAttachmentRef = {
      attachmentId: AttachmentId(createHash('sha256').update(input.data).digest('hex')),
      name: input.name ?? 'file',
      bytes: input.data.byteLength,
    }
    this.files.set(ref.attachmentId, { ref, data: input.data })
    return Promise.resolve(ref)
  }
}
