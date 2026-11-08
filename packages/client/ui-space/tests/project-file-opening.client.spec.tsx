// @vitest-environment jsdom
/** Rich previews and explicit original-file downloads never execute a project source. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bytesToBase64 } from '@moonweaveai/dsh-util-crypto'
import { ProjectFilePreview } from '../src/client/ProjectFilePreview.tsx'
import { ProjectFileDownload } from '../src/client/ProjectFileDownload.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'
import type { SpaceProjectDownloadFrame } from '@moonweaveai/dsh-api-space-controller/types'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const t = (key: SpaceKey): string => en[key]
const original = btoa('\0original bytes')

it('keeps an executable or unknown binary as a named original-file download', () => {
  const view = render(<ProjectFilePreview name="program.exe" body={{ kind: 'bytes', mediaType: 'application/octet-stream', data: original }}
    t={t} renderFactorySlot={() => null} />)
  const link = screen.getByRole('link', { name: en['file.download'] })
  expect(link.getAttribute('download')).toBe('program.exe')
  expect(link.getAttribute('href')).toBe(`data:application/octet-stream;base64,${original}`)
  expect(view.container.querySelector('iframe,script,video,audio')).toBeNull()
  expect({ state: view.container.firstElementChild?.getAttribute('data-project-file-preview'),
    name: screen.getByText('program.exe').textContent,
    message: screen.getByText(en['project.fileNoPreview']).textContent }).toMatchInlineSnapshot(`
      {
        "message": "A preview is unavailable for this file. Download the original to open it in another application.",
        "name": "program.exe",
        "state": "download",
      }
    `)
})

it('renders a derived document PDF while downloading the original Office bytes', () => {
  const pdf = btoa('%PDF-1.7\n%%EOF')
  const view = render(<ProjectFilePreview name="report.docx" body={{ kind: 'bytes', mediaType: 'application/msword', data: original,
    preview: { mediaType: 'application/pdf', data: pdf } }} t={t} renderFactorySlot={() => null} />)
  expect(view.container.querySelector('iframe')?.getAttribute('src')).toBe(`data:application/pdf;base64,${pdf}`)
  expect(screen.getByRole('link').getAttribute('href')).toBe(`data:application/octet-stream;base64,${original}`)
})

it.each(['image/heic', 'video/x-matroska', 'audio/flac'])('keeps the download after a %s decoder failure', (mediaType) => {
  const view = render(<ProjectFilePreview name="sample" body={{ kind: 'bytes', mediaType, data: original }}
    t={t} renderFactorySlot={() => null} />)
  const media = view.container.querySelector('img,video,audio')
  if (media === null) throw new Error('Missing media preview')
  expect(view.container.firstElementChild?.getAttribute('data-project-file-preview')).toBe('rich')
  fireEvent.error(media)
  expect(screen.getByRole('alert').textContent).toBe(en['project.filePreviewFailed'])
  expect(screen.getByRole('link').getAttribute('href')).toBe(`data:application/octet-stream;base64,${original}`)
})

it('uses the registered spreadsheet factory for native workbook bytes', () => {
  const factory = vi.fn(() => null)
  render(<ProjectFilePreview name="book.xlsx" body={{ kind: 'bytes', mediaType: 'application/octet-stream', data: original }}
    t={t} renderFactorySlot={factory} />)
  expect(factory).toHaveBeenCalledWith('document.spreadsheet', { data: Uint8Array.from(atob(original), c => c.charCodeAt(0)), format: 'xlsx' })
})

it('writes large downloads directly to a chosen file and closes only after completion', async () => {
  const write = vi.fn(async (_bytes: Uint8Array) => {}), close = vi.fn(async () => {}), abort = vi.fn(async () => {})
  const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close, abort }) }))
  vi.stubGlobal('showSaveFilePicker', picker)
  const open = async function* (): AsyncIterable<SpaceProjectDownloadFrame> {
    yield { kind: 'start', byteSize: 100_000_000, memoryLimit: 1 }
    yield { kind: 'data', data: bytesToBase64(Uint8Array.of(0, 255, 128)) }
    expect(close).not.toHaveBeenCalled()
    yield { kind: 'complete' }
  }
  render(<ProjectFileDownload name="movie.mkv" open={open} t={t} />)
  expect(picker).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(close).toHaveBeenCalledOnce() })
  expect(picker).toHaveBeenCalledWith({ suggestedName: 'movie.mkv' })
  expect(write).toHaveBeenCalledWith(Uint8Array.of(0, 255, 128))
  expect(abort).not.toHaveBeenCalled()
})

it.each([3, 5])('bounds in-memory downloads when the declared size is %i bytes', async (byteSize) => {
  vi.stubGlobal('showSaveFilePicker', undefined)
  const bytes = vi.fn()
  const open = async function* (): AsyncIterable<SpaceProjectDownloadFrame> {
    yield { kind: 'start', byteSize, memoryLimit: 4 }
    bytes()
    yield { kind: 'data', data: bytesToBase64(Uint8Array.of(1, 2, 3, 4, 5)) }
    yield { kind: 'complete' }
  }
  render(<ProjectFileDownload name="large.zip" open={open} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['project.fileDownloadMemoryLimit']) })
  expect(bytes).toHaveBeenCalledTimes(byteSize > 4 ? 0 : 1)
})

it('aborts a chosen destination without publishing an incomplete download', async () => {
  const write = vi.fn(async (_bytes: Uint8Array) => {}), close = vi.fn(async () => {}), abort = vi.fn(async () => {})
  vi.stubGlobal('showSaveFilePicker', async () => ({ createWritable: async () => ({ write, close, abort }) }))
  const open = async function* (): AsyncIterable<SpaceProjectDownloadFrame> {
    yield { kind: 'start', byteSize: 3, memoryLimit: 4 }
    yield { kind: 'data', data: bytesToBase64(Uint8Array.of(1, 2, 3)) }
    throw new Error('The source changed')
  }
  render(<ProjectFileDownload name="source.dat" open={open} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(abort).toHaveBeenCalledOnce() })
  expect(close).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toBe(en['project.fileDownloadFailed'])
})

it('cancels a transfer and aborts its destination when the file view unmounts', async () => {
  const close = vi.fn(async () => {}), abort = vi.fn(async () => {})
  const pending = Promise.withResolvers<undefined>()
  let signal: AbortSignal | undefined
  vi.stubGlobal('showSaveFilePicker', async () => ({ createWritable: async () => ({
    write: async (_bytes: Uint8Array) => {}, close, abort,
  }) }))
  const open = async function* (current: AbortSignal): AsyncIterable<SpaceProjectDownloadFrame> {
    signal = current
    yield { kind: 'start', byteSize: 3, memoryLimit: 4 }
    await pending.promise
    current.throwIfAborted()
    yield { kind: 'complete' }
  }
  const view = render(<ProjectFileDownload name="source.dat" open={open} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(signal).toBeDefined() })
  view.unmount()
  expect(signal?.aborted).toBe(true)
  pending.resolve(undefined)
  await waitFor(() => { expect(abort).toHaveBeenCalledOnce() })
  expect(close).not.toHaveBeenCalled()
})

it('downloads a bounded complete binary without opening it and releases its temporary URL', async () => {
  vi.stubGlobal('showSaveFilePicker', undefined)
  const create = vi.fn((_blob: Blob) => 'blob:project-download'), revoke = vi.fn((_url: string) => {})
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = create
    static override revokeObjectURL = revoke
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const open = async function* (): AsyncIterable<SpaceProjectDownloadFrame> {
    yield { kind: 'start', byteSize: 3, memoryLimit: 4 }
    yield { kind: 'data', data: bytesToBase64(Uint8Array.of(0, 255, 128)) }
    yield { kind: 'complete' }
  }
  const view = render(<ProjectFileDownload name="program.exe" open={open} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(click).toHaveBeenCalledOnce() })
  const blob = create.mock.calls[0]?.[0]
  expect(blob?.size).toBe(3)
  expect(blob?.type).toBe('application/octet-stream')
  const link = click.mock.contexts[0]
  if (!(link instanceof HTMLAnchorElement)) throw new Error('Expected a clicked download anchor')
  expect(link.download).toBe('program.exe')
  view.unmount()
  expect(revoke).toHaveBeenCalledWith('blob:project-download')
})

it.each(['malformed', 'oversized'] as const)('aborts before writing a %s encoded frame', async (kind) => {
  const write = vi.fn(async (_bytes: Uint8Array) => {}), close = vi.fn(async () => {}), abort = vi.fn(async () => {})
  vi.stubGlobal('showSaveFilePicker', async () => ({ createWritable: async () => ({ write, close, abort }) }))
  const open = async function* (): AsyncIterable<SpaceProjectDownloadFrame> {
    yield { kind: 'start', byteSize: 3, memoryLimit: 4 }
    yield { kind: 'data', data: kind === 'malformed' ? '%%%invalid%%%' : bytesToBase64(new Uint8Array(64 * 1024 + 1)) }
    yield { kind: 'complete' }
  }
  render(<ProjectFileDownload name="source.dat" open={open} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(abort).toHaveBeenCalledOnce() })
  expect(write).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toBe(en['project.fileDownloadFailed'])
})
