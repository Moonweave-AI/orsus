/**
 * Hash of a tool call's arguments text, shared by the inbox that stores a continuation and the gate that presents a call.
 * @module @moonweaveai/cantilune-experimental-human-inbox/continuation
 */

import { createHash } from 'node:crypto'

/**
 * Hash the exact arguments text of a call so a continuation admits only that call.
 * @param argumentsJson - complete JSON text of the call's arguments.
 * @returns lowercase hexadecimal SHA-256.
 */
export function argumentsHashOf(argumentsJson: string): string {
  return createHash('sha256').update(argumentsJson).digest('hex')
}
