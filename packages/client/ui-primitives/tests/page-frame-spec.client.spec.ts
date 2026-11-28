/** PageFrame is the single page layout spec: left-aligned, one top offset, one horizontal padding. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(fileURLToPath(new URL(`../src/ds/${name}`, import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

describe('page frame spec', () => {
  it('never centers the page and adds no top padding of its own', () => {
    const frame = read('PageFrame.module.css')
    expect(frame).toMatch(/\.page \{[^}]*margin-inline: 0;[^}]*padding: 0 var\(--dsx-page-pad, 24px\) 48px;/)
    expect(frame).not.toContain('auto')
  })

  it('gives the header the only top offset and the same horizontal padding', () => {
    const header = read('PageHeader.module.css')
    expect(header).toContain('padding: var(--dsw-space-5) var(--dsx-page-pad, 24px) var(--dsw-space-3);')
  })
})
