/**
 * Locator syntax checks and normalization for each source kind.
 * @module @moonweaveai/cantilune-experimental-evidence/locator
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { EvidenceError } from './errors.ts'
import type { SourceKind } from './ids.ts'

/** Limits and path rules every locator is checked against; the service builds it from its validated Config. */
export interface LocatorPolicy {
  /** Longest accepted locator, in UTF-16 code units. */
  readonly maxChars: number
  /** Absolute POSIX path prefixes that name locations inside an agent environment, such as `/workspace`. */
  readonly agentPathPrefixes: readonly string[]
  /** Lowercase query and fragment parameter names whose presence in a URL locator is refused. */
  readonly sensitiveParams: readonly string[]
}

const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/
const ARXIV_PATTERN = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Za-z]{2})?\/\d{7})(?:v\d+)?$/
const SESSION_EVENT_PATTERN = /^[^\s#]+#\d+$/
const URI_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const URI_USERINFO = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*@/
const SCHEME_OR_DRIVE = /^[A-Za-z][A-Za-z0-9+.-]*:/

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

function paramNames(parameters: string): string[] {
  return [...new URLSearchParams(parameters).keys()].map(name => name.toLowerCase())
}

/** Refuse a locator that carries a credential-like query or fragment parameter. */
function assertNoSensitiveParams(kind: SourceKind, query: string, fragment: string, policy: LocatorPolicy): void {
  const found = [...paramNames(query), ...(fragment.includes('=') ? paramNames(fragment) : [])]
  if (found.some(name => policy.sensitiveParams.includes(name))) {
    reject(kind, 'free of credential-like query or fragment parameters')
  }
}

function isAgentPath(path: string, policy: LocatorPolicy): boolean {
  return policy.agentPathPrefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Normalize a file or dataset path: separators become `/`, `.` and empty segments disappear, and a path that
 * is absolute on the Host, names a drive or scheme, or climbs out with `..` is refused.
 */
function normalizePath(kind: SourceKind, trimmed: string, policy: LocatorPolicy): string {
  const slashed = trimmed.replaceAll('\\', '/')
  const absolute = slashed.startsWith('/')
  if (SCHEME_OR_DRIVE.test(slashed) || slashed.startsWith('~') || slashed.startsWith('//') || (absolute && !isAgentPath(slashed, policy))) {
    return reject(kind, 'a workspace-relative or agent-environment path, not a Host path or URL')
  }
  const segments = slashed.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.includes('..') || segments.length === 0) return reject(kind, 'a path inside the workspace without `..` segments')
  return `${absolute ? '/' : ''}${segments.join('/')}`
}

/**
 * Check and normalize the locator of one source kind.
 * `url` locators become absolute `http` or `https` URLs without credentials or credential-like query or
 * fragment parameters; `doi` locators lose any `doi:` or `doi.org` prefix and are lowercased; `arxiv`
 * locators lose an `arXiv:` prefix; `file` locators and path-like `dataset` locators are workspace-relative
 * or under an agent path prefix with `/` separators, never a Host path.
 * @param kind - source kind that fixes the syntax.
 * @param locator - caller-supplied locator.
 * @param policy - length limit, agent path prefixes, and refused parameter names.
 * @returns the normalized locator that source ids are computed from.
 * @throws EvidenceError `EVIDENCE_INPUT_INVALID` when the locator violates the kind's syntax.
 */
export function normalizeLocator(kind: SourceKind, locator: string, policy: LocatorPolicy): string {
  const trimmed = locator.trim()
  if (trimmed.length === 0 || trimmed.length > policy.maxChars || hasControlCharacter(trimmed)) {
    return reject(kind, `1 to ${policy.maxChars} characters without control characters`)
  }
  switch (kind) {
    case 'url': {
      if (!URL.canParse(trimmed)) return reject(kind, 'an absolute http or https URL')
      const url = new URL(trimmed)
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
        return reject(kind, 'an absolute http or https URL without credentials')
      }
      assertNoSensitiveParams(kind, url.search, url.hash.slice(1), policy)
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
    case 'dataset': {
      if (!URI_PREFIX.test(trimmed)) return normalizePath(kind, trimmed, policy)
      if (URI_USERINFO.test(trimmed)) return reject(kind, 'a dataset reference without credentials')
      const [beforeFragment = '', fragment = ''] = trimmed.split('#', 2)
      assertNoSensitiveParams(kind, beforeFragment.split('?', 2)[1] ?? '', fragment, policy)
      return trimmed
    }
    case 'file':
      return normalizePath(kind, trimmed, policy)
    case 'experiment-run':
      return trimmed
    /* v8 ignore next 3 -- SourceKind is closed and every member is handled above. */
    default:
      return assertNever(kind)
  }
}
