// @vitest-environment jsdom
/** Tests for CU-16 desktop sidebar footer "Use my screen" control and active session indicator dot. */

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
  type DesktopScreenBridge,
  type ScreenSessionEntryService,
  type SidebarScreenOpenDetail,
} from '../src/client/index.ts'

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
  runtime.ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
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

  it('renders subtle "Use my screen" button on desktop, reflects active dot, and opens screen session', async () => {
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
      expect(btn?.textContent).toContain('Use my screen')
      expect(btn?.getAttribute('data-screen-active')).toBe('false')
      expect(view.container.querySelector('[data-screen-active-dot]')).toBeNull()

      fireEvent.click(btn!)
      expect(open).toHaveBeenCalledWith({ source: 'sidebar' })
      expect(events).toEqual([{ source: 'sidebar' }])

      act(() => { activeStore.set(true) })
      await waitFor(() => {
        const activeBtn = view.container.querySelector('[data-sidebar-screen-button]')
        expect(activeBtn?.getAttribute('data-screen-active')).toBe('true')
        expect(activeBtn?.textContent).toContain('Using my screen')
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
    expect(view.container.querySelector('[data-sidebar-screen-button]')?.textContent).toContain('使用我的屏幕')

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
})
