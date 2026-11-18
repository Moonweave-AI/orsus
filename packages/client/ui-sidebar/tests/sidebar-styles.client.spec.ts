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
    const region = declarations('.regionArea')
    expect(region?.get('flex')).toBe('var(--dsh-sidebar-list-share) 1 0%')
    expect(region?.get('min-height')).toBe('0')
    expect(region?.get('overflow-y')).toBe('auto')
    expect(region?.get('overflow-x')).toBe('hidden')
    expect(region?.get('scrollbar-gutter')).toBe('stable')
    expect(region?.get('overscroll-behavior')).toBe('contain')
    for (const selector of ['.logoRow', '.newSession', '.footArea']) {
      expect(declarations(selector)?.get('flex')).toBe('none')
    }
  })

  it('splits the body height 7:13 between the navigation and the workspace list', () => {
    const body = declarations('.body')
    const nav = declarations('.panelList')
    const list = declarations('.regionArea')
    const nums = (value: string | undefined): number => Number(value)
    const navShare = nums(body?.get('--dsh-sidebar-nav-share'))
    const listShare = nums(body?.get('--dsh-sidebar-list-share'))
    expect([navShare, listShare]).toEqual([7, 13])
    expect(navShare / (navShare + listShare)).toBeCloseTo(0.35)
    expect(body?.get('flex')).toBe('1')
    expect(body?.get('min-height')).toBe('0')
    expect(body?.get('display')).toBe('flex')
    expect(body?.get('flex-direction')).toBe('column')
    // Basis 0 keeps the content out of the split; the shares alone decide the heights.
    expect(nav?.get('flex')).toBe('var(--dsh-sidebar-nav-share) 1 0%')
    expect(list?.get('flex')).toBe('var(--dsh-sidebar-list-share) 1 0%')
    expect(nav?.get('min-height')).toBe('0')
    expect(nav?.get('overflow-y')).toBe('auto')
    expect(nav?.get('overflow-x')).toBe('hidden')
    expect(list?.get('overflow-y')).toBe('auto')
    expect(Number.parseInt(list?.get('min-height') ?? '0', 10)).toBe(0)
  })

  it('keeps navigation rows compact and signals overflow', () => {
    expect(declarations('.root')?.get('--dsh-sidebar-section-height')).toBe('calc(32px + var(--dsh-ui-density-offset, 0px))')
    expect(declarations('.panelRow')?.get('min-height')).toBe('var(--dsh-sidebar-section-height)')
    expect(declarations('.groupHeader')?.get('min-height')).toBe('var(--dsh-sidebar-section-height)')
    expect(declarations('.panelList')?.get('scroll-snap-type')).toBeUndefined()
    // The fade sits in an @supports block that the flat declaration reader skips.
    expect(css).toMatch(/@supports \(animation-timeline: scroll\(\)\)[^}]*\.panelList \{[^}]*mask-image:[^}]*var\(--dsh-nav-fade\)/)
    expect(css).toContain('animation-timeline: scroll(self block);')
  })

  it('shares and cancels the wide shell trailing padding structurally', () => {
    const root = declarations('.root')
    expect(root?.get('--dsh-sidebar-inline-padding')).toBe('8px')
    expect(root?.get('padding')).toBe('6px var(--dsh-sidebar-inline-padding)')
    expect(declarations('.regionArea')?.get('margin-left')).toBe('-4px')
    expect(declarations('.regionArea')?.get('padding-left')).toBe('4px')
    expect(declarations('.regionArea')?.get('margin-right')).toBe(
      'calc(-1 * var(--dsh-sidebar-inline-padding))',
    )
    expect(declarations('.collapsed .regionArea')?.get('margin-left')).toBe('0')
    expect(declarations('.collapsed .regionArea')?.get('padding-left')).toBe('0')
    expect(declarations('.collapsed .regionArea')?.get('margin-right')).toBe('0')
  })

  it('moves the four upper controls while the settings seat only fades', () => {
    const animation = 'rail-in 150ms var(--ds-ease-in-out) backwards'
    for (const selector of [
      '.railIn .iconButton',
      '.railIn .newSession',
      '.railIn .regionArea',
    ]) {
      expect(declarations(selector)?.get('animation')).toBe(animation)
    }
    expect(declarations('.railIn .footArea')?.get('animation')).toBe(
      'rail-fade-in 150ms var(--ds-ease-in-out) backwards',
    )
    expect(css).toMatch(
      /@keyframes rail-in\s*\{\s*from\s*\{\s*opacity: 0;\s*transform: translateX\(49px\);\s*}\s*}/,
    )
    expect(css).toMatch(/@keyframes rail-fade-in\s*\{\s*from\s*\{\s*opacity: 0;\s*}\s*}/)
  })

  it('gives shell rail controls the same base anchor for their shared translation', () => {
    expect(declarations('.collapsed .logoRow')?.get('justify-content')).toBe('flex-start')
    expect(declarations('.collapsed .newSession')?.get('align-self')).toBe('flex-start')
    expect(declarations('.collapsed .newSession')?.get('width')).toBe('36px')
  })

  it('keeps the slotted brand row at the full artwork height', () => {
    expect(declarations('.brandIdentity')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('height')).toBe('24px')
    expect(declarations('.brandName')?.get('line-height')).toBe('24px')
    expect(declarations('.brandName')?.get('font-size')).toBe('16px')
    expect(declarations('.fallbackBrandName')?.get('font-size')).toBe('16px')
    expect(declarations('.fallbackBrandName')?.get('white-space')).toBe('nowrap')
  })
})
