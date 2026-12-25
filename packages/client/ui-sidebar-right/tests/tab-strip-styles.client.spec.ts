/** The panel reserves room for the window-corner controls and uses canonical tokens. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/shell/SidebarRight.module.css', import.meta.url)), 'utf8')
const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

describe('SidebarRight.module.css tab strip', () => {
  it('keeps the window-corner controls clear at the strip end and leaves tab and focus drawing to dockkit', () => {
    expect(code).toMatch(/\{[^}]*padding-inline-end: calc\(var\(--dsw-right-chrome-measured/)
    expect(code).not.toContain('[data-dockkit-tab]')
    expect(code).not.toContain('outline')
    expect(code).not.toContain('tabindex')
  })

  it('uses canonical tokens instead of legacy label and hover aliases', () => {
    expect(code).not.toMatch(/--dsw-alias-(label|interactive)/)
    expect(code).not.toContain('--dsw-radius-sm')
  })
})
