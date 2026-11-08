// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CantiluneStatusMark } from '../src/client/chat/CantiluneStatusMark.tsx'

afterEach(cleanup)

describe('CantiluneStatusMark', () => {
  it('renders the Cantilune mark without inline styles on the seat', () => {
    const view = render(<CantiluneStatusMark />)
    const icon = view.container.firstElementChild!
    expect(icon.tagName).toBe('SPAN')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.querySelector('svg')).not.toBeNull()
    expect(view.container.querySelector('[style]')).toBeNull()
  })
})
