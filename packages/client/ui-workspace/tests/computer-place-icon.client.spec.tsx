// @vitest-environment jsdom
/** Each computer a Session operates has its own mark. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ComputerGroupIcon, ComputerPlaceIcon } from '../src/client/rows/ComputerPlaceIcon.tsx'

afterEach(cleanup)

it('draws a different icon for each place and one for the group', () => {
  const marks = (['tab', 'mine', 'own'] as const).map((place) => {
    const view = render(<ComputerPlaceIcon place={place} />)
    return view.container.innerHTML
  })
  expect(new Set(marks).size).toBe(3)
  expect(render(<ComputerGroupIcon size={14} />).container.querySelector('svg')).not.toBeNull()
})
