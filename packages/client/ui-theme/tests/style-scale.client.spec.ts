/** Feature stylesheets take type, weight, and color from the theme; the listed exceptions are drawings and embedded documents. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { packageStylesheets, parseRules } from './stylesheet-scan.ts'

const LITERAL_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(\s*[\d.]/iu

/**
 * Find declarations that bypass the shared type, weight, and color roles.
 * @param css - component stylesheet text.
 * @returns selector and declaration pairs that need a theme token.
 */
function offScale(css: string): string[] {
  return parseRules(css).flatMap(rule => rule.declarations.filter(([property, value]) => {
    if (property === 'font-size') return /^[\d.]+px/u.test(value)
    if (property === 'font') return /\b[\d.]+px\b/u.test(value) || /^(?!400|500|600)\d{3}\b/u.test(value)
    if (property === 'font-weight') return /^\d+$/u.test(value) ? !['400', '500', '600'].includes(value) : value === 'bold'
    if (property === 'text-transform') return value === 'uppercase'
    return !property.includes('mask') && LITERAL_COLOR.test(value.replace(/url\([^)]*\)/gu, ''))
  }).map(([property, value]) => `${rule.selectors.join(', ')}: ${property}: ${value}`))
}

/**
 * Find surfaces that draw a border next to the edge line that an elevation shadow already contains.
 * @param css - component stylesheet text.
 * @returns selectors whose surface shows two edges.
 */
function doubleEdges(css: string): string[] {
  return parseRules(css).filter(({ declarations }) => {
    const value = (name: string): string => declarations.findLast(([property]) => property === name)?.[1] ?? ''
    return /--dsw-elevation-(?:stroke|panel|prominent|soft)\b/u.test(value('box-shadow'))
      && !['', '0', 'none'].includes(value('border')) && value('--dsw-elevation-stroke-color') !== 'transparent'
  }).map(rule => rule.selectors.join(', '))
}

describe('component style scale', () => {
  it('rejects local sizes, weights, capitals, and colors and accepts theme tokens', () => {
    for (const bad of ['font-size: 13px', 'font: 500 13px/20px Inter', 'font: 700 var(--dsw-font-size-13)/1 Inter', 'font-weight: 650', 'font-weight: bold',
      'text-transform: uppercase', 'color: #fff', 'background: rgb(0 0 0 / 4%)', 'box-shadow: 0 0 0 1px oklch(0.5 0.1 200)']) {
      expect(offScale(`.a { ${bad}; }`), bad).toHaveLength(1)
    }
    for (const good of ['font-size: var(--dsw-font-size-13)', 'font: var(--dsw-type-label)', 'font-weight: 500', 'color: var(--dsw-text-1)',
      'background: color-mix(in srgb, var(--dsw-text-1) 4%, transparent)', 'box-shadow: 0 1px 2px rgb(var(--dsw-shadow-rgb) / 5%)', 'mask: linear-gradient(#000 0 0)']) {
      expect(offScale(`.a { ${good}; }`), good).toEqual([])
    }
  })

  it('draws one edge around every raised surface', () => {
    const line = 'border: var(--dsw-border-width) solid var(--dsw-border-subtle)'
    expect(doubleEdges(`.a { ${line}; box-shadow: var(--dsw-elevation-prominent); }`)).toEqual(['.a'])
    expect(doubleEdges('.a { border: 0; box-shadow: var(--dsw-elevation-prominent); }')).toEqual([])
    expect(doubleEdges(`.a { ${line}; box-shadow: var(--dsw-elevation-float); }`)).toEqual([])
    expect(packageStylesheets().filter(file => file.includes('/src/'))
      .flatMap(file => doubleEdges(readFileSync(file, 'utf8')).map(selector => `${file.slice(file.indexOf('/packages/') + '/packages/'.length)} ${selector}`))).toEqual([])
  })

  it('keeps package stylesheets on the shared scale with exact package-owned exceptions', () => {
    const exceptions = JSON.parse(readFileSync(new URL('./expected/style-scale.expected.json', import.meta.url), 'utf8')) as Record<string, string[]>
    const found = Object.fromEntries(packageStylesheets()
      .filter(file => file.includes('/src/') && !file.includes('/client/ui-theme/src/styles/') && !file.includes('/client/web/src/'))
      .map((file): [string, string[]] => [file.slice(file.indexOf('/packages/') + '/packages/'.length), offScale(readFileSync(file, 'utf8'))])
      .filter(([, declarations]) => declarations.length > 0))
    expect(found).toEqual(exceptions)
  })
})
