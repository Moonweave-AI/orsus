/** Retry identity of one undo. */

/**
 * Mint an unguessable id. `getRandomValues` works on pages that are not secure contexts, where `randomUUID` does not.
 * @returns 32 hexadecimal characters.
 */
export function randomRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}
