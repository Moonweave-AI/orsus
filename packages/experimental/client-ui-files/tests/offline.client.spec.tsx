// @vitest-environment jsdom
/** Files keeps the open editor and its unsaved text when the connection is lost and after it returns. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { connected } from '../../client-workspace-store/tests/dropped-connection.client.ts'
import { Files } from '../src/client/Files.tsx'
import { bindRuntime, FilesProvider } from '../src/client/runtime.tsx'
import { EMPTY_WB, openTab, resetFsState, tabOf, useWb } from '../src/client/store.ts'
import { file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear() })

describe('lost connection', () => {
  it('keeps the open file and the unsaved edit on screen', async () => {
    stubDomGlobals()
    const link = await connected({
      file: [file('login', { name: 'login.ts' })],
      tab: [],
      notice: [],
      file_access: [{ id: 'me', rev: 1, role: 'owner' }],
    })
    unbind = bindRuntime({ ws: link.store, readBody: () => Promise.resolve('saved text'), openFilesPage: vi.fn(), locale: () => 'en', t })
    await link.store.load('file')
    const wb = renderHook(() => useWb())
    act(() => { wb.result.current[1](openTab(EMPTY_WB, tabOf('file', 'login'))) })
    wb.unmount()
    render(<FilesProvider t={t}><Files /></FilesProvider>)
    const editor = await vi.waitFor(() => screen.getByDisplayValue('saved text'))
    fireEvent.change(editor, { target: { value: 'unsaved text' } })

    await act(async () => { link.drop(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByDisplayValue('unsaved text')).toBeTruthy()
    await act(async () => { link.restore(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByDisplayValue('unsaved text')).toBeTruthy()
    await link.dispose()
  })
})
