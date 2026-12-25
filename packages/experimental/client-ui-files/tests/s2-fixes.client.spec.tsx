// @vitest-environment jsdom
/** Regression tests for S2 client-ui-files fixes: mounted folder path, empty folder CTA, and the inline new-file row. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, type MountedLocalFolder, type Translate } from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'

const t: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))

function makeWs(items: readonly Record<string, unknown>[] = []) {
  const fileView = { status: 'ready' as const, items, byId: new Map() }
  const accessView = { status: 'ready' as const, items: [{ id: 'me', rev: 1, role: 'owner' }], byId: new Map() }
  const snapshot = { link: 'live' as const, kinds: { file: fileView, file_access: accessView } }
  return {
    getSnapshot: () => snapshot,
    view: (kind?: string) => (kind === 'file_access' ? accessView : fileView),
    subscribe: () => () => {},
    load: vi.fn(async () => undefined),
    act: vi.fn(async () => ({ ok: true, value: { id: 'created-1' } })),
    refetch: vi.fn(async () => undefined),
  }
}

let unbind: (() => void) | undefined

afterEach(() => {
  cleanup()
  unbind?.()
  unbind = undefined
  resetFsState()
  vi.restoreAllMocks()
})

describe('S2 client-ui-files fixes', () => {
  it('titles the header with the mounted folder, offers the CTA when unmounted, and names a new file in the tree', async () => {
    const mountLocalFolder = vi.fn(async (): Promise<MountedLocalFolder | null> => ({
      id: 'ws-real',
      title: 'orsus',
      path: '/Users/dev/orsus',
    }))
    let currentFolder: MountedLocalFolder | null = null
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      mountLocalFolder,
      getMountedFolder: async () => currentFolder,
      locale: () => 'en',
      t,
    })

    const { rerender } = render(<FilesSidebar t={t} />)
    const cta = await screen.findByRole('button', { name: t('chooseLocalFolder') })
    expect(cta).toBeTruthy()

    // Clicking the CTA mounts the folder; the Local files header then names its path
    currentFolder = { id: 'ws-real', title: 'orsus', path: '/Users/dev/orsus' }
    fireEvent.click(cta)
    await waitFor(() => { expect(mountLocalFolder).toHaveBeenCalledOnce() })
    rerender(<FilesSidebar t={t} />)
    await waitFor(() => { expect(screen.getByRole('button', { name: t('localFiles') }).getAttribute('title')).toBe('/Users/dev/orsus') })

    fireEvent.click(screen.getByRole('button', { name: t('newFile') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByPlaceholderText(t('fileName'))).toBeTruthy()
  })
})
