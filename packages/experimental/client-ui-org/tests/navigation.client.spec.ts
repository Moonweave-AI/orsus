/** Circle picker keyboard targets. */
import { expect, it } from 'vitest'
import { pickerTarget } from '../src/chart/navigation.ts'

it('moves down and up, clamps at the ends, and supports Home and End', () => {
  expect(pickerTarget('ArrowDown', 0, 3)).toBe(1)
  expect(pickerTarget('ArrowDown', 2, 3)).toBe(2)
  expect(pickerTarget('ArrowUp', 2, 3)).toBe(1)
  expect(pickerTarget('ArrowUp', 0, 3)).toBe(0)
  expect(pickerTarget('Home', 2, 3)).toBe(0)
  expect(pickerTarget('End', 0, 3)).toBe(2)
})

it('ignores unrelated keys and empty lists', () => {
  expect(pickerTarget('Enter', 0, 3)).toBeUndefined()
  expect(pickerTarget('ArrowDown', 0, 0)).toBeUndefined()
})
