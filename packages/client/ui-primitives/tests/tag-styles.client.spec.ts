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

/** The `.tag` rule every tone starts from. */
const base = /^\.tag \{([^}]*)\}/m.exec(css)?.[1] ?? ''

/** The declarations of the rules keyed on one tone; empty when the tone wears the base rule alone. */
function declarations(tone: string): string {
  return [...css.matchAll(new RegExp(`\\.tag\\[data-tone='${tone}'\\]\\s*\\{([^}]*)\\}`, 'g'))]
    .map(match => match[1] ?? '')
    .join(' ')
}

describe('Tag.module.css', () => {
  it.each(['outline', 'neutral'])('paints the %s tone with the base fill and text color', (tone) => {
    expect(base).toContain('background: var(--dsw-control-fill)')
    expect(base).toContain('color: var(--dsw-text-2)')
    expect(declarations(tone)).not.toMatch(/background: none|color: (?:transparent|inherit)/)
  })

  it.each(['solid', 'quiet', 'danger'])('gives the %s tone its own paint', (tone) => {
    expect(declarations(tone)).toMatch(/background:|color:/)
  })

  it('paints the status dot from the tone variable', () => {
    expect(css).toMatch(/\.tag\[data-tone='danger'\]::before \{[^}]*background: var\(--dsw-tag-dot\)/)
  })

  it('marks every status tone with its semantic dot and tints only danger', () => {
    for (const [tone, role] of [['success', 'success'], ['info', 'info'], ['warning', 'warn'], ['danger', 'danger']] as const) {
      expect(declarations(tone)).toContain(`--dsw-tag-dot: var(--dsw-${role}-dot)`)
      expect(css).toContain(`.tag[data-tone='${tone}']::before`)
    }
    expect(declarations('danger')).toMatch(/background: var\(--dsw-danger-bg\);\s*color: var\(--dsw-danger-fg\)/)
    for (const tone of ['success', 'info', 'warning']) expect(declarations(tone)).not.toMatch(/(?:background|(?<!-)color):/)
  })

  it('keeps the badge geometry on the base rule, not per tone', () => {
    expect(base).toContain('border-radius: var(--dsw-radius-control)')
    expect(base).toContain('padding: 0 var(--dsw-space-2)')
    for (const tone of TONES) expect(declarations(tone)).not.toContain('border-radius')
  })
})
