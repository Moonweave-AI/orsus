// @vitest-environment jsdom
/** Polymorphic Tier 1/2/3 entity adapter coverage for Files (`file`, `folder`). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { EntityRegistryService } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { apply, FILES_PANEL_ID, inject } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import type { FNode } from '../src/client/data.ts'
import { getFs } from '../src/client/store.ts'

afterEach(() => {
  cleanup()
})

const eid = (value: string): EntityId => value as EntityId

const NODES: FNode[] = [
  { id: eid('dir-src'), rev: 1, name: 'src', kind: 'folder', parent: null, size: 0, mod: 1000 },
  {
    id: eid('file-app'),
    rev: 1,
    name: 'app.ts',
    kind: 'text',
    parent: 'dir-src',
    size: 2048,
    mod: 2000,
    body: 'export function boot() {\n  return "ready"\n}\n',
  },
  {
    id: eid('file-old'),
    rev: 1,
    name: 'legacy.md',
    kind: 'md',
    parent: 'dir-src',
    size: 512,
    mod: 500,
    trashed: true,
    trashedWith: 'file-old',
  },
]

function createTestRegistry(): EntityRegistryService {
  return new EntityRegistryService()
}

async function mountFiles(items: readonly FNode[] = NODES) {
  const ctx = new Context()
  const selectPanel = vi.fn()
  const registry = createTestRegistry()
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
  ctx.provide('workspaceStore', {
    view: () => ({ items }),
    all: () => items,
    getSnapshot: () => ({ link: 'live', kinds: {} }),
    subscribe: () => () => undefined,
  } as never)
  ctx.provide('remote', { $on: () => () => {}, workspace: { get: () => Promise.resolve({ ok: false }) } } as never)
  ctx.provide('remote.workspace', {} as never)
  ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: undefined }), subscribe: () => () => {} } as never)
  ctx.provide('entityRegistry', registry)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  await ctx.plugin(SlotRegistry).await()
  vi.spyOn(ctx.slots, 'register').mockImplementation((() => () => {}) as never)
  vi.spyOn(ctx.slots, 'inject').mockImplementation(((_name: string, factory: () => () => void) => factory()) as never)
  const fork = ctx.plugin({ inject: [...inject], apply })
  await fork.await()
  return { ctx, fork, registry, selectPanel }
}

describe('Files entity adapters', () => {
  it('registers file and folder adapters with Tier 1/2/3 rendering, search, and open routing', async () => {
    const { fork, registry, selectPanel } = await mountFiles()

    // Tier 1 file snapshot: filename, relative path, extension + size badge, body snippet
    const fileSnap = registry.readSnapshot({ kind: 'file', id: 'file-app' })
    expect(fileSnap).toMatchObject({
      status: 'ready',
      title: 'app.ts',
      subtitle: 'src/app.ts',
      badge: 'TS · 2.0 KB',
      icon: 'file',
    })
    expect(fileSnap.excerpt).toContain('export function boot()')

    // Trashed file renders deleted status + trashed badge
    const trashedSnap = registry.readSnapshot({ kind: 'file', id: 'file-old' })
    expect(trashedSnap.status).toBe('deleted')

    const fileAdapter = registry.getAdapter('file')!
    const openSpy = vi.fn()
    render(fileAdapter.renderChip!({ ref: { kind: 'file', id: 'file-old' }, snapshot: trashedSnap, open: openSpy }))
    expect(screen.getByText('Trashed')).toBeTruthy()
    expect(screen.getByText('legacy.md')).toBeTruthy()
    cleanup()

    // Tier 2 file hover card renders path, size/ext badge, and code preview
    render(fileAdapter.renderHover!({ ref: { kind: 'file', id: 'file-app' }, snapshot: fileSnap, open: openSpy }))
    expect(screen.getByText('src/app.ts')).toBeTruthy()
    expect(screen.getByText('TS · 2.0 KB')).toBeTruthy()
    expect(screen.getByText(/export function boot\(\)/)).toBeTruthy()
    cleanup()

    // Tier 3 file embed card renders path, code preview, and Open action
    render(fileAdapter.renderEmbed!({ ref: { kind: 'file', id: 'file-app' }, snapshot: fileSnap, open: openSpy }))
    expect(screen.getByText('src/app.ts')).toBeTruthy()
    expect(screen.getByText(/return "ready"/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(openSpy).toHaveBeenCalledWith('main')
    cleanup()

    // File open queues pendingOpen and switches to Files panel
    fileAdapter.open!({ kind: 'file', id: 'file-app' }, 'peek')
    expect(selectPanel).toHaveBeenCalledWith(FILES_PANEL_ID)
    expect(getFs().pendingOpen).toMatchObject({ kind: 'file', id: 'file-app' })

    // Folder adapter Tier 1/2/3 + search
    const folderSnap = registry.readSnapshot({ kind: 'folder', id: 'dir-src' })
    expect(folderSnap).toMatchObject({
      status: 'ready',
      title: 'src',
      subtitle: 'src',
      badge: '1 item',
      icon: 'folder',
    })
    const folderAdapter = registry.getAdapter('folder')!
    render(folderAdapter.renderEmbed!({ ref: { kind: 'folder', id: 'dir-src' }, snapshot: folderSnap, open: vi.fn() }))
    expect(screen.getByText('app.ts')).toBeTruthy()
    cleanup()

    // The embed row peeks, or opens the main view with a modifier key held.
    const embedOpen = vi.fn()
    render(fileAdapter.renderEmbed!({ ref: { kind: 'file', id: 'file-app' }, snapshot: fileSnap, open: embedOpen }))
    const row = screen.getByRole('button', { name: /app\.ts/ })
    fireEvent.click(row)
    fireEvent.click(row, { metaKey: true })
    fireEvent.click(row, { ctrlKey: true })
    expect(embedOpen.mock.calls).toEqual([['peek'], ['main'], ['main']])
    cleanup()

    // A trashed file's embed offers no Open button.
    render(fileAdapter.renderEmbed!({ ref: { kind: 'file', id: 'file-old' }, snapshot: trashedSnap, open: embedOpen }))
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull()
    cleanup()

    // A folder card lists the names inside it, or says that there are none.
    render(folderAdapter.renderHover!({ ref: { kind: 'folder', id: 'dir-src' }, snapshot: folderSnap, open: vi.fn() }))
    expect(screen.getByText('app.ts')).toBeTruthy()
    cleanup()
    const emptied = { ...folderSnap, data: undefined }
    render(folderAdapter.renderHover!({ ref: { kind: 'folder', id: 'dir-src' }, snapshot: emptied, open: vi.fn() }))
    expect(screen.getByText(en.thisFolderIsEmpty)).toBeTruthy()
    cleanup()

    // Search returns live files and folders (excluding trashed items)
    const fileHits = await registry.search('app', 10)
    expect(fileHits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'file', id: 'file-app', title: 'app.ts', subtitle: 'src/app.ts' }),
    ]))
    const folderHits = await registry.search('src', 10)
    expect(folderHits).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'folder', id: 'dir-src', title: 'src' }),
    ]))
    expect(folderHits.some(hit => hit.id === 'file-old')).toBe(false)

    await fork.dispose()
    expect(registry.getAdapter('file')).toBeUndefined()
    expect(registry.getAdapter('folder')).toBeUndefined()
  })
})
