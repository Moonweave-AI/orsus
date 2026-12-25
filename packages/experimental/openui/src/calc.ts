/** The fixed arithmetic of the `Calc` part. Values are numbers, field names, or nested calculations; nothing is evaluated as code. */

import { LIMITS, OPERATIONS } from './schema.ts'

/** One operation a calculation may use. */
export type Operation = typeof OPERATIONS[number]

function operation(value: unknown): Operation | undefined {
  return OPERATIONS.find(known => known === value)
}

function operand(value: unknown, lookup: (name: string) => unknown, depth: number): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') {
    const read = lookup(value)
    return typeof read === 'number' && Number.isFinite(read) ? read : undefined
  }
  if (typeof value !== 'object' || value === null || !('operation' in value) || !('values' in value)) return undefined
  return calculate(value.operation, value.values, lookup, depth + 1)
}

/**
 * Compute one calculation.
 * @param name - the operation.
 * @param values - its operands.
 * @param lookup - the current value of a named field.
 * @param depth - nesting level, bounded by the depth limit.
 * @returns the result, or undefined when an operand is missing or the result is not finite.
 */
export function calculate(
  name: unknown, values: unknown, lookup: (name: string) => unknown, depth = 0,
): number | undefined {
  const known = operation(name)
  if (known === undefined || !Array.isArray(values) || values.length === 0 || depth > LIMITS.depth) return undefined
  const numbers: number[] = []
  for (const value of values.slice(0, LIMITS.items)) {
    const read = operand(value, lookup, depth)
    if (read === undefined) return undefined
    numbers.push(read)
  }
  const [first = 0, ...rest] = numbers
  const results: Record<Operation, () => number> = {
    sum: () => numbers.reduce((total, next) => total + next, 0),
    difference: () => rest.reduce((total, next) => total - next, first),
    product: () => numbers.reduce((total, next) => total * next, 1),
    ratio: () => rest.reduce((total, next) => total / next, first),
    minimum: () => Math.min(...numbers),
    maximum: () => Math.max(...numbers),
    round: () => {
      const scale = 10 ** Math.min(6, Math.max(0, Math.round(rest[0] ?? 0)))
      return Math.round(first * scale) / scale
    },
  }
  const result = results[known]()
  return Number.isFinite(result) ? result : undefined
}

/**
 * Write a computed figure.
 * @param value - the figure.
 * @param unit - text after it.
 * @returns at most two decimals with digit grouping.
 */
export function figureText(value: number, unit: string): string {
  const shown = value.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return unit === '' ? shown : `${shown} ${unit}`
}
