// @vitest-environment jsdom
/** Brand marks and their fallback use the same tile in the directory and detail views. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AppMark } from '@moonweaveai/orsus-client-ui-primitives'

afterEach(cleanup)

it.each(['obsidian', 'qq', 'wechat', 'tailscale', 'wikimediacommons', 'rss', 'googlecalendar', 'docker'])(
  'renders the bundled %s mark at row and page sizes',
  (mark) => {
    for (const size of [36, 56] as const) {
      const { container } = render(<AppMark mark={mark} name={mark} size={size} />)
      const tile = container.querySelector('[data-app-mark]')
      expect(tile?.getAttribute('data-app-mark')).toBe(mark)
      expect(tile?.getAttribute('data-size')).toBe(String(size))
      expect(tile?.querySelector('svg path')?.getAttribute('d')).toBeTruthy()
      expect(tile?.querySelector('img')).toBeNull()
    }
  },
)

it('keeps the app name initial when no artwork is bundled', () => {
  const { container } = render(<AppMark mark="missing" name="Example" />)
  expect(container.textContent).toBe('E')
})

it('lightens only a dark brand colour on the dark theme', () => {
  const lift = (mark: string) => {
    const { container } = render(<AppMark mark={mark} name={mark} />)
    const style = container.querySelector('svg')?.style
    return [style?.getPropertyValue('--app-mark-fill'), Number.parseInt(style?.getPropertyValue('--app-mark-lift') ?? '', 10)] as const
  }
  expect(lift('confluence')[0]).toMatch(/^#[0-9A-F]{6}$/iu)
  expect(lift('confluence')[1]).toBeGreaterThan(20)
  expect(lift('spotify')[1]).toBe(0)
  // Black marks follow the text colour on both themes.
  expect(lift('github')[0]).toBe('')
})
