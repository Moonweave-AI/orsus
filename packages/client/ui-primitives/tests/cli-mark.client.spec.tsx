// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CliMark } from '@moonweaveai/orsus-client-ui-primitives'

afterEach(cleanup)

const fills = (root: ParentNode) => [...root.querySelectorAll('path')].map(path => path.getAttribute('fill'))

it('paints a mark in its brand colour, or in the text colour when the brand is black', () => {
  const view = render(<CliMark id="claude-code" />)
  expect(view.container.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true')
  expect(fills(view.container)).toEqual(['#D97757'])
  view.rerender(<CliMark id="cursor" size={20} />)
  expect(view.container.querySelector('svg')!.getAttribute('width')).toBe('20')
  expect(fills(view.container)).toEqual(['currentColor'])
})

it('gives every coloured mark on a page its own gradient', () => {
  const { container } = render(<><CliMark id="codex" /><CliMark id="codex" /></>)
  const ids = [...container.querySelectorAll('linearGradient')].map(gradient => gradient.id)
  expect(new Set(ids).size).toBe(2)
  expect(fills(container)).toEqual(ids.map(id => `url(#${id})`))
})

it('shows a terminal for a command the person added and the Orsus mark for Orsus', () => {
  const view = render(<CliMark id="constructor" />)
  expect(view.container.querySelector('[data-cli-mark="terminal"]')).not.toBeNull()
  view.rerender(<CliMark id="orsus" />)
  expect(view.container.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1024 1024')
})
