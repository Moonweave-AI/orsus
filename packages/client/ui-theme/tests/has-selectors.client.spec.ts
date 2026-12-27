/** Stylesheets use `:has()` only where its cost stays with the named element; the listed exceptions are measured cheap. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import expected from './expected/has-selectors.expected.json' with { type: 'json' }
import { complexSelectors, hasFaults } from './has-selector-scan.ts'
import { packageStylesheets } from './stylesheet-scan.ts'

const ALLOWED: Readonly<Record<string, readonly { readonly selector: string; readonly reason: string }[]>> = expected

/** Rejected selectors of one stylesheet. */
const rejected = (css: string): string[] => complexSelectors(css).filter(selector => hasFaults(selector).length > 0)

describe('the :has() gate', () => {
  it.each([
    [':has(> .row) { color: red }', 'a universal subject'],
    ['.list li:has(.mark) { color: red }', 'a type-only subject'],
    ['.list [data-row]:has(.mark) { color: red }', 'an attribute-only subject'],
    ['html:has([data-open]) .panel { color: red }', 'a type-only anchor'],
    [":global([role='menu']):has(.lead) .lead { color: red }", 'an attribute-only anchor'],
    ['.row:has(.mark) span { color: red }', 'a type-only styled element behind a named anchor'],
    ['[data-row]:not(:has(.mark)) { color: red }', 'a negation on an element without a local class'],
    ['.actions:not(.row:has(.mark) *) { color: red }', 'a negation whose branch styles any element'],
    ['@media (max-width: 1px) { .list > :has(.mark) { color: red } }', 'a rule inside an at-rule'],
  ])('rejects %s (%s)', (css) => {
    expect(rejected(css).length).toBeGreaterThan(0)
  })

  it.each([
    '.row:has(.mark) { color: red }',
    '.list li:where(.row):has(.mark) { color: red }',
    '.actions:not(:has([aria-expanded])) { color: red }',
    '.actions:not(.row:has(:focus-visible) :where(.actions)) { color: red }',
    ':is(.menu, .popover):has(.lead) .lead { color: red }',
    '.plain [data-row] > span { color: red }',
  ])('accepts %s', (css) => {
    expect(rejected(css)).toEqual([])
  })

  it('finds no rejected selector outside the reasoned exceptions, and no unused exception', () => {
    const found: Record<string, string[]> = {}
    for (const path of packageStylesheets()) {
      if (!path.includes('/src/')) continue
      const selectors = rejected(readFileSync(path, 'utf8'))
      if (selectors.length > 0) found[path.slice(path.lastIndexOf('/packages/') + '/packages/'.length)] = selectors.sort()
    }
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([file, entries]) =>
      [file, entries.map(entry => entry.selector).sort()]))
    expect(found).toEqual(allowed)
    expect(Object.values(ALLOWED).flat().filter(entry => entry.reason.length < 40)).toEqual([])
  })
})
