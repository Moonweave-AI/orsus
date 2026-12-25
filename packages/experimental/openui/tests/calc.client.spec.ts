/** The calculation part does a fixed set of operations over numbers and field names. */
import { expect, it } from 'vitest'
import { calculate, figureText } from '../src/calc.ts'

const none = () => undefined

it('computes each operation', () => {
  const results = {
    sum: 12, difference: 6, product: 54, ratio: 1.5, minimum: 3, maximum: 9,
  }
  for (const [operation, result] of Object.entries(results)) {
    expect(calculate(operation, operation === 'sum' || operation === 'product' ? [9, 3, ...(operation === 'sum' ? [0] : [2])] : [9, ...(operation === 'ratio' ? [6] : [3])], none))
      .toBe(result)
  }
  expect(calculate('round', [2.345, 1], none)).toBe(2.3)
  expect(calculate('round', [2.5], none)).toBe(3)
  expect(figureText(1204.456, 'days')).toBe('1,204.46 days')
})

it('has no result for unknown operations, missing fields, text as code, or a division by zero', () => {
  for (const [operation, values] of [
    ['eval', [1]], ['sum', []], ['sum', 'x'], ['sum', ['1+1']], ['sum', [{}]], ['sum', [Number.NaN]], ['ratio', [1, 0]],
    ['sum', [{ operation: 'sum', values: [null] }]],
  ] as const) expect(calculate(operation, values, none)).toBeUndefined()
  let deep: unknown = 1
  for (let level = 0; level < 12; level++) deep = { operation: 'sum', values: [deep] }
  expect(calculate('sum', [deep], none)).toBeUndefined()
})
