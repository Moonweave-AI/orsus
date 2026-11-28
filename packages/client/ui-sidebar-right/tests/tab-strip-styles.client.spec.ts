/** The pane tab strip follows the shared Tabs look with canonical tokens. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/shell/SidebarRight.module.css', import.meta.url)), 'utf8')
const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ')

describe('SidebarRight.module.css tab strip', () => {
  it('draws bare tabs with a selected underline and keeps dockkit focus behavior untouched', () => {
    expect(code).toContain(".panel :global([data-dockkit-tab][aria-selected='true'])::after")
    expect(code).toMatch(/\[data-dockkit-strip\]\) \{[^}]*height: var\(--dsw-control-h-md\)/)
    expect(code).not.toContain('outline')
    expect(code).not.toContain('tabindex')
  })

  it('uses canonical tokens instead of legacy label and hover aliases', () => {
    expect(code).not.toMatch(/--dsw-alias-(label|interactive)/)
    expect(code).not.toContain('--dsw-radius-sm')
  })
})
