// @vitest-environment jsdom
/** Member Appearance wiring in the client plugin: Remote port mapping, theme application, host row retirement, effects, and retraction. */
import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { TestRemote, stubConfigForm } from '@moonweaveai/orsus-client-test-runtime'
import { apply, inject, ThemeRuntime, type ThemeSettings } from '@moonweaveai/orsus-client-ui-theme/client'
import { AppearanceRow } from '../src/client/AppearanceRow.tsx'
import { AppearanceSection, type AppearanceEffects, type HostAppearance } from '../src/client/AppearanceSection.tsx'
import type { createAppearanceRowStore } from '../src/client/settings-store.ts'
import type { MemberAppearanceService } from '../src/client/member-service.ts'
import { DEFAULT_APPEARANCE, MEMBER_APPEARANCE_CACHE_KEY } from '../src/member-appearance.ts'
import { contrastRatio, DEFAULT_THEME_SPEC, type HexColor } from '../src/theme-spec.ts'

afterEach(() => {
  for (const name of [...document.body.getAttributeNames()]) document.body.removeAttribute(name)
  document.body.removeAttribute('data-ds-boot-accent')
  delete document.documentElement.dataset.dsThemeSource
  localStorage.clear()
  vi.restoreAllMocks()
})

type Answer = { ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }
const good = (value: unknown): Answer => ({ ok: true, value })
const wireView = (revision: number, over: Record<string, unknown> = {}) => ({
  revision, appearance: { ...DEFAULT_APPEARANCE, mode: 'dark' }, themes: [], ...over,
})
const SECTION: ThemeSettings = {
  preference: 'system', density: 'default', accent: 'indigo', fontSize: 14, codeFontSize: 11, terminalFontSize: 13,
  textFontFamily: '', codeFontFamily: '', terminalFontFamily: '',
}

type MountOptions = { desktop?: boolean; get?: () => Promise<Answer>; host?: ReturnType<typeof stubConfigForm<ThemeSettings>> }

async function mount(options: MountOptions = {}) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  if (options.desktop !== undefined) ctx.provide('shortcuts', { runtime: options.desktop ? 'desktop' : 'web' } as never)
  const host = options.host ?? stubConfigForm<ThemeSettings>()
  ctx.provide('configForms', { get: () => host.scope } as never)
  const memberPreferences = {
    get: vi.fn<() => Promise<Answer>>(options.get ?? (async () => good(wireView(1)))),
    update: vi.fn<(patch: unknown, revision: number) => Promise<Answer>>(async (_patch, revision) => good(wireView(revision + 1))),
    reset: vi.fn<(revision: number) => Promise<Answer>>(async revision => good(wireView(revision + 1))),
    saveTheme: vi.fn<(input: { name: string; spec: unknown }, revision: number) => Promise<Answer>>(async (input, revision) => good({
      theme: { id: 'custom:saved', name: input.name, spec: input.spec },
      view: wireView(revision + 1, { themes: [{ id: 'custom:saved', name: input.name, spec: input.spec }] }),
    })),
    deleteTheme: vi.fn<(id: string, revision: number) => Promise<Answer>>(async (_id, revision) => good(wireView(revision + 1))),
  }
  const remote = new TestRemote(ctx, { memberPreferences })
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'settings.general.item': { kind: 'list', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
  } } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const section = () => slots.entries('settings.section').find(entry => entry.component === AppearanceSection)!
  const face = () => (section().inject as never as () => {
    service: MemberAppearanceService
    effects: AppearanceEffects
    host: HostAppearance
  })()
  return { ctx, slots, remote, memberPreferences, fiber, host, theme: ctx.get('theme') as ThemeRuntime, section, face }
}

describe('member Appearance install', () => {
  it('applies the loaded preferences to the theme service and retires the Host rows once', async () => {
    const apply = vi.spyOn(ThemeRuntime.prototype, 'applyMember')
    const m = await mount({ get: async () => good(wireView(1, { themes: [
      { id: 'custom:ok', name: 'Fine', spec: DEFAULT_THEME_SPEC }, { id: 'custom:old', name: 'Old', spec: { v: 9 } },
    ] })) })
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    expect(m.slots.entries('settings.general.item')).toHaveLength(0)
    const ids = m.theme.getTheme().themes.map(entry => entry.id)
    expect(ids).toContain('custom:ok')
    expect(ids).not.toContain('custom:old')
    expect(m.section().options).toMatchObject({ id: 'appearance', order: -5 })
    expect((m.section().options as never as { label: () => string }).label()).toBeTruthy()
    m.memberPreferences.update.mockResolvedValueOnce(good(wireView(2, { appearance: { ...DEFAULT_APPEARANCE, mode: 'dark', density: 'compact' } })))
    await m.face().service.update({ density: 'compact' })
    expect(m.theme.getTheme().appearance?.density).toBe('compact')
    apply.mock.lastCall?.[2]?.(16)
    await vi.waitFor(() => {
      expect(m.memberPreferences.update).toHaveBeenLastCalledWith({ appearance: { typography: { baseSize: 16 } } }, 2)
    })
  })

  it('reads again when the Host-wide appearance changes, only for a member who has stored nothing', async () => {
    const host = stubConfigForm<ThemeSettings>()
    const m = await mount({ host, get: async () => good(wireView(0)) })
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    m.memberPreferences.get.mockResolvedValue(good(wireView(0, { appearance: { ...DEFAULT_APPEARANCE, mode: 'light' } })))
    host.publish({ status: 'ready', value: { ...SECTION, preference: 'light' } })
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('light') })
    m.memberPreferences.get.mockResolvedValue(good(wireView(1)))
    m.remote.emit('member-preferences/changed', [{ revision: 1 }])
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    const reads = m.memberPreferences.get.mock.calls.length
    host.publish({ status: 'ready', value: { ...SECTION, preference: 'system' } })
    expect(m.memberPreferences.get).toHaveBeenCalledTimes(reads)
    expect(m.theme.getTheme().preference).toBe('dark')
  })

  it('reloads on a change from another window and returns to Host settings on dispose', async () => {
    const m = await mount()
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    m.remote.emit('member-preferences/changed', [{ revision: 5 }])
    await vi.waitFor(() => { expect(m.memberPreferences.get).toHaveBeenCalledTimes(2) })
    await m.fiber.dispose()
    expect(m.theme.getTheme().preference).toBe('system')
  })

  it('starts with the appearance of the last visit, then follows the Host answer and keeps it for the next start', async () => {
    localStorage.setItem(MEMBER_APPEARANCE_CACHE_KEY, JSON.stringify({
      appearance: { ...DEFAULT_APPEARANCE, mode: 'dark', density: 'compact' },
      themes: [{ id: 'custom:ok', name: 'Fine', spec: DEFAULT_THEME_SPEC }],
    }))
    const answer = Promise.withResolvers<Answer>()
    const m = await mount({ get: () => answer.promise })
    expect(m.theme.getTheme()).toMatchObject({ preference: 'dark', appearance: { density: 'compact' } })
    expect(m.theme.getTheme().themes.map(entry => entry.id)).toContain('custom:ok')
    answer.resolve(good(wireView(1, { appearance: { ...DEFAULT_APPEARANCE, mode: 'light' } })))
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('light') })
    expect(JSON.parse(localStorage.getItem(MEMBER_APPEARANCE_CACHE_KEY)!)).toMatchObject({ appearance: { mode: 'light' }, themes: [] })
  })

  it('returns to the Host settings and forgets the last visit when the Host serves no preferences', async () => {
    localStorage.setItem(MEMBER_APPEARANCE_CACHE_KEY, JSON.stringify({ appearance: { ...DEFAULT_APPEARANCE, mode: 'dark' } }))
    const m = await mount({ get: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'down' } }) })
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('system') })
    expect(localStorage.getItem(MEMBER_APPEARANCE_CACHE_KEY)).toBeNull()
  })

  it('starts with the Host settings when browser storage is damaged or blocked', async () => {
    localStorage.setItem(MEMBER_APPEARANCE_CACHE_KEY, '{')
    expect((await mount({ get: () => new Promise(() => {}) })).theme.getTheme().preference).toBe('system')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const m = await mount()
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
  })

  it('keeps the Host rows while the preferences are unavailable', async () => {
    const m = await mount({ get: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'down' } }) })
    await vi.waitFor(() => { expect(m.face().service.getSnapshot().status).toBe('unavailable') })
    expect(m.slots.entries('settings.general.item').some(entry => entry.component === AppearanceRow)).toBe(true)
  })

  it('maps writes through the Remote and keeps the saved theme or falls back to the submitted spec', async () => {
    const m = await mount()
    await vi.waitFor(() => { expect(m.face().service.getSnapshot().status).toBe('ready') })
    const { service } = m.face()
    await service.reset()
    expect(m.memberPreferences.reset).toHaveBeenCalledWith(1)
    expect(await service.saveTheme({ name: 'Kept', spec: DEFAULT_THEME_SPEC }))
      .toEqual({ theme: { id: 'custom:saved', name: 'Kept', spec: DEFAULT_THEME_SPEC } })
    m.memberPreferences.saveTheme.mockResolvedValueOnce(good({ theme: { id: 'custom:x', name: 'Elsewhere', spec: {} }, view: wireView(9) }))
    expect(await service.saveTheme({ name: 'Elsewhere', spec: DEFAULT_THEME_SPEC }))
      .toEqual({ theme: { id: 'custom:x', name: 'Elsewhere', spec: DEFAULT_THEME_SPEC } })
    expect(await service.deleteTheme('custom:saved')).toBeUndefined()
    expect(m.memberPreferences.deleteTheme).toHaveBeenCalledWith('custom:saved', 9)
  })

  it('reports a refused or thrown Remote call as a refusal message', async () => {
    const m = await mount()
    await vi.waitFor(() => { expect(m.face().service.getSnapshot().status).toBe('ready') })
    const { service } = m.face()
    m.memberPreferences.deleteTheme.mockResolvedValueOnce({ ok: false, error: { code: 'member-preferences/missing', message: 'gone' } })
    expect(await service.deleteTheme('custom:a')).toBe('gone')
    m.memberPreferences.deleteTheme.mockRejectedValueOnce(new Error('socket closed'))
    expect(await service.deleteTheme('custom:a')).toBe('socket closed')
    m.memberPreferences.deleteTheme.mockRejectedValueOnce('plain failure')
    expect(await service.deleteTheme('custom:a')).toBe('plain failure')
  })

  it('offers the translucent sidebar only on desktop', async () => {
    expect((await mount({ desktop: true })).face().effects.translucentSidebar).toBe(true)
    expect((await mount({ desktop: false })).face().effects.translucentSidebar).toBe(false)
    expect((await mount()).face().effects.translucentSidebar).toBe(false)
  })

  it('copies text to the clipboard and downloads a theme file', async () => {
    const { effects } = (await mount()).face()
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    expect(await effects.copyText('shared')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('shared')
    const create = vi.fn(() => 'blob:theme')
    const revoke = vi.fn()
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    effects.downloadText('Day.theme.json', '{}')
    expect(click).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:theme')
  })

  it('routes the Host row density and accent through the theme service', async () => {
    const host = stubConfigForm<ThemeSettings>()
    host.publish({ status: 'ready', value: SECTION, writable: true, revision: 1 })
    const m = await mount({ host, get: async () => ({ ok: false, error: { code: 'gateway/internal', message: 'down' } }) })
    const entry = m.slots.entries('settings.general.item').find(e => e.component === AppearanceRow)!
    const instance = (entry.store as ReturnType<typeof createAppearanceRowStore>).create()
    const row = (entry.inject as never as (actions: typeof instance.actions) => { setDensity: (d: 'compact') => void; setAccent: (a: 'rose') => void })(instance.actions)
    row.setDensity('compact')
    row.setAccent('rose')
    expect(m.theme.getTheme().appearance).toMatchObject({ density: 'compact', accent: 'rose' })
  })
})

describe('member Appearance install ordering', () => {
  it('waits for the asynchronously mounted memberPreferences namespace instead of reading it before it exists', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    ctx.provide('locale', new LocaleRuntime(ctx))
    const host = stubConfigForm<ThemeSettings>()
    ctx.provide('configForms', { get: () => host.scope } as never)
    const get = vi.fn(async () => good(wireView(1)))
    const remote = new TestRemote(ctx)
    const fiber = ctx.plugin({ inject: [...inject], apply })
    await Promise.resolve()
    expect(ctx.get('theme')).toBeUndefined()
    remote.provideNamespaces({ memberPreferences: { get } })
    await fiber.await()
    expect(ctx.get('theme')).toBeDefined()
    await vi.waitFor(() => { expect(get).toHaveBeenCalledOnce() })
  })
})

describe('ThemeRuntime member edges', () => {
  it('reads the boot preference left on the document', () => {
    document.body.dataset.dsBootAccent = 'rose'
    document.body.dataset.dsBootDensity = 'compact'
    document.documentElement.dataset.dsThemeSource = 'dark'
    const theme = new ThemeRuntime(new Context(), stubConfigForm<ThemeSettings>().scope)
    expect(theme.getTheme().preference).toBe('dark')
    delete document.body.dataset.dsBootAccent
    delete document.body.dataset.dsBootDensity
  })

  it('survives a rejected Host write of density and accent', async () => {
    const host = stubConfigForm<ThemeSettings>()
    host.publish({ status: 'ready', value: SECTION, writable: true, revision: 1 })
    host.set.mockRejectedValue(new Error('offline'))
    const theme = new ThemeRuntime(new Context(), host.scope)
    theme.setDensity('compact')
    void theme.setAccent('teal')
    await vi.waitFor(() => { expect(host.set).toHaveBeenCalledTimes(2) })
    expect(theme.getTheme().appearance).toBeDefined()
  })

  it('resolves the dark slot when the system prefers dark in system mode', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('dark'), addEventListener: () => {}, removeEventListener: () => {} }))
    const theme = new ThemeRuntime(new Context(), stubConfigForm<ThemeSettings>().scope)
    theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'system', darkThemeId: 'onyx' }, [])
    expect(theme.getTheme().active.id).toBe('onyx')
    vi.unstubAllGlobals()
  })

  it('follows the system for a member on system mode although the Host preference is fixed', () => {
    let dark = false
    let flip = (): void => {}
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query.includes('color-scheme') && dark },
      addEventListener: (_name: string, listener: () => void) => { if (query.includes('color-scheme')) flip = listener },
      removeEventListener: () => {},
    }))
    const host = stubConfigForm<ThemeSettings>()
    host.publish({ status: 'ready', value: { ...SECTION, preference: 'light' }, writable: true, revision: 1 })
    const theme = new ThemeRuntime(new Context(), host.scope)
    dark = true
    flip()
    expect(theme.getTheme().active.id).toBe('light')
    dark = false
    theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'system' }, [])
    expect(theme.getTheme().active.colorScheme).toBe('light')
    dark = true
    flip()
    expect(theme.getTheme().active.colorScheme).toBe('dark')
    vi.unstubAllGlobals()
  })

  it('falls back to the built-in dark theme when the dark slot names a missing theme', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('dark'), addEventListener: () => {}, removeEventListener: () => {} }))
    const theme = new ThemeRuntime(new Context(), stubConfigForm<ThemeSettings>().scope)
    theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'system', darkThemeId: 'custom:gone' }, [])
    expect(theme.getTheme().active.id).toBe('dark')
    vi.unstubAllGlobals()
  })

  it('honors a reduce-motion media query when applying member motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }))
    const theme = new ThemeRuntime(new Context(), stubConfigForm<ThemeSettings>().scope)
    theme.applyMember({ ...DEFAULT_APPEARANCE, motion: 'system' }, [])
    expect(document.body.getAttribute('data-reduce-motion')).toBe('true')
    vi.unstubAllGlobals()
  })
})

describe('member Appearance with Host-stored fields', () => {
  const ready = async (writable = true) => {
    const host = stubConfigForm<ThemeSettings>()
    const m = await mount({ host })
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    host.publish({ status: 'ready', value: SECTION, writable, revision: 1 })
    return { ...m, fields: m.face().host }
  }

  it('adopts accent and fonts from the Host beside the member preferences', async () => {
    const m = await ready()
    const seen = vi.fn()
    const stop = m.fields.subscribe(seen)
    expect(m.fields.access()).toBe('writable')
    m.host.publish({ value: { ...SECTION, accent: 'teal', textFontFamily: 'Iosevka', terminalFontFamily: 'Menlo', codeFontSize: 15 } })
    expect(seen).toHaveBeenCalled()
    expect(m.fields.getSnapshot()).toMatchObject({
      appearance: { accent: 'teal', writable: true }, fontSizes: { code: 15 }, fontFamilies: { text: '"Iosevka"', terminal: '"Menlo"' },
    })
    expect(m.fields.textFontList()).toBe('"Iosevka"')
    stop()
  })

  it('refits the accent to a generated theme and leaves it to the stylesheet on the built-in themes', async () => {
    const m = await ready()
    m.theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'light', lightThemeId: 'paper' }, [])
    const own = m.theme.getTheme().active.tokens['--dsw-accent']
    await m.fields.setAccent('rose')
    m.host.publish({ value: { ...SECTION, accent: 'rose' } })
    const tokens = m.theme.getTheme().active.tokens
    expect(tokens['--dsw-accent']).not.toBe(own)
    expect(contrastRatio(tokens['--dsw-accent-text'] as HexColor, tokens['--dsw-bg-canvas'] as HexColor)).toBeGreaterThanOrEqual(4.5)
    m.theme.applyMember({ ...DEFAULT_APPEARANCE, mode: 'light' }, [])
    expect(m.theme.getTheme().active.tokens['--dsw-accent']).toBeUndefined()
  })

  it('lets a text font list precede the interface font and falls back to it when emptied', async () => {
    const m = await ready()
    m.theme.applyMember({ ...DEFAULT_APPEARANCE, typography: { ...DEFAULT_APPEARANCE.typography, uiFont: 'serif' } }, [])
    const serif = m.theme.getTheme().fontFamilies.text
    expect(serif).toContain('serif')
    await m.fields.setFontFamily('text', 'Iosevka')
    expect(m.host.set).toHaveBeenLastCalledWith('textFontFamily', '"Iosevka"')
    expect(m.fields.textFontList()).toBe('')
    m.host.publish({ value: { ...SECTION, textFontFamily: 'Iosevka' } })
    expect(m.theme.getTheme().fontFamilies.text).toBe('"Iosevka"')
    m.host.publish({ value: SECTION })
    expect(m.theme.getTheme().fontFamilies.text).toBe(serif)
  })

  it('restores every Host field in one write', async () => {
    const m = await ready()
    await expect(m.fields.reset()).resolves.toBe(true)
    expect(m.host.mutate).toHaveBeenLastCalledWith([
      { op: 'set', path: ['accent'], value: 'indigo' },
      { op: 'set', path: ['codeFontSize'], value: 11 },
      { op: 'set', path: ['terminalFontSize'], value: 13 },
      { op: 'set', path: ['textFontFamily'], value: '' },
      { op: 'set', path: ['terminalFontFamily'], value: '' },
    ])
  })

  it('refuses accent and reset on a read-only Host and reports a failed write', async () => {
    const m = await ready(false)
    expect(m.fields.access()).toBe('readonly')
    await expect(m.fields.setAccent('teal')).resolves.toBe(false)
    await expect(m.fields.reset()).resolves.toBe(false)
    expect(m.host.set).not.toHaveBeenCalled()
    expect(m.host.mutate).not.toHaveBeenCalled()
    m.host.set.mockRejectedValueOnce(new Error('down'))
    await expect(m.fields.setFontSize('code', 16)).resolves.toBe(false)
  })
})
