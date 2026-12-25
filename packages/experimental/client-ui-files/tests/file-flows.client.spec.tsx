// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FilesDialogs, FilesExplorer } from '../src/client/Explorer.tsx'
import { AgentReviewBar, UploadDialog } from '../src/client/Extra.tsx'
import { Files } from '../src/client/Files.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FolderView } from '../src/client/FolderView.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { getFs, resetFsState, setFsState, useFs } from '../src/client/store.ts'
import { applied, bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const click = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle() }

const files = [
  file('docs', { name: 'docs', kind: 'folder' }),
  file('note', { name: 'a.md', kind: 'md' }),
  file('other', { name: 'a.md', kind: 'md', parent: 'docs' }),
]

const dialogs = () => render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)

/** Open the move dialog of `note` and pick `docs`. */
const move = async () => {
  act(() => { setFsState({ dlg: { kind: 'move', id: 'note' } }) })
  fireEvent.click(screen.getByRole('option', { name: 'docs' }))
  await settle()
}

describe('delete with open tabs', () => {
  it('asks to stop and delete at once, and one confirmation closes the named tabs', async () => {
    const b = setup({ file: files, tab: [{ id: 'tab-1', rev: 1, fileId: 'note', owner: 'me', title: 'a.md' }] }, {
      deleteFile: (_input, options) => ((options as { force?: boolean }).force === true
        ? applied(null)
        : { ok: false, status: 'in-use', bindings: [{ kind: 'tab', id: 'tab-1', label: 'a.md', why: 'tab' }] }),
    })
    dialogs()
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'note' } }) })
    await click(t('stopAndDelete'))
    expect(b.calls.map(c => c.options)).toEqual([{ force: false }, { force: true }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a use the dialog had not named before forcing', async () => {
    const b = setup({ file: files }, {
      deleteFile: () => ({ ok: false, status: 'in-use', bindings: [{ kind: 'doc', id: 'page', label: 'Plan', why: 'reference' }] }),
    })
    dialogs()
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'note' } }) })
    await click(t('moveToTrash'))
    expect(b.calls).toHaveLength(1)
    expect(screen.getByRole('button', { name: t('stopAndDelete') })).toBeTruthy()
  })
})

describe('delete of a referenced file', () => {
  it('names the referencing pages before the first confirmation and drops the references with it', async () => {
    const b = setup({ file: files, doc: [{ id: 'page', rev: 1, title: 'Plan', mentions: { files: ['other'] } }] }, {
      deleteFile: (_input, options) => ((options as { force?: boolean }).force === true
        ? applied(null)
        : { ok: false, status: 'in-use', bindings: [{ kind: 'doc', id: 'page', label: 'Plan', why: 'reference' }] }),
    })
    dialogs()
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'docs' } }) })
    expect(screen.getByText(t('usedByPagesTheReferencesOne', { p2: 'Plan' }))).toBeTruthy()
    await click(t('stopAndDelete'))
    expect(b.calls.map(c => c.options)).toEqual([{ force: false }, { force: true }])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('move onto a taken name', () => {
  it('undoes keep both in one step and asks again on the next move', async () => {
    const b = setup({ file: files })
    dialogs()
    await move()
    await click(t('keepBoth'))
    await click(t('undo'))
    expect(b.calls.map(c => [c.name, c.input])).toEqual([
      ['renameFile', { id: 'note', name: 'a (2).md' }],
      ['moveFile', { id: 'note', parent: 'docs' }],
      ['moveFile', { id: 'note', parent: null }],
      ['renameFile', { id: 'note', name: 'a.md' }],
    ])
    act(() => { setFsState({ dlg: { kind: 'move', id: 'note' } }) })
    expect(screen.getByRole('option', { name: 'docs' })).toBeTruthy()
  })

  it('checks the uses of the next file after a refused replace ends with keep both', async () => {
    const b = setup({ file: files }, {
      deleteFile: () => ({ ok: false, status: 'in-use', bindings: [{ kind: 'doc', id: 'p9', label: 'Plan', why: 'reference' }] }),
    })
    dialogs()
    await move()
    await click(t('replace'))
    await click(t('keepBoth'))
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'note' } }) })
    expect(screen.queryByText(t('usedByPagesTheReferencesOne', { p2: 'Plan' }))).toBeNull()
    await click(t('moveToTrash'))
    expect(b.calls.filter(call => call.name === 'deleteFile').map(call => (call.options as { force?: boolean }).force ?? false)).toEqual([false, false])
  })

  it('asks the same question when only the Host knows the name is taken', async () => {
    let moves = 0
    const b = setup({ file: files.filter(item => item.id !== 'other') }, {
      moveFile: () => (++moves === 1 ? { ok: false, status: 'invalid', reason: { key: 'file.exists' } } : applied(null)),
    })
    dialogs()
    await move()
    expect(screen.getByRole('button', { name: t('replace') })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    await click(t('keepBoth'))
    expect(b.calls.map(c => [c.name, c.input])).toEqual([
      ['moveFile', { id: 'note', parent: 'docs' }],
      ['renameFile', { id: 'note', name: 'a (2).md' }],
      ['moveFile', { id: 'note', parent: 'docs' }],
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('undoes a replace by moving back and restoring the replaced file', async () => {
    const b = setup({ file: files })
    dialogs()
    await move()
    await click(t('replace'))
    await click(t('undo'))
    expect(b.calls.map(c => [c.name, c.input])).toEqual([
      ['deleteFile', { id: 'other' }],
      ['moveFile', { id: 'note', parent: 'docs' }],
      ['moveFile', { id: 'note', parent: null }],
      ['restoreFile', { id: 'other' }],
    ])
  })
})

describe('replace of a file in use', () => {
  it('closes the open tab of the destination file and moves onto it', async () => {
    const b = setup({ file: files, tab: [{ id: 'tab-1', rev: 1, fileId: 'other', owner: 'me', title: 'a.md' }] }, {
      deleteFile: (_input, options) => ((options as { force?: boolean }).force === true
        ? applied(null)
        : { ok: false, status: 'in-use', bindings: [{ kind: 'tab', id: 'tab-1', label: 'a.md', why: 'tab' }] }),
    })
    dialogs()
    await move()
    await click(t('replace'))
    expect(b.calls.map(c => [c.name, c.options])).toEqual([
      ['deleteFile', {}],
      ['deleteFile', { force: true }],
      ['moveFile', undefined],
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the pages using the destination file and moves only after a second confirmation', async () => {
    const b = setup({ file: files }, {
      deleteFile: (_input, options) => ((options as { force?: boolean }).force === true
        ? applied(null)
        : { ok: false, status: 'in-use', bindings: [{ kind: 'doc', id: 'page', label: 'Plan', why: 'reference' }] }),
    })
    dialogs()
    await move()
    await click(t('replace'))
    expect(b.calls.map(c => c.name)).toEqual(['deleteFile'])
    expect(screen.getByText(t('usedByPagesTheReferencesOne', { p2: 'Plan' }))).toBeTruthy()
    await click(t('stopAndDelete'))
    expect(b.calls.map(c => c.name)).toEqual(['deleteFile', 'deleteFile', 'deleteFile', 'moveFile'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('folder view focus', () => {
  function Harness({ onOpenFile }: { onOpenFile: (id: string) => void }) {
    return <FolderView s={useFs()} dir={null} phase="ok" onOpenFile={onOpenFile} onEnter={vi.fn()} onRetry={vi.fn()} />
  }
  const view = (onOpenFile = vi.fn()) => render(<FilesProvider t={t}><Harness onOpenFile={onOpenFile} /></FilesProvider>)

  it('returns to New after a discarded name', () => {
    setup({ file: files })
    view()
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: t('fileName') }), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('new') }))
  })

  it('focuses the created row without opening the file', async () => {
    const opened = vi.fn()
    const b = setup({ file: files }, {
      createFile: () => { b.set('file', [...files, file('made', { name: 'made.md', kind: 'md' })]); return applied({ id: 'made' }) },
    })
    view(opened)
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    const field = screen.getByRole('textbox', { name: t('fileName') })
    fireEvent.change(field, { target: { value: 'made.md' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle()
    const row = screen.getAllByRole('listitem').find(item => within(item).queryByText('made.md') !== null)
    expect(document.activeElement).toBe(row)
    expect(opened).not.toHaveBeenCalled()
  })
})

describe('a name the Host already has', () => {
  const refused = () => ({ ok: false, status: 'invalid', reason: { key: 'file.exists' } })
  const submit = async (label: string) => {
    const field = screen.getByRole('textbox', { name: label })
    fireEvent.change(field, { target: { value: 'late.md' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle()
  }

  it('keeps the tree field open with the error', async () => {
    setup({ file: files }, { createFile: refused })
    render(<FilesProvider t={t}><FilesExplorer /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
    await submit(t('name'))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: t('name') }).value).toBe('late.md')
    expect(screen.getByRole('alert').textContent).toBe(t('somethingWithThatNameAlready'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('gives no warning when the tree field loses focus while its file is being saved', async () => {
    let finish = (): void => {}
    const b = setup({ file: files }, {
      createFile: () => new Promise((resolve) => { finish = () => { resolve(applied({ id: 'late' })) } }),
    })
    render(<FilesProvider t={t}><FilesExplorer /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
    const field = screen.getByRole('textbox', { name: t('name') })
    fireEvent.change(field, { target: { value: 'late.md' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    act(() => { b.set('file', [...files, file('late', { name: 'late.md', kind: 'md' })]) })
    fireEvent.blur(screen.getByRole('textbox', { name: t('name') }))
    expect(screen.queryByText(t('somethingWithThatNameAlready'))).toBeNull()
    finish(); await settle()
    expect(b.calls.filter(c => c.name === 'createFile')).toHaveLength(1)
    expect(screen.queryByRole('textbox', { name: t('name') })).toBeNull()
  })

  it('keeps a second field open when the first file finishes saving', async () => {
    let finish = (): void => {}
    const b = setup({ file: files }, {
      createFile: () => new Promise((resolve) => { finish = () => { resolve(applied({ id: 'late' })) } }),
    })
    render(<FilesProvider t={t}><FilesExplorer /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
    await submit(t('name'))
    act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
    finish(); await settle()
    expect(screen.getByRole('textbox', { name: t('name') })).toBeTruthy()
    await submit(t('name'))
    finish(); await settle()
    expect(b.calls.filter(c => c.name === 'createFile')).toHaveLength(2)
    expect(screen.queryByRole('textbox', { name: t('name') })).toBeNull()
  })

  it('keeps the folder view field open with the error', async () => {
    setup({ file: files }, { createFile: refused })
    function Folder() {
      return <FolderView s={useFs()} dir={null} phase="ok" onOpenFile={vi.fn()} onEnter={vi.fn()} onRetry={vi.fn()} />
    }
    render(<FilesProvider t={t}><Folder /><FilesToasts /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('new') }))
    await submit(t('fileName'))
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: t('fileName') }).value).toBe('late.md')
    expect(screen.getByRole('alert').textContent).toBe(t('somethingWithThatNameAlready'))
  })
})

describe('tree name field', () => {
  const tree = () => render(<><button type="button">elsewhere</button><FilesProvider t={t}><FilesExplorer /><FilesToasts /></FilesProvider></>)
  const open = (type: 'file' | 'folder') => { act(() => { setFsState({ edit: { kind: 'new', type, parent: null } }) }) }
  const type = (value: string) => {
    const field = screen.getByRole('textbox', { name: t('name') })
    fireEvent.change(field, { target: { value } })
    return field
  }

  it('warns about a bad name when focus leaves the tree and drops the field', () => {
    const b = setup({ file: files })
    tree()
    open('file')
    fireEvent.blur(type('a.md'), { relatedTarget: screen.getByRole('button', { name: 'elsewhere' }) })
    expect(screen.getByText(t('somethingWithThatNameAlready'))).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: t('name') })).toBeNull()
    expect(b.calls).toHaveLength(0)
  })

  it('sends a name once while the Host has not answered, also beside a second field', async () => {
    const finish: (() => void)[] = []
    const b = setup({ file: files }, {
      createFile: () => new Promise((resolve) => { finish.push(() => { resolve(applied({ id: `made-${finish.length}` })) }) }),
    })
    tree()
    open('folder')
    fireEvent.keyDown(type('one'), { key: 'Enter' })
    act(() => { b.set('file', [...files]) })
    act(() => { setFsState({ seen: {} }) })
    fireEvent.keyDown(screen.getByRole('textbox', { name: t('name') }), { key: 'Enter' })
    expect(b.calls).toHaveLength(1)
    open('folder')
    fireEvent.keyDown(type('two'), { key: 'Enter' })
    finish[0]!()
    await settle()
    expect(screen.getByRole('textbox', { name: t('name') })).toBeTruthy()
    finish[1]!()
    await settle()
    expect(b.calls.map(call => call.input['name'])).toEqual(['one', 'two'])
    expect(screen.queryByRole('textbox', { name: t('name') })).toBeNull()
  })

  it('creates a folder that was expanded before under the same id', async () => {
    const b = setup({ file: files }, { createFile: () => applied({ id: 'made' }) })
    tree()
    for (const name of ['one', 'two']) {
      open('folder')
      fireEvent.keyDown(type(name), { key: 'Enter' })
      await settle()
    }
    expect(b.calls).toHaveLength(2)
  })

  it('offers to mount a folder on the empty part of the tree', async () => {
    const b = setup({ file: files })
    const mountLocalFolder = vi.fn(async () => null)
    Object.assign(b.runtime, { mountLocalFolder })
    tree()
    fireEvent.contextMenu(screen.getByRole('tree'))
    fireEvent.click(screen.getByRole('menuitem', { name: t('mountFolder') }))
    await settle()
    expect(mountLocalFolder).toHaveBeenCalledOnce()
  })
})

describe('moves the Host answers unexpectedly', () => {
  it('keeps the new name when keep-both cannot be moved back', async () => {
    let moves = 0
    const b = setup({ file: files }, { moveFile: () => (++moves === 1 ? applied(null) : { ok: false, status: 'invalid', reason: { key: 'file.locked' } }) })
    dialogs()
    await move()
    await click(t('keepBoth'))
    await click(t('undo'))
    expect(b.calls.map(call => call.name)).toEqual(['renameFile', 'moveFile', 'moveFile'])
  })

  it('replaces a file this window has not loaded by moving onto it', async () => {
    let moves = 0
    const b = setup({ file: files.filter(item => item.id !== 'other') }, {
      moveFile: () => (++moves === 1 ? { ok: false, status: 'invalid', reason: { key: 'file.exists' } } : applied(null)),
    })
    dialogs()
    await move()
    await click(t('replace'))
    await click(t('undo'))
    expect(b.calls.map(call => call.name)).toEqual(['moveFile', 'moveFile', 'moveFile'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('deletes a file when the composition holds no pages', async () => {
    const b = setup({ file: files })
    const view = b.ws.view
    b.ws.view = (kind => (kind === 'doc' ? undefined : view(kind))) as typeof view
    dialogs()
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'note' } }) })
    await click(t('moveToTrash'))
    expect(b.calls.map(call => call.name)).toEqual(['deleteFile'])
  })
})

describe('new entries from the empty editor', () => {
  it('names a new file in the tree of a wide window', async () => {
    vi.stubGlobal('innerWidth', 1400)
    setup({ file: files })
    render(<><FilesProvider t={t}><FilesExplorer /><Files /></FilesProvider></>)
    await settle()
    const watermark = screen.getAllByRole('button', { name: new RegExp(`^${t('newFile')}`) })
    fireEvent.click(watermark[watermark.length - 1]!)
    await settle()
    expect(within(screen.getByRole('tree')).getByRole('textbox', { name: t('name') })).toBeTruthy()
    vi.unstubAllGlobals()
  })
  it('names a new folder or file in the folder view of a narrow window', async () => {
    vi.stubGlobal('innerWidth', 800)
    setup({ file: files })
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('newFolder')) }))
    await settle()
    expect(screen.getByRole('textbox', { name: t('folderName') })).toBeTruthy()
    vi.unstubAllGlobals()
  })
})

describe('a viewer and a signed-out window', () => {
  it('offers a viewer no new file', () => {
    setup({ file: files, file_access: [{ id: 'me', rev: 1, role: 'viewer' }] as never })
    render(<FilesProvider t={t}><FilesExplorer /></FilesProvider>)
    fireEvent.contextMenu(screen.getByRole('tree'))
    expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: t('newFile') }).disabled).toBe(true)
  })

  it('leaves the collapsed rail empty without a sign-in', () => {
    setup({ file: files })
    const { container } = render(<FilesSidebar t={t} signedIn={false} wide={false} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('an agent change', () => {
  const state = () => ({ ...getFs(), fs: getFs().fs.map(item => ({ ...item, body: 'now' })), review: { id: 'ag', name: 'Scout', file: 'note', lines: 1 } })
  const bar = (base: Record<string, string>) => (
    <FilesProvider t={t}><AgentReviewBar s={{ ...state(), base }} file="note" onReview={() => undefined} /><FilesToasts /></FilesProvider>
  )

  it('can be dismissed before its earlier text is known', () => {
    setup({ file: files })
    render(bar({}))
    fireEvent.click(screen.getByRole('button', { name: t('dismiss') }))
    expect(getFs().seen['note']).toBe('')
  })

  it('restores the review only when redo is accepted', async () => {
    for (const accepted of [false, true]) {
      let writes = 0
      const b = setup({ file: files }, { writeFile: () => (++writes === 1 || accepted ? applied(null) : { ok: false, status: 'conflict', reason: { key: 'file.locked' } }) })
      setFsState({ seen: { other: 'kept' } })
      render(bar({ note: 'before' }))
      await click(t('undo'))
      await click(t('redo'))
      expect(b.calls.map(call => call.input['body'])).toEqual(['before', 'now'])
      expect(getFs().review === null).toBe(!accepted)
      cleanup(); unbind?.(); resetFsState()
    }
  })
})

describe('upload list', () => {
  it('drops a chosen file from the list', () => {
    setup({ file: files })
    render(<FilesProvider t={t}><UploadDialog s={getFs()} dir={null} onClose={() => undefined} /></FilesProvider>)
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'one.md'), new File(['y'], 'two.md')] } })
    fireEvent.click(screen.getByRole('button', { name: t('removeUpload', { name: 'one.md' }) }))
    expect(screen.queryByText('one.md')).toBeNull()
    expect(screen.getByText('two.md')).toBeTruthy()
  })
})
