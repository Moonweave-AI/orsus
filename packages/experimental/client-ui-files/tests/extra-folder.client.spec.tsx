// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AgentReviewBar, FilesTrash, FileVersionsDialog, ReviewDialog, SearchFiles, TooLarge, UploadDialog, useProblemText } from '../src/client/Extra.tsx'
import { FolderView } from '../src/client/FolderView.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { getFs, resetFsState, setDraft, setFsState, useFs } from '../src/client/store.ts'
import type { FNode } from '../src/client/data.ts'
import { applied, bench, failure, file, makeDataTransfer, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

describe('Extra components', () => {
  it('renders problem texts, AgentReviewBar undo/redo/dismiss, ReviewDialog and TooLarge', async () => {
    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md' })] })
    const onReview = vi.fn()
    const onClose = vi.fn()

    function Probe() {
      const ptext = useProblemText()
      return <div>{[ptext('empty'), ptext('invalid'), ptext('long'), ptext('dup')].join('|')}</div>
    }

    const baseState = getFs()
    const fsWithBody = baseState.fs.map(f => ({ ...f, body: 'line1\nadded\n' }))
    const sNoReview = { ...baseState, fs: fsWithBody, review: null, base: {} }
    const sReview = { ...baseState, fs: fsWithBody, review: { id: 'ag1', name: 'Scout', file: 'a', lines: 2 }, base: { a: 'line1' } }

    const { rerender } = render(
      <FilesProvider t={t}>
        <Probe />
        <AgentReviewBar s={sNoReview} file="a" onReview={onReview} />
        <ReviewDialog s={sNoReview} file="missing" onClose={onClose} />
        <ReviewDialog s={sNoReview} file="a" onClose={onClose} />
        <TooLarge f={file('big', { name: 'big.bin', size: 10_000_000 }) as never as FNode} />
        <FilesToasts />
      </FilesProvider>,
    )
    expect(screen.getByText(t('isTooLargeToEdit', { name: 'big.bin' }))).toBeTruthy()
    const createObjectURL = vi.fn(() => 'blob:test')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    b.bodies.set('big', undefined)
    fireEvent.click(screen.getByRole('button', { name: t('download') }))
    await settle()
    expect(screen.getByText(t('downloadUnavailable'))).toBeTruthy()
    b.bodies.set('big', 'large text content')
    fireEvent.click(screen.getByRole('button', { name: t('download') }))
    await settle()
    expect(screen.getByText(t('downloadedFiles', { length: 1 }))).toBeTruthy()
    expect(createObjectURL).toHaveBeenCalled()

    // AgentReviewBar with missing base (undo returns early)
    rerender(
      <FilesProvider t={t}>
        <AgentReviewBar s={{ ...sReview, base: {} }} file="a" onReview={onReview} />
        <ReviewDialog s={sReview} file="a" onClose={onClose} />
        <FilesToasts />
      </FilesProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    expect(b.calls).toHaveLength(0)

    // AgentReviewBar with base, first refused then applied + redo + review + dismiss
    rerender(
      <FilesProvider t={t}>
        <AgentReviewBar s={{ ...sReview, fs: baseState.fs.map(({ body: _b, ...f }) => f) }} file="a" onReview={onReview} />
        <FilesToasts />
      </FilesProvider>,
    )
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('redo') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('review') }))
    expect(onReview).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('dismiss') }))
    expect(getFs().review).toBeNull()
  })

  it('searches across files with kind and archive filters', () => {
    setup({
      file: [
        file('arch', { name: 'archive', kind: 'folder' }),
        file('old', { name: 'old.md', kind: 'md', parent: 'arch' }),
        file('doc', { name: 'doc.md', kind: 'md' }),
        file('note', { name: 'note.txt', kind: 'text' }),
        file('pic', { name: 'pic.png', kind: 'image' }),
      ],
    })
    const baseState = getFs()
    const s = {
      ...baseState,
      fs: baseState.fs.map(({ body: _b, ...f }) => {
        const body = f.id === 'doc' ? 'hit1\nhit2\nhit3\nhit4\nhit5' : f.id === 'old' ? 'hit old' : f.id === 'note' ? 'hit txt' : undefined
        return body === undefined ? f : { ...f, body }
      }),
    }
    const onClose = vi.fn()
    const onOpen = vi.fn()
    render(<FilesProvider t={t}><SearchFiles s={s} onClose={onClose} onOpen={onOpen} /></FilesProvider>)
    expect(screen.getByText(t('imagesAndFilesOverMb'))).toBeTruthy()

    const input = screen.getByLabelText(t('searchTextInAllFiles2'))
    fireEvent.change(input, { target: { value: 'zzzz' } })
    expect(screen.getByText(t('nothingFoundFor', { q: 'zzzz' }))).toBeTruthy()

    fireEvent.change(input, { target: { value: 'hit' } })
    expect(screen.getByText(t('more', { p1: 1 }))).toBeTruthy()

    // Toggle filters
    fireEvent.click(screen.getByRole('button', { name: t('markdown') }))
    fireEvent.click(screen.getByRole('button', { name: t('text') }))
    fireEvent.click(screen.getByRole('button', { name: t('all') }))
    fireEvent.click(screen.getByRole('button', { name: t('includeArchive') }))
    expect(screen.queryByText('old.md')).toBeNull()

    // Click a match
    fireEvent.click(screen.getAllByRole('option')[0]!)
    expect(onOpen).toHaveBeenCalled()

    // Keyboard & scrim
    const dlg = screen.getByRole('dialog', { name: t('searchInFiles') })
    fireEvent.click(dlg)
    fireEvent.keyDown(dlg, { key: 'Enter' })
    fireEvent.keyDown(dlg, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    fireEvent.click(dlg.parentElement!)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('loads unopened file bodies on mount and navigates matches with ArrowDown, ArrowUp and Enter', async () => {
    const b = setup({
      file: [
        file('unopened', { name: 'secret.ts', kind: 'text', rev: 1 }),
      ],
    })
    b.bodies.set('unopened', 'line one\nfind alpha here\nfind alpha again')
    const onClose = vi.fn()
    const onOpen = vi.fn()
    render(<FilesProvider t={t}><SearchFiles s={getFs()} onClose={onClose} onOpen={onOpen} /></FilesProvider>)
    await settle()

    const input = screen.getByLabelText(t('searchTextInAllFiles2'))
    fireEvent.change(input, { target: { value: 'alpha' } })
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')

    const dlg = screen.getByRole('dialog', { name: t('searchInFiles') })
    fireEvent.keyDown(dlg, { key: 'ArrowDown' })
    expect(options[1]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(dlg, { key: 'ArrowUp' })
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(dlg, { key: 'ArrowDown' })
    fireEvent.keyDown(dlg, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledWith('unopened', 3)
  })

  describe('read-only folder picker', () => {
    const folder = (name: string, children: object[] = []) => ({ kind: 'directory', name, values: () => children.values() })
    const select = async (root: object, close: () => void) => {
      const picker = vi.fn(async () => root)
      vi.stubGlobal('showDirectoryPicker', picker)
      render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /><FilesToasts /></FilesProvider>)
      fireEvent.click(screen.getByRole('button', { name: t('importFolder') }))
      await settle()
      expect(picker).toHaveBeenCalledWith({ mode: 'read' })
    }
    afterEach(() => { vi.unstubAllGlobals() })

    it('creates an empty root once and keeps its existing namesake', async () => {
      const b = setup({ file: [file('existing', { kind: 'folder', name: 'empty' })] })
      const close = vi.fn()
      await select(folder('empty'), close)
      expect(screen.getByText(/Empty folder/)).toBeTruthy()
      fireEvent.click(screen.getByText(t('upload', { length: 1 })))
      await settle()
      expect(b.calls.map(c => c.input)).toEqual([{ parent: null, name: 'empty (2)', folder: true }])
      expect(screen.getByText(t('uploadedEntries', { length: 1 }))).toBeTruthy()
      expect(close).toHaveBeenCalledOnce()
    })

    it('keeps a nested empty leaf and file under a single root', async () => {
      const b = setup()
      const close = vi.fn()
      const note = { name: 'note.md', kind: 'file', getFile: async () => new File(['hi'], 'note.md') }
      await select(folder('root', [folder('sub', [folder('empty'), note])]), close)
      expect(screen.getByText('root/sub/empty')).toBeTruthy()
      expect(screen.getByText('root/sub/note.md')).toBeTruthy()
      fireEvent.click(screen.getByText(t('upload', { length: 2 })))
      await settle()
      expect(b.calls.map(c => c.input)).toEqual([
        { parent: null, name: 'root', folder: true },
        { parent: 'new-1', name: 'sub', folder: true },
        { parent: 'new-2', name: 'empty', folder: true },
        { parent: 'new-2', name: 'note.md', folder: false, body: 'hi' },
      ])
      expect(close).toHaveBeenCalledOnce()
    })

    it('retains a refused empty folder for explicit retry without reporting success', async () => {
      const b = setup()
      b.ws.act.mockResolvedValueOnce(failure('refused'))
      const close = vi.fn()
      await select(folder('empty'), close)
      fireEvent.click(screen.getByText(t('upload', { length: 1 })))
      await settle()
      expect(close).not.toHaveBeenCalled()
      expect(screen.queryByText(t('uploadedEntries', { length: 1 }))).toBeNull()
      fireEvent.click(screen.getByText(t('upload', { length: 1 })))
      await settle()
      expect(close).toHaveBeenCalledOnce()
    })

    it('discards a partial scan when a descendant cannot be read', async () => {
      const b = setup()
      await select(folder('root', [folder('empty'), { kind: 'file', name: 'missing', getFile: async () => { throw new Error('gone') } }]), vi.fn())
      expect(screen.getByText(t('uploadReadFailed'))).toBeTruthy()
      expect(screen.queryByRole('listitem')).toBeNull()
      expect(b.calls).toEqual([])
    })

    it('stops a pending folder scan on close', async () => {
      const b = setup()
      const pending = Promise.withResolvers<File>()
      const close = vi.fn()
      const next = vi.fn()
      await select(folder('root', [{ kind: 'file', name: 'item', getFile: () => pending.promise }, { kind: 'file', name: 'next', getFile: next }]), close)
      fireEvent.click(screen.getByRole('button', { name: t('close') }))
      expect(close).toHaveBeenCalledOnce()
      pending.resolve(new File([], 'item'))
      await settle()
      expect(next).not.toHaveBeenCalled()
      expect(b.calls).toEqual([])
    })
  })

  it('explains the file-only fallback and never reports an empty selection as imported', async () => {
    const b = setup()
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /></FilesProvider>)
    expect(screen.getByText(t('uploadNoEmptyFolders'))).toBeTruthy()
    fireEvent.change(document.querySelector('input[webkitdirectory]')!, { target: { files: [] } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: t('upload2') }).disabled).toBe(true)
    expect(close).not.toHaveBeenCalled()
    expect(b.calls).toEqual([])
  })

  it('imports a native folder into the selected parent with one shared directory and original binary bytes', async () => {
    const b = setup({ file: [file('docs', { name: 'docs', kind: 'folder' })] })
    const importBytes = vi.fn(async () => {})
    Object.assign(b.runtime, { importBytes })
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir="docs" onClose={close} /></FilesProvider>)
    const image = new File([new Uint8Array([0, 255])], 'art.png')
    const note = new File(['test'], 'note.md')
    for (const item of [image, note]) Object.defineProperty(item, 'webkitRelativePath', { value: 'album/2026/' + item.name })
    fireEvent.change(document.querySelector('input[webkitdirectory]')!, { target: { files: [image, note] } })
    expect(screen.getByText('album/2026/art.png')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 2 }) }))
    await settle()
    expect(importBytes).toHaveBeenCalledWith('docs/album/2026/art.png', image)
    expect(b.calls.filter(c => c.name === 'createFile').map(c => c.input)).toEqual([
      { parent: 'docs', name: 'album', folder: true },
      { parent: 'new-1', name: '2026', folder: true },
      { parent: 'new-2', name: 'note.md', folder: false, body: 'test' },
    ])
    expect(b.calls.at(-1)?.name).toBe('syncFiles')
    expect(close).toHaveBeenCalledOnce()
  })

  it('creates the parent folders of a binary-only folder before the byte upload', async () => {
    const b = setup({ file: [file('p', { name: 'Photos', kind: 'folder' })] })
    const importBytes = vi.fn(async () => {})
    Object.assign(b.runtime, { importBytes })
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={vi.fn()} /></FilesProvider>)
    const image = new File([new Uint8Array([0])], '图.png')
    Object.defineProperty(image, 'webkitRelativePath', { value: 'photos/旅行/图.png' })
    fireEvent.change(document.querySelector('input[webkitdirectory]')!, { target: { files: [image] } })
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 1 }) }))
    await settle()
    expect(b.calls.filter(c => c.name === 'createFile').map(c => c.input)).toEqual([{ parent: 'p', name: '旅行', folder: true }])
    expect(importBytes).toHaveBeenCalledWith('Photos/旅行/图.png', image)
  })

  it('keeps a drop on the upload dialog away from the page behind it', async () => {
    setup()
    const outer = vi.fn()
    render(<div onDrop={outer}><FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={vi.fn()} /></FilesProvider></div>)
    fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { types: ['Files'], files: [new File(['x'], 'one.md')], items: [] } })
    await settle()
    expect(outer).not.toHaveBeenCalled()
    expect(screen.getAllByText('one.md')).toHaveLength(1)
  })

  it('closes after all 225 copies are confirmed even while the file list refresh is pending', async () => {
    const refresh = Promise.withResolvers<ReturnType<typeof applied>>()
    const b = setup({}, { syncFiles: () => refresh.promise })
    const importBytes = vi.fn(async (path: string) => path)
    Object.assign(b.runtime, { importBytes })
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /></FilesProvider>)
    const files = Array.from({ length: 225 }, (_, index) => new File([], String(index) + '.png'))
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
    expect(document.querySelector('.lucide-check')).toBeNull()
    fireEvent.click(screen.getByText(t('upload', { length: files.length })))
    await settle()
    expect(close).toHaveBeenCalledOnce()
    expect(importBytes.mock.calls.map(([path]) => path)).toEqual(files.map(item => item.name))
    expect(b.calls.map(call => call.name)).toEqual(['syncFiles'])
    refresh.resolve(applied({}))
    await settle()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['cancel', 'close'] as const)('stops the queue on %s without waiting for the current copy', async (button) => {
    const b = setup()
    const pending = Promise.withResolvers<undefined>()
    const importBytes = vi.fn<(path: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockReturnValue(pending.promise)
    Object.assign(b.runtime, { importBytes })
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /><FilesToasts /></FilesProvider>)
    const files = ['one.png', 'two.png', 'three.png'].map(name => new File([], name))
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
    fireEvent.click(screen.getByText(t('upload', { length: files.length })))
    await settle()
    expect(screen.getByText(t('uploadProgress', { count: 1, total: 3 }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t(button) }))
    expect(close).toHaveBeenCalledOnce()
    expect(screen.getByText(t('uploadStopped', { count: 1, name: 'two.png' }))).toBeTruthy()
    pending.resolve(undefined)
    await settle()
    expect(importBytes.mock.calls.map(([path]) => path)).toEqual(['one.png', 'two.png'])
    expect(close).toHaveBeenCalledOnce()
    expect(b.calls.map(call => call.name)).toEqual(['syncFiles'])
  })

  it('keeps only failed copies after a partial import and does not repeat completed work', async () => {
    const b = setup()
    const importBytes = vi.fn<(path: string, file: File) => Promise<void>>().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined)
    Object.assign(b.runtime, { importBytes })
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /></FilesProvider>)
    const files = [new File([], 'one.png'), new File([], 'two.png')]
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 2 }) }))
    await settle()
    expect(close).not.toHaveBeenCalled()
    expect(screen.queryByText('two.png')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(t('uploadRetryHint'))
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 1 }) }))
    await settle()
    expect(importBytes.mock.calls.map(call => call[0])).toEqual(['one.png', 'two.png', 'one.png'])
    expect(close).toHaveBeenCalledOnce()
  })

  it('refuses parent segments and keeps unreadable files available for retry', async () => {
    const b = setup()
    const close = vi.fn()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={close} /></FilesProvider>)
    const invalid = new File([], 'skip.txt')
    Object.defineProperty(invalid, 'webkitRelativePath', { value: '../skip.txt' })
    const note = new File([], 'note.md')
    Object.defineProperty(note, 'arrayBuffer', { value: async () => { throw new Error('gone') } })
    fireEvent.change(document.querySelector('input[webkitdirectory]')!, { target: { files: [invalid, note] } })
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 1 }) }))
    await settle()
    expect(b.calls).toEqual([])
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByText('note.md')).toBeTruthy()
  })

  it('uploads files handling ok, dup (replace/both/skip), big and unsupported types', async () => {
    const b = setup({
      file: [
        file('docs', { name: 'docs', kind: 'folder' }),
        file('dup', { name: 'dup.md', kind: 'md', parent: 'docs' }),
        file('dot', { name: '.md', kind: 'md', parent: 'docs' }),
      ],
    })
    const onClose = vi.fn()
    const mkFile = (name: string, content: string, size?: number) => {
      const f = new File([content], name)
      Object.defineProperty(f, 'text', { value: () => Promise.resolve(content) })
      if (size !== undefined) Object.defineProperty(f, 'size', { value: size })
      return f
    }

    const { rerender } = render(
      <FilesProvider t={t}><UploadDialog s={getFs()} dir="docs" onClose={onClose} /><FilesToasts /></FilesProvider>,
    )
    const okFile = mkFile('fresh.md', 'hello')
    const dupFile = mkFile('dup.md', 'updated')
    const bigFile = mkFile('huge.md', 'x', 2_000_000)
    const badFile = mkFile('app.exe', 'bin')
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, { target: { files: [okFile, dupFile, bigFile, badFile] } })
    expect(screen.getByText(/fresh\.md/)).toBeTruthy()
    expect(screen.getByText(/huge\.md/)).toBeTruthy()
    expect(screen.getByText(/over 1\.5 MB/)).toBeTruthy()
    expect(screen.getByText(/app\.exe/)).toBeTruthy()

    // Change dup choice to replace
    const conflictBtn = screen.getByRole('button', { name: t('nameConflict') })
    fireEvent.click(conflictBtn)
    fireEvent.click(screen.getByRole('option', { name: t('replace') }))

    // Also drop a second duplicate file to test keep-both + freeName
    const dup2 = mkFile('dup2.md', 'body2')
    const dlg = screen.getByRole('dialog', { name: t('uploadFiles') })
    fireEvent.drop(dlg.querySelector('[data-dialog-part="body"]')!, { dataTransfer: makeDataTransfer({}, [dup2], ['Files']) })

    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 3 }) }))
    await settle()
    expect(b.calls.map(c => c.name)).toContain('writeFile')
    expect(b.calls.map(c => c.name)).toContain('createFile')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText('fresh.md')).toBeNull()
    expect(screen.getByText('huge.md')).toBeTruthy()
    expect(screen.getByText('app.exe')).toBeTruthy()

    // Test keep-both on duplicate with extension and dot-leading name, plus null files and refused write/create
    rerender(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={onClose} /></FilesProvider>)
    rerender(<FilesProvider t={t}><UploadDialog s={getFs()} dir="missing" onClose={onClose} /></FilesProvider>)
    cleanup()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir="docs" onClose={onClose} /></FilesProvider>)
    const input2 = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input2, { target: { files: null } })
    fireEvent.change(input2, { target: { files: [mkFile('dup.md', 'v2'), mkFile('.md', 'dot')] } })
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 2 }) }))
    await settle()
    expect(b.calls.some(c => c.input['name'] === 'dup (2).md')).toBe(true)
    expect(b.calls.some(c => c.input['name'] === '.md (2)')).toBe(true)

    // Refused writeNode (replace) and refused createNode (ok): must NOT toast "Uploaded 0 files" or close
    cleanup()
    onClose.mockClear()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir="docs" onClose={onClose} /><FilesToasts /></FilesProvider>)
    const input3 = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input3, { target: { files: [mkFile('dup.md', 'v3'), mkFile('new.md', 'v4')] } })
    fireEvent.click(screen.getByRole('button', { name: t('nameConflict') }))
    fireEvent.click(screen.getByRole('option', { name: t('replace') }))
    b.ws.act.mockResolvedValueOnce(failure('refused')).mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 2 }) }))
    await settle()
    expect(screen.queryByText(t('uploadedFiles', { length: 0 }))).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('renders empty and populated FilesTrash without unbacked 30-day claims and restores or purges items', async () => {
    const b = setup({ file: [] })
    const onClose = vi.fn()
    const { rerender } = render(<FilesProvider t={t}><FilesTrash onClose={onClose} /><FilesToasts /></FilesProvider>)
    expect(screen.getByText(t('nothingRecentlyDeleted'))).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).not.toContain('30 days')

    act(() => {
      b.set('file', [
        file('d', { name: 'old-dir', kind: 'folder', trashed: true, trashedWith: 'd' }),
        file('c', { name: 'child.md', parent: 'd', trashed: true, trashedWith: 'd' }),
        file('f', { name: 'old.md', trashed: true, trashedWith: 'f' }),
      ])
    })
    rerender(<FilesProvider t={t}><FilesTrash onClose={onClose} /><FilesToasts /></FilesProvider>)
    b.ws.act.mockResolvedValueOnce(failure('refused')).mockResolvedValueOnce(applied(null))
    const restoreBtns = screen.getAllByRole('button', { name: t('restore') })
    fireEvent.click(restoreBtns[0]!)
    await settle()
    fireEvent.click(restoreBtns[1]!)
    await settle()
    b.ws.act.mockResolvedValueOnce(failure('refused')).mockResolvedValueOnce(applied(null))
    const purgeBtns = screen.getAllByRole('button', { name: t('deleteForGood') })
    fireEvent.click(purgeBtns[0]!)
    await settle()
    fireEvent.click(purgeBtns[1]!)
    await settle()
    expect(b.ws.act.mock.calls.map(c => c[0])).toEqual(['restoreFile', 'restoreFile', 'purgeFile', 'purgeFile'])
  })

  it('shows trash origin path, recorded actor, and inline error, and reverts FileVersionsDialog entries via Host undo', async () => {
    const now = Date.now()
    const b = setup({
      file: [
        file('docs', { name: 'docs', kind: 'folder' }),
        file('tr', {
          name: 'draft.md',
          kind: 'md',
          parent: 'docs',
          size: 420,
          trashed: true,
          trashedWith: 'tr',
          trashedAt: now - 86_400_000,
          trashedBy: 'agent-scout',
        }),
        file('note', {
          name: 'spec.md',
          kind: 'md',
          rev: 3,
          size: 640,
          mod: now - 120_000,
          by: 'agent-scout',
          written: { by: 'agent-scout', before: '# Earlier\n' },
        }),
      ],
    })
    b.bodies.set('note', '# Updated\n')
    const activity = vi.fn(async () => ({
      ok: true as const,
      value: {
        items: [{
          id: 'act-1',
          at: now - 60_000,
          op: 'writeFile',
          result: 'applied' as const,
          actor: { id: 'agent-scout', kind: 'agent' as const },
          text: { key: 'saved2' },
        }],
      },
    }))
    const undo = vi.fn()
      .mockResolvedValueOnce(failure('refused', { reason: { key: 'undo.changed-since' } }))
      .mockResolvedValueOnce(applied(null))
    Object.assign(b.ws, { activity, undo })

    const onClose = vi.fn()
    const trashView = render(<FilesProvider t={t}><FilesTrash onClose={onClose} /><FilesToasts /></FilesProvider>)
    expect(screen.getByRole('dialog').textContent).toContain(t('trashedFrom', { path: 'docs' }))
    expect(screen.getByRole('dialog').textContent).toContain('Scout')
    b.ws.act.mockResolvedValueOnce(failure('refused', { reason: { key: 'file.parent-trashed' } }))
    fireEvent.click(screen.getByRole('button', { name: t('restore') }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(t('file.parent-trashed'))
    trashView.unmount()

    render(<FilesProvider t={t}><FileVersionsDialog fileId="note" onClose={onClose} /><FilesToasts /></FilesProvider>)
    await settle()
    expect(activity).toHaveBeenCalledWith({ entityKind: 'file', entityId: 'note', limit: 50 })
    expect(screen.getByText(t('versionsCurrent', { rev: 3 }))).toBeTruthy()
    expect(screen.getByText(t('versionsAgentBefore', { name: 'Scout' }))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: t('versionsRevert') }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(t('undo.changed-since'))

    fireEvent.click(screen.getByRole('button', { name: t('versionsRevert') }))
    await settle()
    expect(undo).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: t('versionsRestoreBefore') }))
    await settle()
    expect(b.calls.some(c => c.name === 'writeFile' && c.input['body'] === '# Earlier\n')).toBe(true)
  })
})

describe('FolderView', () => {
  it('shows one 16px icon size, name, size, change date, and recorded owner in both list and grid views', () => {
    const now = Date.now()
    setup({
      file: [
        file('owned', { name: 'roadmap.md', kind: 'md', size: 2048, mod: now, by: 'agent-scout' }),
        file('plain', { name: 'notes.txt', kind: 'text', size: 512, mod: now - 86_400_000 * 2 }),
      ],
    })
    render(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="ok" onOpenFile={vi.fn()} onEnter={vi.fn()} onRetry={vi.fn()} />
      </FilesProvider>,
    )

    // List view shows Owner header, recorded Scout owner, size, modified date, and 16px file icons
    expect(screen.getByText(t('owner'))).toBeTruthy()
    const listRows = screen.getAllByRole('listitem')
    expect(listRows).toHaveLength(2)
    const ownedRow = listRows.find(el => el.textContent?.includes('roadmap.md'))!
    const plainRow = listRows.find(el => el.textContent?.includes('notes.txt'))!
    expect(ownedRow.textContent).toContain('Scout')
    expect(ownedRow.textContent).toContain('2.0 KB')
    expect(ownedRow.textContent).toContain(t('today'))
    expect(plainRow.textContent).not.toContain('Scout')
    expect(ownedRow.querySelector('[class*="fl-ic"] svg')?.getAttribute('width')).toBe('16')

    // Switch to Grid view: exact same 16px icon size, name, size, change date, and recorded owner
    fireEvent.click(screen.getByRole('button', { name: t('grid') }))
    const cards = screen.getAllByRole('listitem')
    const ownedCard = cards.find(el => el.textContent?.includes('roadmap.md'))!
    const plainCard = cards.find(el => el.textContent?.includes('notes.txt'))!
    expect(ownedCard.textContent).toContain('Scout')
    expect(ownedCard.textContent).toContain('2.0 KB')
    expect(ownedCard.textContent).toContain(t('today'))
    expect(plainCard.textContent).not.toContain('Scout')
    expect(ownedCard.querySelector('[class*="fl-ic"] svg')?.getAttribute('width')).toBe('16')

    // Sort by Owner orders owned files ahead of unrecorded-owner files
    fireEvent.click(screen.getByRole('button', { name: t('sort') }))
    fireEvent.click(screen.getByRole('option', { name: t('sortOwner') }))
    expect(screen.getAllByRole('listitem')[0]?.textContent).toContain('roadmap.md')
  })
  it('handles loading, error, empty, filtering, sorting, list/grid, rename, menus, bulk actions and pagination', async () => {
    const now = Date.now()
    const rows = [
      file('sub', { name: 'sub', kind: 'folder', mod: now }),
      file('sub2', { name: 'sub2', kind: 'folder', mod: now }),
      file('a', { name: 'untitled.md', kind: 'md', size: 200, mod: now - 86400000 * 3, by: 'scout' }),
      file('b', { name: 'beta.txt', kind: 'text', size: 50, mod: now }),
      file('c', { name: 'inside.md', parent: 'sub' }),
    ]
    const b = setup({ file: rows })
    b.runtime.locale = () => 'zh'
    setDraft('a', 'dirty draft')
    const onOpenFile = vi.fn()
    const onEnter = vi.fn()
    const onRetry = vi.fn()
    const onUpload = vi.fn()

    // Loading phase
    const { rerender } = render(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="loading" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()

    // Error phase
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="error" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
      </FilesProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('retry') }))
    expect(onRetry).toHaveBeenCalledOnce()

    const mountLocalFolder = vi.fn(async () => ({ id: 'ws1', title: 'Mounted', path: '/work/mounted' }))
    Object.assign(b.runtime, { mountLocalFolder })
    const createObjectURL = vi.fn(() => 'blob:folder')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    b.bodies.set('a', '# Alpha')
    b.bodies.set('c', '# Inside')

    // Empty folder phase: New file and New folder buttons; mounting remains available from the context menu
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir="empty-dir" phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    expect(screen.getByRole('button', { name: t('new') })).toBeTruthy()
    expect(screen.getByRole('button', { name: t('newFolder') })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('mountFolder') })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('newFile') }))
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir="empty-dir" phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir="empty-dir" phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    fireEvent.contextMenu(screen.getByRole('heading', { name: t('thisFolderIsEmpty') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('mountFolder') }))
    await settle()
    expect(mountLocalFolder).toHaveBeenCalledOnce()

    // The draft row names a new folder in place; the view follows the shared edit state
    const emptyView = () => (
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir="empty-dir" phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: t('newFolder') }))
    rerender(emptyView())
    const folderNameInput = screen.getByLabelText(t('folderName'))
    fireEvent.change(folderNameInput, { target: { value: 'specs' } })
    fireEvent.keyDown(folderNameInput, { key: 'Enter' })
    await settle()
    expect(b.calls.some(c => c.name === 'createFile' && c.input['name'] === 'specs' && c.input['folder'] === true)).toBe(true)

    // Normal populated list view
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )

    // Filter with no match -> clear filter
    const filterInput = screen.getByLabelText(t('filterFiles'))
    fireEvent.change(filterInput, { target: { value: 'nomatch' } })
    fireEvent.click(screen.getByRole('button', { name: t('clearFilter') }))
    expect((filterInput as HTMLInputElement).value).toBe('')

    // Sort by mod and size
    fireEvent.click(screen.getByRole('button', { name: t('sort') }))
    fireEvent.click(screen.getByRole('option', { name: t('sortModified') }))
    fireEvent.click(screen.getByRole('button', { name: t('sort') }))
    fireEvent.click(screen.getByRole('option', { name: t('sortSize') }))

    // Toolbar buttons: trash, upload, New (drafts a file name in the list head)
    fireEvent.click(screen.getByRole('button', { name: t('recentlyDeleted') }))
    expect(getFs().dlg).toEqual({ kind: 'trash', id: '' })
    fireEvent.click(screen.getByRole('button', { name: t('fileActions') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('uploadFiles') }))
    expect(onUpload).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    const fileNameInput = screen.getByLabelText(t('fileName')) as HTMLInputElement
    expect(fileNameInput.value).toBe('untitled 2.md')
    fireEvent.change(fileNameInput, { target: { value: 'untitled.md' } })
    fireEvent.click(screen.getByRole('button', { name: t('confirmCreation') }))
    expect(screen.getByRole('alert').textContent).toBe(t('somethingWithThatNameAlready'))
    fireEvent.change(fileNameInput, { target: { value: 'fresh-note.md' } })
    fireEvent.keyDown(fileNameInput, { key: 'Enter' })
    await settle()
    expect(b.calls.some(c => c.name === 'createFile' && c.input['name'] === 'fresh-note.md' && c.input['folder'] === false)).toBe(true)
    expect(onOpenFile).not.toHaveBeenCalled()
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )

    // Row click, double click, Enter key, non-Enter key
    const items = screen.getAllByRole('listitem')
    fireEvent.click(items[0]!)
    expect(onEnter).toHaveBeenCalledWith('sub')
    fireEvent.click(items[0]!, { detail: 2 })
    expect(onEnter).toHaveBeenCalledTimes(1)
    fireEvent.click(items[2]!)
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(items[2]!, { key: 'a' })
    fireEvent.keyDown(items[2]!, { key: 'Enter' })
    expect(onOpenFile).toHaveBeenCalled()

    // Checkbox select, unselect, bulk delete + undo, clear selection
    const checks = screen.getAllByRole('button', { name: new RegExp(`^${t('selectNamed', { name: '' })}`) })
    fireEvent.click(checks[1]!)
    fireEvent.click(checks[1]!)
    fireEvent.click(checks[1]!)
    fireEvent.click(screen.getByRole('button', { name: t('clearSelection') }))
    fireEvent.click(checks[1]!)
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()
    expect(getFs().dlg).toMatchObject({ kind: 'delete' })
    setFsState({ dlg: null })

    // Row menu actions: open, dup, rename (invalid -> valid -> escape), move, copy (ok + fail), delete
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const moreBtns = screen.getAllByRole('button', { name: t('more2') })
    fireEvent.keyDown(moreBtns[2]!.parentElement!, { key: 'a' })
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('open') }))
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('duplicate') }))
    await settle()
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('duplicate') }))
    await settle()
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('moveTo') }))
    expect(getFs().dlg?.kind).toBe('move')
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete3') }))
    expect(getFs().dlg?.kind).toBe('delete')
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    const renInput = screen.getByLabelText(t('newName'))
    fireEvent.click(renInput)
    fireEvent.keyDown(renInput, { key: 'a' })
    fireEvent.change(renInput, { target: { value: 'a/b' } })
    fireEvent.keyDown(renInput, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(renInput, { target: { value: '   ' } })
    fireEvent.keyDown(renInput, { key: 'Enter' })
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    const renInput2 = screen.getByLabelText(t('newName'))
    fireEvent.change(renInput2, { target: { value: 'renamed.md' } })
    fireEvent.keyDown(renInput2, { key: 'Enter' })
    await settle()
    // Rename again and cancel with Escape, then Blur
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    fireEvent.keyDown(screen.getByLabelText(t('newName')), { key: 'Escape' })
    fireEvent.click(moreBtns[2]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    fireEvent.blur(screen.getByLabelText(t('newName')))

    // Grid view
    fireEvent.click(screen.getByRole('button', { name: t('grid') }))
    const card = screen.getAllByRole('listitem').find(c => c.textContent?.includes('beta.txt'))!
    onOpenFile.mockClear()
    fireEvent.click(card)
    expect(onOpenFile).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(card, { key: 'Enter' })
    fireEvent.keyDown(card, { key: 'a' })

    // Pagination (> 200 items)
    const many = Array.from({ length: 205 }, (_, i) => file(`f${i}`, { name: `file-${i}.md` }))
    act(() => { b.set('file', many) })
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir={null} phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} />
      </FilesProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: t('list') }))
    const bulkCheckbox = screen.getAllByRole('button', { name: new RegExp(`^${t('selectNamed', { name: '' })}`) })[0]!
    fireEvent.click(bulkCheckbox)
    fireEvent.click(screen.getByRole('button', { name: t('downloadZip') }))
    fireEvent.click(screen.getByRole('button', { name: t('clearSelection') }))
    fireEvent.click(within(document.body).getByText(t('showMoreTotal', { p1: 5, length: 205 })))
    setFsState({ role: 'viewer' })
  })
})

describe('FolderView actions', () => {
  interface FolderProps { dir?: string | null; onEnter?: (id: string) => void; onOpenFile?: (id: string, pin?: boolean) => void }
  function Folder({ dir = null, onEnter = () => undefined, onOpenFile = () => undefined }: FolderProps) {
    return <FolderView s={useFs()} dir={dir} phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={() => undefined} onUpload={() => undefined} />
  }
  const view = (props: FolderProps = {}) => render(<FilesProvider t={t}><Folder {...props} /><FilesToasts /></FilesProvider>)
  const openBackgroundMenu = () => { fireEvent.contextMenu(screen.getByLabelText(t('filterFiles'))) }

  it.each(['grid', 'list'])('previews one click and pins a double click or Enter in %s', (layout) => {
    setup({ file: [file('one', { name: 'one.md' }), file('two', { name: 'two.md' })] })
    vi.useFakeTimers()
    try {
      const onOpenFile = vi.fn()
      const result = view({ onOpenFile })
      if (layout === 'grid') fireEvent.click(screen.getByRole('button', { name: t('grid') }))
      const [one, two] = screen.getAllByRole('listitem')
      fireEvent.click(one!, { detail: 1 })
      expect(onOpenFile).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(500) })
      expect(onOpenFile.mock.calls).toEqual([['one', false]])
      fireEvent.click(two!, { detail: 1 })
      fireEvent.click(two!, { detail: 2 })
      fireEvent.doubleClick(two!)
      act(() => { vi.advanceTimersByTime(500) })
      expect(onOpenFile.mock.calls).toEqual([['one', false], ['two', true]])
      fireEvent.click(one!, { detail: 1 })
      fireEvent.keyDown(one!, { key: 'Enter' })
      act(() => { vi.advanceTimersByTime(500) })
      expect(onOpenFile.mock.calls).toEqual([['one', false], ['two', true], ['one', true]])
      fireEvent.click(two!, { detail: 1 })
      result.unmount()
      act(() => { vi.advanceTimersByTime(500) })
      expect(onOpenFile).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('navigates, checks multiple rows and renames without a pending preview taking focus', () => {
    setup({ file: [file('one', { name: 'one.md' }), file('two', { name: 'two.md' })] })
    vi.useFakeTimers()
    try {
      const onOpenFile = vi.fn()
      view({ onOpenFile })
      const [one, two] = screen.getAllByRole('listitem')
      fireEvent.click(one!, { detail: 1 })
      fireEvent.keyDown(one!, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(two)
      fireEvent.keyDown(two!, { key: ' ' })
      fireEvent.click(one!, { metaKey: true })
      expect(screen.getAllByRole('button', { pressed: true, name: /\.md/ })).toHaveLength(2)
      fireEvent.keyDown(two!, { key: 'Home' })
      expect(document.activeElement).toBe(one)
      fireEvent.keyDown(one!, { key: 'F2' })
      fireEvent.keyDown(screen.getByLabelText(t('newName')), { key: 'Escape' })
      expect(document.activeElement).toBe(one)
      act(() => { vi.advanceTimersByTime(500) })
      expect(onOpenFile).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts a file, a folder or a mount from the right-click menu and from the empty folder', async () => {
    const b = setup({ file: [] })
    const mountLocalFolder = vi.fn(async () => null)
    view()
    openBackgroundMenu()
    expect(screen.queryByRole('menuitem', { name: t('mountFolder') })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    expect(screen.getByRole('textbox', { name: t('fileName') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    Object.assign(b.runtime, { mountLocalFolder })
    act(() => { b.set('file', []) })
    openBackgroundMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    expect(screen.getByRole('textbox', { name: t('folderName') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    openBackgroundMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: t('mountFolder') }))
    await settle()
    expect(mountLocalFolder).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('newFile') }))
    expect(screen.getByRole('textbox', { name: t('fileName') })).toBeTruthy()
  })

  it('keeps one draft field, saves it once, and clears a filter that would hide the new file', async () => {
    let finish = (): void => {}
    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md' })] }, {
      createFile: () => new Promise((resolve) => { finish = () => { resolve(applied({ id: 'made' })) } }),
    })
    view()
    const filter = screen.getByRole<HTMLInputElement>('searchbox', { name: t('filterFiles') })
    fireEvent.change(filter, { target: { value: 'a' } })
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    const field = screen.getByRole('textbox', { name: t('fileName') })
    filter.focus()
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'notes.txt' } })
    // Enter that only ends an input-method composition saves nothing.
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    expect(b.calls).toHaveLength(0)
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Enter' })
    finish()
    await settle()
    expect(b.calls.map(call => call.input['name'])).toEqual(['notes.txt'])
    expect(filter.value).toBe('')
  })

  it('keeps the rename field with the error when the Host has the name', async () => {
    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md' })] }, { renameFile: () => failure('invalid') })
    view()
    fireEvent.click(screen.getByRole('button', { name: t('more2') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    const field = screen.getByRole('textbox', { name: t('newName') })
    fireEvent.change(field, { target: { value: 'late.md' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle()
    expect(screen.getByRole('alert').textContent).toBe(t('somethingWithThatNameAlready'))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: t('newName') }).value).toBe('late.md')
    expect(b.calls.map(call => call.name)).toEqual(['renameFile'])
  })

  it('does not open a folder from its checkbox or menu', () => {
    setup({ file: [file('sub', { name: 'sub', kind: 'folder' })] })
    const onEnter = vi.fn()
    view({ onEnter })
    fireEvent.doubleClick(screen.getByRole('button', { name: t('selectNamed', { name: 'sub' }) }))
    const more = screen.getByRole('button', { name: t('more2') })
    fireEvent.click(more)
    fireEvent.doubleClick(more)
    fireEvent.keyDown(more, { key: 'Enter' })
    // The open menu is a portal, so its events still reach the row through React.
    const entry = screen.getByRole('menuitem', { name: t('copyPath') })
    fireEvent.keyDown(entry, { key: 'Enter' })
    fireEvent.doubleClick(entry)
    fireEvent.click(entry)
    const row = more.closest('[role="listitem"]') as HTMLElement
    fireEvent.click(more.closest('[class*="fl-menu-slot"]') as HTMLElement)
    expect(row.getAttribute('data-sel')).toBeNull()
    expect(onEnter).not.toHaveBeenCalled()
  })

  it('reports each way a ZIP download can fail and releases the image it read', async () => {
    const b = setup({ file: [file('pic', { name: 'pic.png', kind: 'image' })] })
    const revoke = vi.fn()
    view()
    fireEvent.click(screen.getByRole('button', { name: t('selectNamed', { name: 'pic.png' }) }))
    const download = async () => {
      fireEvent.click(screen.getByRole('button', { name: t('downloadZip') }))
      await settle()
    }
    // No binary reader, so the image cannot be packed.
    await download()
    expect(screen.getByText(t('archiveMissing'))).toBeTruthy()
    Object.assign(b.runtime, { readBinary: async () => ({ url: 'blob:pic', revoke }) })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('gone') }))
    await download()
    expect(screen.getByText(t('archiveFailed'))).toBeTruthy()
    expect(revoke).toHaveBeenCalledOnce()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: undefined }))
    await download()
    expect(screen.getByText(t('downloadUnavailable'))).toBeTruthy()
    expect(revoke).toHaveBeenCalledTimes(2)
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:zip', revokeObjectURL: () => undefined }))
    await download()
    expect(screen.getByText(t('downloadedFiles', { length: 1 }))).toBeTruthy()
    vi.unstubAllGlobals()
  })
})
