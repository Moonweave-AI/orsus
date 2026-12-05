import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { PackDesignError } from '../src/errors.ts'
import {
  cssVariableName,
  exportTokensToCss,
  exportTokensToJson,
  parseDtcgJson,
  validateDtcgTokens,
} from '../src/tokens.ts'

const limits = resolveConfig(Config({}))

describe('W3C DTCG parser, validator, alias resolver, and exporters', () => {
  it('validates layered primitive and semantic tokens, resolves multi-hop aliases, and exports CSS and JSON', () => {
    const doc = {
      color: {
        $type: 'color',
        slate900: { $value: '#0f172a', $description: 'Primary ink' },
        white: { $value: { colorSpace: 'srgb', components: [1, 1, 1], alpha: 1 } },
        brand: { $value: 'hsl(224 76% 48%)' },
      },
      surface: {
        $type: 'color',
        default: { $value: '{color.white}', $description: 'Canvas surface' },
      },
      text: {
        primary: { $value: '{color.slate900}' },
        heading: { $value: '{text.primary}' },
      },
      space: {
        $type: 'dimension',
        md: { $value: { value: 16, unit: 'px' } },
      },
      motion: {
        fast: { $type: 'duration', $value: '150ms' },
        ease: { $type: 'cubicBezier', $value: [0.2, 0, 0, 1] },
        fade: {
          $type: 'transition',
          $value: { duration: '{motion.fast}', delay: '0ms', timingFunction: '{motion.ease}' },
        },
      },
      type: {
        body: {
          $type: 'typography',
          $value: {
            fontFamily: ['Inter', 'sans-serif'],
            fontSize: '16px',
            fontWeight: 'medium',
            lineHeight: 1.5,
          },
        },
      },
      elevation: {
        card: {
          $type: 'shadow',
          $value: { color: 'rgba(15, 23, 42, 0.12)', offsetX: '0px', offsetY: '4px', blur: '12px', spread: '0px' },
        },
      },
      stroke: {
        hairline: {
          $type: 'border',
          $value: { color: '{color.slate900}', width: '1px', style: 'solid' },
        },
      },
      accent: {
        hero: {
          $type: 'gradient',
          $value: [
            { color: '{color.brand}', position: 0 },
            { color: '{color.slate900}', position: 1 },
          ],
        },
      },
      scale: {
        ratio: { $type: 'number', $value: 1.25 },
        dash: { $type: 'strokeStyle', $value: 'dashed' },
      },
    }

    const result = validateDtcgTokens(doc, limits)
    expect(result.valid).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.stats.aliases).toBe(3)

    const heading = result.tokens.find(token => token.path === 'text.heading')
    expect(heading).toMatchObject({ type: 'color', value: '#0f172a', aliasOf: 'text.primary' })

    const css = exportTokensToCss(result.tokens, { prefix: 'ds' })
    expect(css).toContain(':root {')
    expect(css).toContain('--ds-text-heading: #0f172a;')
    expect(css).toContain('--ds-space-md: 16px;')
    expect(css).toContain('--ds-motion-ease: cubic-bezier(0.2, 0, 0, 1);')
    expect(css).toContain('--ds-type-body: 500 16px/1.5 Inter, sans-serif;')
    expect(css).toContain('--ds-stroke-hairline: 1px solid #0f172a;')
    expect(css).toContain('--ds-accent-hero: linear-gradient(hsl(224 76% 48%) 0%, #0f172a 100%);')

    const json = JSON.parse(exportTokensToJson(result.tokens)) as Record<string, Record<string, unknown>>
    expect(json['text.heading']).toMatchObject({ $type: 'color', $value: '#0f172a', $aliasOf: 'text.primary' })
    expect(cssVariableName('color.brand.Primary 500', 'app')).toBe('--app-color-brand-primary-500')
  })

  it('detects direct and transitive alias cycles and unresolved aliases', () => {
    const doc = {
      color: {
        $type: 'color',
        a: { $value: '{color.b}' },
        b: { $value: '{color.a}' },
        broken: { $value: '{color.missing}' },
      },
    }
    const result = validateDtcgTokens(doc, limits)
    expect(result.valid).toBe(false)
    expect(result.issues.some(issue => issue.code === 'ALIAS_CYCLE')).toBe(true)
    expect(result.issues.some(issue => issue.code === 'UNRESOLVED_ALIAS' && issue.path === 'color.broken')).toBe(true)
  })

  it('flags invalid token names, missing $type, invalid values, depth limits, and alias depth limits', () => {
    const result = validateDtcgTokens({
      'bad.name': { $type: 'color', $value: '#ffffff' },
      untyped: { $value: '#ffffff' },
      badColor: { $type: 'color', $value: 'not-a-color' },
      badBezier: { $type: 'cubicBezier', $value: [1.5, 0, 0, 1] },
      badDim: { $type: 'dimension', $value: '16lightyears' },
    }, limits)
    expect(result.valid).toBe(false)
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'INVALID_NAME',
      'MISSING_TYPE',
      'INVALID_VALUE',
    ]))

    const deepResult = validateDtcgTokens({ a: { b: { c: { $type: 'number', $value: 1 } } } }, { ...limits, maxTokenDepth: 1 })
    expect(deepResult.issues.some(issue => issue.code === 'MAX_DEPTH')).toBe(true)

    const longAlias = validateDtcgTokens({
      a: { $type: 'number', $value: 1 },
      b: { $value: '{a}' },
      c: { $value: '{b}' },
      d: { $value: '{c}' },
    }, { ...limits, maxAliasDepth: 1 })
    expect(longAlias.issues.some(issue => issue.code === 'ALIAS_DEPTH')).toBe(true)
  })

  it('rejects oversized or malformed JSON in parseDtcgJson', () => {
    expect(() => parseDtcgJson('{bad json', limits)).toThrow(PackDesignError)
    expect(() => parseDtcgJson('{"a": 1}', { ...limits, maxTokenJsonBytes: 4 })).toThrow(PackDesignError)
  })
})
