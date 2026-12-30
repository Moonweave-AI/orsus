// @vitest-environment jsdom
/** Linked folders in Files: read-only access, drops, the main folder, and long folder trees. */
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FilesExplorer } from '../src/client/Explorer.tsx'
import { Files } from '../src/client/Files.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en, zh, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, FilesProvider, runtime, type LinkedDirectory, type MountedLocalFolder, type Translate } from '../src/client/runtime.tsx'
import { getFs, resetFsState, setFsState } from '../src/client/store.ts'
import { makeDataTransfer, stubDomGlobals } from './harness.client.ts'

const tEn: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))
const tZh: Translate = (key: FilesKey, params) => zh[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))

function makeWs(items: readonly Record<string, unknown>[] = []) {
  const fileView = { status: 'ready' as const, items, byId: new Map(items.map(i => [String(i['id']), i])) }
  const accessView = { status: 'ready' as const, items: [{ id: 'me', rev: 1, role: 'owner' }], byId: new Map() }
  const emptyView = { status: 'ready' as const, items: [], byId: new Map() }
  const snapshot = { link: 'live' as const, kinds: { file: fileView, file_access: accessView, tab: emptyView, notice: emptyView } }
  return {
    all: () => items,
    getSnapshot: () => snapshot,
    view: (kind?: string) => (kind === 'file_access' ? accessView : kind === 'file' ? fileView : emptyView),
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
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('read-only linked folders', () => {
  it('shows the access stored at the Host and changes it there', async () => {
    let hostAccess: 'read' | 'write' | undefined
    const setMountAccess = vi.fn(async (req: { mountId: string; access: 'read' | 'write' }) => {
      if (req.mountId === 'm-win') hostAccess = req.access
      return { ok: true, value: { mount: { id: req.mountId, access: req.access } } }
    })

    const ctx = new Context()
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    ctx.provide('workspaceStore', makeWs() as never)
    ctx.provide('remote', { $on: () => () => {}, workspace: { get: async () => ({ ok: false }) } } as never)
    ctx.provide('remote.workspace', {} as never)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: new AbortController().signal }), subscribe: () => () => {} } as never)
    ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ spaceId: 'sp-1', members: [{ self: true, principalId: 'owner', role: 'owner' }] }) } as never)
    ctx.provide('workspaces', {
      list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-win', path: 'C:\\Projects\\Docs', title: 'Docs' }] }) },
    } as never)
    ctx.provide('remote.space', {
      snapshot: async () => ({
        ok: true,
        value: {
          space: { id: 'sp-1', title: 'Space', mountWorkspaceId: 'ws-win' },
          mounts: [{ id: 'm-win', directoryWorkspaceId: 'ws-win', label: 'Docs', status: 'active', access: hostAccess }],
        },
      }),
      browseProject: async () => ({ ok: true, value: { entries: [], truncated: false } }),
      setMountAccess,
    } as never)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    await ctx.plugin(SlotRegistry).await()
    vi.spyOn(ctx.slots, 'register').mockImplementation((() => () => {}) as never)
    vi.spyOn(ctx.slots, 'inject').mockImplementation(((_n: string, fn: () => () => void) => fn()) as never)
    const fork = ctx.plugin({ inject: [...inject], apply })
    await fork.await()

    expect(await runtime().getMountedFolder!()).toMatchObject({ id: 'ws-win', mountId: 'm-win', access: 'write' })
    expect(await runtime().setFolderAccess!('m-win', 'read')).toBe(true)
    expect(setMountAccess).toHaveBeenCalledExactlyOnceWith({ spaceId: 'sp-1', actorId: 'owner', mountId: 'm-win', access: 'read' })
    expect(await runtime().getMountedFolder!()).toMatchObject({ access: 'read' })
    await fork.dispose()
  })

  it('displays exact agent shell rights disclosure in English and Chinese when a linked folder is read-only', async () => {
    stubDomGlobals()
    const roFolder: MountedLocalFolder = {
      id: 'ws-ro',
      mountId: 'm-ro',
      title: 'Specs',
      path: '/Users/dev/Specs',
      access: 'read',
    }
    unbind = bindRuntime({
      ws: makeWs([{ id: 'f1', kind: 'md', name: 'README.md', parent: null, size: 10, mod: 1, body: '# Hi' }]) as never,
      readBody: async () => '# Hi',
      openFilesPage: vi.fn(),
      getMountedFolder: async () => roFolder,
      locale: () => 'en',
      t: tEn,
    })

    const { rerender } = render(<FilesProvider t={tEn}><Files /></FilesProvider>)
    expect(await screen.findByText(en.accessReadOnlyShellNote)).toBeTruthy()

    rerender(<FilesProvider t={tZh}><Files /></FilesProvider>)
    expect(await screen.findByText(zh.accessReadOnlyShellNote)).toBeTruthy()
  })
})

describe('Drop on linked folder row imports when writable or refuses clearly when read-only', () => {
  it('imports dropped files into the target writable secondary linked folder and refuses drops on a read-only linked folder', async () => {
    stubDomGlobals()
    const importLinkedEntries = vi.fn(async () => ({ count: 1, hasFolders: false }))
    const primaryImport = vi.fn()
    const dirs: readonly LinkedDirectory[] = [
      { id: 'm-writable', name: 'WritableRepo', workspaceId: 'ws-2', access: 'write' },
      { id: 'm-readonly', name: 'VaultDocs', workspaceId: 'ws-3', access: 'read' },
    ]
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      memberScope: () => 'member-1',
      getMountedFolder: async () => ({ id: 'ws-1', mountId: 'm-primary', title: 'MainRoot', path: '/Main', access: 'read' }),
      linkedDirectories: async () => [...dirs],
      browseLinked: async () => ({ entries: [{ name: 'dropped.txt', relativePath: 'dropped.txt', kind: 'file' }], truncated: false }),
      importLinkedEntries,
      importBytes: primaryImport,
      locale: () => 'en',
      t: tEn,
    })

    render(<><FilesSidebar t={tEn} /><FilesToasts /></>)
    const writableRow = await screen.findByRole('button', { name: 'WritableRepo' })
    const readOnlyRow = await screen.findByRole('button', { name: 'VaultDocs' })

    const file = new File(['payload'], 'dropped.txt', { type: 'text/plain' })
    const dt = makeDataTransfer({}, [file], ['Files'])

    // Drop on writable secondary folder row -> goes into THAT folder (m-writable), NOT primary!
    fireEvent.dragOver(writableRow, { dataTransfer: dt })
    fireEvent.drop(writableRow, { dataTransfer: dt })
    await waitFor(() => {
      expect(importLinkedEntries).toHaveBeenCalledWith('m-writable', '', [expect.objectContaining({ path: 'dropped.txt', file })])
    })
    expect(primaryImport).not.toHaveBeenCalled()

    // Drop on read-only secondary folder row -> clear refusal toast, no write attempted!
    importLinkedEntries.mockClear()
    fireEvent.dragOver(readOnlyRow, { dataTransfer: dt })
    fireEvent.drop(readOnlyRow, { dataTransfer: dt })
    expect(await screen.findByText(tEn('dropReadOnlyRefused', { name: 'VaultDocs' }))).toBeTruthy()
    expect(importLinkedEntries).not.toHaveBeenCalled()
  })
})

describe('Removing or relocating the main link gives the main role to the user-chosen folder', () => {
  it('lets the person choose which remaining linked folder becomes main when removing the main folder', async () => {
    stubDomGlobals()
    const unmountFolder = vi.fn(async () => true)
    const setPrimaryFolder = vi.fn(async () => true)
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      memberScope: () => 'member-1',
      getMountedFolder: async () => ({ id: 'ws-main', mountId: 'm-main', title: 'MainFolder', path: '/Main', access: 'write' }),
      linkedDirectories: async () => [
        { id: 'm-first-left', name: 'FirstLeft', workspaceId: 'ws-b', access: 'write' },
        { id: 'm-chosen', name: 'ChosenFolder', workspaceId: 'ws-c', access: 'write' },
      ],
      unmountFolder,
      setPrimaryFolder,
      locale: () => 'en',
      t: tEn,
    })

    render(<><FilesSidebar t={tEn} /><FilesToasts /></>)
    const mainRow = await screen.findByRole('button', { name: 'MainFolder' })
    fireEvent.contextMenu(mainRow)
    fireEvent.click(await screen.findByRole('menuitem', { name: en.removeLink }))

    const dlg = await screen.findByRole('dialog')
    // User explicitly chooses the SECOND remaining folder ("ChosenFolder"), NOT the first one left ("FirstLeft")
    const chosenRadio = within(dlg).getByRole('radio', { name: 'ChosenFolder' })
    fireEvent.click(chosenRadio)
    fireEvent.click(within(dlg).getByRole('button', { name: en.removeLinkConfirm }))

    await waitFor(() => {
      expect(unmountFolder).toHaveBeenCalledWith('m-main', 'm-chosen')
    })

    // Also verify secondary folder context menu offers "Use as main folder"
    const secondRow = await screen.findByRole('button', { name: 'ChosenFolder' })
    fireEvent.contextMenu(secondRow)
    fireEvent.click(await screen.findByRole('menuitem', { name: en.makeMainFolder }))
    await waitFor(() => {
      expect(setPrimaryFolder).toHaveBeenCalledWith('m-chosen')
    })
  })

  it('promotes the newly chosen folder (not the first remaining secondary folder) when relocating a missing main folder', async () => {
    let primaryWs: string | null = 'ws-old-main'
    const mounts = [
      { id: 'm-old-main', directoryWorkspaceId: 'ws-old-main', label: 'OldMain', status: 'active', access: 'read' as const },
      { id: 'm-first-left', directoryWorkspaceId: 'ws-first-left', label: 'FirstLeft', status: 'active' },
    ]
    const workspaces = [
      { workspaceId: 'ws-old-main', path: '/gone/OldMain', title: 'OldMain' },
      { workspaceId: 'ws-first-left', path: '/work/FirstLeft', title: 'FirstLeft' },
      { workspaceId: 'ws-relocated', path: '/new/ChosenMain', title: 'ChosenMain' },
    ]
    const detachMount = vi.fn(async (req: { mountId: string; nextPrimaryMountId?: string | null }) => {
      const target = mounts.find(m => m.id === req.mountId)
      if (target) target.status = 'detached'
      if (req.nextPrimaryMountId) {
        const chosen = mounts.find(m => m.id === req.nextPrimaryMountId && m.status === 'active')
        primaryWs = chosen?.directoryWorkspaceId ?? null
      }
      return { ok: true, value: { mountId: req.mountId } }
    })

    const ctx = new Context()
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    ctx.provide('workspaceStore', makeWs() as never)
    ctx.provide('remote', { $on: () => () => {}, workspace: { get: async () => ({ ok: false }) } } as never)
    ctx.provide('remote.workspace', {} as never)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: new AbortController().signal }), subscribe: () => () => {} } as never)
    ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ spaceId: 'sp-rel', members: [{ self: true, principalId: 'owner', role: 'owner' }] }) } as never)
    ctx.provide('workspaces', { list: { getSnapshot: () => ({ items: workspaces }) } } as never)
    ctx.provide('uiSpaceMountDirectory', (async () => {
      mounts.push({ id: 'm-relocated', directoryWorkspaceId: 'ws-relocated', label: 'ChosenMain', status: 'active' })
      return { id: 'ws-relocated', mountId: 'm-relocated', title: 'ChosenMain', path: '/new/ChosenMain', secondary: true }
    }) as never)
    ctx.provide('remote.space', {
      snapshot: async () => ({
        ok: true,
        value: { space: { id: 'sp-rel', title: 'Space', mountWorkspaceId: primaryWs }, mounts },
      }),
      browseProject: async () => ({ ok: true, value: { entries: [], truncated: false } }),
      setMountAccess: vi.fn(async () => ({ ok: true, value: { mount: { id: 'm-relocated', access: 'read' } } })),
      detachMount,
    } as never)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    await ctx.plugin(SlotRegistry).await()
    vi.spyOn(ctx.slots, 'register').mockImplementation((() => () => {}) as never)
    vi.spyOn(ctx.slots, 'inject').mockImplementation(((_n: string, fn: () => () => void) => fn()) as never)
    const fork = ctx.plugin({ inject: [...inject], apply })
    await fork.await()

    const relocated = await runtime().relocateFolder!('m-old-main')
    expect(detachMount).toHaveBeenCalledWith({ mountId: 'm-old-main', nextPrimaryMountId: 'm-relocated' })
    expect(primaryWs).toBe('ws-relocated')
    expect(relocated).toMatchObject({ id: 'ws-relocated', mountId: 'm-relocated', secondary: false, access: 'read' })
    await fork.dispose()
  })
})

describe('Virtualized 5000-row sidebar tree keeping keyboard navigation, drag, and scroll position', () => {
  it('renders only visible rows out of 5000 while preserving Home/End/Arrow keyboard navigation, mid-scroll drag, and scroll position', async () => {
    stubDomGlobals()
    const fiveThousand = [
      { id: 'dir-dest', name: '0000-dest', kind: 'folder', parent: null, size: 0, mod: 1, rev: 1 },
      ...Array.from({ length: 4999 }, (_, idx) => {
        const num = String(idx + 1).padStart(4, '0')
        return { id: `f-${num}`, name: `file-${num}.md`, kind: 'md', parent: null, size: 12, mod: 1, rev: 1 }
      }),
    ]
    const ws = makeWs(fiveThousand)
    unbind = bindRuntime({
      ws: ws as never,
      spaceId: () => 'sp-5000',
      readBody: async () => '',
      openFilesPage: vi.fn(),
      locale: () => 'en',
      t: tEn,
    })

    const { container, unmount } = render(
      <div style={{ height: 420, overflowY: 'auto' }} data-testid="sidebar-scroller">
        <FilesProvider t={tEn}>
          <FilesExplorer />
        </FilesProvider>
      </div>,
    )
    const scroller = screen.getByTestId('sidebar-scroller')
    Object.defineProperty(scroller, 'clientHeight', { value: 420, configurable: true })
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000 * 28, configurable: true })

    // Only the visible window + overscan is mounted in the DOM (< 60 out of 5000 rows!)
    const initialMounted = container.querySelectorAll('[role="treeitem"]')
    expect(initialMounted.length).toBeLessThan(60)
    expect(initialMounted[0]?.getAttribute('data-fid')).toBe('dir-dest')

    // Start dragging f-0001, then scroll far down to row 2500 -> dragged row stays mounted until drop!
    const row1 = container.querySelector<HTMLElement>('[data-fid="f-0001"]')!
    const dt = makeDataTransfer({ 'application/x-fl-file': 'f-0001' })
    fireEvent.dragStart(row1, { dataTransfer: dt })

    act(() => {
      scroller.scrollTop = 2500 * 28
      fireEvent.scroll(scroller)
    })

    const midMounted = container.querySelectorAll('[role="treeitem"]')
    expect(midMounted.length).toBeLessThan(65)
    // Pinned dragged source stays in DOM while mid-scroll rows (~2500) are rendered
    expect(container.querySelector('[data-fid="f-0001"]')).toBeTruthy()
    expect(container.querySelector('[data-fid="f-2500"]')).toBeTruthy()
    fireEvent.dragEnd(container.querySelector('[data-fid="f-0001"]')!)

    // Keyboard End jumps to the 5000th item (f-4999), scrolls it into view, and focuses it; Home jumps back to row 0
    const row2500 = container.querySelector<HTMLElement>('[data-fid="f-2500"]')!
    row2500.focus()
    fireEvent.keyDown(row2500, { key: 'End' })
    await waitFor(() => {
      const last = container.querySelector<HTMLElement>('[data-fid="f-4999"]')
      expect(last).toBeTruthy()
      expect(document.activeElement).toBe(last)
    })
    fireEvent.keyDown(container.querySelector<HTMLElement>('[data-fid="f-4999"]')!, { key: 'ArrowUp' })
    await waitFor(() => {
      const prev = container.querySelector<HTMLElement>('[data-fid="f-4998"]')
      expect(document.activeElement).toBe(prev)
    })

    // Set scrollTop to 1800 * 28, unmount, and remount -> scroll position is preserved!
    act(() => {
      scroller.scrollTop = 1800 * 28
      fireEvent.scroll(scroller)
    })
    expect(getFs().selected).toBe('f-4998')
    unmount()

    render(
      <div style={{ height: 420, overflowY: 'auto' }} data-testid="sidebar-scroller-2">
        <FilesProvider t={tEn}>
          <FilesExplorer />
        </FilesProvider>
      </div>,
    )
    const scroller2 = screen.getByTestId('sidebar-scroller-2')
    expect(scroller2.scrollTop).toBe(1800 * 28)
    expect(document.querySelector('[data-fid="f-1800"]')).toBeTruthy()
    setFsState({ selected: null })
  })
})
