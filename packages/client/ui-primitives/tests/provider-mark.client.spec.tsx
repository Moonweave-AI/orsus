// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ProviderMark } from '@moonweaveai/cantilune-client-ui-primitives'

afterEach(cleanup)

it('draws Google in brand colors and the other providers in the button color', () => {
  const view = render(<ProviderMark provider="google" />)
  const google = view.container.querySelector('svg')!
  expect(google.getAttribute('aria-hidden')).toBe('true')
  expect(google.getAttribute('width')).toBe('16')
  expect([...google.querySelectorAll('path')].map(path => path.getAttribute('fill'))).toEqual([
    '#4285F4', '#34A853', '#FBBC05', '#EA4335',
  ])
  view.rerender(<ProviderMark provider="github" />)
  expect(view.container.querySelector('path')!.getAttribute('fill')).toBe('currentColor')
  view.rerender(<ProviderMark provider="apple" size={18} />)
  expect(view.container.querySelector('svg')!.getAttribute('width')).toBe('18')
  expect(view.container.querySelector('path')!.getAttribute('d')!.length).toBeGreaterThan(20)
})
