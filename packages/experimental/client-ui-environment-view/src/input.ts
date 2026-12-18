/** Range checks of human input that arrives from the Client. @module */

import { MAX_BROWSER_VIEWPORT_EDGE, type ViewInput } from './types.ts'

/** Limits the Host applies to one input item. */
export interface InputLimits {
  /** Largest text input, in UTF-16 code units. */
  readonly maxTextChars: number
  /** Largest VNC chunk, in bytes before base64. */
  readonly maxVncChunkBytes: number
}

/** Largest viewport coordinate or scroll distance accepted, in CSS pixels. */
const MAX_COORDINATE = 100_000
/** Largest DOM key or code name accepted. */
const MAX_KEY_NAME_CHARS = 64
/** Largest navigation URL accepted from the omnibox. */
const MAX_URL_CHARS = 4096
/** Largest CDP page target id accepted. */
const MAX_TARGET_ID_CHARS = 256
/** All CDP modifier bits: Alt, Ctrl, Meta, Shift. */
const MAX_MODIFIERS = 15
const MAX_CLICKS = 3
const BROWSER_NAV_ACTIONS: ReadonlySet<string> = new Set(['back', 'forward', 'reload', 'new-tab'])

const inRange = (value: number, limit: number): boolean => Number.isFinite(value) && Math.abs(value) <= limit

/**
 * Check one input item against the accepted ranges.
 * @param input - the item the Client sent.
 * @param limits - configured size limits.
 * @returns `true` when the Host may apply it.
 */
export function isAcceptableInput(input: ViewInput, limits: InputLimits): boolean {
  switch (input.type) {
    case 'viewport':
      return Number.isInteger(input.width) && input.width > 0 && input.width <= MAX_BROWSER_VIEWPORT_EDGE
        && Number.isInteger(input.height) && input.height > 0 && input.height <= MAX_BROWSER_VIEWPORT_EDGE
    case 'pointer':
      return inRange(input.x, MAX_COORDINATE) && inRange(input.y, MAX_COORDINATE) && input.x >= 0 && input.y >= 0
        && Number.isInteger(input.clicks) && input.clicks >= 0 && input.clicks <= MAX_CLICKS
        && Number.isInteger(input.modifiers) && input.modifiers >= 0 && input.modifiers <= MAX_MODIFIERS
    case 'wheel':
      return inRange(input.x, MAX_COORDINATE) && inRange(input.y, MAX_COORDINATE) && input.x >= 0 && input.y >= 0
        && inRange(input.deltaX, MAX_COORDINATE) && inRange(input.deltaY, MAX_COORDINATE)
        && Number.isInteger(input.modifiers) && input.modifiers >= 0 && input.modifiers <= MAX_MODIFIERS
    case 'key':
      return input.key.length <= MAX_KEY_NAME_CHARS && input.code.length <= MAX_KEY_NAME_CHARS
        && (input.text === undefined || input.text.length <= MAX_KEY_NAME_CHARS)
        && Number.isInteger(input.modifiers) && input.modifiers >= 0 && input.modifiers <= MAX_MODIFIERS
    case 'text':
      return input.text.length <= limits.maxTextChars
    case 'vnc':
      return input.data.length <= Math.ceil(limits.maxVncChunkBytes / 3) * 4
    case 'navigate': {
      const trimmed = input.url.trim()
      return trimmed.length > 0 && trimmed.length <= MAX_URL_CHARS && !/[\r\n\0]/u.test(trimmed)
    }
    case 'browser-nav':
      return BROWSER_NAV_ACTIONS.has(input.action)
    case 'select-tab':
      return input.targetId.length > 0 && input.targetId.length <= MAX_TARGET_ID_CHARS && !/[\r\n\0]/u.test(input.targetId)
  }
}
