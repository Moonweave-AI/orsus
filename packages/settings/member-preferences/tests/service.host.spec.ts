import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, DEFAULT_PROFILE, MAX_FAVORITE_PLACES, isQuietNow, MemberPreferencesError, minutesOfDay, type MemberPreferencesChange, type ThemeSpec } from '../src/index.ts'

const SPEC: ThemeSpec = { v: 1, base: '#12162B', accent: '#7aa2ff', contrast: 60, saturation: 90 }
const hosts: Context[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function boot(): Promise<{ ctx: Context; changes: MemberPreferencesChange[] }> {
  const ctx = new Context()
  hosts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const changes: MemberPreferencesChange[] = []
  ctx.on('member-preferences/changed', (change) => { changes.push(change) })
  await apply(ctx)
  return { ctx, changes }
}

describe('MemberPreferences', () => {
  it('reads defaults at revision 0 and keeps members apart', async () => {
    const { ctx } = await boot()
    expect(ctx.memberPreferences.get('a')).toEqual({ ...DEFAULT_PROFILE, revision: 0, themes: [] })
    await ctx.memberPreferences.update('a', { appearance: { density: 'compact' } })
    expect(ctx.memberPreferences.get('a').appearance.density).toBe('compact')
    expect(ctx.memberPreferences.get('b').appearance.density).toBe('default')
  })

  it('starts a member who has stored nothing from the registered Host-wide appearance', async () => {
    const { ctx } = await boot()
    let baseSize = 16
    const release = ctx.memberPreferences.registerStartingAppearance(() => ({ mode: 'dark', typography: { baseSize } }))
    expect(ctx.memberPreferences.get('a')).toMatchObject({ revision: 0, appearance: { mode: 'dark', shape: 'default', typography: { baseSize: 16, uiFont: 'sans' } } })
    // The first write of any preference keeps the values the member was shown.
    await ctx.memberPreferences.update('a', { replyLanguage: 'en' })
    baseSize = 18
    expect(ctx.memberPreferences.get('a').appearance).toMatchObject({ mode: 'dark', typography: { baseSize: 16 } })
    expect(ctx.memberPreferences.get('b').appearance.typography.baseSize).toBe(18)
    expect((await ctx.memberPreferences.reset('a')).appearance).toEqual(DEFAULT_PROFILE.appearance)

    const releaseNewer = ctx.memberPreferences.registerStartingAppearance(() => ({ density: 'compact' }))
    release()
    expect(ctx.memberPreferences.get('b').appearance).toMatchObject({ mode: 'system', density: 'compact' })
    releaseNewer()
    expect(ctx.memberPreferences.get('b').appearance).toEqual(DEFAULT_PROFILE.appearance)
  })

  it('merges patches, bumps the revision, and announces each write', async () => {
    const { ctx, changes } = await boot()
    const first = await ctx.memberPreferences.update('a', {
      appearance: { typography: { baseSize: 16 }, shape: 'round' }, replyLanguage: 'zh',
      quietHours: { enabled: true }, region: { timeZone: 'Asia/Shanghai', weekStart: 'sun' },
    }, 0)
    expect(first).toMatchObject({ revision: 1, replyLanguage: 'zh', appearance: { shape: 'round', typography: { baseSize: 16, uiFont: 'sans' } }, quietHours: { enabled: true, from: '22:00' }, region: { timeZone: 'Asia/Shanghai', weekStart: 'sun' } })
    const second = await ctx.memberPreferences.update('a', { region: { timeZone: null } }, 1)
    expect(second.region).toEqual({ weekStart: 'sun', dateFormat: 'auto' })
    expect((await ctx.memberPreferences.update('a', { region: { dateFormat: 'iso' } })).region.dateFormat).toBe('iso')
    expect((await ctx.memberPreferences.update('a', {})).revision).toBe(4)
    expect(changes.map(change => change.revision)).toEqual([1, 2, 3, 4])
  })

  it('refuses a stale revision and invalid values without writing', async () => {
    const { ctx, changes } = await boot()
    await ctx.memberPreferences.update('a', { replyLanguage: 'en' })
    await expect(ctx.memberPreferences.update('a', { replyLanguage: 'zh' }, 0)).rejects.toMatchObject({ code: 'conflict' })
    await expect(ctx.memberPreferences.update('a', { appearance: { typography: { baseSize: 30 } } })).rejects.toMatchObject({ code: 'invalid' })
    await expect(ctx.memberPreferences.update('a', { appearance: { lightThemeId: 'custom:ghost' } })).rejects.toBeInstanceOf(MemberPreferencesError)
    expect(ctx.memberPreferences.get('a').replyLanguage).toBe('en')
    expect(changes).toHaveLength(1)
  })

  it('creates, renames, and deletes custom themes and resets slots that used them', async () => {
    const { ctx } = await boot()
    const { theme } = await ctx.memberPreferences.saveTheme('a', { name: ' Night ', spec: SPEC })
    expect(theme).toMatchObject({ name: 'Night', spec: { base: '#12162b' } })
    expect(theme.id.startsWith('custom:')).toBe(true)
    await ctx.memberPreferences.update('a', { appearance: { darkThemeId: theme.id, lightThemeId: 'paper' } })
    const second = await ctx.memberPreferences.saveTheme('a', { name: 'Day', spec: { ...SPEC, base: '#ffffff' } })
    const renamed = await ctx.memberPreferences.saveTheme('a', { id: theme.id, name: 'Night 2', spec: SPEC })
    expect(renamed.view.themes.map(entry => entry.name)).toEqual(['Night 2', 'Day'])
    await expect(ctx.memberPreferences.saveTheme('a', { name: 'day', spec: SPEC })).rejects.toMatchObject({ code: 'theme-name-taken' })
    await expect(ctx.memberPreferences.saveTheme('a', { id: 'custom:missing', name: 'x', spec: SPEC })).rejects.toMatchObject({ code: 'theme-not-found' })
    await expect(ctx.memberPreferences.saveTheme('a', { name: '', spec: SPEC })).rejects.toMatchObject({ code: 'invalid' })
    await expect(ctx.memberPreferences.saveTheme('a', { name: 'x', spec: { ...SPEC, contrast: 200 } })).rejects.toMatchObject({ code: 'invalid' })
    expect(ctx.memberPreferences.get('b').themes).toEqual([])
    const view = await ctx.memberPreferences.deleteTheme('a', theme.id)
    expect(view.appearance).toMatchObject({ darkThemeId: 'dark', lightThemeId: 'paper' })
    expect(view.themes.map(entry => entry.id)).toEqual([second.theme.id])
    await expect(ctx.memberPreferences.deleteTheme('a', theme.id)).rejects.toMatchObject({ code: 'theme-not-found' })
    const lightUse = await ctx.memberPreferences.update('a', { appearance: { lightThemeId: second.theme.id } })
    expect(lightUse.appearance.lightThemeId).toBe(second.theme.id)
    expect((await ctx.memberPreferences.deleteTheme('a', second.theme.id)).appearance.lightThemeId).toBe('light')
  })

  it('limits the number of custom themes', async () => {
    const { ctx } = await boot()
    for (let i = 0; i < 50; i++) await ctx.memberPreferences.saveTheme('a', { name: `t${i}`, spec: SPEC })
    await expect(ctx.memberPreferences.saveTheme('a', { name: 'one more', spec: SPEC })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('stores sidebar places per member, merges one list at a time, and keeps them through a reset', async () => {
    const { ctx } = await boot()
    expect(ctx.memberPreferences.get('a').places).toEqual({ favorites: [], recent: [] })
    await ctx.memberPreferences.update('a', { places: { favorites: [{ panel: 'files', label: 'Files' }] } })
    const view = await ctx.memberPreferences.update('a', { places: { recent: [{ panel: 'chat', label: 'Chat' }] } })
    expect(view.places).toEqual({ favorites: [{ panel: 'files', label: 'Files' }], recent: [{ panel: 'chat', label: 'Chat' }] })
    expect((await ctx.memberPreferences.reset('a')).places).toEqual(view.places)
    expect(ctx.memberPreferences.get('b').places.favorites).toEqual([])
    const tooMany = Array.from({ length: MAX_FAVORITE_PLACES + 1 }, (_, index) => ({ panel: `p${index}`, label: 'P' }))
    await expect(ctx.memberPreferences.update('a', { places: { favorites: tooMany } })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('resets appearance only', async () => {
    const { ctx } = await boot()
    await ctx.memberPreferences.update('a', { appearance: { shape: 'sharp', density: 'compact' }, replyLanguage: 'en' })
    const view = await ctx.memberPreferences.reset('a', 1)
    expect(view.appearance).toEqual(DEFAULT_PROFILE.appearance)
    expect(view).toMatchObject({ replyLanguage: 'en', revision: 2 })
  })
})

describe('Home preferences', () => {
  it('stores section order, hidden sections, and the last visit per member, and keeps them through an appearance reset', async () => {
    const { ctx } = await boot()
    expect(ctx.memberPreferences.get('a').home).toEqual({ sectionOrder: [], hiddenSections: [] })
    await ctx.memberPreferences.update('a', { home: { sectionOrder: ['today', 'needs'], hiddenSections: ['away'] } })
    await ctx.memberPreferences.update('a', { home: { lastVisitAt: 1_700_000_000_000 } })
    expect(ctx.memberPreferences.get('a').home).toEqual({
      sectionOrder: ['today', 'needs'], hiddenSections: ['away'], lastVisitAt: 1_700_000_000_000,
    })
    expect(ctx.memberPreferences.get('b').home).toEqual({ sectionOrder: [], hiddenSections: [] })
    expect((await ctx.memberPreferences.reset('a')).home.sectionOrder).toEqual(['today', 'needs'])
    expect((await ctx.memberPreferences.update('a', { home: { sectionOrder: [], hiddenSections: [] } })).home)
      .toEqual({ sectionOrder: [], hiddenSections: [], lastVisitAt: 1_700_000_000_000 })
  })

  it('rejects duplicate section ids and a negative visit time', async () => {
    const { ctx } = await boot()
    await expect(ctx.memberPreferences.update('a', { home: { sectionOrder: ['needs', 'needs'] } })).rejects.toMatchObject({ code: 'invalid' })
    await expect(ctx.memberPreferences.update('a', { home: { lastVisitAt: -1 } })).rejects.toMatchObject({ code: 'invalid' })
    expect(ctx.memberPreferences.get('a').revision).toBe(0)
  })
})

describe('isQuietNow', () => {
  const night = { enabled: true, from: '22:00', to: '07:00' }
  it('wraps past midnight and honors the zone', () => {
    expect(isQuietNow(night, new Date('2026-01-01T23:30:00Z'), 'UTC')).toBe(true)
    expect(isQuietNow(night, new Date('2026-01-01T06:59:00Z'), 'UTC')).toBe(true)
    expect(isQuietNow(night, new Date('2026-01-01T07:00:00Z'), 'UTC')).toBe(false)
    expect(isQuietNow(night, new Date('2026-01-01T15:00:00Z'), 'Asia/Shanghai')).toBe(true)
    expect(minutesOfDay(new Date('2026-01-01T15:00:00Z'), 'Asia/Shanghai')).toBe(23 * 60)
  })

  it('uses the process zone when no zone is given', () => {
    const at = new Date('2026-01-01T15:00:00Z')
    expect(minutesOfDay(at)).toBe(at.getHours() * 60 + at.getMinutes())
  })

  it('handles same-day windows, disabled windows, and empty windows', () => {
    expect(isQuietNow({ enabled: true, from: '09:00', to: '17:00' }, new Date('2026-01-01T12:00:00Z'), 'UTC')).toBe(true)
    expect(isQuietNow({ enabled: true, from: '09:00', to: '17:00' }, new Date('2026-01-01T18:00:00Z'), 'UTC')).toBe(false)
    expect(isQuietNow({ ...night, enabled: false }, new Date('2026-01-01T23:30:00Z'), 'UTC')).toBe(false)
    expect(isQuietNow({ enabled: true, from: '08:00', to: '08:00' }, new Date('2026-01-01T08:00:00Z'), 'UTC')).toBe(false)
    expect(typeof isQuietNow(night, new Date())).toBe('boolean')
  })
})
