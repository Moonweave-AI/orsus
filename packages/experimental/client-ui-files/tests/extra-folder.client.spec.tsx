// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AgentReviewBar, FilesTrash, ReviewDialog, SearchFiles, TooLarge, UploadDialog, useProblemText } from '../src/client/Extra.tsx'
import { FolderView } from '../src/client/FolderView.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { getFs, resetFsState, setDraft, setFsState } from '../src/client/store.ts'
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
    const bigFile = mkFile('huge.md', 'x', 26 * 1048576)
    const badFile = mkFile('app.exe', 'bin')
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input, { target: { files: [okFile, dupFile, bigFile, badFile] } })
    expect(screen.getByText(/fresh\.md/)).toBeTruthy()
    expect(screen.getByText(/huge\.md/)).toBeTruthy()
    expect(screen.getByText(/app\.exe/)).toBeTruthy()

    // Change dup choice to replace
    const conflictBtn = screen.getByRole('button', { name: t('nameConflict') })
    fireEvent.click(conflictBtn)
    fireEvent.click(screen.getByRole('option', { name: t('replace') }))

    // Also drop a second duplicate file to test keep-both + freeName
    const dup2 = mkFile('dup2.md', 'body2')
    const dlg = screen.getByRole('dialog', { name: t('uploadFiles') })
    fireEvent.drop(dlg, { dataTransfer: makeDataTransfer({}, [dup2], ['Files']) })

    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 3 }) }))
    await settle()
    expect(b.calls.map(c => c.name)).toContain('writeFile')
    expect(b.calls.map(c => c.name)).toContain('createFile')
    expect(onClose).toHaveBeenCalledOnce()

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

    // Refused writeNode (replace) and refused createNode (ok)
    cleanup()
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir="docs" onClose={onClose} /></FilesProvider>)
    const input3 = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(input3, { target: { files: [mkFile('dup.md', 'v3'), mkFile('new.md', 'v4')] } })
    fireEvent.click(screen.getByRole('button', { name: t('nameConflict') }))
    fireEvent.click(screen.getByRole('option', { name: t('replace') }))
    b.ws.act.mockResolvedValueOnce(failure('refused')).mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('upload', { length: 2 }) }))
    await settle()
  })

  it('renders empty and populated FilesTrash and restores or purges items', async () => {
    const b = setup({ file: [] })
    const onClose = vi.fn()
    const { rerender } = render(<FilesProvider t={t}><FilesTrash onClose={onClose} /><FilesToasts /></FilesProvider>)
    expect(screen.getByText(t('nothingRecentlyDeleted'))).toBeTruthy()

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
})

describe('FolderView', () => {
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

    // Empty folder phase: distinct New file, New folder, and Mount folder buttons
    rerender(
      <FilesProvider t={t}>
        <FolderView s={getFs()} dir="empty-dir" phase="ok" onOpenFile={onOpenFile} onEnter={onEnter} onRetry={onRetry} onUpload={onUpload} />
        <FilesToasts />
      </FilesProvider>,
    )
    expect(screen.getAllByRole('button', { name: t('newFile') }).length).toBe(2)
    expect(screen.getAllByRole('button', { name: t('newFolder') }).length).toBe(2)
    expect(screen.getAllByRole('button', { name: t('mountFolder') }).length).toBe(2)
    fireEvent.click(screen.getAllByRole('button', { name: t('mountFolder') })[0]!)
    await settle()
    expect(mountLocalFolder).toHaveBeenCalledOnce()

    // Create a new folder cleanly through CreateNodeDialog
    fireEvent.click(screen.getAllByRole('button', { name: t('newFolder') })[0]!)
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

    // Toolbar buttons: trash, upload, distinct New file (opens CreateNodeDialog)
    fireEvent.click(screen.getByRole('button', { name: t('recentlyDeleted') }))
    expect(getFs().dlg).toEqual({ kind: 'trash', id: '' })
    fireEvent.click(screen.getByRole('button', { name: t('upload2') }))
    expect(onUpload).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('newFile') }))
    const fileNameInput = screen.getByLabelText(t('fileName'))
    fireEvent.change(fileNameInput, { target: { value: 'fresh-note.md' } })
    fireEvent.keyDown(fileNameInput, { key: 'Enter' })
    await settle()
    expect(b.calls.some(c => c.name === 'createFile' && c.input['name'] === 'fresh-note.md' && c.input['folder'] === false)).toBe(true)
    expect(onOpenFile).toHaveBeenCalled()

    // Row click, double click, Enter key, non-Enter key
    const items = screen.getAllByRole('listitem')
    fireEvent.click(items[0]!)
    fireEvent.doubleClick(items[0]!)
    expect(onEnter).toHaveBeenCalledWith('sub')
    fireEvent.keyDown(items[2]!, { key: 'a' })
    fireEvent.keyDown(items[2]!, { key: 'Enter' })
    expect(onOpenFile).toHaveBeenCalled()

    // Checkbox select, unselect, bulk delete + undo, clear selection
    const checks = screen.getAllByRole('button', { name: t('select') })
    fireEvent.click(checks[1]!)
    fireEvent.click(checks[1]!)
    fireEvent.click(checks[1]!)
    fireEvent.click(screen.getByRole('button', { name: t('clearSelection') }))
    fireEvent.click(checks[1]!)
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()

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
    const cards = document.querySelectorAll('button')
    const card = [...cards].find(c => c.textContent?.includes('beta.txt'))!
    fireEvent.click(card)
    fireEvent.doubleClick(card)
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
    const bulkCheckbox = screen.getAllByRole('button', { name: t('select') })[0]!
    fireEvent.click(bulkCheckbox)
    fireEvent.click(screen.getByRole('button', { name: t('download') }))
    fireEvent.click(screen.getByRole('button', { name: t('clearSelection') }))
    fireEvent.click(within(document.body).getByText(t('showMoreTotal', { p1: 5, length: 205 })))
    setFsState({ role: 'viewer' })
  })
})
