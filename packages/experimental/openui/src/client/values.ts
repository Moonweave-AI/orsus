/**
 * Read model-written prop values. The parser does not enforce types or limits everywhere, so every part reads its props
 * through these and cuts what exceeds the limits.
 */

import { LIMITS } from '../schema.ts'

/**
 * Read a short text.
 * @param value - a prop value.
 * @param max - longest text kept.
 * @returns the text, or an empty string for a value that is not a string, number, or boolean.
 */
export function text(value: unknown, max: number = LIMITS.label): string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return ''
  const out = String(value)
  return out.length > max ? `${out.slice(0, max)}…` : out
}

/**
 * Read a list.
 * @param value - a prop value.
 * @param max - most items kept.
 * @returns the kept items and how many were cut.
 */
export function list(value: unknown, max: number = LIMITS.items): { items: unknown[]; cut: number } {
  const all: unknown[] = Array.isArray(value) ? value : []
  return { items: all.slice(0, max), cut: Math.max(0, all.length - max) }
}

/**
 * Read a finite number.
 * @param value - a prop value.
 * @returns the number, or undefined.
 */
export function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Read an object's fields.
 * @param value - a prop value.
 * @returns the fields, empty for a value that is not a plain object.
 */
export function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

/**
 * Check an address the model wrote.
 * @param value - a prop value.
 * @returns the normalized address when it is http or https without credentials, otherwise undefined.
 */
export function webUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let url: URL
  try { url = new URL(value) }
  catch { return undefined } // URL throws TypeError for text that is not an absolute address.
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') return undefined
  return url.href
}

/**
 * Read the key of a parsed element, which stays the same while the block streams.
 * @param value - a child value.
 * @param index - its position, used for plain values.
 * @returns a React key.
 */
export function childKey(value: unknown, index: number): string {
  const { statementId, componentId } = record(value)
  return typeof statementId === 'string' ? statementId : typeof componentId === 'string' ? componentId : `#${index}`
}

const NUMERIC = /^\s*[+\-−]?\s*[$€£¥]?\s*\d[\d.,\s]*\s*(%|[a-zA-Z]{1,3}|[$€£¥元])?\s*$/

/**
 * Tell whether a table cell reads as a figure, so its column aligns right.
 * @param value - a cell value.
 * @returns true for numbers and texts such as `€48,210` or `+12%`.
 */
export function isFigure(value: unknown): boolean {
  return typeof value === 'number' || (typeof value === 'string' && NUMERIC.test(value))
}

/**
 * Check that a parsed root expands within the per-block element and composite-value budget.
 * @param root - parsed root node.
 * @param maxElements - maximum expanded element nodes permitted in one block.
 * @returns true when the expanded tree stays within the budget.
 */
export function withinNodeBudget(root: unknown, maxElements: number = LIMITS.nodes): boolean {
  let elements = 0
  let composites = 0
  const maxComposites = maxElements * 8
  // One part takes up to five levels (element, props, tabs, tab, children); parts below the depth limit are never drawn.
  const maxWalkDepth = LIMITS.depth * 5
  const visit = (node: unknown, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return true
    if (depth > maxWalkDepth) return true
    composites += 1
    if (composites > maxComposites) return false
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!visit(item, depth + 1)) return false
      }
      return true
    }
    const obj = node as Record<string, unknown>
    if (obj.type === 'element') {
      elements += 1
      if (elements > maxElements) return false
      return visit(obj.props, depth + 1)
    }
    for (const val of Object.values(obj)) {
      if (!visit(val, depth + 1)) return false
    }
    return true
  }
  return visit(root, 0)
}
