/** Circle picker keyboard targets. */
import { expect, it } from 'vitest'
import { DEFAULT_LONG_LIST_THRESHOLD, OrgConfigError, pickerTarget, resolveLongListThreshold } from '../src/chart/navigation.ts'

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

it('validates the long-list threshold', () => {
  expect(resolveLongListThreshold(undefined)).toBe(DEFAULT_LONG_LIST_THRESHOLD)
  expect(resolveLongListThreshold(3)).toBe(3)
  for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => resolveLongListThreshold(bad)).toThrow(OrgConfigError)
  expect(new OrgConfigError('x').name).toBe('OrgConfigError')
})
