/** The Host entry registers without behavior. */
import { expect, it } from 'vitest'
import { apply } from '../src/index.ts'

it('adds no Host behavior', () => {
  expect(apply).toBeTypeOf('function')
  apply()
})
