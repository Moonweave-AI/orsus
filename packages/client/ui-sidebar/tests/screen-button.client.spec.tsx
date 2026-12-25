// @vitest-environment jsdom
/** Tests for CU-16 desktop sidebar footer computer use control and active session indicator dot. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import {
  apply,
  inject,
  SCREEN_SESSION_OPEN_EVENT,
  SCREEN_SESSION_STATE_EVENT,
  SidebarScreenSource,
  parseSidebarScreenRunning,
  type DesktopScreenBridge,
  type ScreenSessionEntryService,
  type SidebarScreenOpenDetail,
} from '../src/client/index.ts'

const noSessionTarget = createSnapshotStore(undefined)

usePinnedBrowserLanguages('en-US')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function mountSidebar(options: {
  localeId?: 'en' | 'zh'
  service?: ScreenSessionEntryService
  desktopBridge?: DesktopScreenBridge
  desktopPresent?: boolean
} = {}) {
  if (options.desktopPresent === true || options.desktopBridge !== undefined) {
    vi.stubGlobal('orsusDesktop', {
      protocolVersion: 1,
      ...(options.desktopBridge === undefined ? {} : { screen: options.desktopBridge }),
    })
  }
  const runtime = await SlotTestRuntime.create()
  runtime.ctx.provide('shortcuts', {
    catalog: createSnapshotStore([]),
    registerFixed: () => () => {},
    observeFixedInput: () => () => {},
  } as never)
  runtime.ctx.provide('layout', { toggleSidebar: vi.fn(), panelInfo: runtime.panelInfo })
  runtime.ctx.provide('uiWorkspace', { startSession: vi.fn(), newSessionTarget: noSessionTarget, searchEntry: noSessionTarget, searchRequested: { getSnapshot: () => false, subscribe: () => () => {} }, openSearch: vi.fn() } as never)
  if (options.service !== undefined) {
    runtime.ctx.provide('screenSessionEntry' as never, options.service as never)
  }
  const locale = new LocaleRuntime(runtime.ctx)
  locale.register('common', { zh: commonZh, en: commonEn })
  locale.setLocale(options.localeId ?? 'en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.declare({ sidebar: { kind: 'single', scope: 'root' } })
  await runtime.mount({ inject: [...inject], apply })
  return runtime
}

describe('SidebarScreenButton & SidebarScreenSource', () => {
  it('stays hidden when neither desktop carrier nor screenSessionEntry service is present', async () => {
    const runtime = await mountSidebar()
    const view = runtime.renderSlot('sidebar', { collapsed: false, width: 280 })
    expect(view.container.querySelector('[data-sidebar-screen-button]')).toBeNull()
    await runtime.dispose()
  })

  it('renders the computer use button on desktop, reflects active dot, and opens screen session', async () => {
    const open = vi.fn()
    const activeStore = createSnapshotStore(false)
    const runtime = await mountSidebar({
      localeId: 'en',
      service: { available: true, active: activeStore, open },
    })

    const events: SidebarScreenOpenDetail[] = []
    const listener = (event: Event) => {
      events.push((event as CustomEvent<SidebarScreenOpenDetail>).detail)
    }
    window.addEventListener(SCREEN_SESSION_OPEN_EVENT, listener)

    try {
      const view = runtime.renderSlot('sidebar', { collapsed: false, width: 280 })
      const btn = view.container.querySelector('[data-sidebar-screen-button]')
      expect(btn).not.toBeNull()
      expect(btn?.closest('[data-sidebar-section="account"]')).not.toBeNull()
      expect(btn?.textContent).toBe('')
      expect(btn?.getAttribute('aria-label')).toBe('Computer use')
      expect(btn?.getAttribute('data-screen-active')).toBe('false')
      expect(view.container.querySelector('[data-screen-active-dot]')).toBeNull()

      fireEvent.click(btn!)
      expect(open).toHaveBeenCalledWith({ source: 'sidebar' })
      expect(events).toEqual([{ source: 'sidebar' }])

      act(() => { activeStore.set(true) })
      await waitFor(() => {
        const activeBtn = view.container.querySelector('[data-sidebar-screen-button]')
        expect(activeBtn?.getAttribute('data-screen-active')).toBe('true')
        expect(activeBtn?.getAttribute('aria-label')).toContain('Screen session active')
        expect(view.container.querySelector('[data-screen-active-dot="true"]')).not.toBeNull()
      })
    } finally {
      window.removeEventListener(SCREEN_SESSION_OPEN_EVENT, listener)
      await runtime.dispose()
    }
  })

  it('supports Chinese copy, rail icon mode, and desktop preload bridge state updates', async () => {
    let bridgeListener: ((state: { active: boolean }) => void) | undefined
    const bridgeOpen = vi.fn()
    const runtime = await mountSidebar({
      localeId: 'zh',
      desktopBridge: {
        open: bridgeOpen,
        isActive: async () => false,
        subscribe: (listener) => {
          bridgeListener = listener
          return () => { bridgeListener = undefined }
        },
      },
    })

    const view = runtime.renderSlot('sidebar', { collapsed: false, width: 280 })
    expect(view.container.querySelector('[data-sidebar-screen-button]')?.getAttribute('aria-label')).toBe('电脑操作')

    view.update({ collapsed: true, width: 64 })
    const railBtn = view.container.querySelector('[data-sidebar-screen-button]')
    expect(railBtn).not.toBeNull()
    expect(view.container.querySelector('[data-screen-active-dot]')).toBeNull()

    act(() => { bridgeListener?.({ active: true }) })
    await waitFor(() => {
      expect(view.container.querySelector('[data-screen-active-dot="true"]')).not.toBeNull()
    })

    fireEvent.click(railBtn!)
    expect(bridgeOpen).toHaveBeenCalledWith({ source: 'sidebar' })
    await runtime.dispose()
  })

  it('tracks orsus:screen-session:state broadcasts cleanly and disposes listeners', () => {
    const target = new EventTarget()
    const source = new SidebarScreenSource({ desktopPresent: true, target })
    expect(source.store.getSnapshot()).toEqual({ available: true, active: false })

    target.dispatchEvent(new CustomEvent(SCREEN_SESSION_STATE_EVENT, { detail: { active: true } }))
    expect(source.store.getSnapshot()).toEqual({ available: true, active: true })

    source.dispose()
    target.dispatchEvent(new CustomEvent(SCREEN_SESSION_STATE_EVENT, { detail: { active: false } }))
    expect(source.store.getSnapshot()).toEqual({ available: true, active: true })
  })

  it('shows a running full-screen session in the footer with its latest operation and thought', async () => {
    let bridgeListener: ((state: { active: boolean; status?: unknown }) => void) | undefined
    const bridgeOpen = vi.fn()
    const bridgeStop = vi.fn(async () => {})
    const runtime = await mountSidebar({
      localeId: 'zh',
      desktopBridge: {
        open: bridgeOpen,
        stop: bridgeStop,
        status: async () => ({ active: false, running: false, phase: 'idle', barExpanded: false }),
        subscribe: (listener) => {
          bridgeListener = listener
          return () => { bridgeListener = undefined }
        },
      },
    })
    const view = runtime.renderSlot('sidebar', { collapsed: false, width: 280 })
    expect(view.container.querySelector('[data-sidebar-screen-status]')).toBeNull()

    act(() => {
      bridgeListener?.({
        active: true,
        status: {
          active: true,
          running: true,
          phase: 'working',
          barExpanded: false,
          live: { thought: '发送按钮在右上角。', operation: { kind: 'click', target: '发送' } },
        },
      })
    })
    const status = await waitFor(() => {
      const found = view.container.querySelector('[data-sidebar-screen-status]')
      expect(found).not.toBeNull()
      return found!
    })
    expect(status.getAttribute('data-phase')).toBe('working')
    expect(status.textContent).toContain('正在使用你的屏幕')
    expect(status.querySelector('[data-screen-status-line="operation"]')?.textContent).toBe('操作：点击「发送」')
    expect(status.querySelector('[data-screen-status-line="thought"]')?.textContent).toBe('思考：发送按钮在右上角。')

    fireEvent.click(status.querySelector('button:not([data-screen-status-stop])')!)
    expect(bridgeOpen).toHaveBeenCalledWith({ source: 'sidebar' })
    fireEvent.click(status.querySelector('[data-screen-status-stop]')!)
    expect(bridgeStop).toHaveBeenCalledOnce()

    // The collapsed rail keeps only the active dot on the computer use button.
    view.update({ collapsed: true, width: 64 })
    await waitFor(() => {
      expect(view.container.querySelector('[data-sidebar-screen-status]')).toBeNull()
    })
    expect(view.container.querySelector('[data-screen-active-dot]')?.getAttribute('data-phase')).toBe('working')
    view.update({ collapsed: false, width: 280 })

    act(() => {
      bridgeListener?.({
        active: true,
        status: { active: true, running: true, phase: 'review', barExpanded: true, live: { operation: { kind: 'look' } } },
      })
    })
    await waitFor(() => {
      expect(view.container.querySelector('[data-screen-status-line="operation"]')?.textContent).toBe('操作：查看屏幕')
      expect(view.container.querySelector('[data-screen-status-line="thought"]')).toBeNull()
    })

    act(() => {
      bridgeListener?.({ active: true, status: { active: true, running: true, phase: 'paused', barExpanded: true } })
    })
    await waitFor(() => {
      const paused = view.container.querySelector('[data-sidebar-screen-status]')
      expect(paused?.textContent).toContain('已暂停')
      expect(paused?.querySelector('[data-screen-status-line="operation"]')?.textContent).toBe('操作：还没有操作')
      expect(paused?.querySelector('[data-screen-status-line="thought"]')).toBeNull()
    })

    act(() => { bridgeListener?.({ active: false, status: { active: false, running: false, phase: 'idle', barExpanded: false } }) })
    await waitFor(() => {
      expect(view.container.querySelector('[data-sidebar-screen-status]')).toBeNull()
    })
    await runtime.dispose()
  })

  it('reads only well-formed running status from the desktop shell', () => {
    expect(parseSidebarScreenRunning({ running: true, phase: 'teaching', barExpanded: true, live: { task: 'Show me' } }))
      .toEqual({ phase: 'teaching', barExpanded: true, task: 'Show me' })
    expect(parseSidebarScreenRunning({ running: true, phase: 'finished' })).toBeUndefined()
    expect(parseSidebarScreenRunning({ running: false, phase: 'working' })).toBeUndefined()
    expect(parseSidebarScreenRunning('working')).toBeUndefined()
    expect(parseSidebarScreenRunning({
      running: true,
      phase: 'working',
      live: { thought: 'x'.repeat(2001), operation: { kind: 'teleport', target: 'Send' } },
    })).toEqual({ phase: 'working', barExpanded: false })
  })

  it('keeps running progress across service and window events and stops only through the bridge', async () => {
    const target = new EventTarget()
    let push: ((state: { active: boolean; status?: unknown }) => void) | undefined
    let resolveStatus: ((value: unknown) => void) | undefined
    const stop = vi.fn()
    const bridge: DesktopScreenBridge = {
      open: vi.fn(),
      stop,
      status: () => new Promise((resolve) => { resolveStatus = resolve }),
      subscribe: (listener) => { push = listener; return () => { push = undefined } },
    }
    const source = new SidebarScreenSource({ bridge, desktopPresent: true, target })
    push?.({ active: true, status: { running: true, phase: 'working', live: { operation: { kind: 'scroll' } } } })
    const running = { phase: 'working', barExpanded: false, operation: { kind: 'scroll' } }
    expect(source.store.getSnapshot()).toEqual({ available: true, active: true, running })

    // The initial probe answers after a pushed update and is ignored.
    resolveStatus?.({ active: false, running: false, phase: 'idle' })
    await Promise.resolve()
    expect(source.store.getSnapshot()).toEqual({ available: true, active: true, running })

    // An event without status, a service without an active store, and a window broadcast keep the progress.
    push?.({ active: true })
    source.attachService({ available: true, open: vi.fn() })
    target.dispatchEvent(new CustomEvent(SCREEN_SESSION_STATE_EVENT, { detail: { active: true } }))
    expect(source.store.getSnapshot()).toEqual({ available: true, active: true, running })
    target.dispatchEvent(new CustomEvent(SCREEN_SESSION_STATE_EVENT, { detail: { active: false } }))
    expect(source.store.getSnapshot()).toEqual({ available: true, active: false })

    source.stopScreen()
    expect(stop).toHaveBeenCalledOnce()
    source.dispose()

    const withoutStop = new SidebarScreenSource({ bridge: { open: vi.fn() }, desktopPresent: true, target: new EventTarget() })
    expect(() => { withoutStop.stopScreen() }).not.toThrow()
    withoutStop.dispose()
  })

  it('keeps the current active flag when the initial status omits it', async () => {
    const source = new SidebarScreenSource({
      bridge: { open: vi.fn(), status: async () => 'unavailable' },
      desktopPresent: true,
      target: new EventTarget(),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(source.store.getSnapshot()).toEqual({ available: true, active: false })
    source.dispose()
  })

  it('applies the initial desktop status until the first pushed update', async () => {
    let resolveStatus: ((value: unknown) => void) | undefined
    const bridge: DesktopScreenBridge = {
      open: vi.fn(),
      status: () => new Promise((resolve) => { resolveStatus = resolve }),
    }
    const source = new SidebarScreenSource({ bridge, desktopPresent: true, target: new EventTarget() })
    resolveStatus?.({ active: true, running: true, phase: 'review', barExpanded: true })
    await waitFor(() => {
      expect(source.store.getSnapshot()).toEqual({
        available: true, active: true, running: { phase: 'review', barExpanded: true },
      })
    })
    source.dispose()
  })
})
