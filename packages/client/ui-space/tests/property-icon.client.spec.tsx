// @vitest-environment jsdom
/** The attribute type icon treats member like person. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { PropertyIcon } from '../src/client/SpaceDatabaseView.tsx'

afterEach(cleanup)

it('draws the same icon for member and person attributes', () => {
  const person = render(<PropertyIcon type="person" />).container.innerHTML
  cleanup()
  const member = render(<PropertyIcon type="member" />).container.innerHTML
  expect(member).toBe(person)
  cleanup()
  expect(render(<PropertyIcon type="text" />).container.innerHTML).not.toBe(member)
})
