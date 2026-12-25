// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { stubConfigForm } from '@moonweaveai/orsus-client-test-runtime'
import { ThemeRuntime, type ThemeSettings } from '@moonweaveai/orsus-client-ui-theme/client'
import { normalizeAppearance } from '../src/member-appearance.ts'
import { DEFAULT_THEME_SPEC } from '../src/theme-spec.ts'

afterEach(() => { for (const name of [...document.body.getAttributeNames()]) document.body.removeAttribute(name) })

function make(): ThemeRuntime {
  const host = stubConfigForm<ThemeSettings>()
  return new ThemeRuntime(new Context(), host.scope)
}

describe('ThemeRuntime member appearance', () => {
  it('registers presets and custom themes and resolves the mode slots', () => {
    const theme = make()
    theme.applyMember(normalizeAppearance({ mode: 'dark', darkThemeId: 'onyx' }), [{ id: 'custom:a', spec: { ...DEFAULT_THEME_SPEC, base: '#000000' } }, { id: 'custom:bad', spec: { v: 9 } }])
    const snapshot = theme.getTheme()
    expect(snapshot.preference).toBe('dark')
    expect(snapshot.active).toMatchObject({ id: 'onyx', colorScheme: 'dark' })
    expect(snapshot.themes.map(entry => entry.id)).toEqual(expect.arrayContaining(['light', 'dark', 'paper', 'custom:a']))
    expect(snapshot.themes.some(entry => entry.id === 'custom:bad')).toBe(false)
    expect(snapshot.active.tokens['--dsw-bg-canvas']).toBeDefined()
    theme.applyMember(normalizeAppearance({ mode: 'light', lightThemeId: 'custom:a' }), [{ id: 'custom:a', spec: DEFAULT_THEME_SPEC }])
    expect(theme.getTheme().active).toMatchObject({ id: 'custom:a', colorScheme: 'light' })
    expect(theme.getTheme().themes.filter(entry => entry.id === 'custom:a')).toHaveLength(1)
  })

  it('falls back to the built-in theme of the scheme when a slot names a missing theme', () => {
    const theme = make()
    theme.applyMember(normalizeAppearance({ mode: 'light', lightThemeId: 'custom:gone' }), [])
    expect(theme.getTheme().active.id).toBe('light')
  })

  it('saves a light or dark choice in the member preferences, which decide what is shown', () => {
    const theme = make()
    const saved: string[] = []
    theme.applyMember(normalizeAppearance({ mode: 'light' }), [], undefined, mode => saved.push(mode))
    theme.setTheme('light')
    theme.setTheme('dark')
    expect(saved).toEqual(['dark'])
  })

  it('takes typography, density, and shape from the member and writes body attributes', () => {
    const theme = make()
    theme.applyMember(normalizeAppearance({ density: 'compact', shape: 'round', messageDisplay: 'compact', typography: { baseSize: 17, codeFont: 'Fira Code', uiFont: 'serif' } }), [])
    const snapshot = theme.getTheme()
    expect(snapshot.fontSizes.text).toBe(17)
    expect(snapshot.fontFamilies.code).toBe('"Fira Code"')
    expect(snapshot.fontFamilies.text).toContain('serif')
    expect(snapshot.appearance).toMatchObject({ density: 'compact', writable: false })
    expect(snapshot.active.tokens).toMatchObject({ '--dsw-radius-8': '12px', '--dsw-ui-density-offset': '-4px' })
    expect(snapshot.active.tokens['--dsw-content-font-size']).toBeUndefined()
    expect(document.body.getAttribute('data-message-display')).toBe('compact')
  })

  it('follows prefers-color-scheme for the system mode and returns to Host settings on clear', () => {
    const theme = make()
    theme.applyMember(normalizeAppearance({
      mode: 'system',
      lightThemeId: 'paper',
      darkThemeId: 'onyx',
      density: 'compact',
      messageDisplay: 'compact',
      motion: 'on',
      translucentSidebar: true,
      fullWidth: true,
    }), [])
    expect(theme.getTheme().active.id).toBe('paper')
    expect(document.body.getAttribute('data-density')).toBe('compact')
    expect(document.body.getAttribute('data-message-display')).toBe('compact')
    expect(document.body.getAttribute('data-reduce-motion')).toBe('true')
    expect(document.body.getAttribute('data-translucent-sidebar')).toBe('true')
    expect(document.body.getAttribute('data-layout-full-width')).toBe('true')
    theme.clearMember()
    const cleared = theme.getTheme()
    expect(cleared.preference).toBe('system')
    expect(cleared.themes.map(entry => entry.id)).toEqual(['light', 'dark'])
    for (const attr of [
      'data-message-display',
      'data-density',
      'data-reduce-motion',
      'data-translucent-sidebar',
      'data-layout-full-width',
    ]) {
      expect(document.body.hasAttribute(attr)).toBe(false)
    }
    theme.clearMember()
    expect(theme.getTheme()).toBe(cleared)
  })
})
