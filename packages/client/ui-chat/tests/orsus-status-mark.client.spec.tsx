// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { OrsusStatusMark } from '../src/client/chat/OrsusStatusMark.tsx'

afterEach(cleanup)

describe('OrsusStatusMark', () => {
  it('renders the Orsus mark without inline styles on the seat', () => {
    const view = render(<OrsusStatusMark />)
    const icon = view.container.firstElementChild!
    expect(icon.tagName).toBe('SPAN')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('svg')).not.toBeNull()
    expect(view.container.querySelector('[style]')).toBeNull()
  })
})
