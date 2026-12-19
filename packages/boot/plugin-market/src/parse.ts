/** Decoding, JSON parsing, and format validation of a fetched index body; the parse Worker runs it. */
import { MarketIndexError, parseMarketIndex, type MarketIndex, type MarketPlugin } from '@moonweaveai/orsus-plugin-market-index'

/** A validated index, or the JSON path, rule, and diagnostic of the first violation; `$` covers UTF-8 and JSON errors. */
export type IndexParseResult =
  | {
    readonly ok: true
    readonly index: MarketIndex
    /** Explicit external source specs produced only when adapting non-format-1 catalogs; never derived from `homepage`. */
    readonly externalInstallSpecs?: Readonly<Record<string, string>>
  }
  | { readonly ok: false; readonly path: string; readonly reason: string; readonly message: string }

/** The request a parse Worker receives as `workerData`. */
export interface IndexParseRequest {
  readonly body: Uint8Array
  readonly url: string
}

const RAW_GITHUB_URL_RE = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/i
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i

function hasTraversalOrUnsafeChars(raw: string): boolean {
  if (CONTROL_CHAR_RE.test(raw) || raw.includes('\\') || ENCODED_TRAVERSAL_RE.test(raw)) return true
  if (raw.includes('%')) {
    try {
      const decoded = decodeURIComponent(raw)
      if (CONTROL_CHAR_RE.test(decoded) || decoded.includes('\\') || decoded.split('/').includes('..')) return true
    } catch {
      // Malformed percent-encoding cannot be safely normalized.
      return true
    }
  }
  return false
}

function sanitizeSafeRelativePath(raw: string): string | undefined {
  if (hasTraversalOrUnsafeChars(raw)) return undefined
  const stripped = raw.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
  if (stripped === '') return ''
  const segments = stripped.split('/')
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) return undefined
  return segments.join('/')
}

function isSafeExternalUrl(raw: string): boolean {
  if (hasTraversalOrUnsafeChars(raw)) return false
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    // Unparseable URLs are rejected as external install sources.
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  if (hasTraversalOrUnsafeChars(parsed.pathname)) return false
  return !parsed.pathname.split('/').includes('..')
}

function isSafeGitRef(ref: string): boolean {
  if (ref === '' || hasTraversalOrUnsafeChars(ref) || ref.includes('?') || ref.includes('#')) return false
  if (ref.startsWith('/') || ref.endsWith('/')) return false
  return !ref.split('/').some(seg => seg === '' || seg === '.' || seg === '..')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function sanitizePackageId(raw: string): string {
  const lower = raw.normalize('NFC').trim().toLowerCase()
  if (/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(lower)) return lower
  const cleaned = lower.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned !== '' ? cleaned : 'plugin'
}

function resolveExternalSourceUrl(rawSource: unknown, indexUrl: string): string | undefined {
  if (typeof rawSource === 'string' && rawSource.trim() !== '') {
    const trimmed = rawSource.trim()
    if (/^https?:\/\//i.test(trimmed)) return isSafeExternalUrl(trimmed) ? trimmed : undefined
    const gh = RAW_GITHUB_URL_RE.exec(indexUrl)
    if (gh !== null) {
      const owner = gh[1] as string
      const repo = gh[2] as string
      const ref = gh[3] as string
      const manifestRel = gh[4] as string
      if (!isSafeGitRef(ref)) return undefined
      const baseDir = manifestRel.includes('/') ? manifestRel.slice(0, manifestRel.lastIndexOf('/')) : ''
      const normalizedBase = baseDir.endsWith('.claude-plugin')
        ? baseDir.slice(0, Math.max(0, baseDir.length - '.claude-plugin'.length)).replace(/\/+$/, '')
        : baseDir
      const cleanRel = sanitizeSafeRelativePath(trimmed)
      if (cleanRel === undefined) return undefined
      if (normalizedBase !== '' && sanitizeSafeRelativePath(normalizedBase) === undefined) return undefined
      const fullPath = normalizedBase !== ''
        ? (cleanRel !== '' ? `${normalizedBase}/${cleanRel}` : normalizedBase)
        : cleanRel
      return fullPath !== ''
        ? `https://github.com/${owner}/${repo}/tree/${ref}/${fullPath}`
        : `https://github.com/${owner}/${repo}/tree/${ref}`
    }
  }
  if (isRecord(rawSource)) {
    const repo = asNonEmptyString(rawSource['repo'])
    if (repo !== undefined && /^[^/\s?#\\]+\/[^/\s?#\\]+$/.test(repo) && !repo.split('/').some(seg => seg === '.' || seg === '..')) {
      const ref = asNonEmptyString(rawSource['ref']) ?? asNonEmptyString(rawSource['branch']) ?? 'main'
      if (!isSafeGitRef(ref)) return undefined
      const rawPath = rawSource['path']
      if (rawPath !== undefined) {
        const pathText = asNonEmptyString(rawPath)
        const path = pathText === undefined ? undefined : sanitizeSafeRelativePath(pathText)
        if (path === undefined) return undefined
        return path !== ''
          ? `https://github.com/${repo}/tree/${ref}/${path}`
          : `https://github.com/${repo}`
      }
      return `https://github.com/${repo}`
    }
    const url = asNonEmptyString(rawSource['url'])
    if (url !== undefined && /^https?:\/\//i.test(url)) return isSafeExternalUrl(url) ? url : undefined
  }
  return undefined
}

interface AdaptedCatalog {
  readonly index: MarketIndex
  readonly externalInstallSpecs: Readonly<Record<string, string>>
}

/**
 * Adapt an external marketplace catalog manifest (such as OpenAI / Claude `.claude-plugin/marketplace.json`)
 * that omits Orsus's `format: 1` envelope into a validated {@link MarketIndex} plus explicit external install specs.
 * @param value - parsed JSON object without a `format` field.
 * @param url - source URL of the catalog manifest.
 * @returns normalized `MarketIndex` and explicit install specs, or `undefined` if the document is not an external marketplace catalog.
 */
function adaptExternalMarketplaceCatalog(value: unknown, url: string): AdaptedCatalog | undefined {
  if (!isRecord(value) || Object.hasOwn(value, 'format') || !Array.isArray(value['plugins'])) return undefined
  const rawPlugins = value['plugins']
  const title = asNonEmptyString(value['title']) ?? asNonEmptyString(value['name']) ?? new URL(url).hostname
  const metaObj = isRecord(value['metadata']) ? value['metadata'] : undefined
  const description = asNonEmptyString(value['description']) ?? asNonEmptyString(metaObj?.['description'])
  const categories: Record<string, { readonly title: string }> = {}
  const labels: Record<string, { readonly title: string }> = {}
  const seen = new Set<string>()
  const plugins: MarketPlugin[] = []
  const externalInstallSpecs: Record<string, string> = {}

  for (const item of rawPlugins) {
    if (!isRecord(item)) continue
    const rawName = asNonEmptyString(item['name'])
    if (rawName === undefined) continue
    const id = sanitizePackageId(rawName)
    if (seen.has(id)) continue
    const hasSource = item['source'] !== undefined
    const sourceUrl = hasSource ? resolveExternalSourceUrl(item['source'], url) : undefined
    if (hasSource && sourceUrl === undefined) continue
    seen.add(id)
    const itemDesc = asNonEmptyString(item['description'])
    const rawVersion = asNonEmptyString(item['version'])
    const version = rawVersion !== undefined && SEMVER_RE.test(rawVersion) ? rawVersion : '1.0.0'
    const rawCategory = asNonEmptyString(item['category'])?.toLowerCase()
    if (rawCategory !== undefined) categories[rawCategory] = { title: rawCategory }
    const itemKeywords: string[] = Array.isArray(item['keywords'])
      ? item['keywords'].filter((k): k is string => typeof k === 'string' && k.trim() !== '').map(k => k.trim())
      : Array.isArray(item['tags'])
        ? item['tags'].filter((k): k is string => typeof k === 'string' && k.trim() !== '').map(k => k.trim())
        : []
    const itemLabels: string[] = []
    const rawKind = asNonEmptyString(item['kind'])?.toLowerCase()
    if (rawKind === 'mcp' || rawKind === 'skill' || rawKind === 'plugin') {
      itemLabels.push(rawKind)
      labels[rawKind] = { title: rawKind }
    } else if (item['mcpServers'] !== undefined) {
      itemLabels.push('mcp')
      labels['mcp'] = { title: 'mcp' }
    } else if (item['skills'] !== undefined) {
      itemLabels.push('skill')
      labels['skill'] = { title: 'skill' }
    }
    const rawAuthor = isRecord(item['author']) ? asNonEmptyString(item['author']['name']) : asNonEmptyString(item['author'])
    if (sourceUrl !== undefined) externalInstallSpecs[`${id}@${version}`] = sourceUrl
    plugins.push({
      name: id,
      title: rawName,
      ...(itemDesc === undefined ? {} : { description: itemDesc }),
      ...(rawAuthor === undefined ? {} : { author: rawAuthor }),
      ...(sourceUrl === undefined ? {} : { homepage: sourceUrl }),
      metadata: {
        ...(rawCategory === undefined ? {} : { category: rawCategory }),
        keywords: itemKeywords,
        labels: itemLabels,
        sortKeys: {},
      },
      versions: [{
        version,
        publishTimestamp: 0,
        source: { type: 'npm' },
        engines: {},
      }],
    })
  }
  return {
    index: {
      format: 1,
      title,
      ...(description === undefined ? {} : { description }),
      metadata: { categories, labels, sortKeys: {} },
      plugins,
    },
    externalInstallSpecs,
  }
}

/**
 * Decode a body as strict UTF-8, parse it as JSON, and validate it as format 1 (or adapt an external marketplace catalog).
 * @param body - the complete response body.
 * @param url - the index URL relative icon references resolve against.
 * @returns the validated index, or the first violation.
 */
export function parseIndexBody(body: Uint8Array, url: string): IndexParseResult {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    // A fatal TextDecoder throws only for malformed UTF-8.
    return { ok: false, path: '$', reason: 'must be UTF-8', message: 'must be UTF-8' }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const reason = `must be JSON: ${(error as Error).message}`
    return { ok: false, path: '$', reason, message: reason }
  }
  try {
    return { ok: true, index: parseMarketIndex(value, url) }
  } catch (error) {
    /* v8 ignore next -- parseMarketIndex throws nothing but its own validation failure */
    if (!(error instanceof MarketIndexError)) throw error
    const adapted = adaptExternalMarketplaceCatalog(value, url)
    if (adapted !== undefined) {
      return Object.keys(adapted.externalInstallSpecs).length > 0
        ? { ok: true, index: adapted.index, externalInstallSpecs: adapted.externalInstallSpecs }
        : { ok: true, index: adapted.index }
    }
    return { ok: false, path: error.path, reason: error.reason, message: error.message }
  }
}
