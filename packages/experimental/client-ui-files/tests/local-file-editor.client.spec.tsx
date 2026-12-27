// @vitest-environment jsdom
/** Memory-only handles exercise local drafts without touching the filesystem. */
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Files } from '../src/client/Files.tsx'
import { useOpenOriginal } from '../src/client/originals.ts'
import { EMPTY_WB, resetFsState, useWb } from '../src/client/store.ts'
import { readLocal } from '../src/client/LocalFileEditor.tsx'
import { FilesProvider, runtime } from '../src/client/runtime.tsx'
import { MAX_EDIT } from '../src/client/data.ts'
import { bench, stubDomGlobals, t } from './harness.client.ts'

let unbind: () => void
beforeEach(() => {
  stubDomGlobals()
  const b = bench()
  Object.assign(b.runtime, { memberScope: () => 'member' })
  unbind = b.unbind
})
afterEach(() => {
  cleanup()
  resetFsState()
  unbind()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const encode = (s: string) => new TextEncoder().encode(s)

function memoryFile(bytes = encode('Old'), type = 'text/plain') {
  const disk = { bytes }
  let staged = bytes
  const stream = {
    write: vi.fn(async (data: Uint8Array<ArrayBuffer>) => { staged = data }),
    abort: vi.fn(async () => {}),
    close: vi.fn(async () => { disk.bytes = staged }),
  }
  const handle = {
    kind: 'file' as const,
    name: 'sample.txt',
    isSameEntry: async () => false,
    getFile: async () => {
      const data = disk.bytes
      return Object.assign(new File([data], 'sample.txt', { type, lastModified: 123 }), { arrayBuffer: async () => data.buffer })
    },
    requestPermission: vi.fn(async (): Promise<PermissionState> => 'granted'),
    createWritable: vi.fn(async () => ({
      ...stream,
      locked: false,
      getWriter: vi.fn<WritableStream['getWriter']>(),
      seek: vi.fn<() => Promise<void>>(),
      truncate: vi.fn<() => Promise<void>>(),
      write: async (chunk: FileSystemWriteChunkType) => {
        if (!ArrayBuffer.isView(chunk)) throw new Error('Expected UTF-8 bytes')
        await stream.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice())
      },
    })),
  }
  return { disk, handle, stream }
}

function open(bytes = encode('Old'), readOnly = false, type = 'text/plain') {
  const state = memoryFile(bytes, type)
  const { handle } = state
  const hook = renderHook(() => ({ openOriginal: useOpenOriginal(), reset: useWb()[1] }))
  act(() => { hook.result.current.reset(EMPTY_WB) })
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  act(() => { hook.result.current.openOriginal({ kind: 'local', handle, scope: 'member', readOnly }) })
  return state
}

async function edit(value = 'New') {
  const field = await screen.findByLabelText(t('editor.contents'))
  expect(screen.getByRole('tab', { name: /sample\.txt/, selected: true })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.change(field, { target: { value } })
  return field
}

const save = () => { fireEvent.click(screen.getByText(t('editor.save'))) }

it.each(['\n', '\r\n', '\r'])('preserves BOM and %j line endings on successive saves', async (newline) => {
  const { disk, handle } = open(encode('\uFEFFOld' + newline))
  await edit('新\n')
  expect(handle.requestPermission).not.toHaveBeenCalled()
  save()
  await screen.findByText(t('saved2'))
  expect(handle.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' })
  expect([...disk.bytes]).toEqual([...encode('\uFEFF新' + newline)])
  await edit('Next\n')
  save()
  await screen.findByText(t('saved2'))
  expect([...disk.bytes]).toEqual([...encode('\uFEFFNext' + newline)])
})

it('keeps the draft after permission refusal and asks before discard', async () => {
  const { handle } = open()
  handle.requestPermission.mockResolvedValue('denied')
  await edit()
  save()
  await screen.findByText(t('editor.permission'))
  expect(handle.createWritable).not.toHaveBeenCalled()
  const tab = screen.getByRole('tab', { name: /sample\.txt/, selected: true })
  fireEvent.click(within(tab).getByRole('button'))
  const confirm = await screen.findByRole('dialog', { name: t('saveChangesTo', { name: handle.name }) })
  expect(within(confirm).queryByLabelText(t('editor.contents'))).toBeNull()
  fireEvent.click(within(confirm).getByText(t('cancel')))
  expect(screen.getByLabelText(t('editor.contents'))).toHaveProperty('value', 'New')
  expect(screen.getByRole('tab', { selected: true })).toBe(tab)
})

it('refuses same-length, same-timestamp external edits before write', async () => {
  const { disk, handle } = open()
  await edit()
  disk.bytes = encode('Alt')
  save()
  await screen.findByText(t('editor.conflict'))
  expect(handle.createWritable).not.toHaveBeenCalled()
})

it('aborts a staged write when another editor changes the source', async () => {
  const { disk, stream } = open()
  stream.write.mockImplementationOnce(async () => { disk.bytes = encode('Alt') })
  await edit()
  save()
  await screen.findByText(t('editor.conflict'))
  expect(stream.abort).toHaveBeenCalledOnce()
  expect(stream.close).not.toHaveBeenCalled()
})

it('retains the draft if the commit cannot be confirmed', async () => {
  const { stream } = open()
  stream.close.mockRejectedValue(new Error('unconfirmed'))
  await edit()
  save()
  await screen.findByText(t('editor.unknown'))
  expect(screen.getByDisplayValue('New')).toBeDefined()
})

it.each([
  [new Uint8Array([0xff]), 'text/plain'],
  [encode('a\0b'), 'text/plain'],
  [encode('Old'), 'application/pdf'],
  [new Uint8Array(MAX_EDIT + 1), 'text/plain'],
] as const)('blocks unsupported input %#', async (bytes, type) => {
  const { handle } = open(bytes, false, type)
  await screen.findByRole('alert')
  expect(screen.queryByLabelText(t('editor.contents'))).toBeNull()
  expect(handle.requestPermission).not.toHaveBeenCalled()
})

it.each([true, false])('locks restricted or mixed-ending text (restricted %s)', async (restricted) => {
  open(encode(restricted ? 'Old' : 'A\r\nB\n'), restricted)
  expect(await screen.findByLabelText(t('editor.contents'))).toHaveProperty('readOnly', true)
  expect(screen.queryByText(t('editor.save'))).toBeNull()
})

it('stops oversized edits before requesting permission', async () => {
  const { handle } = open()
  await edit('大'.repeat(MAX_EDIT / 3 + 1))
  save()
  await screen.findByText(t('editor.invalidDraft'))
  expect(handle.requestPermission).not.toHaveBeenCalled()
})

it('aborts on write failure and keeps the draft for a retry', async () => {
  const { stream } = open()
  stream.write.mockRejectedValueOnce(new Error('write failed'))
  await edit()
  save()
  await screen.findByText(t('editor.writeError'))
  expect(stream.abort).toHaveBeenCalledOnce()
  save()
  await screen.findByText(t('saved2'))
})

it('does not create a writable stream if membership changes during the permission prompt', async () => {
  const { handle, disk } = memoryFile()
  const content = await readLocal({ kind: 'local', scope: 'member', readOnly: false, handle }, false)
  if (typeof content === 'string' || !content.save) throw new Error('Expected editable text')
  handle.requestPermission.mockImplementationOnce(async () => {
    Object.assign(runtime(), { memberScope: () => 'someone else' })
    return 'granted'
  })
  expect(await content.save('Draft', () => true)).toBe('editor.permission')
  expect(handle.createWritable).not.toHaveBeenCalled()
  expect(new TextDecoder().decode(disk.bytes)).toBe('Old')
})
