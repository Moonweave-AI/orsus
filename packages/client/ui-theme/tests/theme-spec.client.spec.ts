import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  contrastRatio, contrastWarnings, decodeThemeString, DEFAULT_THEME_SPEC, encodeThemeString, generateTheme,
  isHexColor, parseThemeSpec, presetById, presetTokens, THEME_PRESETS, type HexColor, type ThemeSpec,
} from '../src/theme-spec.ts'
import { parseRules } from './stylesheet-scan.ts'

const SURFACES = ['--dsw-bg-chrome', '--dsw-bg-canvas', '--dsw-bg-inset', '--dsw-bg-raised', '--dsw-bg-sunken', '--dsw-bg-elevated'] as const
const BASES: HexColor[] = ['#ffffff', '#f8f7f4', '#e8d9b8', '#a0a0a0', '#808080', '#707070', '#404040', '#1d1c1a', '#000000', '#12162b', '#2a2036', '#3a8f5c', '#ff00ff']
const ACCENTS: HexColor[] = ['#4f46e5', '#ffff00', '#00ffff', '#ff0000', '#777777', '#101010']

function worst(spec: ThemeSpec, token: string): number {
  const { tokens } = generateTheme(spec)
  return Math.min(...SURFACES.map(name => contrastRatio(tokens[token] as HexColor, tokens[name] as HexColor)))
}

describe('generateTheme', () => {
  it('keeps every generated text role at WCAG AA across a grid of inputs', () => {
    for (const base of BASES) for (const accent of ACCENTS) for (const contrast of [0, 50, 100]) for (const saturation of [0, 60, 100]) {
      const spec: ThemeSpec = { v: 1, base, accent, contrast, saturation }
      for (const token of ['--dsw-text-1', '--dsw-text-2', '--dsw-text-3', '--dsw-accent-text', '--dsw-link', '--dsw-danger-fg', '--dsw-success-fg', '--dsw-warn-fg']) {
        expect(worst(spec, token), `${token} ${JSON.stringify(spec)}`).toBeGreaterThanOrEqual(4.5)
      }
      const { tokens } = generateTheme(spec)
      expect(contrastRatio(tokens['--dsw-accent'] as HexColor, tokens['--dsw-accent-fg'] as HexColor)).toBeGreaterThanOrEqual(4.5)
    }
  }, 60_000)

  it('classifies dark and light bases and raises contrast with the slider', () => {
    expect(generateTheme({ ...DEFAULT_THEME_SPEC, base: '#000000' }).colorScheme).toBe('dark')
    expect(generateTheme(DEFAULT_THEME_SPEC).colorScheme).toBe('light')
    expect(worst({ ...DEFAULT_THEME_SPEC, contrast: 100 }, '--dsw-text-1')).toBeGreaterThan(worst({ ...DEFAULT_THEME_SPEC, contrast: 0 }, '--dsw-text-1'))
  })

  it('mutes chromatic tokens at zero saturation', () => {
    const { tokens } = generateTheme({ ...DEFAULT_THEME_SPEC, accent: '#ff0000', saturation: 0 })
    const accent = tokens['--dsw-accent'] as string
    expect(accent.slice(1, 3)).toBe(accent.slice(3, 5))
  })

  it('applies overrides as written and emits a gradient sidebar', () => {
    const { tokens } = generateTheme({ ...DEFAULT_THEME_SPEC, overrides: { sidebar: ['#111111', '#222222'], text: '#123456', selection: '#ff0000' } })
    expect(tokens['--dsw-specific-sidebar-fill']).toBe('linear-gradient(180deg, #111111, #222222)')
    expect(tokens['--dsw-text-1']).toBe('#123456')
    expect(generateTheme({ ...DEFAULT_THEME_SPEC, overrides: { sidebar: '#abcdef' } }).tokens['--dsw-specific-sidebar-fill']).toBe('#abcdef')
  })

  it('generates every built-in preset', () => {
    for (const entry of THEME_PRESETS) {
      expect(generateTheme(entry.spec).colorScheme).toBe(entry.colorScheme)
      expect(worst(entry.spec, '--dsw-text-3')).toBeGreaterThanOrEqual(4.5)
    }
    expect(presetById('onyx')?.spec.base).toBe('#000000')
    expect(presetById('missing')).toBeUndefined()
  })
})

describe('color roles', () => {
  it('declares the output of the two default specs in tokens.css', () => {
    const rules = parseRules(readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8'))
    for (const [id, selector] of [['light', 'body'], ['dark', 'body[data-ds-dark-theme]']] as const) {
      const entry = presetById(id)
      if (entry === undefined) throw new Error(`missing preset ${id}`)
      const declared = new Map(rules.filter(rule => rule.selectors.includes(selector)).flatMap(rule => rule.declarations))
      // Link and selection are optional overrides with their own fallbacks, so the sheet leaves them out.
      const { '--dsw-link': _link, '--dsw-selection': _selection, ...roles } = presetTokens(entry)
      expect(Object.fromEntries(Object.keys(roles).map(name => [name, declared.get(name)])), id).toEqual(roles)
    }
  })

  it('pairs every container with text at WCAG AA in every preset', () => {
    for (const entry of THEME_PRESETS) {
      const tokens = presetTokens(entry)
      const pairs = Object.keys(tokens).flatMap((name): [string, string][] => name.endsWith('-tint')
        ? [[name, name.replace(/-tint$/u, '-text')]]
        : /^--dsw-(?:danger|success|warn|info|agent)-bg$/u.test(name) ? [[name, name.replace(/-bg$/u, '-fg')]] : [])
      expect(pairs).toHaveLength(15)
      for (const [fill, text] of [...pairs, ['--dsw-accent', '--dsw-accent-fg'], ['--dsw-danger-solid', '--dsw-danger-solid-fg']] as const) {
        expect(contrastRatio(tokens[fill] as HexColor, tokens[text] as HexColor), `${entry.id} ${text} on ${fill}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('contrastWarnings', () => {
  it('flags overrides below AA and passes safe ones', () => {
    expect(contrastWarnings(DEFAULT_THEME_SPEC)).toEqual([])
    expect(contrastWarnings({ ...DEFAULT_THEME_SPEC, overrides: { text: '#f0f0f0', link: '#ffff99', danger: '#ffdddd', success: '#ddffdd', warning: '#ffffdd' } }).map(w => w.key).sort())
      .toEqual(['danger', 'link', 'success', 'text', 'warning'])
    expect(contrastWarnings({ ...DEFAULT_THEME_SPEC, overrides: { text: '#000000', link: '#000099' } })).toEqual([])
    expect(contrastWarnings({ ...DEFAULT_THEME_SPEC, overrides: { sidebar: ['#000000', '#101010'] } })[0]?.key).toBe('sidebar')
    expect(contrastWarnings({ ...DEFAULT_THEME_SPEC, overrides: { sidebar: '#ffffff' } })).toEqual([])
  })
})

describe('theme strings', () => {
  const spec: ThemeSpec = { v: 1, base: '#12162b', accent: '#7aa2ff', contrast: 70, saturation: 80, overrides: { sidebar: ['#000000', '#111111'], link: '#99ccff' } }

  it('round-trips a spec with a unicode name', () => {
    const text = encodeThemeString(spec, '夜间专注')
    expect(text.startsWith('orsus-theme:1:')).toBe(true)
    expect(text).not.toMatch(/\s/u)
    expect(decodeThemeString(` ${text} `)).toEqual({ ok: true, spec, name: '夜间专注' })
    expect(decodeThemeString(encodeThemeString(DEFAULT_THEME_SPEC))).toEqual({ ok: true, spec: DEFAULT_THEME_SPEC })
  })

  it('reports invalid strings', () => {
    const body = (value: unknown): string => `orsus-theme:1:${btoa(JSON.stringify(value))}`
    for (const bad of ['hello', 'orsus-theme:1', 'orsus-theme:2:e30', 'orsus-theme:1:a:b', 'orsus-theme:1:@@@', body(null), body({ v: 2 })]) {
      expect(decodeThemeString(bad).ok, bad).toBe(false)
    }
  })
})

describe('parseThemeSpec', () => {
  it('validates each field', () => {
    const ok = { v: 1, base: '#ABCDEF', accent: '#000000', contrast: 0, saturation: 100 }
    expect(parseThemeSpec(ok)).toEqual({ ok: true, spec: { ...ok, base: '#abcdef' } })
    for (const bad of [
      { ...ok, v: 9 }, { ...ok, base: 'red' }, { ...ok, accent: '#12' }, { ...ok, contrast: 101 }, { ...ok, saturation: Number.NaN },
      { ...ok, overrides: 3 }, { ...ok, overrides: { nope: '#000000' } }, { ...ok, overrides: { text: 'x' } },
      { ...ok, overrides: { sidebar: ['#000000'] } }, 'str',
    ]) expect(parseThemeSpec(bad).ok).toBe(false)
    expect(parseThemeSpec({ ...ok, overrides: { sidebar: '#010101', danger: '#ff0000' } })).toMatchObject({ ok: true })
    expect(isHexColor('#00ff00')).toBe(true)
    expect(isHexColor(3)).toBe(false)
  })
})

describe('decodeThemeString failures', () => {
  it('reports a non-Error parse failure as an invalid payload', () => {
    const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => { throw 'plain' })
    expect(decodeThemeString(encodeThemeString(DEFAULT_THEME_SPEC))).toEqual({ ok: false, error: 'unreadable payload: invalid' })
    parse.mockRestore()
  })
})
