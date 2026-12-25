/** Index source URL validation shared by `setIndexes`, `registerMarketplaceCatalog`, and configured source checks. */
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'

const GITHUB_WEB_RE = new RegExp(
  '^https?:\\/\\/(?:www\\.)?github\\.com\\/([a-z0-9_.-]+)\\/([a-z0-9_.-]+?)(?:\\.git)?'
  + '(?:\\/(tree|blob)\\/([^/#?]+)(?:\\/([^#?]+))?)?(?:#([^?]+))?(?:\\?.*)?\\/?$',
  'i',
)
const GITHUB_PREFIX_RE = /^github:([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)(?:\.git)?(?:\/([^#]+))?(?:#(.+))?$/i
const GITHUB_SHORTHAND_RE = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/([^#\s]+))?(?:#([^/\s]+))?$/

/** Input accepted when registering an external marketplace catalog source. */
export interface MarketplaceCatalogSourceInput {
  /** GitHub `owner/repo`, GitHub/Git URL, or direct catalog JSON URL. */
  readonly source: string
  /** Optional branch or ref override (auto-inferred from pasted URLs when omitted). */
  readonly branch?: string | undefined
  /** Optional subpath inside the repository (auto-inferred from pasted URLs when omitted). */
  readonly subpath?: string | undefined
}

/** Parsed external marketplace catalog location with ordered raw manifest URL candidates. */
export interface ResolvedMarketplaceSource {
  readonly kind: 'url' | 'github'
  readonly candidates: readonly string[]
  readonly owner?: string | undefined
  readonly repo?: string | undefined
  readonly branch?: string | undefined
  readonly subpath?: string | undefined
}

/**
 * Validate and normalize one index source URL.
 * @param text - URL as configured or entered.
 * @returns the URL's serialization.
 * @throws {RemoteError} `plugin-market/invalid-index-url` for anything but an http(s) URL without credentials or
 * fragment.
 */
export function normalizeIndexUrl(text: string): string {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    // Unparseable text: report the rule instead of the parser message.
    throw new RemoteError('plugin-market/invalid-index-url', `Not an absolute URL: ${text}`, { url: text, reason: 'not-absolute' })
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new RemoteError('plugin-market/invalid-index-url', `Index URLs use http or https: ${text}`, { url: text, reason: 'scheme' })
  }
  if (url.username !== '' || url.password !== '' || url.href.includes('#')) {
    throw new RemoteError('plugin-market/invalid-index-url', `Index URLs carry no credentials or fragment: ${text}`, { url: text, reason: 'credentials-or-fragment' })
  }
  return url.href
}

function cleanSubpath(raw: string | undefined): string {
  if (raw === undefined) return ''
  const trimmed = raw.trim()
  if (/[\u0000-\u001f\u007f]/.test(trimmed) || trimmed.includes('\\') || /%(?:2e|2f|5c)/i.test(trimmed)) {
    throw new RemoteError('plugin-market/invalid-index-url', `Marketplace subpath contains unsafe characters: ${raw}`, { url: raw, reason: 'path-traversal' })
  }
  if (trimmed.includes('%')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(trimmed)
    } catch {
      // Malformed percent-encoding cannot be validated for traversal segments.
      throw new RemoteError('plugin-market/invalid-index-url', `Marketplace subpath has invalid encoding: ${raw}`, { url: raw, reason: 'path-traversal' })
    }
    if (/[\u0000-\u001f\u007f]/.test(decoded) || decoded.includes('\\') || decoded.split('/').includes('..')) {
      throw new RemoteError('plugin-market/invalid-index-url', `Marketplace subpath must not traverse directories: ${raw}`, { url: raw, reason: 'path-traversal' })
    }
  }
  const stripped = trimmed.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
  if (stripped === '') return ''
  if (stripped.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw new RemoteError('plugin-market/invalid-index-url', `Marketplace subpath must not traverse directories: ${raw}`, { url: raw, reason: 'path-traversal' })
  }
  return stripped
}

function buildGithubCandidates(
  owner: string,
  repo: string,
  branch: string,
  explicitBranch: boolean,
  subpath: string,
): string[] {
  const cleanRepo = repo.replace(/\.git$/i, '')
  const refs = explicitBranch || branch !== 'main' ? [branch] : ['main', 'master']
  const candidates: string[] = []
  const add = (ref: string, rel: string): void => {
    const cleanRel = rel.replace(/^\/+/, '')
    const url = `https://raw.githubusercontent.com/${owner}/${cleanRepo}/${ref}/${cleanRel}`
    if (!candidates.includes(url)) candidates.push(url)
  }
  for (const ref of refs) {
    if (subpath !== '' && /\.json$/i.test(subpath)) {
      add(ref, subpath)
      continue
    }
    const prefix = subpath === '' ? '' : `${subpath}/`
    add(ref, `${prefix}.claude-plugin/marketplace.json`)
    add(ref, `${prefix}marketplace.json`)
    add(ref, `${prefix}index.json`)
    add(ref, `${prefix}plugins/index.json`)
  }
  return candidates
}

/** Resolve one GitHub repository reference; an explicit branch or subpath wins over what the source text carries. */
function githubSource(
  input: MarketplaceCatalogSourceInput,
  owner: string,
  repository: string,
  sourceBranch: string | undefined,
  sourceSubpath: string | undefined,
): ResolvedMarketplaceSource {
  const repo = repository.replace(/\.git$/i, '')
  const explicitBranch = input.branch !== undefined && input.branch.trim() !== ''
  const explicitSubpath = cleanSubpath(input.subpath)
  const inferredSubpath = cleanSubpath(sourceSubpath)
  const inferredBranch = sourceBranch?.trim()
  const branch = explicitBranch ? input.branch.trim() : (inferredBranch || 'main')
  const subpath = explicitSubpath !== '' ? explicitSubpath : inferredSubpath
  return {
    kind: 'github',
    owner,
    repo,
    branch,
    ...(subpath === '' ? {} : { subpath }),
    candidates: buildGithubCandidates(owner, repo, branch, explicitBranch || sourceBranch !== undefined, subpath),
  }
}

/**
 * Parse a GitHub `owner/repo` shorthand, GitHub/Git URL (with optional `/tree/<branch>/<subpath>`),
 * or direct catalog JSON URL into ordered candidate manifest URLs.
 * @param input - user-supplied catalog source, optional branch, and optional subpath.
 * @returns parsed marketplace source metadata and candidate manifest URLs.
 * @throws {RemoteError} `plugin-market/invalid-index-url` when the source cannot be recognized.
 */
export function parseMarketplaceCatalogSource(input: MarketplaceCatalogSourceInput): ResolvedMarketplaceSource {
  const raw = input.source.trim()
  if (raw === '') {
    throw new RemoteError('plugin-market/invalid-index-url', 'Marketplace source must not be empty', { url: raw, reason: 'empty' })
  }
  // An unsafe subpath is refused for every source form, including those that ignore it.
  cleanSubpath(input.subpath)

  const webMatch = GITHUB_WEB_RE.exec(raw)
  if (webMatch !== null) {
    const inferredBranch = webMatch[3] === undefined ? webMatch[6] : webMatch[4]
    return githubSource(input, webMatch[1] as string, webMatch[2] as string, inferredBranch, webMatch[5])
  }

  const prefixMatch = GITHUB_PREFIX_RE.exec(raw)
  if (prefixMatch !== null) {
    return githubSource(input, prefixMatch[1] as string, prefixMatch[2] as string, prefixMatch[4], prefixMatch[3])
  }

  if (/^https?:\/\//i.test(raw)) {
    const url = normalizeIndexUrl(raw)
    return { kind: 'url', candidates: [url] }
  }

  if (!raw.startsWith('@')) {
    const shortMatch = GITHUB_SHORTHAND_RE.exec(raw)
    if (shortMatch !== null) {
      return githubSource(input, shortMatch[1] as string, shortMatch[2] as string, shortMatch[4], shortMatch[3])
    }
  }

  throw new RemoteError(
    'plugin-market/invalid-index-url',
    `Unrecognized marketplace source (use owner/repo, GitHub URL, or https://... JSON URL): ${raw}`,
    { url: raw, reason: 'invalid-source' },
  )
}
