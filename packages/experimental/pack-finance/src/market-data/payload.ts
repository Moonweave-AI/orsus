/**
 * Readers for untrusted JSON response bodies of the finance market-data adapters.
 * @module @moonweaveai/orsus-experimental-pack-finance/market-data/payload
 */

import { PackFinanceError } from '../errors.ts'

const DECODER = new TextDecoder()

/**
 * Narrow a JSON value to a plain object.
 * @param value - parsed JSON value.
 * @returns the value as a record; `undefined` for arrays, `null`, and primitives.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Read a finite number from a JSON number or a non-blank numeric string.
 * @param value - parsed JSON value.
 * @returns the finite number; `undefined` for anything else.
 */
export function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/**
 * Read a non-blank string.
 * @param value - parsed JSON value.
 * @returns the trimmed string; `undefined` for blank strings and non-strings.
 */
export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Keep the plain-object entries of a JSON array.
 * @param value - parsed JSON value.
 * @returns the object entries in their original order; empty when `value` is not an array.
 */
export function recordsOf(value: unknown): readonly Record<string, unknown>[] {
  const list = Array.isArray(value) ? value : []
  return list.flatMap((row) => {
    const obj = asRecord(row)
    return obj === undefined ? [] : [obj]
  })
}

/**
 * Decode a UTF-8 response body as JSON.
 * @param bytes - response body.
 * @param subject - message prefix naming the adapter and request, for example `CCXT public trades`.
 * @returns the parsed JSON value.
 * @throws PackFinanceError `FINANCE_HTTP` "`subject` returned malformed JSON" when the body is not JSON.
 */
export function parsePayloadJson(bytes: Uint8Array, subject: string): unknown {
  try {
    return JSON.parse(DECODER.decode(bytes))
  } catch (error: unknown) {
    throw new PackFinanceError(`${subject} returned malformed JSON`, 'FINANCE_HTTP', { cause: error })
  }
}

/**
 * Decode a UTF-8 response body that must hold one JSON object.
 * @param bytes - response body.
 * @param subject - message prefix naming the adapter and request, for example `SEC EDGAR submissions`.
 * @returns the parsed object.
 * @throws PackFinanceError `FINANCE_HTTP` "`subject` returned malformed JSON" when the body is not JSON, or
 *   "`subject` response must be a JSON object" when it is JSON of another type.
 */
export function parsePayloadObject(bytes: Uint8Array, subject: string): Record<string, unknown> {
  const obj = asRecord(parsePayloadJson(bytes, subject))
  if (obj === undefined) {
    throw new PackFinanceError(`${subject} response must be a JSON object`, 'FINANCE_HTTP')
  }
  return obj
}
