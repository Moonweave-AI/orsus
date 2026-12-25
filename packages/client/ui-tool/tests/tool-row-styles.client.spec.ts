/** Consumer-local command wrapping and collapsed summary declarations; jsdom has no layout. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/tool/components/ToolRow.module.css', import.meta.url)), 'utf8')
/** Declarations only: the sheet's prose names the properties it explains. */
const declarationText = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

function declarations(selector: string, sheet = declarationText): string[] {
  // Anchored at a rule boundary: an unanchored match would silently read a
  // compound rule that merely contains the selector (`.root:hover .summarySuffix`)
  // if one ever lands above the base rule.
  const rule = new RegExp(`(?:^|\\})\\s*\\${selector}\\s*\\{([^{}]*)\\}`).exec(sheet)
  if (rule === null) throw new Error(`Stylesheet has no \`${selector}\` rule`)
  return (rule[1] ?? '').split(';').map(part => part.trim()).filter(Boolean)
}

describe('expanded command wrapping', () => {
  it.each([
    ['../src/client/tool/toolviews/bash-sample.module.css', '.terminal', '--dsl-terminal-command-whitespace'],
    ['../src/client/tool/toolviews/bash-sample.module.css', '.commandInput', '--dsl-command-whitespace'],
    ['../src/client/tool/components/ToolRow.module.css', '.terminalBody', '--dsl-terminal-command-whitespace'],
  ] as const)('%s opts %s into command wrapping only', (path, selector, property) => {
    const sheet = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
    expect(declarations(selector, sheet)).toContain(`${property}: pre-wrap`)
    expect(sheet).not.toContain('--dsl-terminal-line-whitespace')
    expect(declarations('.summary', sheet)).toEqual(expect.arrayContaining([
      'white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis',
    ]))
  })
})

describe('ToolRow.module.css summary line', () => {
  it.each([
    ['ToolRow', '../src/client/tool/components/ToolRow.module.css'],
    ['BashRow', '../src/client/tool/toolviews/bash-sample.module.css'],
  ] as const)('%s sets the title in the interface font, a muted 12/16 summary and code only in the opened card', (_name, path) => {
    const sheet = readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
    // Titles are localized words, not wire names.
    expect(declarations('.title', sheet).join(';')).not.toContain('font-family')
    expect(declarations('.title', sheet)).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-font-size-12)',
      'color: var(--dsw-text-1)',
    ]))
    expect(declarations('.summary', sheet)).toEqual(expect.arrayContaining([
      'font-size: var(--dsw-font-size-12)',
      'line-height: var(--dsw-leading-12)',
      'color: var(--dsw-text-3)',
    ]))
    expect(declarations('.ioCard', sheet)).toContain('font: var(--dsw-type-mono)')
    expect(sheet).not.toMatch(/\bfont:\s*var\(--dsw-font-size-/)
    expect(sheet).not.toMatch(/--dsl-terminal-font:\s*var\(--dsw-font-size-/)
  })

  it('keeps the summary suffix on one line and unshrunk', () => {
    // `flex: none` stops the box shrinking, not the text wrapping: without
    // `nowrap`, a row too narrow for title + separator + suffix wraps the `+n`
    // onto a second line — the exact case the slot exists to survive.
    expect(declarations('.summarySuffix')).toEqual(expect.arrayContaining([
      'flex: none',
      'white-space: nowrap',
    ]))
  })

  it('leaves the truncation to the summary text alone', () => {
    // The suffix must never ellipsize: a clipped count reads as a smaller
    // number rather than as missing information.
    expect(declarations('.summary')).toEqual(expect.arrayContaining([
      'overflow: hidden',
      'text-overflow: ellipsis',
      'white-space: nowrap',
    ]))
    expect(declarations('.summarySuffix')).not.toEqual(expect.arrayContaining(['text-overflow: ellipsis']))
  })

  it('keeps suffix and file link sized from the secondary content tier', () => {
    for (const selector of ['.summarySuffix', '.fileLink']) {
      expect(declarations(selector)).toEqual(expect.arrayContaining([
        'font-size: var(--dsw-content-font-size-secondary, var(--dsw-font-size-13))',
        'line-height: calc(var(--dsw-leading-24) + var(--dsw-content-font-delta))',
      ]))
    }
  })
})
