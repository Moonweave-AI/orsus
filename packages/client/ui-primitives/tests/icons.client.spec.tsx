// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import * as primitives from '@moonweaveai/orsus-client-ui-primitives'
import {
  IconAlarmClockOutlineRegular, IconApiOutlineRegular, IconArchiveOutlineRegular, IconFolderCloseRegular,
  IconGoalOutlineRegular, IconSendOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'

afterEach(cleanup)

// Icon components all share the IconProps signature; the barrel also exports
// non-icon atoms (different props shapes), so filter by prefix BEFORE typing.
const NON_GLYPH_ICON_EXPORTS = new Set(['IconButton', 'IconTile', 'IconPicker', 'IconValue'])
const icons = Object.fromEntries(
  Object.entries(primitives).filter(([name]) => name.startsWith('Icon') && !NON_GLYPH_ICON_EXPORTS.has(name)),
) as Record<string, (p: primitives.IconProps) => React.JSX.Element>
const iconNames = Object.keys(icons)

describe('product icon set', () => {
  it('exports regular and medium variants for every public glyph', () => {
    expect(iconNames.length).toBe(290)
    expect(iconNames.some(name => /\d+$/.test(name))).toBe(false)
    const regular = iconNames.filter(name => name.endsWith('Regular')).map(name => name.slice(0, -'Regular'.length))
    const medium = iconNames.filter(name => name.endsWith('Medium')).map(name => name.slice(0, -'Medium'.length))
    expect(medium.sort()).toEqual(regular.sort())
    expect(iconNames).toEqual(expect.arrayContaining([
      'IconMicrophoneOutlineRegular',
      'IconPlanOutlineRegular', 'IconCompactOutlineRegular', 'IconShieldOutlineRegular', 'IconDeliverDocRegular',
      'IconWarningTriangleOutlineRegular', 'IconCompareSplitOutlineRegular', 'IconCloseCircleFillRegular',
    ]))
  })

  it('exports the legacy shield contour and stroke weights for composite glyphs', () => {
    expect(primitives.SHIELD_OUTLINE_PATH).toMatch(/^M6\.80132 /)
    expect([primitives.ICON_REGULAR_STROKE, primitives.ICON_MEDIUM_STROKE]).toEqual([1, 1.3])
    const { container } = render(<primitives.IconShieldOutlineRegular />)
    expect(container.querySelector('path')).not.toBeNull()
  })

  it.each(iconNames)('%s renders an svg with currentColor fills and no hardcoded palette', (name) => {
    const Icon = icons[name]!
    const { container } = render(<Icon />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    const markup = container.innerHTML
    expect(markup).not.toMatch(/#[0-9a-fA-F]{3,8}"/)
    expect(markup).toContain('currentColor')
  })

  it('gives every named thing and action its own glyph', () => {
    const glyphs = Object.values(primitives.conceptIcons).map((Icon) => {
      const { container, unmount } = render(<Icon size={16} />)
      const drawn = container.querySelector('svg')!.innerHTML
      unmount()
      return drawn
    })
    expect(new Set(glyphs).size).toBe(glyphs.length)
  })

  it('size and className props land on the root svg', () => {
    const { container } = render(<IconSendOutlineRegular size={20} className="x" />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('20')
    expect(svg.getAttribute('height')).toBe('20')
    expect(svg.classList.contains('x')).toBe(true)
  })

  it('draws Regular 1.5 and Medium 2 glyph units wide, scaling the line with the glyph', () => {
    for (const size of [16, 20]) {
      const regular = render(<primitives.IconSearchOutlineRegular size={size} />)
      const svg = regular.container.querySelector('svg')!
      expect(svg.getAttribute('stroke-width')).toBe(String(primitives.ICON_LUCIDE_REGULAR_STROKE))
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
      expect(regular.container.innerHTML).not.toContain('vector-effect')
      regular.unmount()
      const medium = render(<primitives.IconSearchOutlineMedium size={size} />)
      expect(medium.container.querySelector('svg')!.getAttribute('stroke-width')).toBe(String(primitives.ICON_LUCIDE_MEDIUM_STROKE))
      medium.unmount()
    }
  })

  it('fills solid-state glyphs with currentColor and leaves line glyphs unfilled', () => {
    const filled = render(<primitives.IconPinFillRegular />)
    expect(filled.container.querySelector('svg')!.getAttribute('fill')).toBe('currentColor')
    filled.unmount()
    const line = render(<primitives.IconPinOutlineRegular />)
    expect(line.container.querySelector('svg')!.getAttribute('fill')).toBe('none')
  })

  it('draws the tree corner elbow with the shared stroke weights', () => {
    for (const [Icon, stroke] of [[primitives.IconTreeCornerRegular, 1.5], [primitives.IconTreeCornerMedium, 2]] as const) {
      const { container, unmount } = render(<Icon />)
      expect(container.querySelector('svg')!.getAttribute('stroke-width')).toBe(String(stroke))
      unmount()
    }
  })

  it('exports regular and medium permission glyphs', () => {
    const pairs = [
      [primitives.PermissionIconReadOnlyRegular, primitives.PermissionIconReadOnlyMedium],
      [primitives.PermissionIconWorkspaceWriteRegular, primitives.PermissionIconWorkspaceWriteMedium],
      [primitives.PermissionIconFullAccessRegular, primitives.PermissionIconFullAccessMedium],
      [primitives.PermissionIconAutoReviewRegular, primitives.PermissionIconAutoReviewMedium],
    ] as const
    for (const [Regular, Medium] of pairs) {
      const regular = render(<Regular />)
      expect(regular.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1')
      regular.unmount()
      const medium = render(<Medium />)
      expect(medium.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.3')
      medium.unmount()
    }
  })

  it('exports both weights for every reference kind', () => {
    for (const kind of ['session', 'file', 'folder'] as const) {
      const regular = render(<primitives.ReferenceIconRegular kind={kind} />)
      expect(regular.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1')
      regular.unmount()
      const medium = render(<primitives.ReferenceIconMedium kind={kind} />)
      expect(medium.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.3')
      medium.unmount()
    }
  })

  it('each glyph defaults to its own drawn size, not one set-wide default', () => {
    const api = render(<IconApiOutlineRegular />)
    expect(api.container.querySelector('svg')!.getAttribute('width')).toBe('14')
    const folder = render(<IconFolderCloseRegular />)
    expect(folder.container.querySelector('svg')!.getAttribute('width')).toBe('16')
    const archive = render(<IconArchiveOutlineRegular />)
    expect(archive.container.querySelector('svg')!.getAttribute('width')).toBe('20')
    const alarm = render(<IconAlarmClockOutlineRegular />)
    expect(alarm.container.querySelector('svg')!.getAttribute('width')).toBe('16')
  })

  it('renders reusable goal glyphs without document-global ids', () => {
    const { container } = render(<><IconGoalOutlineRegular /><IconGoalOutlineRegular /></>)
    expect(container.querySelector('[id]')).toBeNull()
    expect(container.querySelector('[clip-path]')).toBeNull()
  })
})

describe('OrsusMark', () => {
  it('renders the canonical lunar crescent mark at the requested size', () => {
    const { container } = render(<primitives.OrsusMark />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('width')).toBe('24')
    expect(svg.getAttribute('height')).toBe('24')
    expect(svg.getAttribute('viewBox')).toBe('0 0 1024 1024')
    expect(container.querySelectorAll('path')).toHaveLength(1)
  })
})

describe('BrandWordmark', () => {
  it('renders the supplied name with or without its leading mark', () => {
    const view = render(<primitives.BrandWordmark label="Test name" />)
    expect(view.container.textContent).toBe('Test name')
    expect(view.container.querySelectorAll('svg')).toHaveLength(1)

    view.rerender(<primitives.BrandWordmark label="Updated name" includeMark={false} />)
    expect(view.container.textContent).toBe('Updated name')
    expect(view.container.querySelector('svg')).toBeNull()
  })
})
