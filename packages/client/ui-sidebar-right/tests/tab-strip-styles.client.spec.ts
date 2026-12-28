/** The panel reserves room for the window-corner controls and uses canonical tokens. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/shell/SidebarRight.module.css', import.meta.url)), 'utf8')
const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
const chromeCss = readFileSync(fileURLToPath(new URL('../src/client/shell/SidebarRightChrome.module.css', import.meta.url)), 'utf8')
const chromeCode = chromeCss.replace(/\/\*[\s\S]*?\*\//g, ' ')
const guideCss = readFileSync(fileURLToPath(new URL('../src/client/tabs/guide/GuideBody.module.css', import.meta.url)), 'utf8')
const addMenuCss = readFileSync(fileURLToPath(new URL('../src/client/shell/AddMenu.module.css', import.meta.url)), 'utf8')
const assistantCss = readFileSync(fileURLToPath(new URL('../src/client/assistant.module.css', import.meta.url)), 'utf8')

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

  it('keeps the right chrome centered in the panel strip when fullscreen or beside notices across platforms', () => {
    expect(chromeCode).toContain('[data-rightbar-fullscreen]) .chrome')
    expect(chromeCode).toContain('top: calc(var(--dsw-frame-chrome-top, 0px) + 7.5px);')
    expect(chromeCode).toContain("html[data-platform='darwin'] :is([data-rightbar-beside], [data-rightbar-fullscreen])) .chrome")
    expect(chromeCode).toContain('html[data-windows-titlebar]:not([data-fullscreen])) .chrome')
    expect(chromeCode).not.toContain(':has(')
  })

  it('uses semantic theme tokens in guide, clamps add-menu width, and anchors topbar errors', () => {
    expect(guideCss).not.toContain('data-ds-dark-theme')
    expect(guideCss).not.toContain('--dsw-static-neutral-')
    expect(addMenuCss).toContain('max-width: calc(100vw - 24px)')
    expect(assistantCss).toContain('position: absolute')
  })
})
