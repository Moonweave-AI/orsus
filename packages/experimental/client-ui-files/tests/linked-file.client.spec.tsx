// @vitest-environment jsdom
/** Secondary mount previews and conditional original writes. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Files } from '../src/client/Files.tsx'
import { useOpenOriginal } from '../src/client/originals.ts'
import { EMPTY_WB, resetFsState, useWb } from '../src/client/store.ts'
import { bindRuntime, FilesProvider, type LinkedSave, type LinkedSource } from '../src/client/runtime.tsx'
import { bench, stubDomGlobals, t } from './harness.client.ts'

let unbind: () => void
beforeEach(() => { stubDomGlobals() })
afterEach(() => {
  cleanup()
  resetFsState()
  unbind()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function show(body: LinkedSource['body'], name = 'sample.csv', writable = true, memberScope = () => 'member') {
  const b = bench({})
  const saveLinked = vi.fn<() => Promise<LinkedSave>>().mockResolvedValue({ ok: true, digest: 'v2' })
  const readLinked = vi.fn(async () => ({ body, desktopAvailable: false, writable, digest: 'v1' }))
  const dispose = bindRuntime({ ...b.runtime, readLinked, saveLinked, memberScope })
  unbind = () => { dispose(); b.unbind() }
  const hook = renderHook(() => ({ openOriginal: useOpenOriginal(), reset: useWb()[1] }))
  act(() => { hook.result.current.reset(EMPTY_WB) })
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  act(() => {
    hook.result.current.openOriginal({
      kind: 'mount', scope: memberScope(), mountId: 'm2', relativePath: 'sub/' + name, name, folder: 'Reports', readOnly: false,
    })
  })
  return saveLinked
}

it('preserves BOM and CRLF, uses the returned version, and keeps a conflicting draft', async () => {
  const save = show({ kind: 'text', text: '\uFEFFtitle,count\r\nrow,1' })
  const field = await screen.findByLabelText(t('editor.contents'))
  expect(screen.getByRole('tab', { name: /sample\.csv/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  const button = screen.getByText(t('editor.save'))
  fireEvent.change(field, { target: { value: 'title,count\nrow,2' } })
  fireEvent.click(button)
  expect(await screen.findByText(t('saved2'))).toBeTruthy()
  expect(save).toHaveBeenCalledWith('m2', 'sub/sample.csv', 'v1', '\uFEFFtitle,count\r\nrow,2')
  save.mockResolvedValueOnce({ ok: false, reason: 'editor.conflict' })
  fireEvent.change(field, { target: { value: 'edited' } })
  fireEvent.click(button)
  expect(await screen.findByText(t('editor.conflict'))).toBeTruthy()
  expect(save).toHaveBeenLastCalledWith('m2', 'sub/sample.csv', 'v2', '\uFEFFedited')
  expect(screen.getByDisplayValue('edited')).toBeTruthy()
  expect(button.hasAttribute('disabled')).toBe(true)
})

it.each([
  ['a\nb\r\n', true, 'editor.mixed'],
  ['a\nb', false, 'editor.readOnly'],
] as const)('previews %s without exposing writes', async (text, writable, reason) => {
  show({ kind: 'text', text }, 'sample.txt', writable)
  expect(await screen.findByText(t(reason))).toBeTruthy()
  expect(screen.queryByText(t('editor.save'))).toBeNull()
  expect(screen.queryByText(t('openWithSystemApp'))).toBeNull()
})

it('reports an unavailable body without an edit action', async () => {
  show({ kind: 'unavailable', reason: 'too-large' })
  expect(await screen.findByText(t('linkedSize'))).toBeTruthy()
  expect(screen.queryByText(t('editor.save'))).toBeNull()
})

it('previews mounted image bytes with a local blob URL and releases it', async () => {
  const revoke = vi.fn()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke)
  show({ kind: 'bytes', mediaType: 'image/png', data: 'AA==' }, 'sample.png')
  expect((await screen.findByRole('img', { name: 'sample.png' })).getAttribute('src')).toBe('blob:local')
  expect(screen.getByRole('tab', { name: /sample\.png/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  cleanup()
  await waitFor(() => { expect(revoke).toHaveBeenCalledWith('blob:local') })
})

it('cannot submit an existing draft after a member switch', async () => {
  let scope = 'a'
  const save = show({ kind: 'text', text: 'before' }, 'doc.txt', true, () => scope)
  fireEvent.change(await screen.findByLabelText(t('editor.contents')), { target: { value: 'new' } })
  const button = screen.getByText(t('editor.save'))
  expect(button.hasAttribute('disabled')).toBe(false)
  scope = 'b'
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
})

it('switches a CSV tab from editing to a table preview without opening a dialog', async () => {
  show({ kind: 'text', text: 'title,count\nrow,1' })
  await screen.findByLabelText(t('editor.contents'))
  fireEvent.click(screen.getByRole('button', { name: t('preview') }))
  expect(await screen.findByText('title')).toBeTruthy()
  expect(screen.getByRole('tab', { name: /sample\.csv/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})
