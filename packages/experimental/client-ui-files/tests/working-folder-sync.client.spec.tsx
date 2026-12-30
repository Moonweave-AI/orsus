// @vitest-environment jsdom
/**
 * Regressions for conversation working-folder synchronization across `FilesSidebar`, `LinkedFiles`, and `FilesPage`:
 * - Same-frame re-rooting on device/path changes (including `phase: 'pending'` while connecting), showing kept rows or a calm
 *   skeleton without leaking the previous folder's tree or calling Host `syncFiles` on remote devices.
 * - Two-way folder selection (`Use as working folder` and `Link folder` -> `uiWorkspace.selectLocation`) without `setPrimaryMount`,
 *   plus started-conversation disclosure (`Opened a new conversation in "..."`).
 * - Current-device folders first; other devices in closed per-device groups with device name and icon (no mixed multi-device list).
 * - Layout-free single-line `<folder> · <device>` header check (`min-width: 0`, `text-overflow: ellipsis`, `white-space: nowrap`,
 *   full text on hover, single text node, no `.tag` or absolute badge) from 200 px width on in Chinese and English.
 * - Kept listings with `Refreshing` -> `{ fresh: true }` -> `Offline, last read <time>`, and plain single-sentence error copy
 *   with `Retry` (never raw error messages).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { FilesPage } from '../src/client/FilesPage.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { en, zh, type FilesKey } from '../src/client/locales.ts'
import {
  bindRuntime,
  runtime,
  type Translate,
  type WorkingDirectoryListing,
  type WorkingFolderSnapshot,
} from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'
import { bench, file, stubDomGlobals } from './harness.client.ts'

const tEn: Translate = (key: FilesKey, params) =>
  en[key].replace(/\{(\w+)\}/gu, (_m, name: string) => String(params?.[name] ?? ''))

const tZh: Translate = (key: FilesKey, params) =>
  zh[key].replace(/\{(\w+)\}/gu, (_m, name: string) => String(params?.[name] ?? ''))

function createFolderStore(initial: WorkingFolderSnapshot | undefined) {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: WorkingFolderSnapshot | undefined) => {
      current = next
      for (const listener of listeners) listener()
    },
  }
}

let unbind: (() => void) | undefined

beforeEach(() => {
  stubDomGlobals()
})

afterEach(() => {
  cleanup()
  unbind?.()
  unbind = undefined
  resetFsState()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Conversation working-folder synchronization in Files', () => {
  it('enforces a layout-free single-line "<folder> · <device>" header with ellipsis, hover title, no second badge or absolute label, and <=500 font weight in Chinese and English', () => {
    const cssText = readFileSync(resolve(import.meta.dirname, '../src/client/files.module.css'), 'utf8')
    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'u').exec(cssText)
      expect(match?.[1], `missing CSS block for ${selector}`).toBeTruthy()
      return match![1]!
    }

    const secH = extractBlock('.sec-h')
    const secT = extractBlock('.sec-t')
    const secTLabel = extractBlock('.sec-t-label')
    const wfBar = extractBlock('.fl-wf-bar')
    const wfLead = extractBlock('.fl-wf-lead')
    const wfTitle = extractBlock('.fl-wf-title')

    for (const block of [secH, secT, secTLabel, wfBar, wfLead, wfTitle]) {
      expect(block).toContain('min-width: 0')
      expect(block).not.toContain('position: absolute')
      expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u)
      expect(block).not.toMatch(/font-weight:\s*[6-9]00/u)
    }
    for (const labelBlock of [secTLabel, wfTitle]) {
      expect(labelBlock).toContain('overflow: hidden')
      expect(labelBlock).toContain('white-space: nowrap')
      expect(labelBlock).toContain('text-overflow: ellipsis')
    }

    const sshLocation: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-box', hostLabel: 'gpu-box' }
    const folderStore = createFolderStore({
      location: sshLocation,
      path: '/mnt/data2/deep-learning-project-with-a-very-long-folder-name',
      phase: 'ready',
      started: false,
    })

    const b = bench()
    b.unbind()
    unbind = bindRuntime({
      ...b.runtime,
      workingFolder: folderStore,
      peekWorkingDirectory: () => ({ entries: [], truncated: false }),
      listWorkingDirectory: async () => ({ entries: [], truncated: false }),
      t: tEn,
      locale: () => 'en',
    })

    const { container, rerender } = render(
      <div style={{ width: 200 }}>
        <FilesSidebar t={tEn} />
        <FilesPage t={tEn} />
      </div>,
    )

    const sidebarHeaderBtn = container.querySelector<HTMLButtonElement>('[data-files-sidebar-header]')!
    const pageHeader = container.querySelector<HTMLElement>('[data-files-page-header]')!
    expect(sidebarHeaderBtn).toBeTruthy()
    expect(pageHeader).toBeTruthy()

    const expectedEnLabel = 'deep-learning-project-with-a-very-long-folder-name · gpu-box'
    const expectedEnTitle = `${expectedEnLabel} — /mnt/data2/deep-learning-project-with-a-very-long-folder-name`

    // Sidebar header button has exactly ONE text element and zero `.tag` or secondary badges.
    const sidebarSpans = sidebarHeaderBtn.querySelectorAll('span')
    expect(sidebarSpans).toHaveLength(1)
    expect(sidebarSpans[0]?.textContent).toBe(expectedEnLabel)
    expect(sidebarHeaderBtn.getAttribute('title')).toBe(expectedEnTitle)
    expect(sidebarHeaderBtn.querySelector('.tag')).toBeNull()

    // FilesPage header lead also has exactly ONE text element with full path on hover.
    const pageTitleSpans = pageHeader.querySelectorAll('[data-files-header-title]')
    expect(pageTitleSpans).toHaveLength(1)
    expect(pageTitleSpans[0]?.textContent).toBe(expectedEnLabel)
    expect(pageTitleSpans[0]?.getAttribute('title')).toBe(expectedEnTitle)

    // Switch to Chinese + This computer at 200 px width.
    act(() => {
      folderStore.set({
        location: { kind: 'host' },
        path: '/Users/dev/超长中文工作目录名称用于两百像素宽度不重叠校验',
        phase: 'ready',
        started: false,
      })
    })
    rerender(
      <div style={{ width: 200 }}>
        <FilesSidebar t={tZh} />
        <FilesPage t={tZh} />
      </div>,
    )

    const expectedZhLabel = '超长中文工作目录名称用于两百像素宽度不重叠校验 · 本机'
    const expectedZhTitle = `${expectedZhLabel} — /Users/dev/超长中文工作目录名称用于两百像素宽度不重叠校验`
    expect(sidebarHeaderBtn.querySelectorAll('span')).toHaveLength(1)
    expect(sidebarHeaderBtn.textContent).toBe(expectedZhLabel)
    expect(sidebarHeaderBtn.getAttribute('title')).toBe(expectedZhTitle)
    expect(pageHeader.querySelector('[data-files-header-title]')?.textContent).toBe(expectedZhLabel)
    expect(pageHeader.querySelector('[data-files-header-title]')?.getAttribute('title')).toBe(expectedZhTitle)
  })

  it('updates both the sidebar Files tree and FilesPage in the exact same frame when the conversation folder changes, including while connecting, with zero Host syncFiles on remote folders', () => {
    const hostLoc: WorkspaceLocation = { kind: 'host' }
    const sshLoc: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-1' }
    const envLoc: WorkspaceLocation = { kind: 'environment', environmentId: 'env-1', label: 'Sandbox VM' }

    const folderStore = createFolderStore({
      location: hostLoc,
      path: '/Users/dev/local-repo',
      phase: 'ready',
      started: false,
    })

    const keptByKey = new Map<string, WorkingDirectoryListing>([
      ['host\0/Users/dev/local-repo', {
        entries: [{ name: 'local-only.ts', relativePath: 'local-only.ts', kind: 'file' }],
        truncated: false,
        stale: false,
      }],
      ['ssh:gpu-1\0/mnt/data2/train', {
        entries: [
          { name: 'checkpoints', relativePath: 'checkpoints', kind: 'directory' },
          { name: 'train.py', relativePath: 'train.py', kind: 'file' },
        ],
        truncated: false,
        stale: true,
        fetchedAt: new Date(2026, 11, 30, 9, 30).getTime(),
      }],
    ])

    // Network listing never settles during synchronous same-frame assertions.
    const listWorkingDirectory = vi.fn(
      (_loc: WorkspaceLocation, _dirPath: string) => new Promise<WorkingDirectoryListing>(() => {}),
    )

    const b = bench({ file: [file('old-space-file', { name: 'stale-space-file.md', kind: 'md' })] })
    b.unbind()
    unbind = bindRuntime({
      ...b.runtime,
      workingFolder: folderStore,
      peekWorkingDirectory: (loc, dirPath) => {
        const key = loc.kind === 'host'
          ? `host\0${dirPath}`
          : loc.kind === 'ssh'
            ? `ssh:${loc.profileId}\0${dirPath}`
            : `environment:${loc.environmentId}\0${dirPath}`
        return keptByKey.get(key)
      },
      listWorkingDirectory,
      readWorkingFile: async () => ({
        digest: 'v1',
        desktopAvailable: false,
        writable: true,
        body: { kind: 'text', text: 'print("ok")' },
      }),
      t: tEn,
      locale: () => 'en',
    })

    const { container } = render(
      <>
        <FilesSidebar t={tEn} />
        <FilesPage t={tEn} />
      </>,
    )

    // Clear initial host calls before switching to remote devices.
    b.calls.length = 0

    // Frame 1: switch to SSH `gpu-1` `/mnt/data2/train` with `phase: 'pending'` (still connecting!) and kept rows.
    act(() => {
      folderStore.set({
        location: sshLoc,
        path: '/mnt/data2/train',
        phase: 'pending',
        started: false,
      })
    })

    // In the SAME synchronous act() (0 microtasks settled):
    expect(container.querySelector('[data-files-sidebar-header]')?.textContent).toBe('train · gpu-1')
    expect(container.querySelector('[data-files-page-header] [data-files-header-title]')?.textContent).toBe('train · gpu-1')
    // Kept rows appear immediately in BOTH sidebar and FilesPage, with quiet "Refreshing", and zero old folder files!
    expect(screen.getAllByText('train.py').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('checkpoints').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('local-only.ts')).toBeNull()
    expect(screen.queryByText('stale-space-file.md')).toBeNull()
    expect(container.querySelectorAll('[data-working-status="refreshing"]').length).toBeGreaterThanOrEqual(2)
    // Remote device never triggers Host `syncFiles` reconciliation!
    expect(b.calls.filter(c => c.name === 'syncFiles')).toEqual([])

    // Frame 2: switch to Agent Computer `env-1` `/workspace/new-job` (`phase: 'pending'`) with NO kept listing yet ->
    // calm skeleton immediately!
    act(() => {
      folderStore.set({
        location: envLoc,
        path: '/workspace/new-job',
        phase: 'pending',
        started: false,
      })
    })

    expect(container.querySelector('[data-files-sidebar-header]')?.textContent).toBe('new-job · Sandbox VM')
    expect(container.querySelector('[data-files-page-header] [data-files-header-title]')?.textContent).toBe('new-job · Sandbox VM')
    expect(screen.queryByText('train.py')).toBeNull()
    expect(screen.queryByText('stale-space-file.md')).toBeNull()
    expect(container.querySelectorAll('[data-working-status="loading"]').length).toBeGreaterThanOrEqual(2)
    expect(b.calls.filter(c => c.name === 'syncFiles')).toEqual([])
  })

  it('places current-device folders first and groups other devices into closed per-device groups with device name and icon', async () => {
    const hostLoc: WorkspaceLocation = { kind: 'host' }
    const sshGpu: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-box', hostLabel: 'gpu-box' }
    const sshProd: WorkspaceLocation = { kind: 'ssh', profileId: 'prod-1', hostLabel: 'prod-1' }
    const envVm: WorkspaceLocation = { kind: 'environment', environmentId: 'vm-1', label: 'Cloud Desk' }

    const folderStore = createFolderStore({
      location: hostLoc,
      path: '/Users/dev/active-app',
      phase: 'ready',
      started: false,
    })

    const allDirs = [
      { id: 'm-active', workspaceId: 'ws-active', name: 'active-app', path: '/Users/dev/active-app', location: hostLoc, access: 'write' as const },
      { id: 'm-host-2', workspaceId: 'ws-host-2', name: 'docs-site', path: '/Users/dev/docs-site', location: hostLoc, access: 'write' as const },
      { id: 'm-gpu-1', workspaceId: 'ws-gpu-1', name: 'llm-train', path: '/mnt/data2/llm-train', location: sshGpu, access: 'write' as const },
      { id: 'm-gpu-2', workspaceId: 'ws-gpu-2', name: 'datasets', path: '/mnt/data2/datasets', location: sshGpu, access: 'read' as const },
      { id: 'm-prod-1', workspaceId: 'ws-prod-1', name: 'deploy-cfg', path: '/srv/deploy-cfg', location: sshProd, access: 'read' as const },
      { id: 'm-vm-1', workspaceId: 'ws-vm-1', name: 'agent-workspace', path: '/workspace/agent', location: envVm, access: 'write' as const },
    ]

    const b = bench()
    b.unbind()
    unbind = bindRuntime({
      ...b.runtime,
      memberScope: () => 'member-1',
      workingFolder: folderStore,
      peekWorkingDirectory: () => ({ entries: [], truncated: false }),
      listWorkingDirectory: async () => ({ entries: [], truncated: false }),
      linkedDirectories: async () => allDirs,
      browseLinked: async () => ({ entries: [], truncated: false }),
      t: tEn,
      locale: () => 'en',
    })

    const { container } = render(<FilesSidebar t={tEn} />)

    // Current-device folder (`docs-site`) renders directly; active working folder (`active-app`) is not duplicated below.
    const hostFolderBtn = await screen.findByRole('button', { name: 'docs-site' })
    expect(hostFolderBtn).toBeTruthy()

    // Other devices are in CLOSED per-device groups (never mixed flat!).
    const gpuGroupBtn = container.querySelector<HTMLButtonElement>('[data-device-group-header="ssh:gpu-box"]')!
    const prodGroupBtn = container.querySelector<HTMLButtonElement>('[data-device-group-header="ssh:prod-1"]')!
    const vmGroupBtn = container.querySelector<HTMLButtonElement>('[data-device-group-header="environment:vm-1"]')!

    expect(gpuGroupBtn.getAttribute('aria-expanded')).toBe('false')
    expect(prodGroupBtn.getAttribute('aria-expanded')).toBe('false')
    expect(vmGroupBtn.getAttribute('aria-expanded')).toBe('false')
    expect(gpuGroupBtn.textContent).toContain('gpu-box')
    expect(gpuGroupBtn.querySelector('[data-device-icon="ssh"]')).toBeTruthy()
    expect(vmGroupBtn.textContent).toContain('Cloud Desk')
    expect(vmGroupBtn.querySelector('[data-device-icon="environment"]')).toBeTruthy()

    // Current device folder appears BEFORE the closed other-device groups in DOM order!
    expect(hostFolderBtn.compareDocumentPosition(gpuGroupBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Remote folders are hidden while their device groups are closed.
    expect(screen.queryByRole('button', { name: 'llm-train' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'deploy-cfg' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'agent-workspace' })).toBeNull()

    // Expanding `gpu-box` reveals only `gpu-box`'s folders (`llm-train`, `datasets`), keeping other devices closed.
    fireEvent.click(gpuGroupBtn)
    expect(gpuGroupBtn.getAttribute('aria-expanded')).toBe('true')
    expect(await screen.findByRole('button', { name: 'llm-train' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'datasets' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'deploy-cfg' })).toBeNull()

    // Switching active conversation to `ssh:gpu-box` moves `gpu-box` folders first and puts `This computer` into a closed group!
    act(() => {
      folderStore.set({
        location: sshGpu,
        path: '/mnt/data2/llm-train',
        phase: 'ready',
        started: false,
      })
    })
    await waitFor(() => {
      const hostGroupBtn = container.querySelector<HTMLButtonElement>('[data-device-group-header="host"]')
      expect(hostGroupBtn).toBeTruthy()
      expect(hostGroupBtn?.getAttribute('aria-expanded')).toBe('false')
      expect(hostGroupBtn?.textContent).toContain('This computer')
      expect(hostGroupBtn?.querySelector('[data-device-icon="host"]')).toBeTruthy()
    })
    const datasetsBtn = screen.getByRole('button', { name: 'datasets' })
    const hostGroupBtn = container.querySelector<HTMLButtonElement>('[data-device-group-header="host"]')!
    expect(datasetsBtn.compareDocumentPosition(hostGroupBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'docs-site' })).toBeNull()
  })

  it('calls uiWorkspace.selectLocation from "Use as working folder" and "Link folder" without setPrimaryMount, and announces opening a new conversation when started', async () => {
    const hostLoc: WorkspaceLocation = { kind: 'host' }
    const sshGpu: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-box', hostLabel: 'gpu-box' }

    const folderStore = createFolderStore({
      location: hostLoc,
      path: '/Users/dev/app',
      workspaceId: 'ws-app',
      phase: 'ready',
      started: false,
    })

    const selectLocation = vi.fn(async (choice: { readonly location: WorkspaceLocation; readonly path?: string }) => {
      folderStore.set({
        location: choice.location,
        path: choice.path,
        phase: 'ready',
        started: false,
      })
    })
    const pickerPick = vi.fn(async () => ({
      location: sshGpu,
      path: '/mnt/data2/picked-model',
    }))
    const setPrimaryMount = vi.fn(async () => ({ ok: true }))
    const setMount = vi.fn(async () => ({ ok: true }))
    const attachMount = vi.fn(async () => ({ ok: true }))

    const ctx = new Context()
    const ws = bench()
    ws.unbind()
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    ctx.provide('workspaceStore', ws.ws as never)
    ctx.provide('remote', { $on: () => () => {}, workspace: { get: async () => ({ ok: false }) } } as never)
    ctx.provide('remote.workspace', {} as never)
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => ({ revision: 0, signal: new AbortController().signal }),
      subscribe: () => () => {},
    } as never)
    ctx.provide('uiSpaceMembers', {
      getSnapshot: () => ({ spaceId: 'sp-1', members: [{ self: true, principalId: 'me', role: 'owner' }] }),
    } as never)
    ctx.provide('workspaces', {
      list: {
        getSnapshot: () => ({
          items: [
            { workspaceId: 'ws-app', path: '/Users/dev/app', title: 'app', location: hostLoc },
            { workspaceId: 'ws-docs', path: '/Users/dev/docs', title: 'docs', location: hostLoc },
            { workspaceId: 'ws-picked', path: '/mnt/data2/picked-model', title: 'picked-model', location: sshGpu },
            { workspaceId: 'ws-removed', path: '/Users/dev/removed', title: 'removed', location: hostLoc },
          ],
        }),
      },
    } as never)
    ctx.provide('remote.space', {
      snapshot: async () => ({
        ok: true,
        value: {
          space: { id: 'sp-1', title: 'Team Space', mountWorkspaceId: 'ws-app' },
          mounts: [
            { id: 'm-app', directoryWorkspaceId: 'ws-app', label: 'app', status: 'active' },
            { id: 'm-docs', directoryWorkspaceId: 'ws-docs', label: 'docs', status: 'active' },
            { id: 'm-removed', directoryWorkspaceId: 'ws-removed', label: 'removed', status: 'detached' },
          ],
        },
      }),
      browseProject: async () => ({ ok: true, value: { entries: [], truncated: false } }),
      setPrimaryMount,
      setMount,
      attachMount,
    } as never)
    ctx.provide('uiWorkspace', {
      currentFolder: folderStore,
      selectLocation,
      mainConversation: { getSnapshot: () => ({ sessionId: undefined }), subscribe: () => () => {} },
      listDirectory: async (dirPath?: string) => ({
        path: dirPath ?? '/',
        home: '/',
        crumbs: [],
        entries: [],
        truncated: false,
      }),
    } as never)
    ctx.provide('directoryBrowserPicker', { pick: pickerPick } as never)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    await ctx.plugin(SlotRegistry).await()
    vi.spyOn(ctx.slots, 'register').mockImplementation((() => () => {}) as never)
    vi.spyOn(ctx.slots, 'inject').mockImplementation(((_n: string, fn: () => () => void) => fn()) as never)
    const fork = ctx.plugin({ inject: [...inject], apply })
    await fork.await()

    render(
      <>
        <FilesSidebar t={runtime().t} />
        <FilesToasts />
      </>,
    )

    // 1. Blank conversation (`started: false`): right-click `docs` -> "Use as working folder".
    const docsRow = await screen.findByRole('button', { name: 'docs' })
    expect(screen.queryByRole('button', { name: 'removed' })).toBeNull()
    fireEvent.contextMenu(docsRow)
    const useFolderItem = await screen.findByRole('menuitem', { name: en.useAsWorkingFolder })
    fireEvent.click(useFolderItem)

    await waitFor(() => {
      expect(selectLocation).toHaveBeenCalledWith({ location: hostLoc, path: '/Users/dev/docs' })
    })
    expect(setPrimaryMount).not.toHaveBeenCalled()
    expect(setMount).not.toHaveBeenCalled()

    // 2. Mark conversation as started (`started: true`): right-click `app` -> says it opens a new conversation!
    act(() => {
      folderStore.set({
        location: hostLoc,
        path: '/Users/dev/docs',
        workspaceId: 'ws-docs',
        phase: 'ready',
        started: true,
      })
    })
    const appRow = await screen.findByRole('button', { name: 'app' })
    fireEvent.contextMenu(appRow)
    const useNewConvItem = await screen.findByRole('menuitem', { name: en.useAsWorkingFolderNewSession })
    fireEvent.click(useNewConvItem)

    await waitFor(() => {
      expect(selectLocation).toHaveBeenCalledWith({ location: hostLoc, path: '/Users/dev/app' })
    })
    expect(await screen.findByText(tEn('openedNewConversationInFolder', { name: 'app' }))).toBeTruthy()
    expect(setPrimaryMount).not.toHaveBeenCalled()

    // 3. On a started conversation, "+ -> Link folder" opens picker on current device, calls selectLocation,
    // attaches in background, and announces new conversation!
    act(() => {
      folderStore.set({
        location: sshGpu,
        path: '/mnt/data2/current',
        phase: 'ready',
        started: true,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: en.addMenu }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: en.linkFolder }))

    await waitFor(() => {
      expect(pickerPick).toHaveBeenCalledWith({
        initialLocation: sshGpu,
        initialPath: '/mnt/data2/current',
      })
      expect(selectLocation).toHaveBeenCalledWith({
        location: sshGpu,
        path: '/mnt/data2/picked-model',
      })
    })
    expect(await screen.findByText(tEn('openedNewConversationInFolder', { name: 'picked-model' }))).toBeTruthy()
    await waitFor(() => {
      expect(attachMount).toHaveBeenCalledWith(expect.objectContaining({
        spaceId: 'sp-1',
        directoryWorkspaceId: 'ws-picked',
      }))
    })
    expect(setPrimaryMount).not.toHaveBeenCalled()
    expect(setMount).not.toHaveBeenCalled()

    // The page takes the panel away before the plugin ends.
    cleanup()
    await fork.dispose()
  })

  it('shows kept rows at once with Refreshing -> Offline, last read <time> on refresh failure, and shows one plain sentence with Retry (never raw error text) on cold failure', async () => {
    const sshLoc: WorkspaceLocation = { kind: 'ssh', profileId: 'gpu-box', hostLabel: 'gpu-box' }
    const fetchedAt = new Date(2026, 11, 30, 8, 15).getTime()
    const folderStore = createFolderStore({
      location: sshLoc,
      path: '/mnt/data2/exp',
      phase: 'ready',
      started: false,
    })

    const failFresh = true
    const listWorkingDirectory = vi.fn(async (
      _loc: WorkspaceLocation,
      dirPath: string,
      options?: { readonly fresh?: boolean | undefined },
    ): Promise<WorkingDirectoryListing> => {
      if (dirPath === '/mnt/data2/exp') {
        if (options?.fresh === true) {
          if (failFresh) throw new Error('ECONNRESET 10.24.0.8:22 internal ssh socket failure')
          return {
            entries: [{ name: 'fresh-weights.safetensors', relativePath: 'fresh-weights.safetensors', kind: 'file' }],
            truncated: false,
            stale: false,
          }
        }
        return {
          entries: [{ name: 'kept-config.yaml', relativePath: 'kept-config.yaml', kind: 'file' }],
          truncated: false,
          stale: true,
          fetchedAt,
        }
      }
      throw new Error('RAW_STACK_TRACE_SECRET_HOST_999: permission internal code 0xdeadbeef')
    })

    const b = bench()
    b.unbind()
    unbind = bindRuntime({
      ...b.runtime,
      workingFolder: folderStore,
      listWorkingDirectory,
      t: tEn,
      locale: () => 'en',
    })

    const { container } = render(
      <>
        <FilesSidebar t={tEn} />
        <FilesPage t={tEn} />
      </>,
    )

    // Kept rows appear and stay on screen when background `{ fresh: true }` fails, switching to "Offline, last read <time>".
    expect((await screen.findAllByText('kept-config.yaml')).length).toBeGreaterThanOrEqual(2)
    await waitFor(() => {
      const offlineNodes = container.querySelectorAll('[data-working-status="offline"]')
      expect(offlineNodes.length).toBeGreaterThanOrEqual(2)
      expect(offlineNodes[0]?.textContent).toContain('Offline, last read')
    })
    expect(container.textContent).not.toContain('10.24.0.8')
    expect(container.textContent).not.toContain('ECONNRESET')

    // Cold uncached folder failure renders ONE plain sentence + Retry, never the raw error message!
    let failCold = true
    listWorkingDirectory.mockImplementation(async () => {
      if (failCold) throw new Error('RAW_STACK_TRACE_SECRET_HOST_999: permission internal code 0xdeadbeef')
      return {
        entries: [{ name: 'recovered.md', relativePath: 'recovered.md', kind: 'file' }],
        truncated: false,
        stale: false,
      }
    })
    act(() => {
      folderStore.set({
        location: sshLoc,
        path: '/mnt/data2/uncached-broken',
        phase: 'ready',
        started: false,
      })
    })

    await waitFor(() => {
      expect(screen.getAllByText(en.cannotReadFolderPlain).length).toBeGreaterThanOrEqual(2)
    })
    expect(container.textContent).not.toContain('RAW_STACK_TRACE_SECRET_HOST_999')
    expect(container.textContent).not.toContain('0xdeadbeef')

    // Clicking Retry recovers cleanly!
    failCold = false
    const retryButtons = screen.getAllByRole('button', { name: en.retry })
    expect(retryButtons.length).toBeGreaterThanOrEqual(2)
    for (const btn of retryButtons) fireEvent.click(btn)

    await waitFor(() => {
      expect(screen.getAllByText('recovered.md').length).toBeGreaterThanOrEqual(2)
    })
  })
})
