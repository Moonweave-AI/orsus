// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { SlotTestRuntime, makeTranslate, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import {
  ShellUpdateSource,
  UpdateStatusCard,
  apply,
  inject,
  type ShellUpdateBridge,
  type ShellUpdatePresentation,
  type ShellUpdateView,
} from '@moonweaveai/orsus-client-ui-sidebar/client'
import { en, zh } from '../src/client/locales.ts'

usePinnedBrowserLanguages('zh-CN')

const zhTranslate = makeTranslate({ ...commonZh, ...zh })
const enTranslate = makeTranslate({ ...commonEn, ...en })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function mountSidebarWithBridge(bridge: ShellUpdateBridge, localeId: 'zh' | 'en' = 'zh') {
  vi.stubGlobal('orsusDesktop', { protocolVersion: 1, updates: bridge })
  const runtime = await SlotTestRuntime.create()
  runtime.ctx.provide('shortcuts', {
    catalog: createSnapshotStore([]),
    registerFixed: () => () => {},
    observeFixedInput: () => () => {},
  } as never)
  runtime.ctx.provide('layout', { toggleSidebar: vi.fn(), panelInfo: runtime.panelInfo })
  runtime.ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  locale.register('common', { zh: commonZh, en: commonEn })
  if (localeId === 'en') locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.declare({ sidebar: { kind: 'single', scope: 'root' } })
  await runtime.mount({ inject: [...inject], apply })
  return runtime
}

describe('sidebar shell update pill', () => {
  it('stays completely hidden when up-to-date, appears when available, and drives one-click update with live progress', async () => {
    let listener: ((state: ShellUpdatePresentation) => void) | undefined
    const updateAndRestart = vi.fn(async (): Promise<ShellUpdatePresentation> => ({
      phase: 'downloading',
      version: '0.2.0',
      percent: 12,
      notes: ['Faster startup', 'Atomic rollback'],
    }))
    const status = vi.fn(async (): Promise<ShellUpdatePresentation> => ({ phase: 'idle' }))
    const bridge: ShellUpdateBridge = {
      status,
      open: vi.fn(async () => undefined),
      updateAndRestart,
      subscribe(cb) {
        listener = cb
        return () => { listener = undefined }
      },
    }

    const runtime = await mountSidebarWithBridge(bridge)
    try {
      runtime.renderSlot('sidebar', { collapsed: false, width: 280 })
      await waitFor(() => { expect(status).toHaveBeenCalledOnce() })
      // Completely hidden when phase is idle.
      expect(document.querySelector('[data-update-pill]')).toBeNull()

      // Emit an available update from carrier.updates.
      act(() => {
        listener?.({
          phase: 'available',
          version: '0.2.0',
          publishedAt: '2026-12-08T00:00:00Z',
          releaseUrl: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
          notes: ['Faster startup', 'Atomic rollback'],
        })
      })

      const pillButton = await screen.findByRole('button', { name: '发现新版本 v0.2.0 · 一键更新' })
      expect(pillButton).toBeTruthy()

      // Open and dismiss release notes popover.
      fireEvent.click(screen.getByRole('button', { name: '查看更新说明' }))
      expect(screen.getByRole('dialog')).toBeTruthy()
      expect(screen.getByText('版本 v0.2.0 更新说明')).toBeTruthy()
      expect(screen.getByText('Faster startup')).toBeTruthy()
      expect(screen.getByText('Atomic rollback')).toBeTruthy()
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()

      // Click one-click update button -> triggers carrier.updates.updateAndRestart and shows live progress bar.
      fireEvent.click(pillButton)
      await waitFor(() => { expect(updateAndRestart).toHaveBeenCalledOnce() })
      expect(screen.getByText('正在下载更新 12%')).toBeTruthy()
      const progressBar = screen.getByRole('progressbar')
      expect(progressBar.getAttribute('aria-valuenow')).toBe('12')

      // Live progress updates through downloading -> verifying -> installing.
      act(() => {
        listener?.({ phase: 'downloading', version: '0.2.0', percent: 68 })
      })
      expect(screen.getByText('正在下载更新 68%')).toBeTruthy()
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('68')

      act(() => {
        listener?.({ phase: 'verifying', version: '0.2.0', percent: 100 })
      })
      expect(screen.getByText('正在校验更新完整性…')).toBeTruthy()
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')

      act(() => {
        listener?.({ phase: 'installing', version: '0.2.0' })
      })
      expect(screen.getByText('正在备份数据并重启…')).toBeTruthy()

      // Error state offers retry click.
      act(() => {
        listener?.({ phase: 'error', version: '0.2.0', failure: 'download' })
      })
      const retryButton = screen.getByRole('button', { name: '更新失败 · 点击重试' })
      fireEvent.click(retryButton)
      await waitFor(() => { expect(updateAndRestart).toHaveBeenCalledTimes(2) })
    } finally {
      await runtime.dispose()
    }
  })

  it('renders a compact rail control in collapsed sidebar mode', async () => {
    const updateAndRestart = vi.fn(async (): Promise<ShellUpdatePresentation> => ({ phase: 'downloading', version: '0.3.0', percent: 0 }))
    const bridge: ShellUpdateBridge = {
      status: vi.fn(async (): Promise<ShellUpdatePresentation> => ({ phase: 'available', version: '0.3.0' })),
      open: vi.fn(async () => undefined),
      updateAndRestart,
      subscribe: () => () => {},
    }
    const runtime = await mountSidebarWithBridge(bridge, 'en')
    try {
      runtime.renderSlot('sidebar', { collapsed: true, width: 56 })
      const rail = await screen.findByRole('button', { name: 'Update v0.3.0 · Update now' })
      expect(rail.getAttribute('data-update-pill')).toBe('rail')
      fireEvent.click(rail)
      await waitFor(() => { expect(updateAndRestart).toHaveBeenCalledOnce() })
    } finally {
      await runtime.dispose()
    }
  })

  it('polls optional Host status endpoint cleanly for Web/CLI clients', async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      phase: 'available',
      currentVersion: '0.1.0-beta.1',
      version: '0.2.0',
      notes: ['Web notification support'],
      publishedAt: '2026-12-08T00:00:00Z',
      releaseUrl: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
    })) as typeof fetch

    const source = new ShellUpdateSource({
      hostStatusEndpoint: '/api/updates/status',
      hostCheckEndpoint: '/api/updates/check',
      pollIntervalMs: 0,
      fetchImpl,
    })
    try {
      await waitFor(() => {
        expect(source.store.getSnapshot().presentation?.phase).toBe('available')
      })
      const snapshot = source.store.getSnapshot()
      expect(snapshot.canOneClickUpdate).toBe(false)
      expect(snapshot.currentVersion).toBe('0.1.0-beta.1')
      expect(snapshot.presentation?.version).toBe('0.2.0')

      source.checkForUpdates()
      await waitFor(() => { expect(fetchImpl).toHaveBeenCalledTimes(2) })
    } finally {
      source.dispose()
    }
  })

  it('renders UpdateStatusCard cleanly for Settings in up-to-date, available, and downloading states', () => {
    const onUpdate = vi.fn()
    const onCheck = vi.fn()
    const upToDateView: ShellUpdateView = {
      presentation: { phase: 'idle' },
      currentVersion: '0.1.0-beta.1',
      canOneClickUpdate: true,
      failed: false,
      busy: false,
    }
    const { rerender } = render(
      <UpdateStatusCard view={upToDateView} t={zhTranslate} onUpdate={onUpdate} onCheck={onCheck} />,
    )
    expect(screen.getByText('当前已是最新版本')).toBeTruthy()
    expect(screen.getByText('当前版本 v0.1.0-beta.1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    expect(onCheck).toHaveBeenCalledOnce()

    const availableView: ShellUpdateView = {
      presentation: {
        phase: 'available',
        version: '0.2.0',
        publishedAt: '2026-12-08T00:00:00Z',
        releaseUrl: 'https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0',
        notes: ['Lossless migration'],
      },
      currentVersion: '0.1.0-beta.1',
      canOneClickUpdate: true,
      failed: false,
      busy: false,
    }
    rerender(<UpdateStatusCard view={availableView} t={enTranslate} onUpdate={onUpdate} onCheck={onCheck} />)
    expect(screen.getByText('Release notes for v0.2.0')).toBeTruthy()
    expect(screen.getByText('2026-12-08')).toBeTruthy()
    expect(screen.getByText('Lossless migration')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Update and restart' }))
    expect(onUpdate).toHaveBeenCalledOnce()

    const downloadingView: ShellUpdateView = {
      presentation: { phase: 'downloading', version: '0.2.0', percent: 45, bytesPerSecond: 2_621_440 },
      currentVersion: '0.1.0-beta.1',
      canOneClickUpdate: true,
      failed: false,
      busy: true,
    }
    rerender(<UpdateStatusCard view={downloadingView} t={enTranslate} onUpdate={onUpdate} onCheck={onCheck} />)
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('45')
    expect(screen.getByText('45%')).toBeTruthy()
    expect(screen.getByText('2.5 MB/s')).toBeTruthy()
  })

  it('skips polling /api/updates/status unless the Host advertises __ORSUS_HOST_UPDATE_STATUS__', async () => {
    const fetchMock = vi.fn(async () => Response.json({ phase: 'idle', currentVersion: '0.2.0', checkedAt: '2026-12-19T00:00:00Z' }))
    vi.stubGlobal('fetch', fetchMock)

    const mountRemoteSidebar = async (enabled: boolean) => {
      if (enabled) vi.stubGlobal('__ORSUS_HOST_UPDATE_STATUS__', true)
      else vi.stubGlobal('__ORSUS_HOST_UPDATE_STATUS__', undefined)
      const runtime = await SlotTestRuntime.create()
      runtime.ctx.provide('shortcuts', {
        catalog: createSnapshotStore([]),
        registerFixed: () => () => {},
        observeFixedInput: () => () => {},
      } as never)
      runtime.ctx.provide('layout', { toggleSidebar: vi.fn(), panelInfo: runtime.panelInfo })
      runtime.ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
      const locale = new LocaleRuntime(runtime.ctx)
      locale.register('common', { zh: commonZh, en: commonEn })
      runtime.ctx.provide('locale', locale)
      runtime.slots.installLocale(locale)
      await runtime.declare({ sidebar: { kind: 'single', scope: 'root' } })
      await runtime.mount({ inject: [...inject], apply })
      return runtime
    }

    const web = await mountRemoteSidebar(false)
    try {
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      await web.dispose()
    }

    const desktopHost = await mountRemoteSidebar(true)
    try {
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith('/api/updates/status', expect.objectContaining({ method: 'GET' }))
      })
    } finally {
      await desktopHost.dispose()
    }
  })
})
