import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appearancePresentation, DEFAULT_APPEARANCE, normalizeAppearance } from '../src/member-appearance.ts'
import { memberPreferencesDomain } from '@moonweaveai/orsus-member-preferences'
import { DEFAULT_PROFILE } from '@moonweaveai/orsus-member-preferences'

describe('normalizeAppearance', () => {
  it.each([
    ['a font-family list', '"JetBrains Mono", \'Fira Code\', monospace', true],
    ['a name with dots, hyphens, and underscores', 'Source_Code-Pro.v2', true],
    ['a declaration terminator', 'monospace; --x: red', false],
    ['a url function', 'url(https://example.test/f)', false],
    ['a comment opener', 'mono/*', false],
    ['a backslash escape', 'mono\\41', false],
    ['a brace', 'mono}', false],
  ])('keeps only a font-family list as the code font: %s', (_label, codeFont, kept) => {
    const normalized = normalizeAppearance({ typography: { codeFont } }).typography.codeFont
    expect(normalized).toBe(kept ? codeFont : DEFAULT_APPEARANCE.typography.codeFont)
  })

  it('fills defaults for missing, invalid, and out-of-range values', () => {
    expect(normalizeAppearance(undefined)).toEqual(DEFAULT_APPEARANCE)
    expect(normalizeAppearance({ mode: 'sepia', typography: { baseSize: 99, uiFont: 'x' }, density: 3, lightThemeId: '' })).toEqual(DEFAULT_APPEARANCE)
    expect(normalizeAppearance({ mode: 'dark', lightThemeId: 'paper', darkThemeId: 'onyx', typography: { uiFont: 'serif', codeFont: 'Fira Code', baseSize: 16, lineSpacing: 'compact' },
      density: 'compact', messageDisplay: 'compact', shape: 'round', motion: 'on', translucentSidebar: true }))
      .toMatchObject({ mode: 'dark', darkThemeId: 'onyx', typography: { baseSize: 16, codeFont: 'Fira Code' }, shape: 'round', translucentSidebar: true })
    expect(normalizeAppearance({ typography: 'x' }).typography.baseSize).toBe(14)
  })

  it('agrees with the Host defaults and domain schema on the shared fields', () => {
    type SharedAppearanceKey = keyof typeof DEFAULT_PROFILE.appearance & keyof typeof DEFAULT_APPEARANCE
    for (const key of Object.keys(DEFAULT_APPEARANCE) as SharedAppearanceKey[]) {
      expect(DEFAULT_PROFILE.appearance[key]).toEqual(DEFAULT_APPEARANCE[key])
    }
    expect(memberPreferencesDomain.tables.profiles.valueSchema.safeParse({ ...DEFAULT_PROFILE, appearance: { ...DEFAULT_PROFILE.appearance, ...normalizeAppearance({ shape: 'sharp' }) }, revision: 1 }).success).toBe(true)
  })
})

describe('appearancePresentation', () => {
  it('leaves defaults to the stylesheets', () => {
    const { tokens, attributes } = appearancePresentation(DEFAULT_APPEARANCE, false)
    expect(Object.keys(tokens)).toEqual(['--dsw-content-font-size'])
    expect(attributes).toEqual({
      'data-density': 'default',
      'data-message-display': 'cozy',
      'data-reduce-motion': 'false',
      'data-translucent-sidebar': 'false',
      'data-layout-full-width': 'false',
    })
  })

  it('normalizes fullWidth alias and flags data-layout-full-width on the body', () => {
    const fromAlias = normalizeAppearance({ fullWidth: true })
    expect(fromAlias.fullWidthByDefault).toBe(true)
    expect(appearancePresentation(fromAlias, false).attributes['data-layout-full-width']).toBe('true')
    const fromCanonical = normalizeAppearance({ fullWidthByDefault: true })
    expect(appearancePresentation(fromCanonical, false).attributes['data-layout-full-width']).toBe('true')
  })

  it('flags a translucent sidebar on the body', () => {
    const { attributes } = appearancePresentation(normalizeAppearance({ translucentSidebar: true }), false)
    expect(attributes['data-translucent-sidebar']).toBe('true')
  })

  it('maps shape, typography, and motion to tokens', () => {
    const prefs = normalizeAppearance({ shape: 'sharp', motion: 'system', typography: { uiFont: 'serif', codeFont: ' Fira Code ', baseSize: 17, lineSpacing: 'compact' } })
    const { tokens, attributes } = appearancePresentation(prefs, true)
    expect(tokens).toMatchObject({ '--dsw-radius-8': '4px', '--dsw-content-font-size': '17px', '--dsw-font-scale': '1.2143', '--dsw-leading-14': '20px', '--dsw-dur-move': '1ms', '--dsw-press-scale': '1', '--dsw-font-family-code-user': ' Fira Code '.trim() })
    expect(tokens['--dsw-font-family-text']).toContain('serif')
    expect(attributes['data-reduce-motion']).toBe('true')
    expect(appearancePresentation(normalizeAppearance({ shape: 'round', motion: 'off' }), true).tokens['--dsw-radius-12']).toBe('18px')
    expect(appearancePresentation(normalizeAppearance({ typography: { uiFont: 'system' } }), false).tokens['--dsw-font-family-text']).toContain('system-ui')
  })

  it('wires --dsw-font-scale type derivation and compact message display tokens in base.css', () => {
    const baseCss = readFileSync(fileURLToPath(new URL('../src/styles/base.css', import.meta.url)), 'utf8')
    expect(baseCss).toContain('--dsw-font-scale: 1;')
    expect(baseCss).toContain('--dsw-font-size-14: calc(14px * var(--dsw-font-scale, 1));')
    expect(baseCss).toContain('font-size: var(--dsw-font-size-14);')
    expect(baseCss).toContain("body[data-message-display='compact']")
  })
})
