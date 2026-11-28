// @vitest-environment jsdom
/** The sidebar Files section, the Files path, and visibility tracking of linked content. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { SpaceFilesSidebar, type SpaceFilesSidebarProps } from '../src/client/SpaceFilesSidebar.tsx'
import { SpaceSignInOverlay } from '../src/client/SpaceSignInOverlay.tsx'
import { filesBreadcrumbs } from '../src/client/files-breadcrumbs.ts'
import { observeNearViewport } from '../src/client/near-viewport.ts'
import { createFilesTreeStore } from '../src/client/tree-state.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

const mount = (id: string, label: string | null, extra: object = {}) =>
  ({ id, label, status: 'active', directoryWorkspaceId: `dir-${id}`, ...extra })

function screenWith(mounts: readonly object[], patch: object = {}): SpaceScreen {
  return { spaceId: 'space', actorId: null, projectWorkspaces: {},
    snapshot: { space: { id: 'space', archived: false, mountWorkspaceId: 'dir-primary' }, mounts }, ...patch } as object as SpaceScreen
}

function sidebar(value: SpaceScreen, wide: boolean, activePanelId: string | null, dismiss = true) {
  const calls = { openFiles: vi.fn(), manageFolders: vi.fn(), dismissDrawer: vi.fn(), setFilesTreeOpen: vi.fn() }
  const props = {
    wide, usePanelInfo: (select: (info: object) => unknown) => select({ activePanelId }),
    useSpace: (select: (screen: SpaceScreen) => unknown) => select(value),
    useFilesTreeOpen: (select: (open: boolean) => unknown) => select(true),
    actions: {}, t, openFiles: calls.openFiles, manageFolders: calls.manageFolders, setFilesTreeOpen: calls.setFilesTreeOpen,
    ...(dismiss ? { dismissDrawer: calls.dismissDrawer } : {}),
  } as object
  const view = render(<SpaceFilesSidebar {...props as SpaceFilesSidebarProps} />)
  return { ...calls, view }
}

it('titles the section after a single linked folder and routes its header commands', () => {
  const f = sidebar(screenWith([mount('a', 'Notes'), mount('off', 'Old', { status: 'detached' })]), true, 'space-files')
  expect(screen.getByRole('region', { name: t('files.sidebarTitle', { name: 'Notes' }) })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['files.openWorkbench'] }))
  expect(f.openFiles).toHaveBeenCalledTimes(1)
  expect(f.dismissDrawer).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: en['project.attach'] }))
  expect(f.manageFolders).toHaveBeenCalledTimes(1)
  expect(f.dismissDrawer).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: t('files.sidebarTitle', { name: 'Notes' }) }))
  expect(f.setFilesTreeOpen).toHaveBeenCalledWith(false)
})

it('uses the plain Files title for several folders and works without a drawer', () => {
  const f = sidebar(screenWith([mount('a', 'Notes'), mount('b', 'Data')]), true, null, false)
  expect(screen.getByRole('region', { name: en['files.title'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['project.attach'] }))
  fireEvent.click(screen.getByRole('button', { name: en['files.openWorkbench'] }))
  expect(f.manageFolders).toHaveBeenCalledTimes(1)
  expect(f.openFiles).toHaveBeenCalledTimes(1)
})

it.each([['space-files', 'page'], [null, null]])('keeps only the workbench button in the rail (panel %s)', (panel, current) => {
  const f = sidebar(screenWith([mount('a', 'Notes')]), false, panel)
  const button = screen.getByRole('button', { name: en['files.openWorkbench'] })
  expect(button.getAttribute('aria-current')).toBe(current)
  expect(screen.queryByRole('tree')).toBeNull()
  fireEvent.click(button)
  expect(f.openFiles).toHaveBeenCalledTimes(1)
})

it.each([
  ['no snapshot', screenWith([], { snapshot: null })],
  ['another Space', screenWith([], { spaceId: 'other' })],
  ['an archived Space', screenWith([], { snapshot: { space: { id: 'space', archived: true }, mounts: [] } })],
])('renders nothing for %s', (_name, value) => {
  expect(sidebar(value, true, null).view.container.textContent).toBe('')
})

it('derives the path of the focused file inside its linked folder', async () => {
  const scope = projectScope('space', null)
  const store = createSnapshotStore(screenWith([mount('a', null), mount('primary', 'Primary')]))
  const locale = new Set<() => void>()
  const open = vi.fn()
  const path = filesBreadcrumbs({ screen: store, t: key => en[key], open,
    subscribeLocale: (listener) => { locale.add(listener); return () => { locale.delete(listener) } } })
  const labels = () => path.source.getSnapshot().map(crumb => crumb.label)
  const show = (mountId: string | null, relativePath: string, selected: boolean = true) => {
    const key = projectTabKey(mountId, relativePath)
    store.set({ ...store.getSnapshot(), projectWorkspaces: { [scope]: { tabs: { [key]: { mountId, relativePath } },
      selected: selected ? key : null } } as object as NonNullable<SpaceScreen['projectWorkspaces']> })
  }
  expect(labels()).toEqual([en['files.title']])
  await path.source.getSnapshot()[0]?.select?.()
  expect(open).toHaveBeenCalledTimes(1)
  show('a', 'src/a.txt')
  expect(labels()).toEqual([en['files.title'], en['project.root'], 'src', 'a.txt'])
  expect(path.source.getSnapshot().map(crumb => crumb.id)).toEqual(
    ['space-files', 'space-files:a', 'space-files:a:src', 'space-files:a:src/a.txt'])
  show(null, 'b.txt')
  expect(labels()).toEqual([en['files.title'], 'Primary', 'b.txt'])
  show('gone', 'b.txt')
  expect(labels()).toEqual([en['files.title']])
  show('a', 'b.txt', false)
  expect(labels()).toEqual([en['files.title']])
  show('a', 'b.txt')
  store.set({ ...store.getSnapshot(), snapshot: null })
  expect(labels()).toEqual([en['files.title']])
  path.dispose()
  expect(locale.size).toBe(0)
})

it('loads linked content when it nears the viewport, or at once when the platform cannot observe', () => {
  const element = document.createElement('div')
  const seen: boolean[] = []
  vi.stubGlobal('IntersectionObserver', undefined)
  expect(observeNearViewport(element, value => seen.push(value))).toBeUndefined()
  expect(seen).toEqual([true])
  let notify!: (entries: { isIntersecting: boolean }[]) => void
  const observe = vi.fn()
  let options: object | undefined
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify, init: object) { notify = callback; options = init }
    observe = observe
  })
  expect(observeNearViewport(element, value => seen.push(value))).toBeDefined()
  expect(observe).toHaveBeenCalledWith(element)
  expect(options).toEqual({ rootMargin: '240px' })
  notify([{ isIntersecting: false }, { isIntersecting: true }])
  notify([{ isIntersecting: false }])
  expect(seen).toEqual([true, true, false])
})

it('retains the folding of the Files tree and replaces a stored value of another type', () => {
  createFilesTreeStore().setOpen(false)
  expect(createFilesTreeStore().source.getSnapshot()).toEqual({ open: false })
  for (const stored of ['null', '{"open":"no"}']) {
    localStorage.setItem('dsh.ui-space.files-tree.v1', stored)
    expect(createFilesTreeStore().source.getSnapshot()).toEqual({ open: true })
  }
})

it('shows the member sign-in dialog only while requested, naming the selected Space', () => {
  const close = vi.fn()
  const render_ = (open: boolean, spaces: object[]) => {
    const props = { t, actions: {}, startSso: undefined, close, useResource: () => ({ status: 'none' }),
      useSpace: (select: (screen: object) => unknown) => select({ spaceId: 'space', spaces, error: null }),
      useSignInOpen: (select: (value: boolean) => unknown) => select(open) } as object
    return render(<SpaceSignInOverlay {...props as Parameters<typeof SpaceSignInOverlay>[0]} />)
  }
  expect(render_(false, []).container.textContent).toBe('')
  expect(screen.queryByRole('dialog')).toBeNull()
  render_(true, [{ id: 'space', title: 'Field notes' }])
  expect(screen.getByRole('dialog').textContent).toContain('Field notes')
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(close).toHaveBeenCalled()
  cleanup()
  render_(true, [])
  expect(screen.getByRole('dialog').textContent).toContain(en['space.label'])
})
