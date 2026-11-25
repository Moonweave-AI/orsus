/**
 * Tag's palette as CSS text. CSS Modules resolve to class-name maps in the
 * component suites, so a tone whose rule is missing renders on the inherited
 * color and `tag.client.spec.tsx` — which asserts the `data-tone` attribute —
 * still passes. Only the stylesheet can prove each tone paints something.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/Tag.module.css', import.meta.url)), 'utf8')

const TONES = ['outline', 'solid', 'neutral', 'quiet', 'success', 'info', 'warning', 'danger'] as const

function declarations(tone: string): string {
  const matches = [...css.matchAll(new RegExp(`\\.tag\\[data-tone='${tone}'\\]\\s*\\{([^}]*)\\}`, 'g'))]
  if (matches.length === 0) throw new Error(`Tag.module.css has no rule for the \`${tone}\` tone`)
  return matches.map(match => match[1] ?? '').join(' ')
}

describe('Tag.module.css', () => {
  it.each(TONES)('gives the %s tone a rule that paints', (tone) => {
    expect(declarations(tone)).toMatch(/color:|background:|border:|box-shadow:/)
  })

  it('tints every status tone with its semantic tertiary surface and ring', () => {
    expect(declarations('success')).toContain('--dsw-alias-state-success-tertiary')
    expect(declarations('info')).toContain('--dsw-alias-state-info-tertiary')
    expect(declarations('warning')).toContain('--dsw-alias-state-warn-tertiary')
    expect(declarations('danger')).toContain('--dsw-alias-state-error-tertiary')
  })

  it('keeps the badge geometry on the base rule, not per tone', () => {
    const base = /^\.tag \{([^}]*)\}/m.exec(css)?.[1] ?? ''
    expect(base).toContain('border-radius: var(--dsw-radius-xs)')
    expect(base).toContain('padding: 0 8px')
    for (const tone of TONES) expect(declarations(tone)).not.toContain('border-radius')
  })
})
