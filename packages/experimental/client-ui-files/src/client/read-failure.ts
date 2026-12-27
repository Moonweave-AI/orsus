/** Why a folder or one of its entries could not be read, as the sentence the page shows. */

import type { FilesKey } from './locales.ts'

const REASON_KEYS = {
  'denied': 'readDenied',
  'busy': 'readBusy',
  'missing': 'readMissing',
  'loop': 'readLoop',
  'too-long': 'readTooLong',
  'bad-name': 'readBadName',
  'unreadable': 'readUnreadable',
} as const satisfies Record<string, FilesKey>

/** Dictionary key of a sentence that says what happened and what to do. */
export type ReadFailureKey = (typeof REASON_KEYS)[keyof typeof REASON_KEYS] | 'readForbidden' | 'readOutside' | 'readNoAnswer'

const isReason = (reason: unknown): reason is keyof typeof REASON_KEYS => typeof reason === 'string' && Object.hasOwn(REASON_KEYS, reason)

/**
 * Name the sentence for a reason the Host reports.
 * @param reason - reason as received over the wire.
 * @returns its dictionary key; the general one for a reason this client does not know.
 */
export function reasonKey(reason: unknown): ReadFailureKey {
  return isReason(reason) ? REASON_KEYS[reason] : 'readUnreadable'
}

/**
 * Name the sentence for a refused folder request.
 * @param error - the Remote failure.
 * @returns the dictionary key to show.
 */
export function folderReadFailure(error: { readonly code: string; readonly details?: unknown }): ReadFailureKey {
  if (error.code === 'space-project/forbidden') return 'readForbidden'
  if (error.code !== 'space-project/invalid-path') return 'readNoAnswer'
  const { details } = error
  const reason = typeof details === 'object' && details !== null && 'reason' in details ? details.reason : undefined
  return isReason(reason) ? REASON_KEYS[reason] : 'readOutside'
}

/** A refused folder read whose cause the page can state. */
export class FolderReadError extends Error {
  /**
   * @param key - sentence of the cause.
   * @param message - the sentence in the current language.
   */
  constructor(readonly key: ReadFailureKey, message: string) {
    super(message)
  }
}
