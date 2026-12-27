// @vitest-environment jsdom
/** What the Files page shows when a folder or an entry cannot be read, and for folders that are read on demand. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FolderReadError, folderReadFailure } from '../src/client/read-failure.ts'
import { resetFsState } from '../src/client/store.ts'
import { bindRuntime, type FilesRuntime } from '../src/client/runtime.tsx'
import { applied, bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined

afterEach(() => {
  cleanup()
  unbind?.()
  unbind = undefined
  resetFsState()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function mount(b: ReturnType<typeof bench>, extra: Partial<FilesRuntime>) {
  stubDomGlobals()
  b.unbind()
  unbind = bindRuntime({ ...b.runtime, memberScope: () => 'member-1', ...extra })
  render(<><FilesSidebar t={t} /><FilesToasts /></>)
}

describe('reading folders', () => {
  it('keeps the last listing, states the cause, and reads again on retry', async () => {
    let refused = false
    const browseLinked = vi.fn(async () => {
      if (refused) throw new FolderReadError('readDenied', t('readDenied'))
      return { entries: [{ name: 'kept.txt', relativePath: 'kept.txt', kind: 'file' }, { name: 'held.txt', relativePath: 'held.txt', kind: 'file', problem: 'busy' }], truncated: false }
    })
    mount(bench(), { linkedDirectories: async () => [{ id: 'm2', name: 'Other', access: 'write' }], browseLinked })
    const header = await screen.findByRole('button', { name: 'Other' })
    fireEvent.click(header)
    await screen.findByText('kept.txt')
    expect(screen.getByRole('img', { name: t('entryUnreadable', { name: 'held.txt', reason: t('readBusy') }) })).toBeTruthy()

    refused = true
    fireEvent.click(header)
    fireEvent.click(header)
    expect((await screen.findByRole('alert')).textContent).toContain(t('readDenied'))
    expect(screen.getByText('kept.txt')).toBeTruthy()
    expect(screen.queryByText(t('folderMissing'))).toBeNull()

    refused = false
    fireEvent.click(screen.getByRole('button', { name: t('retry') }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('names what a sync could not read', async () => {
    const value = { problems: [{ path: 'photos', reason: 'denied' }, { path: '', reason: 'busy' }], problemCount: 2, truncated: false }
    mount(bench({}, { syncFiles: () => applied(value) }), {})
    expect(await screen.findByText(t('syncProblems', { count: 2 }))).toBeTruthy()
    expect(screen.getByText(`photos: ${t('readDenied')} ${t('spaceFolder')}: ${t('readBusy')}`)).toBeTruthy()
  })

  it('marks a skipped folder and reads it when it is opened', async () => {
    const b = bench({ file: [file('dist', { kind: 'folder', unwalked: true })] })
    mount(b, {})
    expect(await screen.findByText(t('skippedMark'))).toBeTruthy()
    expect(b.calls.some(call => call.input.folder === 'dist')).toBe(false)
    fireEvent.click(screen.getByRole('treeitem', { name: /dist/ }))
    await waitFor(() => { expect(b.calls).toContainEqual({ name: 'syncFiles', input: { folder: 'dist' }, options: undefined }) })
  })

  it('maps each refusal of the Host to its sentence', () => {
    expect([
      folderReadFailure({ code: 'space-project/forbidden' }),
      folderReadFailure({ code: 'space-project/invalid-path', details: { reason: 'too-long' } }),
      folderReadFailure({ code: 'space-project/invalid-path', details: {} }),
      folderReadFailure({ code: 'gateway/internal' }),
    ]).toEqual(['readForbidden', 'readTooLong', 'readOutside', 'readNoAnswer'])
  })
})
