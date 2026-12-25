// @vitest-environment jsdom
/** Tests for CU-16 "Use my screen" command registration in the command palette (EN + ZH). */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { apply, inject, PALETTE_SCREEN_OPEN_EVENT } from '../src/client/index.ts'
import { CommandPaletteService } from '../src/client/service.ts'
import { en, NS, zh } from '../src/client/locales.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setupPalette(options: {
  lang?: 'en' | 'zh'
  screenService?: { available?: boolean; open: ReturnType<typeof vi.fn> }
  desktopScreen?: { open: ReturnType<typeof vi.fn> }
} = {}) {
  if (options.desktopScreen !== undefined) {
    vi.stubGlobal('orsusDesktop', { protocolVersion: 1, screen: options.desktopScreen })
  }
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale(options.lang ?? 'en')
  runtime.ctx.provide('shortcuts', {
    catalog: createSnapshotStore([]),
    fixedCatalog: createSnapshotStore([]),
  } as never)
  runtime.ctx.provide('layout', { selectPanel: vi.fn(), toggleSidebar: vi.fn() } as never)
  runtime.ctx.provide('uiWorkspace', {
    sessionHierarchy: createSnapshotStore({ hidden: new Set() }),
    startSession: vi.fn(),
    openSession: vi.fn(),
    registerSearchLauncher: vi.fn(() => () => {}),
  } as never)
  if (options.screenService !== undefined) {
    runtime.ctx.provide('screenSessionEntry' as never, options.screenService as never)
  }
  await runtime.root.declare({
    'sidebar.command': { kind: 'single', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  }, () => null)
  await runtime.mount({ inject: [...inject], apply })
  return { runtime, locale }
}

describe('command-palette "Use my screen" (CU-16)', () => {
  it('omits "Use my screen" when neither desktop carrier nor screenSessionEntry service is present', async () => {
    const { runtime } = await setupPalette({ lang: 'en' })
    const service = runtime.ctx.commandPalette
    service.open({ filter: 'commands' })
    expect(service.getSnapshot().rows.some(row => row.id === 'command:use-screen')).toBe(false)
  })

  it('registers localized EN and ZH "Use my screen" commands when screenSessionEntry is provided and invokes open()', async () => {
    const open = vi.fn()
    const { runtime, locale } = await setupPalette({ lang: 'en', screenService: { available: true, open } })
    const service = runtime.ctx.commandPalette
    const events: unknown[] = []
    const listener = (event: Event) => { events.push((event as CustomEvent).detail) }
    window.addEventListener(PALETTE_SCREEN_OPEN_EVENT, listener)

    try {
      service.open({ query: 'use my screen' })
      expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['command:use-screen'])
      expect(service.getSnapshot().rows[0]?.title).toBe('Use my screen')

      await service.selectItem('command:use-screen')
      expect(open).toHaveBeenCalledWith({ source: 'palette' })
      expect(events).toEqual([{ source: 'palette' }])

      locale.setLocale('zh')
      service.open({ query: '屏幕' })
      expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['command:use-screen'])
      expect(service.getSnapshot().rows[0]?.title).toBe('使用我的屏幕')
    } finally {
      window.removeEventListener(PALETTE_SCREEN_OPEN_EVENT, listener)
    }
  })

  it('activates via desktop preload bridge and supports host.useScreen directly', async () => {
    const bridgeOpen = vi.fn()
    const { runtime } = await setupPalette({ lang: 'en', desktopScreen: { open: bridgeOpen } })
    const service = runtime.ctx.commandPalette
    service.open({ query: 'computer use' })
    expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['command:use-screen'])

    await service.selectItem('command:use-screen')
    expect(bridgeOpen).toHaveBeenCalledWith({ source: 'palette' })

    const directRuntime = await SlotTestRuntime.create()
    runtimes.push(directRuntime)
    const directLocale = new LocaleRuntime(directRuntime.ctx)
    directRuntime.ctx.provide('locale', directLocale)
    directLocale.setLocale('en')
    directRuntime.ctx.effect(() => directLocale.register(NS, { zh, en }), 'direct test dict')
    const directUseScreen = vi.fn()
    const directService = new CommandPaletteService(directRuntime.ctx, { useScreen: directUseScreen })
    directService.open({ filter: 'commands' })
    expect(directService.getSnapshot().rows.map(row => row.id)).toEqual(['command:use-screen'])
    await directService.selectItem('command:use-screen')
    expect(directUseScreen).toHaveBeenCalledTimes(1)
  })

  it('withholds "Use my screen" when screenSessionEntry is unavailable or desktop lacks screen.open, and surfaces open failures', async () => {
    vi.stubGlobal('orsusDesktop', { protocolVersion: 1 })
    const unavail = await setupPalette({ lang: 'en', screenService: { available: false, open: vi.fn() } })
    unavail.runtime.ctx.commandPalette.open({ filter: 'commands' })
    expect(unavail.runtime.ctx.commandPalette.getSnapshot().rows.some(row => row.id === 'command:use-screen')).toBe(false)
    vi.unstubAllGlobals()

    const failingOpen = vi.fn(async () => ({ opened: false }))
    const { runtime } = await setupPalette({ lang: 'en', screenService: { available: true, open: failingOpen } })
    const service = runtime.ctx.commandPalette
    service.open({ query: 'use my screen' })
    await service.selectItem('command:use-screen')
    expect(failingOpen).toHaveBeenCalledWith({ source: 'palette' })
    expect(service.getSnapshot().open).toBe(true)
    expect(service.getSnapshot().runFailed).toBe(true)
  })
})
