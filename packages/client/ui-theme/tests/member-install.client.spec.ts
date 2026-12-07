// @vitest-environment jsdom
/** Member Appearance wiring in the client plugin: Remote port mapping, theme application, host row retirement, effects, and retraction. */
import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { TestRemote, stubConfigForm } from '@moonweaveai/cantilune-client-test-runtime'
import { apply, inject, ThemeRuntime, type ThemeSettings } from '@moonweaveai/cantilune-client-ui-theme/client'
import { AppearanceRow } from '../src/client/AppearanceRow.tsx'
import { AppearanceSection, type AppearanceEffects } from '../src/client/AppearanceSection.tsx'
import type { createAppearanceRowStore } from '../src/client/settings-store.ts'
import type { MemberAppearanceService } from '../src/client/member-service.ts'
import { DEFAULT_APPEARANCE } from '../src/member-appearance.ts'
import { DEFAULT_THEME_SPEC } from '../src/theme-spec.ts'

afterEach(() => {
  for (const name of [...document.body.getAttributeNames()]) document.body.removeAttribute(name)
  document.body.removeAttribute('data-ds-boot-accent')
  delete document.documentElement.dataset.dsThemeSource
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
  const face = () => (section().inject as never as () => { service: MemberAppearanceService; effects: AppearanceEffects })()
  return { ctx, slots, remote, memberPreferences, fiber, host, theme: ctx.get('theme') as ThemeRuntime, section, face }
}

describe('member Appearance install', () => {
  it('applies the loaded preferences to the theme service and retires the Host rows once', async () => {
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
  })

  it('reloads on a change from another window and returns to Host settings on dispose', async () => {
    const m = await mount()
    await vi.waitFor(() => { expect(m.theme.getTheme().preference).toBe('dark') })
    m.remote.emit('member-preferences/changed', [{ revision: 5 }])
    await vi.waitFor(() => { expect(m.memberPreferences.get).toHaveBeenCalledTimes(2) })
    await m.fiber.dispose()
    expect(m.theme.getTheme().preference).toBe('system')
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
    theme.setAccent('teal')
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
