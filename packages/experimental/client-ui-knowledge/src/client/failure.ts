/** Map a knowledge Remote failure to a dictionary key. Internal messages stay on the Host. */

import type { KnowledgeKey } from './locales.ts'

/**
 * Choose a notice key from a failure code.
 * Codes outside this package use the generic notice.
 * @param error - failed Remote result. Only `code` is read.
 * @returns a key in the knowledge dictionary.
 */
export function failureKey(error: { readonly code: string }): KnowledgeKey {
  switch (error.code) {
    case 'knowledge/unauthenticated': return 'error.unauthenticated'
    case 'knowledge/bad-question': return 'error.badQuestion'
    case 'knowledge/bad-request': return 'error.badRequest'
    case 'knowledge/unavailable': return 'error.unavailable'
    case 'knowledge/forbidden': return 'error.forbidden'
    case 'knowledge/not-found': return 'error.notFound'
    default: return 'error.generic'
  }
}
