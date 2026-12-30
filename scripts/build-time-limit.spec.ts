import { expect, it } from 'vitest'
import { buildTimeLimit } from './build-time-limit.ts'

it('keeps a limit unless the machine asks for a longer one', () => {
  expect(buildTimeLimit(15_000, {})).toBe(15_000)
  expect(buildTimeLimit(15_000, { ORSUS_BUILD_TIME_SCALE: '1' })).toBe(15_000)
  expect(buildTimeLimit(15_000, { ORSUS_BUILD_TIME_SCALE: '10' })).toBe(150_000)
})

it.each(['', '0', '-1', '1.5', '21', 'fast'])('rejects the factor %j', (factor) => {
  expect(() => buildTimeLimit(1, { ORSUS_BUILD_TIME_SCALE: factor })).toThrow('whole number from 1 to 20')
})
