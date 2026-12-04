/**
 * Locator syntax checks and normalization for each source kind.
 * @module @moonweaveai/dsh-experimental-evidence/locator
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
import { EvidenceError } from './errors.ts'
import type { SourceKind } from './ids.ts'

const MAX_LOCATOR_CHARS = 2048
const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/
const ARXIV_PATTERN = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?\/\d{7})(?:v\d+)?$/
const SESSION_EVENT_PATTERN = /^[^\s#]+#\d+$/

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function reject(kind: SourceKind, expectation: string): never {
  throw new EvidenceError(`a ${kind} locator must be ${expectation}`, 'EVIDENCE_INPUT_INVALID')
}

/**
 * Check and normalize the locator of one source kind.
 * `url` locators become absolute `http` or `https` URLs without credentials; `doi` locators lose any
 * `doi:` or `doi.org` prefix and are lowercased; `arxiv` locators lose an `arXiv:` prefix.
 * @param kind - source kind that fixes the syntax.
 * @param locator - caller-supplied locator.
 * @returns the normalized locator that source ids are computed from.
 * @throws EvidenceError `EVIDENCE_INPUT_INVALID` when the locator violates the kind's syntax.
 */
export function normalizeLocator(kind: SourceKind, locator: string): string {
  const trimmed = locator.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_LOCATOR_CHARS || hasControlCharacter(trimmed)) {
    return reject(kind, `1 to ${MAX_LOCATOR_CHARS} characters without control characters`)
  }
  switch (kind) {
    case 'url': {
      if (!URL.canParse(trimmed)) return reject(kind, 'an absolute http or https URL')
      const url = new URL(trimmed)
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
        return reject(kind, 'an absolute http or https URL without credentials')
      }
      return url.href
    }
    case 'doi': {
      const doi = trimmed.replace(/^(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)/i, '').toLowerCase()
      return DOI_PATTERN.test(doi) ? doi : reject(kind, 'a DOI such as 10.1000/xyz123')
    }
    case 'arxiv': {
      const id = trimmed.replace(/^arxiv:/i, '')
      return ARXIV_PATTERN.test(id) ? id : reject(kind, 'an arXiv id such as 2401.01234v2')
    }
    case 'session-event':
      return SESSION_EVENT_PATTERN.test(trimmed) ? trimmed : reject(kind, '<session id>#<sequence number>')
    case 'file':
    case 'dataset':
    case 'experiment-run':
      return trimmed
    /* v8 ignore next 3 -- SourceKind is closed and every member is handled above. */
    default:
      return assertNever(kind)
  }
}
