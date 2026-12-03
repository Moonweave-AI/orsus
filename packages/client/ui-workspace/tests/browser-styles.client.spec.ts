/**
 * WorkspaceBrowser spacing contract, asserted against the CSS text on disk:
 * rows keep their natural height inside the shell's shared scrollport,
 * and flat, grouped, and search views keep their intended rhythm.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/rows/WorkspaceBrowser.module.css', import.meta.url)), 'utf8')
const rowsCss = readFileSync(fileURLToPath(new URL('../src/client/rows/Rows.module.css', import.meta.url)), 'utf8')

/**
 * Declarations of one selector rule, keyed by property with whitespace collapsed.
 * Declaration order and trailing semicolons are normalized away.
 * @param selector - one exact selector, including a leading dot for local classes.
 * @returns the rule's declarations, or undefined when no such rule exists.
 */
function declarationsFrom(source: string, selector: string): Map<string, string> | undefined {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const found = new Map<string, string>()
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
  }
  return found.size === 0 ? undefined : found
}

const declarations = (selector: string): Map<string, string> | undefined => declarationsFrom(css, selector)
const rowDeclarations = (selector: string): Map<string, string> | undefined => declarationsFrom(rowsCss, selector)

describe('WorkspaceBrowser.module.css list', () => {
  const root = declarations('.root')
  const listArea = declarations('.listArea')
  const list = declarations('.list')

  it('keeps its natural height in the shared navigation scroll flow', () => {
    expect(list).toBeDefined()
    expect(root?.get('flex')).toBe('none')
    expect(listArea?.get('flex')).toBe('none')
    expect(declarations('.treeBody')?.get('flex')).toBe('none')
    expect(list?.get('flex')).toBe('none')
    expect(list?.get('overflow')).toBe('visible')
    expect(list?.get('overflow-y')).toBeUndefined()
  })

  it('keeps the shell trailing inset without reserving another scrollbar', () => {
    expect(root?.get('--dsh-session-list-edge-inset')).toBe('var(--dsh-sidebar-inline-padding)')
    expect(root?.get('padding-right')).toBe('var(--dsh-session-list-edge-inset)')
    expect(listArea?.get('margin-left')).toBe('0')
    expect(listArea?.get('padding-left')).toBe('0')
    expect(listArea?.get('margin-right')).toBe('0')
    expect(listArea?.get('overflow')).toBe('visible')
    expect(list?.get('margin-right')).toBeUndefined()
    expect(list?.get('margin-left')).toBe('0')
    expect(list?.get('padding-left')).toBe('0')
    expect(list?.get('padding-right')).toBeUndefined()
    expect(declarations('.list::-webkit-scrollbar')).toBeUndefined()
  })

  it('uses the compact Work section header aligned to the 8px left guide and truncating on the right', () => {
    const header = declarations('.sectionHeader')
    const label = declarations('.sectionLabel')
    expect(list?.get('scrollbar-gutter')).toBeUndefined()
    expect(header?.get('height')).toBe('26px')
    expect(header?.get('font-size')).toBe('12px')
    expect(header?.get('justify-content')).toBe('flex-start')
    expect(header?.get('padding')).toBe('0 4px 0 8px')
    expect(header?.get('min-width')).toBe('0')
    expect(header?.get('width')).toBe('100%')
    expect(header?.get('box-sizing')).toBe('border-box')
    expect(label?.get('flex')).toBe('0 1 auto')
    expect(label?.get('max-width')).toBe('none')
    expect(label?.get('min-width')).toBe('0')
    expect(label?.get('overflow')).toBe('hidden')
    expect(label?.get('text-overflow')).toBe('ellipsis')
    expect(label?.get('white-space')).toBe('nowrap')
    expect(label?.get('text-align')).toBe('left')
  })

  it('keeps 2px between rows and 4px between workspace groups', () => {
    expect(declarations('.flatList > * + *')?.get('margin-top')).toBe('2px')
    expect(declarations(".searchTree > [role='treeitem'] + [role='treeitem']")?.get('margin-top')).toBe('2px')
    expect(declarations('.groupSection > * + *')?.get('margin-top')).toBe('2px')
    expect(declarations('.groupSection + .groupSection')?.get('margin-top')).toBe('4px')
  })

  it('draws drag targets as a leading chevron joined to the insertion line', () => {
    const listTopMarker = declarations('.listTopDropIndicator')
    const workspaceMarker = declarations('.workspaceDropBefore::before')
    const sessionMarker = rowDeclarations('.sessionRow.dropBefore::before')
    expect(listTopMarker?.get('top')).toBe('-8px')
    expect(listTopMarker?.get('left')).toBe('0')
    expect(workspaceMarker?.get('left')).toBe('0')
    expect(sessionMarker?.get('left')).toBe('0')
    for (const marker of [listTopMarker, workspaceMarker, sessionMarker]) {
      expect(marker?.get('height')).toBe('12px')
      expect(marker?.get('background')).not.toContain('radial-gradient')
      expect(marker?.get('background')).toContain('55deg')
      expect(marker?.get('background')).toContain('125deg')
      expect(marker?.get('background')).toContain('calc(50% - 1px) calc(50% + 1px)')
      expect(marker?.get('background')).toContain('0 0 / 5px 7px')
      expect(marker?.get('background')).toContain('0 5px / 5px 7px')
      expect(marker?.get('background')).toContain('4px 5px / calc(100% - 4px) 2px')
    }
  })

  it('keeps the overflow control, search field, and row heights', () => {
    expect(declarations('.sessionOverflowButton')?.get('height')).toBe('28px')
    expect(declarations('.searchExpanded')?.get('height')).toBe('30px')
    expect(rowDeclarations('.projectRow')?.get('height')).toBe('26px')
    expect(rowDeclarations('.sessionRow')?.get('height')).toBe('30px')
    // One leading status cell for every session row, grouped or flat: the cell
    // hosts either the row's status dot or the leading seat, and it reserves its
    // own box, so the title's one shared margin below needs no per-view override.
    expect(rowDeclarations('.slot')?.get('width')).toBe('16px')
    expect(rowDeclarations('.slot')?.get('height')).toBe('20px')
    expect(rowDeclarations('.sessionRow .title')?.get('margin')).toBe('0 6px 0 4px')
    expect(rowDeclarations('.searchResultRow')?.get('min-height')).toBe('48px')
    expect(rowDeclarations('.sessionRow.selected')?.get('background'))
      .toBe('var(--dsw-alias-interactive-bg-hover)')
  })

  it('marquees a clipped session title on row hover', () => {
    // The crawl itself is scripted in Rows.tsx frame by frame, so the title
    // declares no scroll-behavior; the stylesheet keeps the hovered cell
    // unclipped and fades whichever edges cut text mid-travel, on the title
    // span itself so the status slot beside it keeps its full color.
    expect(rowDeclarations('.sessionRow .title')?.get('flex')).toBe('1')
    expect(rowDeclarations('.sessionRow .title')?.get('scroll-behavior')).toBeUndefined()
    expect(rowDeclarations('.sessionRow:hover .title')?.get('text-overflow')).toBe('clip')
    expect(rowDeclarations('.sessionRow .title[data-scrolled]')?.get('mask-image'))
      .toBe('linear-gradient(to right, transparent, #000 12px)')
    expect(rowDeclarations('.sessionRow .title[data-clipped]')?.get('mask-image'))
      .toBe('linear-gradient(to left, transparent, #000 12px)')
    expect(rowDeclarations('.sessionRow .title[data-scrolled][data-clipped]')?.get('mask-image'))
      .toBe('linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent)')
  })

  it('pins both rail controls to the shared left anchor during the column slide', () => {
    expect(declarations('.rail .sectionHeader')?.get('justify-content')).toBe('flex-start')
    expect(declarations('.rail .iconButton')?.get('width')).toBe('36px')
    expect(declarations('.rail .search')?.get('width')).toBe('36px')
  })
})
