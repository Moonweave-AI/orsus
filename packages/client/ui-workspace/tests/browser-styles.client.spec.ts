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

  it('adds no inset or scrollbar of its own inside the shell scrollport', () => {
    expect(root?.get('padding-right')).toBeUndefined()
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

  it('uses the compact section header whose arrangement label keeps its text on one line', () => {
    const header = declarations('.sectionHeader')
    const label = declarations('.sectionLabel')
    expect(list?.get('scrollbar-gutter')).toBeUndefined()
    expect(header?.get('height')).toBe('39px')
    expect(header?.get('font-size')).toBe('var(--dsw-font-size-12)')
    expect(header?.get('justify-content')).toBe('flex-start')
    expect(header?.get('padding')).toBe('0 4px 0 8px')
    expect(header?.get('min-width')).toBe('0')
    expect(header?.get('width')).toBe('100%')
    expect(header?.get('box-sizing')).toBe('border-box')
    expect(label?.get('flex')).toBe('none')
    expect(label?.get('white-space')).toBe('nowrap')
  })

  it('hangs rows from the group branch and separates workspace groups by 4px', () => {
    expect(declarations('.branch')?.get('margin-inline-start')).toBe('11px')
    expect(declarations('.branch')?.get('padding-inline-start')).toBe('8px')
    expect(declarations('.groupSection')?.get('margin-bottom')).toBe('4px')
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
    expect(rowDeclarations('.projectRow')?.get('height')).toBe('var(--dsw-control-h-sm)')
    expect(rowDeclarations('.sessionRow')?.get('height')).toBe('var(--dsw-control-h-sm)')
    expect(declarations('.branchAction')?.get('height')).toBe('var(--dsw-control-h-sm)')
    // One leading status cell for every session row, grouped or flat: the cell
    // hosts either the row's status dot or the leading seat, and it reserves its
    // own box, so the row's one gap separates it from the title in every view.
    expect(rowDeclarations('.slot')?.get('width')).toBe('12px')
    expect(rowDeclarations('.slot')?.get('height')).toBe('20px')
    expect(rowDeclarations('.sessionRow > .rowMain')?.get('gap')).toBe('8px')
    expect(rowDeclarations('.searchResultRow')?.get('min-height')).toBe('48px')
    expect(rowDeclarations('.sessionRow.selected')?.get('background'))
      .toBe('var(--dsw-state-selected)')
  })

  it('marquees a clipped session title on row hover', () => {
    // The crawl itself is scripted in Rows.tsx frame by frame, so the title
    // declares no scroll-behavior; the stylesheet keeps the hovered cell
    // unclipped and fades whichever edges cut text mid-travel, on the title
    // span itself so the status slot beside it keeps its full color.
    expect(rowDeclarations('.title')?.get('min-width')).toBe('0')
    expect(rowDeclarations('.title')?.get('scroll-behavior')).toBeUndefined()
    expect(rowDeclarations('.sessionRow:hover .title')?.get('text-overflow')).toBe('clip')
    expect(rowDeclarations('.sessionRow .title[data-scrolled]')?.get('mask-image'))
      .toBe('linear-gradient(to right, transparent, #000 12px)')
    expect(rowDeclarations('.sessionRow .title[data-clipped]')?.get('mask-image'))
      .toBe('linear-gradient(to left, transparent, #000 12px)')
    expect(rowDeclarations('.sessionRow .title[data-scrolled][data-clipped]')?.get('mask-image'))
      .toBe('linear-gradient(to right, transparent, #000 12px, #000 calc(100% - 12px), transparent)')
  })

  it('keeps row actions in layout and hides them by opacity on fine pointers only', () => {
    expect(rowDeclarations('.rowActions')?.get('display')).toBe('inline-flex')
    expect(rowDeclarations('.rowActions')?.get('margin-inline-start')).toBe('auto')
    const media = rowsCss.slice(rowsCss.indexOf('@media (hover: hover) and (pointer: fine)'))
    expect(media).toMatch(/\.sessionRow:not\(:hover, :focus-within, \.menuOpen\) > \.rowActions,[^{]*\{\s*opacity: 0;/)
  })

  it('pins both rail controls to the shared left anchor during the column slide', () => {
    expect(declarations('.rail .sectionHeader')?.get('justify-content')).toBe('flex-start')
    expect(declarations('.rail .iconButton')?.get('width')).toBe('36px')
    expect(declarations('.rail .search')?.get('width')).toBe('36px')
  })

  it('uses explicit attributes instead of :has() in Rows.module.css and prevents SessionManager column overlap', () => {
    const managerCss = readFileSync(fileURLToPath(new URL('../src/client/manager/SessionManager.module.css', import.meta.url)), 'utf8')
    const titleCss = readFileSync(fileURLToPath(new URL('../src/client/session-actions/SessionTitle.module.css', import.meta.url)), 'utf8')
    expect(rowsCss).not.toContain(':has(')
    expect(rowDeclarations('.projectRow[data-has-menu] > .rowMain')?.get('padding-inline-end')).toBe('30px')
    expect(rowDeclarations('.slot[data-slot-active] > .status')?.get('display')).toBe('none')
    // A slot seat keeps its wrapper when nothing fills it, so only a filled one may replace the kind icon.
    expect(rowDeclarations('.slot > [data-slot]:not(:empty) ~ .kindIcon')?.get('display')).toBe('none')

    expect(declarationsFrom(managerCss, '.header')?.get('flex-wrap')).toBe('wrap')
    expect(declarationsFrom(managerCss, '.table td')?.get('overflow')).toBe('hidden')
    expect(declarationsFrom(managerCss, '.table th:nth-child(2)')?.get('inline-size')).toBe('124px')
    expect(declarationsFrom(managerCss, '.table th:last-child')?.get('inline-size')).toBe('48px')

    expect(declarationsFrom(titleCss, '.title')?.get('font-weight')).toBe('500')
    expect(declarationsFrom(titleCss, '.error')?.get('position')).toBe('absolute')
  })
})
