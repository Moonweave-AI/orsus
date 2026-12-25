// @vitest-environment jsdom

import ShortcutsService from '../../shortcuts/src/client/index.ts'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { Context, type Fiber } from '@moonweaveai/cordis'
import { stubConfigForm } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SlotRendererHost } from '@moonweaveai/orsus-client-ui-slots'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { apply as themeApply, inject as themeInject, ThemeRuntime } from '@moonweaveai/orsus-client-ui-theme/client'
import { apply, inject, LayoutController } from '@moonweaveai/orsus-client-ui-layout/client'
import { apply as nodeApply } from '@moonweaveai/orsus-client-ui-layout'
import type { MainPanelId } from '../src/client/service.ts'
import type { PeekId, PeekKind } from '../src/client/side-peek.ts'
import type { createLayoutStore } from '../src/client/stores.ts'

const owners = new Set<Fiber>()
let originalRootStyle: string | null
let originalBodyStyle: string | null
let originalDarkTheme: string | null
let originalThemeMetadata: Element[]

beforeEach(() => {
  originalRootStyle = document.documentElement.getAttribute('style')
  originalBodyStyle = document.body.getAttribute('style')
  originalDarkTheme = document.body.getAttribute('data-ds-dark-theme')
  originalThemeMetadata = [...document.head.querySelectorAll('meta[name="theme-color"]')]
  originalThemeMetadata.forEach((node) => { node.remove() })
  vi.stubGlobal('innerWidth', 1920)
})

afterEach(async () => {
  try {
    for (const owner of owners) await owner.dispose()
  } finally {
    owners.clear()
    restoreAttribute(document.documentElement, 'style', originalRootStyle)
    restoreAttribute(document.body, 'style', originalBodyStyle)
    restoreAttribute(document.body, 'data-ds-dark-theme', originalDarkTheme)
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((node) => { node.remove() })
    document.head.append(...originalThemeMetadata)
    vi.unstubAllGlobals()
  }
})

function restoreAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name)
  else element.setAttribute(name, value)
}

async function bench(sessionServices = true) {
  const root = new Context()
  let ctx: Context | undefined
  const owner = root.plugin((ownedContext: Context) => { ctx = ownedContext })
  owners.add(owner)
  await owner.await()
  if (ctx === undefined) throw new Error('the fixture owner did not activate')
  const slotsFiber = ctx.plugin(SlotRegistry)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('connection', { state: createSnapshotStore('connected'), reconnect: vi.fn() })
  // The registration consumes the providers' lifetime; these tests never render Session hooks.
  if (sessionServices) {
    ctx.provide('sessions', {} as never)
    ctx.provide('uiSession', {} as never)
  }
  await ctx.plugin(ShortcutsService).await()
  // ui-theme's Appearance row binds a durable scope through these two.
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('remote.memberPreferences', { get: async () => ({}), set: async () => ({}) } as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  await ctx.plugin({ inject: themeInject, apply: themeApply }).await()
  await slotsFiber.await()
  const slots = ctx.get('slots') as SlotRegistry
  let host: SlotRendererHost | undefined
  slots.install({ renderRoot: (value) => { host = value; return null } })
  const rendererHost = (): SlotRendererHost => {
    slots.renderSlot('root', {})
    if (host === undefined) throw new Error('the root renderer did not receive its host')
    return host
  }
  return { ctx, slots, rendererHost }
}

describe('ui-layout client apply', () => {
  it('withdraws and restores its root registration with the Session providers', async () => {
    const { ctx, slots } = await bench(false)
    const provide = (scope: Context): void => {
      scope.provide('sessions', {} as never)
      scope.provide('uiSession', {} as never)
    }
    const providers = ctx.plugin(provide)
    await providers.await()
    const layout = ctx.plugin({ inject: [...inject], apply })
    await layout.await()
    expect(slots.entries('root')).toHaveLength(1)
    await providers.dispose()
    expect(slots.entries('root')).toHaveLength(0)
    const replacement = ctx.plugin(provide)
    await replacement.await()
    await layout.await()
    expect(slots.entries('root')).toHaveLength(1)
  })

  it('declares its service dependencies', () => {
    expect(inject).toEqual(['slots', 'theme', 'locale', 'shortcuts', 'sessions', 'uiSession', 'connection'])
  })

  it.each(['MacIntel', 'Win32'])('binds the sidebar toggle to Mod+Backslash in %s Web windows', async (device) => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(device)
    const { ctx } = await bench()
    await ctx.plugin({ inject: [...inject], apply }).await()
    const row = ctx.get('shortcuts')!.catalog.getSnapshot().find(entry => entry.id === 'sidebar.left.toggle')
    expect(row?.binding).toMatchObject({ code: 'Backslash', modifiers: [device === 'MacIntel' ? 'meta' : 'control'] })
    vi.restoreAllMocks()
  })

  it('provides ctx.layout and declares the root-scoped frame slots', async () => {
    const { ctx, slots } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    expect(ctx.get('layout')).toBeInstanceOf(LayoutController)
    expect(slots.entries('root')).toHaveLength(1)
    expect(slots.spec('sidebar')).toEqual({ kind: 'single', scope: 'root' })
    expect(slots.spec('main')).toEqual({ kind: 'keyed', scope: 'root' })
    expect(slots.spec('rightbar')).toEqual({ kind: 'single', scope: 'root' })
    expect(slots.spec('shell.bottom')).toEqual({ kind: 'single', scope: 'root' })
    expect(slots.spec('shell.overlay')).toEqual({ kind: 'list', scope: 'root' })
    expect(slots.spec('shell.leading')).toEqual({ kind: 'single', scope: 'root' })
  })

  it('shares a pre-created instance between service actions, root rendering, and panelInfo', async () => {
    const { ctx, slots, rendererHost } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const entry = slots.entries('root')[0]!
    expect(entry.inject).toBeDefined()
    const handle = entry.store as ReturnType<typeof createLayoutStore>
    const instance = handle.create()
    expect(handle.create()).toBe(instance)
    const layout = ctx.get('layout') as LayoutController
    expect(() => { layout.selectPanel('missing' as MainPanelId) }).toThrow('main panel "missing" is not registered')
    layout.toggleSidebar()
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(0)
    const host = rendererHost()
    expect(host.storeOf(entry, undefined)).toBe(instance)
    const panelInfo = host.root.getSnapshot().hooks.panelInfo!
    expect(panelInfo).toBe(layout.panelInfo)
    const collapsedSnapshot = panelInfo.getSnapshot()
    expect(collapsedSnapshot).toEqual({ activePanelId: null, sidebarCollapsed: true })
    expect(panelInfo.getSnapshot()).toBe(collapsedSnapshot)
    const panelId = 'panel-a' as MainPanelId
    const disposePanel = slots.register({ name: 'main', key: panelId }, () => null)
    layout.selectPanel(panelId)
    expect(panelInfo.getSnapshot()).toEqual({ activePanelId: panelId, sidebarCollapsed: true })
    const trail = ctx.get('navigationTrail')
    if (trail === undefined) throw new Error('the layout did not provide navigation history')
    trail.visit({ id: 'panel-a', label: 'Panel A', restore: () => { layout.selectPanel(panelId) } })
    // A plugin reload withdraws the page and offers it again; the page stays in front.
    disposePanel()
    const disposeReloaded = slots.register({ name: 'main', key: panelId }, () => null)
    await new Promise((resolve) => { setTimeout(resolve, 700) })
    expect(panelInfo.getSnapshot()).toEqual({ activePanelId: panelId, sidebarCollapsed: true })
    expect(trail.getSnapshot()).toHaveLength(1)
    disposeReloaded()
    await vi.waitFor(() => { expect(panelInfo.getSnapshot()).toEqual({ activePanelId: null, sidebarCollapsed: true }) })
    expect(trail.getSnapshot()).toEqual([])
    expect(() => { layout.selectPanel(panelId) }).toThrow('main panel "panel-a" is not registered')
    expect(instance.getSnapshot().layoutInfo.sidebar).toBe(0)
    const pending = layout.beginNavigation()
    await fiber.dispose()
    expect(pending.aborted).toBe(true)
  })

  it('provides the shell services and closes the peek on navigation and body removal, not on reconnect', async () => {
    const { ctx, slots, rendererHost } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const layout = ctx.get('layout') as LayoutController
    const sidePeek = ctx.get('sidePeek')!
    const rightPanel = ctx.get('rightPanel')!
    const breadcrumbs = ctx.get('breadcrumbs')!
    expect(slots.spec('shell.peek')).toEqual({ kind: 'keyed', scope: 'root' })
    const entry = slots.entries('root')[0]!
    const injected = (entry.inject as () => {
      hooks: { breadcrumbs: { getSnapshot(): unknown }; sidePeek: { getSnapshot(): { depth: number } } }
      rightPanelHost: { occupied(): boolean; claim(close: () => boolean): (() => void) | undefined }
      backPeek(): boolean
      closePeek(): boolean
      expandPeek(): Promise<void>
      guardPeek(close: () => boolean): () => void
    })()
    expect(rendererHost().storeOf(entry, undefined)).toBeDefined()
    const depth = (): number => injected.hooks.sidePeek.getSnapshot().depth

    const crumbs = createSnapshotStore([{ id: 'sessions', label: 'Work sessions' }])
    const disposeCrumbs = breadcrumbs.register(null, crumbs)
    expect(injected.hooks.breadcrumbs.getSnapshot()).toBe(crumbs.getSnapshot())
    disposeCrumbs()

    expect(injected.rightPanelHost.occupied()).toBe(false)
    const release = injected.rightPanelHost.claim(() => true)!
    expect(rightPanel.holder()).toBe('sheet')
    expect(injected.rightPanelHost.occupied()).toBe(true)
    release()

    const kind = 'task' as PeekKind
    const target = { kind, id: 'one' as PeekId }
    const other = { kind, id: 'two' as PeekId }
    sidePeek.register(kind, { crumbs: () => createSnapshotStore([]), expand: () => {} })
    expect(() => sidePeek.open(target)).toThrow('needs a definition and a shell.peek body')
    const disposeBody = slots.register({ name: 'shell.peek', key: kind }, () => null)
    sidePeek.open(target)
    sidePeek.open(other)
    expect(injected.backPeek()).toBe(true)
    expect(depth()).toBe(1)
    const unguard = injected.guardPeek(() => false)
    expect(injected.closePeek()).toBe(false)
    unguard()
    await injected.expandPeek()
    expect(depth()).toBe(0)

    sidePeek.register('page' as PeekKind, {
      crumbs: () => createSnapshotStore([]),
      expand: async () => {
        layout.selectPanel(null)
        throw new Error('no page')
      },
    })
    const disposePage = slots.register({ name: 'shell.peek', key: 'page' as PeekKind }, () => null)
    sidePeek.open({ kind: 'page' as PeekKind, id: 'one' as PeekId })
    await expect(injected.expandPeek()).rejects.toThrow('no page')
    expect(depth()).toBe(1)
    injected.closePeek()
    disposePage()

    sidePeek.open(target)
    layout.selectPanel(null)
    expect(depth()).toBe(0)
    sidePeek.open(target)
    layout.beginNavigation()
    expect(depth()).toBe(0)
    sidePeek.open(target)
    // Every established generation resets, also a reconnect as the same identity; drafts stay.
    ctx.emit('connection/reset')
    expect(depth()).toBe(1)
    const keepDraft = injected.guardPeek(() => false)
    ctx.emit('connection/reset')
    expect(depth()).toBe(1)
    keepDraft()
    disposeBody()
    await vi.waitFor(() => { expect(depth()).toBe(0) })

    slots.register({ name: 'shell.peek', key: kind }, () => null)
    sidePeek.open(target)
    await fiber.dispose()
    expect(depth()).toBe(0)
    expect(ctx.get('sidePeek')).toBeUndefined()
    expect(ctx.get('rightPanel')).toBeUndefined()
    expect(ctx.get('breadcrumbs')).toBeUndefined()
  })

  it('theme presenter applies the initial snapshot, follows theme/change, and unwinds on dispose', async () => {
    const { ctx } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    // Initial getter application: jsdom has no matchMedia, system resolves light.
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    const themeColorMeta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    expect(themeColorMeta).not.toBeNull()
    const theme = ctx.get('theme') as ThemeRuntime
    theme.setTheme('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(true)
    expect(document.head.querySelector('meta[name="theme-color"]')).toBe(themeColorMeta)
    await fiber.dispose()
    expect(document.documentElement.style.colorScheme).toBe('')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
    expect(themeColorMeta?.isConnected).toBe(false)
    // Listener is off: further theme changes no longer reach the document.
    theme.setTheme('light')
    theme.setTheme('dark')
    expect(document.documentElement.style.colorScheme).toBe('')
    expect(document.body.hasAttribute('data-ds-dark-theme')).toBe(false)
  })

  it('teardown unwinds the service, the root registration, and the child declarations', async () => {
    const { ctx, slots, rendererHost } = await bench()
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    const host = rendererHost()
    expect(host.root.getSnapshot().hooks.panelInfo).toBeDefined()
    await fiber.dispose()
    expect(ctx.get('layout')).toBeUndefined()
    expect(slots.entries('root')).toHaveLength(0)
    expect(slots.spec('sidebar')).toBeUndefined()
    expect(slots.spec('main')).toBeUndefined()
    expect(slots.spec('rightbar')).toBeUndefined()
    expect(slots.spec('shell.bottom')).toBeUndefined()
    expect(slots.spec('shell.overlay')).toBeUndefined()
    expect(slots.spec('shell.leading')).toBeUndefined()
    expect(slots.spec('shell.peek')).toBeUndefined()
    expect(host.root.getSnapshot().hooks.panelInfo).toBeUndefined()
    // The built-in root declaration survives entry teardown (renderer-owned).
    expect(slots.spec('root')).toEqual({ kind: 'single', scope: 'root' })
  })
})

describe('node half', () => {
  it('node apply is an intentional no-op (loader-managed lifecycle only)', () => {
    nodeApply()
    expect(true).toBe(true) // reaching here without throw is the contract
  })
})
