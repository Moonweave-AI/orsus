// @vitest-environment jsdom
/** Attachment cards: on-demand read, image preview, download of every other type, and failures. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { AttachmentCard, AttachmentReader, type AttachmentItem, type ReadAttachment } from '../src/messages/Attachments.tsx'
import { en } from '../src/messages/locales.ts'

const t = makeTranslate(en)
const blobs: Blob[] = []
const revoked: string[] = []
const downloads: { readonly name: string; readonly href: string }[] = []

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: (blob: Blob) => { blobs.push(blob); return `blob:${String(blobs.length)}` },
    revokeObjectURL: (url: string) => { revoked.push(url) },
  }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, href: this.href })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  blobs.length = 0
  revoked.length = 0
  downloads.length = 0
})

function mount(file: AttachmentItem, read: ReadAttachment) {
  return render(
    <AttachmentReader.Provider value={read}>
      <AttachmentCard t={t} messageId="m1" file={file} />
    </AttachmentReader.Provider>,
  )
}

const stored = (data = 'aGk=') => vi.fn<ReadAttachment>(() => Promise.resolve({ ok: true, value: { data } }))

describe('AttachmentCard', () => {
  it.each(['text/html', 'image/svg+xml', 'application/pdf'])('downloads %s under its name and never renders it', async (mediaType) => {
    const read = stored()
    mount({ id: '1', name: '<img src=x>.html', mediaType, size: 2 }, read)
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Download <img src=x>.html' }))
    expect(screen.getByText(en.attachmentOpening)).toBeTruthy()
    await waitFor(() => { expect(downloads).toEqual([{ name: '<img src=x>.html', href: 'blob:1' }]) })
    expect(read).toHaveBeenCalledWith('m1', '1')
    expect(blobs[0]?.type).toBe('application/octet-stream')
    expect(blobs[0]?.size).toBe(2)
    expect(document.querySelector('img')).toBeNull()
  })

  it('opens a raster image in the preview and releases it on close', async () => {
    mount({ id: '1', name: 'shot.png', mediaType: 'image/png', size: 2 }, stored())
    fireEvent.click(screen.getByRole('button', { name: 'View shot.png' }))
    const image = await screen.findByRole('img', { name: 'shot.png' })
    expect(image.getAttribute('src')).toBe('blob:1')
    expect(downloads).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(revoked).toEqual(['blob:1'])
  })

  it('reports a refused, unreadable, or thrown read on the card', async () => {
    const answers: ReadAttachment[] = [
      () => Promise.resolve({ ok: false, status: 'invalid', reason: { key: 'message.gone' } }),
      () => Promise.resolve({ ok: true, value: { data: '%%%' } }),
      () => Promise.reject(new Error('down')),
    ]
    for (const [index, read] of answers.entries()) {
      const view = mount({ id: '1', name: 'a.bin', size: 2 }, read)
      fireEvent.click(screen.getByRole('button', { name: 'Download a.bin' }))
      expect((await screen.findByRole('alert')).textContent).toBe(index === 0 ? en.attachmentGone : en.attachmentOpenFailed)
      expect(screen.getByRole('button').hasAttribute('disabled')).toBe(false)
      view.unmount()
    }
  })

  it('only describes a file that has no id to read', () => {
    mount({ name: 'old.txt', size: 0 }, stored())
    expect(screen.queryByRole('button')).toBeNull()
  })
})
