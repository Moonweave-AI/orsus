/** Attachment admission must finish without caller cancellation before media is published. */
import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import {
  AttachmentId, AttachmentStore, type FileAttachmentRef, type ImageAttachmentRef,
  type SaveFileStreamAttachment, type SaveImageAttachment, type StoredImageAttachment,
} from '@moonweaveai/cantilune-attachment'
import { expect, it } from 'vitest'
import { encode } from 'silk-wasm'
import { readStoredMedia } from '../src/media-tool.ts'

class PausedStore extends AttachmentStore {
  readonly imageLimits = {
    maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024,
    maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] as const,
  }
  readonly entered = Promise.withResolvers<undefined>()
  readonly release = Promise.withResolvers<undefined>()
  savedBytes = 0

  async validateImage(): Promise<void> {}

  async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    this.savedBytes = input.data.length
    this.entered.resolve(undefined)
    await this.release.promise
    return {
      attachmentId: AttachmentId(`sha256:${createHash('sha256').update(input.data).digest('hex')}`),
      bytes: input.data.length, mediaType: input.mediaType, width: 1, height: 1,
    }
  }

  readImage(): Promise<StoredImageAttachment> { throw new Error('unused fixture read') }

  override async saveFileStream(input: SaveFileStreamAttachment): Promise<FileAttachmentRef> {
    let bytes = 0
    const hash = createHash('sha256')
    for await (const part of input.data) { bytes += part.length; hash.update(part) }
    input.signal?.throwIfAborted()
    this.savedBytes = bytes
    this.entered.resolve(undefined)
    await this.release.promise
    return { attachmentId: AttachmentId(`sha256:${hash.digest('hex')}`), bytes, name: input.name ?? 'fixture.bin' }
  }
}

for (const mime of ['image/png', 'application/octet-stream', 'audio/silk']) {
  for (const cancel of [false, true]) {
    it(`${cancel ? 'refuses' : 'publishes'} ${mime} after pending attachment admission ${cancel ? 'is cancelled' : 'completes'}`, async () => {
      const ctx = new Context()
      const store = new PausedStore(ctx)
      const controller = new AbortController()
      const bytes = mime === 'audio/silk'
        ? Buffer.from((await encode(Buffer.alloc(960), 24000)).data)
        : Buffer.from('synthetic media')
      const row = {
        state: 'available', mediaId: 'fixture-media', size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), name: 'fixture.bin', mime,
        offset: 0, nextOffset: null, data: bytes.toString('base64'),
      }
      const reading = readStoredMedia({ call: () => ({ accounts: [row] }) }, store, {
        mediaId: row.mediaId, ...mime === 'audio/silk' ? { format: 'wav' } : {},
      }, controller.signal)
      const cancelled = new Error('fixture caller cancelled')
      try {
        await store.entered.promise
        if (cancel) controller.abort(cancelled)
        store.release.resolve(undefined)
        if (cancel) await expect(reading).rejects.toBe(cancelled)
        else await expect(reading).resolves.toMatchObject({
          kind: mime === 'image/png' ? 'image' : 'file',
          attachment: { bytes: store.savedBytes },
        })
      } finally {
        store.release.resolve(undefined)
        await reading.catch(() => undefined)
        await ctx.fiber.dispose()
      }
    })
  }
}
