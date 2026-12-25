// @vitest-environment jsdom
/**
 * Ownerless-copy registrations inside the assembled web client: the five
 * seats, the `settings` dictionaries, the locale-following nav label, the
 * loopback-only document action over the real settings mirror, and recovery
 * across Loader rebuilds of the declaring chain.
 */
import { describe, expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { ok, type RemoteMock } from '@moonweaveai/orsus-remote-mock'
import type { SettingsNamespaceView } from '@moonweaveai/orsus-settings/types'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { graphFromRoster } from '@moonweaveai/orsus-client-test-runtime/src/assembly/roster.ts'
import { resolveSlotLabel } from '@moonweaveai/orsus-client-ui-slots'
import { LOCALE_SETTINGS_NAMESPACE, LocaleSettingsSchema } from '@moonweaveai/orsus-client-locale/src/locale-settings.ts'
import { inject } from '../src/client/index.ts'
import type { DeveloperToolsRowInjected } from '../src/client/DeveloperToolsRow.tsx'
import { ClientSyncNotice, type ClientSyncNoticeInjected } from '../src/client/ClientSyncNotice.tsx'
import { HostReleasePrompt, type HostReleasePromptInjected } from '../src/client/HostReleasePrompt.tsx'
import { CloseLabel, HeaderContent, TriggerContent } from '../src/client/chrome.tsx'
import { PrivacySection } from '../src/client/PrivacySection.tsx'
import { GeneralSection } from '../src/client/GeneralSection.tsx'
import { SettingsDocumentAction } from '../src/client/SettingsDocumentAction.tsx'
import type { SettingsDocumentActionInjected } from '../src/client/SettingsDocumentAction.tsx'

const SELF = '@moonweaveai/orsus-client-ui-settings-general'
const SIDEBAR = '@moonweaveai/orsus-client-ui-sidebar'
const it = createClientTest({ roster: webApp })
/** The whole roster's first boot pays the cold module transform of every plugin package. */
const COLD_BOOT_TIMEOUT_MS = 120_000
/** Dictionary namespace this plugin owns; every seat it fills declares it. */
const NS = 'settings'

/** The seats this plugin fills for a loopback browser (slot name → expected component). */
const SEATS = [
  ['settings.trigger', TriggerContent],
  ['settings.header', HeaderContent],
  ['settings.action', SettingsDocumentAction],
  ['settings.close', CloseLabel],
  ['settings.section', GeneralSection],
] as const

/** One Host view of the locale preference, including its revision fence. */
function localeView(preference: string, revision = 0): SettingsNamespaceView {
  return {
    ns: LOCALE_SETTINGS_NAMESPACE,
    // The Remote wire serializes nested Schema values before the client rehydrates them.
    schema: JSON.parse(JSON.stringify(LocaleSettingsSchema.toJSON())) as SettingsNamespaceView['schema'],
    value: { preference },
    autoGenerate: true, applies: 'live',
    secrets: [],
    revision,
  }
}

async function client(mock: RemoteMock, start: () => Promise<TestClient>, hasDocument = false) {
  const settings = mock.remote.settings
  settings.describe.mockResolvedValue(ok({ writable: true, hasDocument, namespaces: [localeView('zh')] }))
  const c = await start()
  // The locale adopts the Host preference once the describe mirror holds the document.
  await c.ctx.configForms.describe().ensure()
  return { c, settings }
}

/** This plugin's rows in a seat: the list seats also carry feature-owned rows (the product's other sections and actions). */
function ownEntries(c: TestClient, name: (typeof SEATS)[number][0]) {
  return c.ctx.slots.entries(name).filter(entry => entry.locale === NS)
}

function generalEntry(c: TestClient) {
  return ownEntries(c, 'settings.section').find(entry => entry.component === GeneralSection)!
}

function generalLabel(c: TestClient): string | undefined {
  return resolveSlotLabel(generalEntry(c).options.label)
}

function actionInjectedOf(c: TestClient): SettingsDocumentActionInjected {
  const entry = ownEntries(c, 'settings.action')[0]!
  return (entry.inject as unknown as () => SettingsDocumentActionInjected)()
}

function expectSeated(c: TestClient): void {
  for (const [name, component] of SEATS) {
    expect(ownEntries(c, name).map(entry => entry.component)).toEqual(name === 'settings.section' ? [PrivacySection, component] : [component])
  }
}

/** The page authority the `connection` plugin classifies at apply, reconfigured through the jsdom instance vitest exposes. */
function setPageUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure(settings: { url: string }): void } }).jsdom.reconfigure({ url })
}

describe('ui-settings-general apply', () => {
  it('declares the services it uses', () => {
    expect(inject).toEqual(['slots', 'locale', 'connection', 'remote', 'remote.settings', 'configForms', 'shortcuts', 'modules', 'layout'])
  })

  it('fills the five seats of the shell it declares, with the locale-following General label', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    expect(c.ctx.locale.getSnapshot().active).toBe('zh')
    expectSeated(c)
    const entry = generalEntry(c)
    expect(entry.options).toMatchObject({ id: 'general', order: 0 })
    // The nav label is a locale-following thunk; owners resolve at read time.
    expect(generalLabel(c)).toBe('通用设置')
    expect(c.ctx.slots.spec('settings.general.item')).toEqual({ kind: 'list', scope: 'root' })
    // The shared developer-tool control belongs to General; onboarding remains feature-owned.
    expect(c.ctx.slots.entries('settings.general.item').filter(row => row.locale === NS).map(row => row.options.id))
      .toEqual(['week-start', 'developer-tools', 'current-version', 'settings-file'])
    expect(c.ctx.slots.entries('settings.onboarding').filter(row => row.locale === NS)).toEqual([])
    const developerRow = c.ctx.slots.entries('settings.general.item').find(row => row.options.id === 'developer-tools')!
    const developer = (developerRow.inject as unknown as () => DeveloperToolsRowInjected)()
    expect(developer.hooks.developerTools).toBe(c.ctx.configForms.developerTools.enabled)
    expect(developer.hooks.developerTools.getSnapshot()).toBe(false)
    const setEnabled = vi.spyOn(c.ctx.configForms.developerTools, 'setEnabled').mockResolvedValue(undefined)
    await developer.setEnabled(true)
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(true)
    const { controller, hooks } = actionInjectedOf(c)
    expect(controller.store.getSnapshot().status).toBe('idle')
    expect(hooks.snapshot).toBe(controller.store)
    // Copy rides the standard locale seat: every row this plugin seats declares the namespace.
    for (const [name, component] of SEATS) {
      expect(c.ctx.slots.entries(name).find(row => row.component === component)!.locale).toBe(NS)
    }
  }, COLD_BOOT_TIMEOUT_MS)

  it('offers the notification switch only where the Inbox page is mounted', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    const rows = () => c.ctx.slots.entries('settings.general.item').filter(row => row.options.id === 'inbox-notifications')
    expect(rows()).toEqual([])
    const off = c.ctx.provide('uiCommsOpenInboxItem', () => {})
    try {
      await vi.waitFor(() => { expect(rows()).toHaveLength(1) })
    } finally {
      off()
    }
    await vi.waitFor(() => { expect(rows()).toEqual([]) })
  }, COLD_BOOT_TIMEOUT_MS)

  it('contributes the real Settings opener to an installed command palette', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    type Entry = { id: string; title: string; section: string; shortcutId: string; onSelect(): void }
    const providers = new Set<() => readonly Entry[]>()
    const entries = (): readonly Entry[] => [...providers].flatMap(provider => provider())
    const off = c.ctx.provide('commandPalette', {
      registerProvider(provider: () => readonly Entry[]) {
        providers.add(provider)
        return () => { providers.delete(provider) }
      },
    })
    try {
      const item = await vi.waitFor(() => {
        const item = entries().find(entry => entry.id === 'navigate:settings')
        if (item === undefined) throw new Error('Settings command is missing')
        return item
      })
      expect(item).toMatchObject({ id: 'navigate:settings', title: '设置', section: 'navigate', shortcutId: 'settings.jump' })
      item.onSelect()
      expect(c.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('settings')
    } finally { off() }
    await vi.waitFor(() => { expect(providers.size).toBe(0) })
  }, COLD_BOOT_TIMEOUT_MS)

  it('registers the zh/en settings dictionaries and frees the seats when its row unloads', async ({ mock, start }) => {
    const { c, settings } = await client(mock, start)
    const english = localeView('en', 1)
    settings.mutate.mockResolvedValueOnce(ok(english))
    const t = c.ctx.locale.bind(NS)
    expect(t('title')).toBe('设置')
    expect(t('connection.error')).toBe('连接异常，刷新重试')
    expect(t('connection.connecting')).toBe('重新连接中')
    expect(t('connection.connected')).toBe('连接成功')
    c.ctx.locale.setLocale('en')
    expect(t('close')).toBe('Close')
    expect(t('connection.reconnect')).toBe('Disconnected, reconnect now')
    expect(t('connection.connecting')).toBe('Reconnecting')
    await vi.waitFor(() => {
      expect(settings.mutate.mock.calls).toEqual([
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'en' }], 0],
      ])
      expect(c.ctx.configForms.describe().getSnapshot().view?.namespaces).toEqual([english])
    })
    await c.unload(SELF)
    await c.flush()
    // The (ns, locale) seats are free again — the dictionary disposer ran.
    expect(() => { c.ctx.locale.register(NS, 'zh', {})() }).not.toThrow()
    expect(() => { c.ctx.locale.register(NS, 'en', {})() }).not.toThrow()
  })

  it('the nav label thunk follows the active locale without re-registration', async ({ mock, start }) => {
    const { c, settings } = await client(mock, start)
    const english = localeView('en', 1)
    const chinese = localeView('zh', 2)
    settings.mutate.mockResolvedValueOnce(ok(english)).mockResolvedValueOnce(ok(chinese))
    const zhVersions = SEATS.map(([name]) => c.ctx.slots.getVersion(name))
    c.ctx.locale.setLocale('en')
    // No ledger churn: freshness rides the thunk (and the renderer's locale
    // subscription), not re-registration.
    SEATS.forEach(([name], i) => {
      expect(c.ctx.slots.getVersion(name)).toBe(zhVersions[i]!)
    })
    expectSeated(c)
    const privacy = ownEntries(c, 'settings.section').find(entry => entry.component === PrivacySection)
    expect(resolveSlotLabel(privacy?.options.label)).toBe('Privacy')
    expect(generalLabel(c)).toBe('General')
    await vi.waitFor(() => {
      expect(c.ctx.configForms.describe().getSnapshot().view?.namespaces).toEqual([english])
    })
    c.ctx.locale.setLocale('zh')
    expect(generalLabel(c)).toBe('通用设置')
    expect(resolveSlotLabel(privacy?.options.label)).toBe('隐私')
    await vi.waitFor(() => {
      expect(settings.mutate.mock.calls).toEqual([
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'en' }], 0],
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'zh' }], 1],
      ])
      expect(c.ctx.configForms.describe().getSnapshot().view?.namespaces).toEqual([chinese])
    })
  })

  it('reads availability from the shared mirror and follows its reconnect refresh', async ({ mock, start }) => {
    const { c } = await client(mock, start, true)
    const { controller } = actionInjectedOf(c)
    // Boot reads the document twice: the mirror's own `ensure` at apply, then
    // the `connection/reset` of the first connection. The action's load adds none.
    expect(c.mock.log.calls('settings/describe')).toHaveLength(2)
    await controller.load()
    expect(c.mock.log.calls('settings/describe')).toHaveLength(2)
    expect(controller.store.getSnapshot().status).toBe('ready')
    c.connection.reconnect()
    await c.mock.streams.opened('$events', 2)
    await vi.waitFor(() => { expect(c.mock.log.calls('settings/describe')).toHaveLength(3) })
  })

  it('keeps Host preferences off-loopback and withholds only the native document action', async ({ mock, start }) => {
    const loopbackUrl = location.href
    setPageUrl('http://198.51.100.7:3000/')
    onTestFinished(() => { setPageUrl(loopbackUrl) })
    const { c, settings } = await client(mock, start)
    expect(c.connection.isLoopback).toBe(false)
    // The stored Host locale applies off-loopback; only the native document
    // action stays loopback-only.
    expect(c.ctx.locale.getSnapshot().active).toBe('zh')
    expect(ownEntries(c, 'settings.action')).toEqual([])
    const english = localeView('en', 1)
    settings.mutate.mockResolvedValueOnce(ok(english))
    c.ctx.locale.setLocale('en')
    await vi.waitFor(() => {
      expect(settings.mutate.mock.calls).toEqual([
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'en' }], 0],
      ])
    })
    await c.unload(SELF)
    await c.flush()
    for (const [name] of SEATS) expect(ownEntries(c, name)).toEqual([])
  })

  it('updates remote locale consumers after Host commits and reconnects', async ({ mock, start }) => {
    const originalUrl = location.href
    setPageUrl('http://198.51.100.7:3000/')
    onTestFinished(() => { setPageUrl(originalUrl) })
    const { c, settings } = await client(mock, start)
    expect(c.connection.isLoopback).toBe(false)
    expect(c.ctx.locale.getSnapshot().active).toBe('zh')
    settings.describe.mockResolvedValue(ok({
      writable: true, hasDocument: false, namespaces: [localeView('en', 1)],
    }))
    await c.mock.streams.opened('$events', 1)
    c.mock.streams.push('$events', {
      type: 'emit', event: 'settings/document-updated', args: [LOCALE_SETTINGS_NAMESPACE, 1],
    })
    await vi.waitFor(() => {
      expect(c.ctx.locale.getSnapshot().active).toBe('en')
      expect(generalLabel(c)).toBe('General')
    })
    settings.describe.mockResolvedValue(ok({
      writable: true, hasDocument: false, namespaces: [localeView('zh', 2)],
    }))
    c.connection.reconnect()
    await c.mock.streams.opened('$events', 2)
    await vi.waitFor(() => {
      expect(c.ctx.locale.getSnapshot().active).toBe('zh')
      expect(generalLabel(c)).toBe('通用设置')
    })
    expect(settings.mutate).not.toHaveBeenCalled()
  })

  it('re-registers after a Loader rebuild of the declaring chain (stale disposers must not block)', async ({ mock, start }) => {
    const { c, settings } = await client(mock, start)
    const before = SEATS.map(([name]) => ownEntries(c, name)[0])
    await c.reload(SIDEBAR)
    await c.flush()
    expectSeated(c)
    SEATS.forEach(([name], index) => {
      expect(ownEntries(c, name)[0]).not.toBe(before[index])
    })
    expect(c.ctx.slots.spec('settings.general.item')).toEqual({ kind: 'list', scope: 'root' })
    expect(c.ctx.slots.entries('settings.general.item').filter(row => row.locale === NS).map(row => row.options.id))
      .toEqual(['week-start', 'developer-tools', 'current-version', 'settings-file'])
    // The recovered registrations still ride the locale path.
    const english = localeView('en', 1)
    const chinese = localeView('zh', 2)
    settings.mutate.mockResolvedValueOnce(ok(english)).mockResolvedValueOnce(ok(chinese))
    c.ctx.locale.setLocale('en')
    expect(generalLabel(c)).toBe('General')
    c.ctx.locale.setLocale('zh')
    expect(generalLabel(c)).toBe('通用设置')
    await vi.waitFor(() => {
      expect(settings.mutate.mock.calls).toEqual([
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'en' }], 0],
        [LOCALE_SETTINGS_NAMESPACE, [{ op: 'set', path: ['preference'], value: 'zh' }], 1],
      ])
      expect(c.ctx.configForms.describe().getSnapshot().view?.namespaces).toEqual([chinese])
    })
  })

  it('removes every seat and the item declaration when its row unloads', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    expect(c.ctx.slots.spec('settings.general.item')).toBeDefined()
    await c.unload(SELF)
    await c.flush()
    for (const [name] of SEATS) expect(ownEntries(c, name)).toHaveLength(0)
    expect(c.ctx.slots.entries('settings.general.item').filter(row => row.locale === NS)).toEqual([])
    expect(c.ctx.slots.spec('settings.general.item')).toBeUndefined()
  })

  it('reports page-local plugin failures in the shell overlay and logs a retry that cannot run', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    const row = c.ctx.slots.entries('shell.overlay').find(entry => entry.options.id === 'client-sync-failure')
    expect(row?.component).toBe(ClientSyncNotice)
    const { retryClient, hooks } = row!.inject!() as ClientSyncNoticeInjected
    expect(hooks.clientEntries).toBe(c.ctx.modules.entries.state)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const retry = vi.spyOn(c.ctx.modules.entries, 'retry').mockRejectedValueOnce(new Error('stopped'))
    retryClient()
    await vi.waitFor(() => { expect(error).toHaveBeenCalledWith('[settings] plugin retry failed', new Error('stopped')) })
    expect(retry).toHaveBeenCalledOnce()
  })

  it('asks about another Host release in the shell overlay and stops asking once dismissed', async ({ mock, start }) => {
    const { c } = await client(mock, start)
    const overlay = () => c.ctx.slots.entries('shell.overlay').find(row => row.options.id === 'host-release-change')
    expect(overlay()?.component).toBe(HostReleasePrompt)
    expect(overlay()?.locale).toBe(NS)
    const face = overlay()!.inject!()
    const { dismissRelease, reloadPage, hooks } = face
    if (typeof dismissRelease !== 'function' || typeof reloadPage !== 'function' || typeof hooks !== 'object' || hooks === null) {
      throw new TypeError('host-release-change inject face is incomplete')
    }
    const injected = { dismissRelease, reloadPage, hooks } as HostReleasePromptInjected
    expect(injected.hooks.releaseChange).toBe(c.ctx.modules.entries.releaseChange)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const release = { version: '2.0.0' }
    await c.ctx.modules.entries.sync({ ...graphFromRoster(webApp.rows), release })
    expect(injected.hooks.releaseChange.getSnapshot()).toEqual({ page: undefined, previous: undefined, host: release })
    expect(warn).toHaveBeenCalledOnce()
    injected.dismissRelease()
    expect(injected.hooks.releaseChange.getSnapshot()).toBeUndefined()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    onTestFinished(() => { vi.unstubAllGlobals() })
    injected.reloadPage()
    expect(reload).toHaveBeenCalledOnce()
    await c.unload(SELF)
    await c.flush()
    expect(overlay()).toBeUndefined()
  })

  it('skips polling /api/updates/status unless the Host advertises __ORSUS_HOST_UPDATE_STATUS__', async ({ mock, start }) => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ phase: 'idle', currentVersion: '0.2.0', checkedAt: '2026-12-19T00:00:00Z' }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('__ORSUS_HOST_UPDATE_STATUS__', undefined)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const { c } = await client(mock, start)
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(fetchMock.mock.calls.filter(([input]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return url === '/api/updates/status'
    })).toHaveLength(0)
    const entry = c.ctx.slots.entries('settings.general.item').find(item => item.options.id === 'current-version')
    const injected = entry?.inject?.() as { checkUpdate?: unknown } | undefined
    expect(injected?.checkUpdate).toBeUndefined()
  })

  it('polls /api/updates/status when the Host advertises __ORSUS_HOST_UPDATE_STATUS__', async ({ mock, start }) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === '/api/updates/check') throw new Error('network down')
      return Response.json({ phase: 'idle', currentVersion: '0.2.0', checkedAt: '2026-12-19T00:00:00Z' })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('__ORSUS_HOST_UPDATE_STATUS__', true)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const { c } = await client(mock, start)
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/updates/status', expect.objectContaining({ method: 'GET' }))
    })
    const entry = c.ctx.slots.entries('settings.general.item').find(item => item.options.id === 'current-version')
    const injected = entry?.inject?.() as {
      checkUpdate?: () => void
      hooks: { hostUpdate: { getSnapshot(): { checked?: boolean; failed: boolean; failure?: string } } }
    }
    expect(injected.hooks.hostUpdate.getSnapshot().checked).toBe(false)
    injected.checkUpdate?.()
    await vi.waitFor(() => {
      expect(injected.hooks.hostUpdate.getSnapshot()).toMatchObject({ failed: true, failure: 'check-network', checked: false })
    })
  })
})
