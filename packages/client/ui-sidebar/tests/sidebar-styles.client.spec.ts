/** Sidebar shell style contracts shared with its slot-owned controls. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SidebarRoot.module.css', import.meta.url)), 'utf8')

/**
 * Declarations of one exact selector, keyed by property.
 * @param selector - exact selector text.
 * @returns the normalized declarations, or undefined when absent.
 */
function declarations(selector: string): Map<string, string> | undefined {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    const found = new Map<string, string>()
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
    return found
  }
  return undefined
}

describe('SidebarRoot.module.css', () => {
  it('scrolls navigation as one bounded column while controls and footer retain their height', () => {
    const region = declarations('.body')
    expect(region?.get('flex')).toBe('1 1 0%')
    expect(region?.get('min-height')).toBe('0')
    expect(region?.get('overflow-y')).toBe('auto')
    expect(region?.get('overflow-x')).toBe('hidden')
    expect(region?.get('scrollbar-gutter')).toBe('stable')
    expect(region?.get('overscroll-behavior')).toBe('contain')
    for (const selector of ['.logoRow', '.quickRow', '.footArea']) {
      expect(declarations(selector)?.get('flex')).toBe('none')
    }
  })

  it('keeps navigation and the browsing sections at their natural height', () => {
    for (const section of ['.panelList', '.regionArea']) {
      expect(declarations(section)?.get('overflow-y')).toBeUndefined()
      expect(declarations(section)?.get('flex')).toBeUndefined()
    }
    expect(declarations('.section')?.get('border-top')).toBeUndefined()
    expect(declarations('.section')?.get('margin-top')).toBeUndefined()
    expect(declarations('.section + .section')?.get('margin-top')).toBe('var(--dsw-space-3)')
    expect(declarations('.section:empty')?.get('display')).toBe('none')
  })

  it('keeps navigation rows compact and signals overflow', () => {
    expect(declarations('.root')?.get('--dsw-sidebar-section-height')).toBe('calc(32px + var(--dsw-ui-density-offset, 0px))')
    expect(declarations('.panelRow')?.get('min-height')).toBe('var(--dsw-control-h-sm)')
    expect(declarations('.panelList')?.get('scroll-snap-type')).toBeUndefined()
    // The fade sits in an @supports block that the flat declaration reader skips.
    expect(css).toMatch(/@supports \(animation-timeline: scroll\(\)\)[^}]*\.body \{[^}]*mask-image:[^}]*var\(--dsw-nav-fade\)/)
    expect(css).toContain('animation-timeline: scroll(self block);')
  })

  it('gives navigation, controls and the account row the same inline edges', () => {
    expect(declarations('.root')?.get('--dsw-sidebar-inline-padding')).toBe('12px')
    expect(declarations('.body')?.get('margin-inline')).toBeUndefined()
    expect(declarations('.body')?.get('padding-inline')).toBeUndefined()
    expect(declarations('.accountRow')?.get('padding-inline-end')).toBeUndefined()
  })

  it('enters the rail controls with the shared enter animation and defines no private keyframes', () => {
    const animation = 'dsw-enter var(--dsw-dur-move-fast) var(--dsw-ease-out) both'
    for (const selector of [
      '.railIn .iconButton',
      '.railIn .newSession',
      '.railIn .body',
      '.railIn .footArea',
    ]) {
      expect(declarations(selector)?.get('animation')).toBe(animation)
    }
    expect(declarations('.wide')?.get('animation')).toBe('dsw-enter var(--dsw-dur-move) var(--dsw-ease-out) both')
    expect(css).not.toMatch(/@keyframes (rail-in|rail-fade-in|wide-in)/)
  })

  it('centers the rail rows and keeps both quick actions inside it', () => {
    expect(declarations('.collapsed .quickRow')?.get('flex-direction')).toBe('column')
    expect(declarations('.collapsed .newSession')?.get('width')).toBe('100%')
    expect(declarations('.collapsed .panelRow')?.get('justify-content')).toBe('center')
  })

  it('keeps the slotted brand row at the full artwork height', () => {
    expect(declarations('.brandIdentity')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('line-height')).toBe('var(--dsw-leading-16)')
    expect(declarations('.brandName')?.get('font-size')).toBe('var(--dsw-font-size-16)')
    expect(declarations('.fallbackBrandName')?.get('font-size')).toBe('var(--dsw-font-size-16)')
    expect(declarations('.fallbackBrandName')?.get('white-space')).toBe('nowrap')
  })
})
