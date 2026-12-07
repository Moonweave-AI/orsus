/**
 * Typed readers for provider JSON. Provider bodies are untrusted: every reader answers a neutral default for a
 * missing or mistyped field instead of throwing.
 * @module @moonweaveai/cantilune-experimental-connectors/json
 */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** A JSON object. */
export type JsonObject = { readonly [key: string]: JsonValue }

/**
 * Parse JSON text.
 * @param text - candidate JSON.
 * @returns the value, or `undefined` for text that is not JSON.
 */
export function parseJson(text: string): JsonValue | undefined {
  try {
    return JSON.parse(text) as JsonValue
  } catch (error: unknown) {
    // Provider bodies and push payloads are untrusted; unparseable text is reported as absent, not thrown.
    void error
    return undefined
  }
}

/**
 * Narrow to an object.
 * @param value - candidate.
 * @returns whether it is a non-null, non-array object.
 */
export function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read an object member that is itself an object.
 * @param value - parent.
 * @param key - member name.
 * @returns the member, or `undefined`.
 */
export function getObject(value: JsonValue | undefined, key: string): JsonObject | undefined {
  const member = isObject(value) ? value[key] : undefined
  return isObject(member) ? member : undefined
}

/**
 * Read an array member.
 * @param value - parent.
 * @param key - member name.
 * @returns the elements, or an empty list.
 */
export function getArray(value: JsonValue | undefined, key: string): readonly JsonValue[] {
  const member = isObject(value) ? value[key] : undefined
  return Array.isArray(member) ? member : []
}

/**
 * Read a string member.
 * @param value - parent.
 * @param key - member name.
 * @returns the string, or `''`.
 */
export function getString(value: JsonValue | undefined, key: string): string {
  const member = isObject(value) ? value[key] : undefined
  return typeof member === 'string' ? member : ''
}

/**
 * Read a numeric member that may arrive as a decimal string, as Google does for expirations.
 * @param value - parent.
 * @param key - member name.
 * @returns the finite number, or `undefined`.
 */
export function getNumber(value: JsonValue | undefined, key: string): number | undefined {
  const member = isObject(value) ? value[key] : undefined
  const number = typeof member === 'string' && member.trim() !== '' ? Number(member) : member
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}
