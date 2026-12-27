// @vitest-environment jsdom
/** Logos of the apps in the catalogue: a drawing, a bundled mark or a neutral symbol, never a letter. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import catalogue from '@moonweaveai/orsus-experimental-integrations/catalogue.json' with { type: 'json' }
import { BrandAppMark } from '../src/client/BrandAppMark.tsx'
import artwork from '../src/client/brand-artwork.json' with { type: 'json' }
import { inkMarks } from '../src/client/brand-ink-marks.tsx'
import { drawnMarks } from '../src/client/brand-marks.ts'

afterEach(cleanup)

describe('app logos', () => {
  it('shows every catalogue entry with artwork instead of a letter', () => {
    for (const { name, mark } of catalogue) {
      const { container, unmount } = render(<BrandAppMark name={name} mark={mark} />)
      expect(container.querySelector('[data-app-mark]'), name).not.toBeNull()
      expect(container.textContent, `${name} (${mark})`).toBe('')
      unmount()
    }
  })

  it('has one self-contained vector drawing for every listed name', () => {
    expect(Object.keys(artwork)).toEqual([...drawnMarks])
    for (const [slug, svg] of Object.entries(artwork)) {
      const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
      expect(root.tagName, slug).toBe('svg')
      expect(root.getAttribute('viewBox'), slug).toBe('0 0 24 24')
      expect(root.querySelector('image, script, foreignObject, text, style, a'), slug).toBeNull()
      const links = [...root.querySelectorAll('*')].flatMap(node => [...node.attributes]).filter(({ name }) => name.endsWith('href'))
      expect(links.every(({ value }) => value.startsWith('#')), slug).toBe(true)
    }
  })

  it('draws a black logo in the colour of the text', () => {
    for (const slug of Object.keys(inkMarks)) {
      const { container, unmount } = render(<BrandAppMark name={slug} mark={slug} size={56} />)
      const tile = container.querySelector(`[data-app-mark="${slug}"]`)
      expect(tile?.getAttribute('data-size')).toBe('56')
      expect(tile?.innerHTML, slug).toContain('currentColor')
      expect(tile?.innerHTML, slug).not.toMatch(/#[0-9a-f]{3,6}/iu)
      unmount()
    }
  })

  it('loads a drawing once and shows it in the tile', async () => {
    const { container } = render(<BrandAppMark name="Feishu" mark="feishu" className="extra" />)
    await waitFor(() => { expect(container.querySelector('img')).not.toBeNull() })
    expect(container.querySelector('[data-app-mark="feishu"]')?.classList.contains('extra')).toBe(true)
    expect(decodeURIComponent(container.querySelector('img')?.getAttribute('src') ?? '')).toBe(`data:image/svg+xml,${artwork.feishu}`)
  })
})
