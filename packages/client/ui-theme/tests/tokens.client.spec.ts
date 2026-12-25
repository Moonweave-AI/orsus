/**
 * Token sheet contract, asserted against the CSS text on disk: the canonical
 * `--dsw-*` scales (spacing, type, radius, controls, motion), the
 * neutral ramp and its text contrast, legacy aliases that only
 * forward to those tokens, and shared enter animations that stay visible while
 * the animation clock is paused.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { packageStylesheets, parseRules, varReferences } from './stylesheet-scan.ts'

const read = (name: string): string => readFileSync(fileURLToPath(new URL(`../src/styles/${name}`, import.meta.url)), 'utf8')
const tokensCss = read('tokens.css')
const baseCss = read('base.css')
const platformCss = read('design-platform.css')

/** Declarations of every rule matching an exact selector, last write wins. */
function declared(css: string, selector: string): Map<string, string> {
  return new Map(parseRules(css).filter(rule => rule.selectors.includes(selector)).flatMap(rule => rule.declarations))
}

/** Stylesheet text without comments. */
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, ' ')

/** Stylesheet text with every `@media` block removed. */
function withoutMedia(css: string): string {
  return stripComments(css).replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, ' ')
}

/** Body of every `@keyframes` block, keyed by name. */
function keyframes(css: string): Map<string, string> {
  const text = stripComments(css)
  const frames = new Map<string, string>()
  for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const [, name = '', body = ''] = match
    frames.set(name, body)
  }
  return frames
}

/**
 * Keyframe sets whose first frame sets opacity to exactly 0.
 * @param css - stylesheet text.
 * @returns keyframes names that start fully transparent.
 */
function startsTransparent(css: string): string[] {
  return [...keyframes(css)]
    .filter(([, body]) => /(?:from|0%)\s*\{[^}]*opacity:\s*0\s*(?:;|\})/.test(body))
    .map(([name]) => name)
}

/** Relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio of two `#rrggbb` colors. */
function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const light = declared(tokensCss, 'body')
const dark = new Map([...light, ...declared(tokensCss, 'body[data-ds-dark-theme]')])

/** Resolve a role token to a hex through `var()` indirections. */
function hex(tokens: Map<string, string>, name: string): string {
  const value = tokens.get(name) ?? ''
  const [reference] = varReferences(value)
  return reference === undefined ? value : hex(tokens, reference)
}

describe('neutral ramp', () => {
  const stops = [...light].filter(([name]) => /^--dsw-gray-\d+$/.test(name))

  it('is cool-tinted: blue never below red, channel spread within 40', () => {
    expect(stops.length).toBeGreaterThan(10)
    for (const [name, value] of stops) {
      const [r = 0, g = 0, b = 0] = [1, 3, 5].map(i => Number.parseInt(value.slice(i, i + 2), 16))
      expect(b, name).toBeGreaterThanOrEqual(r)
      expect(Math.max(r, g, b) - Math.min(r, g, b), name).toBeLessThanOrEqual(40)
    }
  })

  it('keeps text roles at 4.5:1 or better on every surface in both themes', () => {
    for (const [theme, tokens, surfaces] of [
      ['light', light, ['chrome', 'canvas', 'surface', 'raised', 'sunken', 'inset', 'elevated']],
      ['dark', dark, ['chrome', 'canvas', 'surface', 'raised', 'sunken', 'inset', 'elevated']],
    ] as const) {
      for (const text of ['text-1', 'text-2', 'text-3']) {
        for (const surface of surfaces) {
          expect(contrast(hex(tokens, `--dsw-${text}`), hex(tokens, `--dsw-bg-${surface}`)), `${theme} ${text} on ${surface}`)
            .toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('keeps tooltip and inverted label aliases high-contrast in both themes', () => {
    const platformLight = new Map([...light, ...declared(platformCss, 'body')])
    const platformDark = new Map([...dark, ...declared(platformCss, 'body'), ...declared(platformCss, 'body[data-ds-dark-theme]')])
    for (const [theme, tokens] of [['light', platformLight], ['dark', platformDark]] as const) {
      expect(contrast(hex(tokens, '--dsw-alias-tooltip-fg'), hex(tokens, '--dsw-alias-tooltip-bg')), `${theme} tooltip`)
        .toBeGreaterThanOrEqual(7)
      expect(contrast(hex(tokens, '--dsw-alias-label-primary-inverted'), hex(tokens, '--dsw-text-1')), `${theme} inverted on text-1`)
        .toBeGreaterThanOrEqual(7)
      expect(tokens.get('--dsw-alias-label-dimmed'), `${theme} dimmed`).toBe('var(--dsw-text-3)')
    }
  })

  it('declares the static ramp once, with no dark-theme copy', () => {
    const darkRules = parseRules(platformCss).filter(rule => rule.selectors.includes('body[data-ds-dark-theme]'))
    expect(darkRules.flatMap(rule => rule.declarations).filter(([name]) => name.startsWith('--dsw-static-'))).toEqual([])
    const neutral = parseRules(platformCss).flatMap(rule => rule.declarations)
      .filter(([name]) => name.startsWith('--dsw-static-neutral'))
    expect(neutral.length).toBeGreaterThan(0)
    for (const [name, value] of neutral) expect(value, name).toMatch(/^var\(--dsw-gray-\d+\)$/)
  })
})

describe('scales', () => {
  const root = declared(withoutMedia(tokensCss), ':root')
  const px = (name: string): number => Number.parseFloat(root.get(name) ?? 'NaN')

  it('puts spacing on the 4px grid', () => {
    const steps = [...root].filter(([name]) => /^--dsw-space-\d+$/.test(name))
    expect(steps.length).toBeGreaterThan(8)
    for (const [name] of steps) expect(px(name) % 4, name).toBe(0)
  })

  it('limits type to the working sizes plus display sizes, and weights to 400/500/600', () => {
    expect([12, 13, 14, 16, 20].map(size => root.get(`--dsw-font-size-${size}`))).toEqual(['12px', '13px', '14px', '16px', '20px'])
    expect([...root].filter(([name]) => name.startsWith('--dsw-font-size-')).map(([name]) => name.slice(16)))
      .toEqual(['11', '12', '13', '14', '15', '16', '20', '24', '28', '32'])
    expect(['regular', 'medium', 'semibold'].map(name => root.get(`--dsw-font-weight-${name}`))).toEqual(['400', '500', '600'])
    const roles = [...declared(baseCss, 'body')].filter(([name]) => name.startsWith('--dsw-type-') )
    for (const [name, value] of roles) {
      for (const weight of value.match(/\b[1-9]\d{2}\b/g) ?? []) expect(['400', '500', '600'], `${name} ${weight}`).toContain(weight)
    }
  })

  it('offers radius 4/6/8/12/16 and full, with pill controls', () => {
    expect([...root].filter(([name]) => /^--dsw-radius-\d+$/.test(name)).map(([, value]) => value)).toEqual(['4px', '6px', '8px', '12px', '16px'])
    expect(root.get('--dsw-radius-control')).toBe('var(--dsw-radius-full)')
    expect(root.get('--dsw-radius-full')).toBe('9999px')
    expect(root.get('--dsw-border-width')).toBe('1px')
  })

  it('derives control heights 24/28/32/36 and switches to 44px on a coarse pointer', () => {
    expect(root.get('--dsw-control-h-md')).toBe('32px')
    expect(root.get('--dsw-control-h-touch')).toBe('44px')
    const css = stripComments(tokensCss)
    expect(css).toMatch(/@media \(pointer: coarse\) \{[^{}]*\{[^}]*--dsw-control-h-md: var\(--dsw-control-h-touch\)/)
    expect(css).not.toMatch(/@media \(max-width[^{]*\{[^{}]*\{[^}]*--dsw-control-h-/)
    expect(css).toContain('--dsw-control-h-sm: calc(var(--dsw-control-h-md) - 4px)')
    expect(css).toContain('--dsw-control-h-lg: calc(var(--dsw-control-h-md) + 4px)')
    expect(css).toContain('--dsw-control-h-xs: max(24px, calc(var(--dsw-control-h-md) - 8px))')
    expect(declared(withoutMedia(css), "html[data-density='compact']").get('--dsw-control-h-md')).toBe('28px')
    expect(declared(withoutMedia(css), "html[data-density='comfortable']").get('--dsw-control-h-md')).toBe('36px')
  })

  it('holds the motion values and removes motion under reduced-motion', () => {
    expect(['color', 'move-fast', 'move', 'move-slow', 'menu-enter', 'menu-exit'].map(name => root.get(`--dsw-dur-${name}`)))
      .toEqual(['100ms', '150ms', '200ms', '250ms', '140ms', '90ms'])
    expect(root.get('--dsw-press-scale')).toBe('0.97')
    const reduced = declared(tokensCss.slice(tokensCss.indexOf('@media (prefers-reduced-motion: reduce)'), tokensCss.indexOf('/* Shared enter animations')), ':root')
    expect(reduced.get('--dsw-press-scale')).toBe('1')
    expect(reduced.get('--dsw-enter-offset')).toBe('0px')
    for (const name of ['color', 'xs', 'move-fast', 'move', 'md', 'move-slow', 'lg', 'menu-enter', 'menu-exit']) {
      expect(reduced.get(`--dsw-dur-${name}`), name).toBe('1ms')
    }
  })

  it('allows shadows on floating layers only', () => {
    const names = [...light].filter(([name]) => name.startsWith('--dsw-shadow-') && name !== '--dsw-shadow-rgb').map(([name]) => name)
    expect(names).toEqual(['--dsw-shadow-menu', '--dsw-shadow-popover', '--dsw-shadow-dialog', '--dsw-shadow-toast'])
  })
})

describe('canonical aliases', () => {
  const root = declared(baseCss, ':root')
  const legacy = [...root].filter(([name]) => /^--(?:dsh|ds|dsx)-/.test(name))
  const radiusAliases = [...root].filter(([name]) => /^--dsw-radius-(?:xs|sm|md|lg|xl|panel)$/.test(name))

  it('retires all legacy-prefixed aliases and forwards named radii to canonical steps', () => {
    expect(legacy).toEqual([])
    expect(radiusAliases.length).toBe(6)
    for (const [name, value] of radiusAliases) expect(value, name).toMatch(/^var\(--dsw-radius-\d+\)$/)
  })

  it('keeps every canonical type role and radius alias declared', () => {
    const declaredNames = new Set([...root.keys(), ...declared(baseCss, 'body').keys()])
    for (const name of ['--dsw-radius-xs', '--dsw-radius-full', '--dsw-dur-move', '--dsw-dur-color', '--dsw-type-caption', '--dsw-type-label']) {
      expect(declaredNames.has(name) || tokensCss.includes(`${name}:`) || baseCss.includes(`${name}:`), name).toBe(true)
    }
  })
})

describe('enter animations', () => {
  const pending = JSON.parse(readFileSync(new URL('./expected/enter-opacity-zero.expected.json', import.meta.url), 'utf8')) as Record<string, string[]>

  it('detects a keyframes set that starts at opacity 0', () => {
    expect(startsTransparent('@keyframes a { from { opacity: 0; } to { opacity: 1; } }')).toEqual(['a'])
    expect(startsTransparent('@keyframes a { 0% { opacity: 0 } 100% { opacity: 1 } }')).toEqual(['a'])
    expect(startsTransparent('@keyframes a { from { opacity: 0.7; } to { opacity: 1; } }')).toEqual([])
    expect(startsTransparent('@keyframes a { from { transform: none; } to { opacity: 0; } }')).toEqual([])
  })

  it('never starts a shared ui-theme enter animation at opacity 0', () => {
    const names = [...keyframes(tokensCss).keys()]
    expect(names).toEqual(expect.arrayContaining(['dsw-enter', 'dsw-enter-menu']))
    expect(startsTransparent(tokensCss).filter(name => name.includes('enter'))).toEqual([])
    for (const name of ['dsw-enter', 'dsw-enter-menu']) {
      expect(keyframes(tokensCss).get(name), name).toContain('opacity: var(--dsw-enter-opacity-from)')
    }
    const from = Number.parseFloat(declared(withoutMedia(tokensCss), ':root').get('--dsw-enter-opacity-from') ?? '0')
    expect(from).toBeGreaterThanOrEqual(0.5)
  })

  it('lists exactly the package keyframes that still start at opacity 0', () => {
    // Each entry is an animation that leaves its content invisible while the
    // animation clock is paused; migrating one to the shared dsw-enter
    // keyframes means deleting its entry. A new keyframes set at opacity 0 fails here.
    const found: Record<string, string[]> = {}
    for (const file of packageStylesheets()) {
      const names = startsTransparent(readFileSync(file, 'utf8'))
      if (names.length > 0) found[file.slice(file.indexOf('/packages/') + '/packages/'.length)] = names
    }
    expect(found).toEqual(pending)
  })
})

describe('status roles', () => {
  const surfaces = ['canvas', 'surface', 'raised', 'sunken', 'elevated']

  it.each([['light', light], ['dark', dark]] as const)('keeps danger, success and warn text at 4.5:1 on every surface in %s', (theme, tokens) => {
    for (const status of ['danger', 'success', 'warn']) {
      for (const surface of surfaces) {
        const ratio = contrast(hex(tokens, `--dsw-${status}-fg`), hex(tokens, `--dsw-bg-${surface}`))
        expect(ratio, `${theme} ${status} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  /** The opaque color a tint shows over a surface: itself when opaque, blended when written `rgb(r g b / a%)`. */
  const over = (tint: string, surface: string): string => {
    const parts = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(tint)
    if (parts === null) return tint
    const [r = 0, g = 0, b = 0, alpha = 0] = parts.slice(1).map(Number)
    return `#${[r, g, b].map((channel, i) => {
      const below = Number.parseInt(surface.slice(1 + i * 2, 3 + i * 2), 16)
      return Math.round(below + (channel - below) * alpha / 100).toString(16).padStart(2, '0')
    }).join('')}`
  }

  it.each([['light', light], ['dark', dark]] as const)('keeps each status readable on its own tint, on every surface in %s, and aliases the code font', (theme, tokens) => {
    for (const status of ['danger', 'success', 'warn']) {
      for (const surface of surfaces) {
        const tint = over(hex(tokens, `--dsw-${status}-bg`), hex(tokens, `--dsw-bg-${surface}`))
        expect(tint, `${theme} ${status} tint on ${surface}`).toMatch(/^#[0-9a-f]{6}$/)
        expect(contrast(hex(tokens, `--dsw-${status}-fg`), tint), `${theme} ${status} on its tint over ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
      expect(tokens.get(`--dsw-${status}-border`)).toMatch(/^(#[0-9a-f]{6}|rgb\()/)
    }
    expect(tokens.get('--dsw-font-family-code')).toBe('var(--dsw-font-family-code-default)')
  })
})
