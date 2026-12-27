// @vitest-environment jsdom
/** Selected and remembered originals stay local across the permission and preview flows. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_EDIT } from '../src/client/data.ts'
import { LinkFile, LinkedFiles } from '../src/client/LinkedFiles.tsx'
import { LocalBlobPreview } from '../src/client/LocalBlobPreview.tsx'
import { Files } from '../src/client/Files.tsx'
import { useOpenOriginal, type LocalInput } from '../src/client/originals.ts'
import { EMPTY_WB, resetFsState, useWb } from '../src/client/store.ts'
import { FilesProvider } from '../src/client/runtime.tsx'
import { bench, stubDomGlobals, t } from './harness.client.ts'

let unbind: () => void
const importBytes = vi.fn()
const previewOffice = vi.fn()
const mountLocalFolder = vi.fn()
const create = vi.fn(() => 'blob:preview')
const revoke = vi.fn()

beforeEach(() => {
  stubDomGlobals()
  const b = bench()
  Object.assign(b.runtime, { memberScope: () => 'member', importBytes, mountLocalFolder, previewOffice })
  unbind = b.unbind
  const { result, unmount } = renderHook(() => useWb())
  act(() => { result.current[1](EMPTY_WB) })
  unmount()
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = create
    static override revokeObjectURL = revoke
  })
})
afterEach(() => {
  cleanup()
  resetFsState()
  localStorage.clear()
  unbind()
  vi.unstubAllGlobals()
  expect(importBytes).not.toHaveBeenCalled()
  expect(previewOffice).not.toHaveBeenCalled()
  expect(mountLocalFolder).not.toHaveBeenCalled()
  vi.clearAllMocks()
})

function file(name: string, data = 'Local notes', type = '') {
  const bytes = new TextEncoder().encode(data)
  return Object.assign(new File([bytes], name, { type }), { arrayBuffer: vi.fn(async () => bytes.buffer) })
}

function showLocal(handle: LocalInput['handle'], readOnly: boolean) {
  const hook = renderHook(useOpenOriginal)
  const view = render(<FilesProvider t={t}><Files /></FilesProvider>)
  act(() => { hook.result.current({ kind: 'local', scope: 'member', handle, readOnly }) })
  return view
}

function bookmark(...handles: object[]) {
  const result = handles.map((handle, i) => ({ handle, key: i + 1, scope: 'member' }))
  const remove = vi.fn((key: number) => {
    const index = result.findIndex(row => row.key === key)
    if (index >= 0) result.splice(index, 1)
  })
  const tx = {
    oncomplete: () => {},
    objectStore: () => ({ delete: remove, index: () => ({ getAll: () => ({ result: [...result] }) }) }),
  }
  const request = {
    onsuccess: () => {},
    result: {
      close: vi.fn(),
      transaction: () => { queueMicrotask(() => { tx.oncomplete() }); return tx },
    },
  }
  vi.stubGlobal('indexedDB', { open: () => { queueMicrotask(() => { request.onsuccess() }); return request } })
  render(
    <FilesProvider t={t}>
      <LinkedFiles scope="member" panelActive selected={null} readOnly={false} />
      <Files />
    </FilesProvider>,
  )
  return remove
}

it('only offers unlink in the bookmark context menu and removes the selected key without opening it', async () => {
  const getFile = vi.fn()
  const remove = bookmark({ name: 'First.txt', getFile }, { name: 'Second.txt', getFile })
  const target = await screen.findByRole('button', { name: 'Second.txt' })
  expect(screen.queryByRole('button', { name: t('removeLink') })).toBeNull()
  expect(screen.queryByText(t('removeLink'))).toBeNull()
  fireEvent.contextMenu(target)
  fireEvent.click(screen.getByRole('menuitem', { name: t('removeLink') }))
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'Second.txt' })).toBeNull() })
  expect(screen.getByRole('button', { name: 'First.txt' })).toBeTruthy()
  expect(remove).toHaveBeenCalledExactlyOnceWith(2)
  expect(getFile).not.toHaveBeenCalled()
})

it('opens an original before persistence completes', async () => {
  const draft = file('notes.md')
  vi.stubGlobal('indexedDB', { open: () => ({}) })
  vi.stubGlobal('showOpenFilePicker', vi.fn(async () => [{ name: draft.name, getFile: async () => draft }]))
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  fireEvent.click(screen.getByText(t('linkFiles')))
  expect(await screen.findByDisplayValue('Local notes')).toBeTruthy()
  expect(screen.getByRole('tab', { name: /notes\.md/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('restores read permission during the bookmark click, with a retry after denial', async () => {
  const draft = file('notes.txt')
  const requestPermission = vi.fn().mockResolvedValueOnce('denied').mockResolvedValue('granted')
  const getFile = vi.fn(async () => draft)
  bookmark({ name: draft.name, requestPermission, getFile })
  fireEvent.click(await screen.findByText(draft.name))
  expect(requestPermission).toHaveBeenCalledWith({ mode: 'read' })
  expect(await screen.findByText(t('editor.readPermission'))).toBeTruthy()
  expect(getFile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(t('retry')))
  expect(await screen.findByDisplayValue('Local notes')).toBeTruthy()
  expect(requestPermission.mock.calls).toEqual([[{ mode: 'read' }], [{ mode: 'read' }]])
})

it('recovers an expired grant when a fresh handle cannot be read', async () => {
  const draft = file('notes.txt')
  const handle = {
    name: draft.name, requestPermission: vi.fn().mockResolvedValue('granted'),
    getFile: vi.fn().mockRejectedValueOnce(new DOMException('Expired', 'NotAllowedError')).mockResolvedValue(draft),
  }
  showLocal(handle, true)
  fireEvent.click(await screen.findByText(t('retry')))
  expect(await screen.findByDisplayValue('Local notes')).toHaveProperty('readOnly', true)
  expect(handle.requestPermission).toHaveBeenCalledWith({ mode: 'read' })
})

it('offers a local preview without handle support and ignores cancellation', async () => {
  vi.stubGlobal('showOpenFilePicker', undefined)
  render(
    <FilesProvider t={t}>
      <section aria-label="Bar"><LinkFile readOnly={false} placement="bar" /></section>
      <Files />
    </FilesProvider>,
  )
  const bar = screen.getByRole('region', { name: 'Bar' })
  const picker = bar.querySelector('input[type=file]')
  if (!picker) throw new Error('Missing file picker')
  fireEvent.click(within(bar).getByText(t('editor.previewFile')))
  fireEvent.change(picker, { target: { files: [] } })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.change(picker, { target: { files: [file('notes.md')] } })
  expect(await screen.findByDisplayValue('Local notes')).toHaveProperty('readOnly', true)
  expect(screen.queryByText(t('editor.save'))).toBeNull()
})

it('does not load large unlinked files into memory', async () => {
  const draft = file('notes.txt', 'x'.repeat(MAX_EDIT + 1))
  const handle = { name: draft.name, getFile: async () => draft }
  showLocal(handle, true)
  expect(await screen.findByText(t('editor.large'))).toBeTruthy()
  expect(draft.arrayBuffer).not.toHaveBeenCalled()
})

it.each([['photo.png', 'img'], ['song.mp3', 'audio'], ['clip.mp4', 'video']])('releases %s after preview', async (name, tag) => {
  const draft = file(name)
  const handle = { name, getFile: async () => draft }
  const view = showLocal(handle, false)
  await waitFor(() => { expect(document.querySelector(tag)?.getAttribute('src')).toBe('blob:preview') })
  expect(screen.queryByLabelText(t('editor.contents'))).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('tab', { selected: true }).textContent).toContain(name)
  expect(screen.queryByText(t('editor.save'))).toBeNull()
  expect(draft.arrayBuffer).not.toHaveBeenCalled()
  view.unmount()
  expect(revoke).toHaveBeenCalledWith('blob:preview')
})

it.each([true, false])('checks the PDF signature before creating a PDF-only frame (valid %s)', async (valid) => {
  const blob = new Blob([valid ? '%PDF-1.7' : '<html>'], { type: 'text/html' })
  const slice = blob.slice.bind(blob)
  vi.spyOn(blob, 'slice').mockImplementation((start, end, type) =>
    Object.assign(slice(start, end, type), { text: async () => valid ? '%PDF-' : '<html' }))
  render(<FilesProvider t={t}><LocalBlobPreview name="test.pdf" blob={blob} /></FilesProvider>)
  if (valid) {
    expect(await screen.findByTitle('test.pdf')).toBeTruthy()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: 'application/pdf' }))
  } else {
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  }
})

function office(name: string, xml: Record<string, string>) {
  const bytes = zipSync(Object.fromEntries(Object.entries(xml).map(([key, value]) => [key, strToU8(value)])))
  const blob = Object.assign(new Blob(), { arrayBuffer: async () => bytes.buffer })
  render(<FilesProvider t={t}><LocalBlobPreview name={name} blob={blob} /></FilesProvider>)
}

it('reads text from DOCX without rendering markup or loading embedded resources', async () => {
  office('notes.docx', { 'word/document.xml': '<w:p xmlns:w="urn:word"><w:t>&lt;img src="remote"/&gt;</w:t></w:p>' })
  expect(await screen.findByText('<img src="remote"/>')).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
})

it('reads slide text in numerical part order', async () => {
  office('deck.pptx', {
    'ppt/slides/slide10.xml': '<p><t>Last</t></p>',
    'ppt/slides/slide2.xml': '<p><t>First</t></p>',
  })
  expect((await screen.findAllByText(/^(First|Last)$/)).map(el => el.textContent)).toEqual(['First', 'Last'])
})

it('reads shared and inline spreadsheet strings without collapsing empty columns', async () => {
  office('data.xlsx', {
    'xl/sharedStrings.xml': '<sst><si><t>Label</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Value</t></is></c></row>',
  })
  expect((await screen.findAllByRole('columnheader')).map(el => el.textContent)).toEqual(['Label', '', 'Value'])
})

it('reads OOXML archives with Windows backslash entry paths and relationship targets', async () => {
  office('quarterly.xlsx', {
    'xl\\workbook.xml': '<workbook xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="第一季度" sheetId="1" rel:id="rId1"/><sheet name="第二季度" sheetId="2" rel:id="rId2"/></sheets></workbook>',
    'xl\\_rels\\workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets\\sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl\\worksheets\\sheet1.xml': '<row><c r="A1" t="inlineStr"><is><t>收入</t></is></c></row>',
    'xl\\worksheets\\sheet2.xml': '<row><c r="A1" t="inlineStr"><is><t>支出</t></is></c></row>',
  })
  expect(await screen.findByRole('tab', { name: '第一季度' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: '第二季度' })).toBeTruthy()
})

it.each(['<!DOCTYPE p><p><t>declared</t></p>', '<p>broken', 'x'.repeat(4 * 1024 * 1024 + 1)])('rejects unsafe or oversized Office XML %#', async (xml) => {
  office('notes.docx', { 'word/document.xml': xml })
  expect(await screen.findByRole('alert')).toBeTruthy()
})

it('saves through the same remembered handle only after a separate write request', async () => {
  let original = file('task.ts', 'Initial', 'video/mp2t')
  let staged = ''
  const requestPermission = vi.fn().mockResolvedValue('granted')
  const createWritable = vi.fn(async () => ({
    write: (chunk: Uint8Array) => { staged = new TextDecoder().decode(chunk) },
    close: () => { original = file('task.ts', staged, 'video/mp2t') },
  }))
  bookmark({ name: original.name, getFile: () => Promise.resolve(original), requestPermission, createWritable })
  fireEvent.click(await screen.findByText(original.name))
  fireEvent.change(await screen.findByDisplayValue('Initial'), { target: { value: 'Edited' } })
  expect(createWritable).not.toHaveBeenCalled()
  expect(requestPermission.mock.calls).toEqual([[{ mode: 'read' }]])
  fireEvent.click(screen.getByText(t('editor.save')))
  await screen.findByText(t('saved2'))
  expect(requestPermission.mock.calls).toEqual([[{ mode: 'read' }], [{ mode: 'readwrite' }]])
  expect(new TextDecoder().decode(await original.arrayBuffer())).toBe('Edited')
  const tab = screen.getByRole('tab', { selected: true, name: /task\.ts/ })
  fireEvent.click(within(tab).getByRole('button'))
  fireEvent(tab, new Event('webkitAnimationEnd', { bubbles: true }))
  await waitFor(() => { expect(screen.queryByRole('tab', { name: /task\.ts/ })).toBeNull() })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: original.name }))
  expect(await screen.findByDisplayValue('Edited')).toBeTruthy()
})

it('reuses a single preview tab until a bookmark is pinned and keeps the pinned tab open', async () => {
  const first = file('First.txt', 'First body')
  const second = file('Second.txt', 'Second body')
  bookmark(...[first, second].map(item => ({ name: item.name, getFile: () => Promise.resolve(item) })))
  const row = await screen.findByRole('button', { name: first.name })
  fireEvent.click(row)
  await screen.findByDisplayValue('First body')
  const other = screen.getByRole('button', { name: second.name })
  fireEvent.click(other)
  await screen.findByDisplayValue('Second body')
  expect(screen.queryByRole('tab', { name: /First\.txt/ })).toBeNull()
  fireEvent.doubleClick(other)
  fireEvent.click(row)
  await screen.findByDisplayValue('First body')
  expect(screen.getByRole('tab', { name: /Second\.txt/, selected: false })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /First\.txt/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})
