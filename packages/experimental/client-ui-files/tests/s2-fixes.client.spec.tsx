// @vitest-environment jsdom
/** Regression tests for S2 client-ui-files fixes: mounted folder badge, empty folder CTA, and CreateNodeDialog unification. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, type MountedLocalFolder, type Translate } from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'

const t: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))

function makeWs(items: readonly Record<string, unknown>[] = []) {
  const fileView = { status: 'ready' as const, items, byId: new Map() }
  const snapshot = { link: 'live' as const, kinds: { file: fileView } }
  return {
    getSnapshot: () => snapshot,
    view: () => fileView,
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
  it('shows active mounted folder badge when mounted, CTA when empty/unmounted, and opens CreateNodeDialog from sidebar buttons', async () => {
    const mountLocalFolder = vi.fn(async (): Promise<MountedLocalFolder | null> => ({
      id: 'ws-real',
      title: 'cantilune',
      path: '/Users/dev/cantilune',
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

    // Clicking CTA mounts the folder and switches to showing the active folder badge
    currentFolder = { id: 'ws-real', title: 'cantilune', path: '/Users/dev/cantilune' }
    fireEvent.click(cta)
    await waitFor(() => { expect(mountLocalFolder).toHaveBeenCalledOnce() })
    rerender(<FilesSidebar t={t} />)
    expect(await screen.findByRole('button', { name: t('activeFolder', { name: 'cantilune' }) })).toBeTruthy()

    // Clicking New folder opens CreateNodeDialog instead of raw inline input
    fireEvent.click(screen.getByRole('button', { name: t('newFolder') }))
    expect(screen.getByRole('dialog', { name: t('newFolder') })).toBeTruthy()
    expect(screen.getByLabelText(t('folderName'))).toBeTruthy()
  })
})
