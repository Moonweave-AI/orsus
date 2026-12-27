/**
 * Notion-grade document block persistence and utilities: cross-page synced blocks (`synced_block`),
 * SSRF-guarded Web Bookmark metadata unfurling (`unfurlUrl`), and binary doc media asset storage
 * (`doc_asset`, `uploadDocAsset`, `getDocAsset`).
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/blocks
 */

import { createHash, randomUUID } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { extname, join, relative, resolve } from 'node:path'
import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type EntityFilter, type EntityPage, type EntitySummary, type InferObject,
  type KindAdapter, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { extractDocumentPreview, type DocumentAssetPreview } from './office-preview.ts'
import { canRead, requireAction, type KnowledgePorts } from './ports.ts'
import type { DocAssetRecord, SyncedBlockRecord } from './schema.ts'
import { decodeNumericReferences } from './character-references.ts'
import { pageById } from './paging.ts'

/** One tab entry inside a nested `tabs` container block. */
export interface NestedDocTab {
  /** Stable tab identifier. */
  readonly id: string
  /** Visible tab label. */
  readonly label: string
  /** Recursive child blocks inside this tab. */
  readonly blocks: readonly NestedDocBlock[]
}

/** Recursive document block supporting nested `children`, multi-column `columns`, and `tabs` containers alongside legacy string bodies. */
export interface NestedDocBlock {
  /** Stable block identifier. */
  readonly id: string
  /** Block type tag (`p`, `h1`..`h4`, `bullet`, `num`, `todo`, `toggle`, `callout`, `columns`, `tabs`, `synced`, etc.). */
  readonly type: string
  /** Primary text or legacy string body for backward compatibility. */
  readonly text: string
  /** Optional checkbox state for `todo` blocks. */
  readonly checked?: boolean | undefined
  /** Optional list nesting depth. */
  readonly indent?: number | undefined
  /** Optional code fence language. */
  readonly lang?: string | undefined
  /** Optional callout tone or emoji metadata. */
  readonly tone?: string | undefined
  /** Optional recursive child blocks (for toggles, toggle headings, callouts, synced blocks). */
  readonly children?: readonly NestedDocBlock[] | undefined
  /** Optional column-list nested block arrays (`columns[colIndex][blockIndex]`). */
  readonly columns?: readonly (readonly NestedDocBlock[])[] | undefined
  /** Optional tab containers (`tabs[i].blocks`). */
  readonly tabs?: readonly NestedDocTab[] | undefined
  /** Optional arbitrary structured block metadata. */
  readonly data?: Readonly<Record<string, unknown>> | undefined
}

const MAX_NESTED_BLOCK_DEPTH = 8

/**
 * Normalize an untrusted JSON block array or legacy string body into recursive {@link NestedDocBlock} entries.
 * Preserves full backward compatibility with string-body blocks by converting non-empty plain strings into paragraph blocks.
 * @param input - raw array of block objects, JSON string, or legacy Markdown/plain string.
 * @param depth - current recursion depth (clamped at 8).
 * @returns normalized recursive block array.
 */
export function normalizeNestedBlocks(input: unknown, depth = 0): NestedDocBlock[] {
  if (depth > MAX_NESTED_BLOCK_DEPTH) return []
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (trimmed === '') return []
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return normalizeNestedBlocks(parsed, depth)
      } catch (_error: unknown) {
        // Not a JSON block array; treat as legacy prose string.
      }
    }
    return trimmed.split(/\r?\n/u).map((line, index) => ({
      id: `nb-${depth}-${index}`,
      type: 'p',
      text: line,
    }))
  }
  if (!Array.isArray(input)) return []
  const out: NestedDocBlock[] = []
  for (let i = 0; i < input.length; i += 1) {
    const item: unknown = input[i]
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = typeof rec['id'] === 'string' && rec['id'].trim() !== '' ? rec['id'].trim() : `nb-${depth}-${i}`
    const type = typeof rec['type'] === 'string' && rec['type'].trim() !== '' ? rec['type'].trim() : 'p'
    const text = typeof rec['text'] === 'string' ? rec['text'] : ''
    const children = rec['children'] !== undefined ? normalizeNestedBlocks(rec['children'], depth + 1) : undefined
    const columns = Array.isArray(rec['columns'])
      ? rec['columns'].map(col => normalizeNestedBlocks(col, depth + 1))
      : undefined
    const tabs = Array.isArray(rec['tabs'])
      ? rec['tabs']
        .filter((tab): tab is Record<string, unknown> => typeof tab === 'object' && tab !== null && !Array.isArray(tab))
        .map((tab, tIdx): NestedDocTab => ({
          id: typeof tab['id'] === 'string' && tab['id'].trim() !== '' ? tab['id'].trim() : `tab-${tIdx}`,
          label: typeof tab['label'] === 'string' && tab['label'].trim() !== '' ? tab['label'].trim() : `Tab ${tIdx + 1}`,
          blocks: normalizeNestedBlocks(tab['blocks'] ?? tab['body'] ?? tab['content'], depth + 1),
        }))
      : undefined
    const data = typeof rec['data'] === 'object' && rec['data'] !== null && !Array.isArray(rec['data'])
      ? rec['data'] as Readonly<Record<string, unknown>>
      : undefined
    out.push({
      id,
      type,
      text,
      ...(typeof rec['checked'] === 'boolean' ? { checked: rec['checked'] } : {}),
      ...(typeof rec['indent'] === 'number' && Number.isInteger(rec['indent']) && rec['indent'] >= 0 ? { indent: Math.min(6, rec['indent']) } : {}),
      ...(typeof rec['lang'] === 'string' ? { lang: rec['lang'] } : {}),
      ...(typeof rec['tone'] === 'string' ? { tone: rec['tone'] } : {}),
      ...(children !== undefined && children.length > 0 ? { children } : {}),
      ...(columns !== undefined && columns.length > 0 ? { columns } : {}),
      ...(tabs !== undefined && tabs.length > 0 ? { tabs } : {}),
      ...(data !== undefined ? { data } : {}),
    })
  }
  return out
}

/**
 * Flatten recursive {@link NestedDocBlock} trees into plain searchable text while preserving paragraph order.
 * @param blocks - recursive block array.
 * @returns concatenated text for search indexing or legacy string fallback.
 */
export function flattenNestedBlocksText(blocks: readonly NestedDocBlock[]): string {
  const parts: string[] = []
  const visit = (list: readonly NestedDocBlock[]): void => {
    for (const blk of list) {
      if (blk.text.trim() !== '') parts.push(blk.text)
      if (blk.children !== undefined) visit(blk.children)
      if (blk.columns !== undefined) {
        for (const col of blk.columns) visit(col)
      }
      if (blk.tabs !== undefined) {
        for (const tab of blk.tabs) visit(tab.blocks)
      }
    }
  }
  visit(blocks)
  return parts.join('\n')
}

/** Kind name of cross-page synced blocks. */
export const SYNCED_BLOCK_KIND = 'synced_block'

/** Kind name of uploaded document media assets. */
export const DOC_ASSET_KIND = 'doc_asset'

const DOC_KIND = 'doc'
const ASSETS_DIR = '.orsus-assets'
/** Maximum binary size accepted for one stored document or task asset (15 MB). */
export const MAX_DOC_ASSET_BYTES = 15 * 1024 * 1024
const DEFAULT_UNFURL_TIMEOUT_MS = 5000
const MAX_UNFURL_BYTES = 256 * 1024
const MAX_UNFURL_REDIRECTS = 3

/** DNS lookup signature used by {@link unfurlWebUrl}. */
export type UnfurlDnsLookup = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly { readonly address: string; readonly family: number }[]>

/** Optional dependency and limit overrides for {@link unfurlWebUrl}. */
export interface UnfurlOptions {
  readonly timeoutMs?: number | undefined
  readonly maxBytes?: number | undefined
  readonly maxRedirects?: number | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly lookupFn?: UnfurlDnsLookup | undefined
  /** Whether names that a VPN answers with stand-ins from 198.18.0.0/15 may be opened; asked only when one appears, refused by default. */
  readonly allowStandIns?: (() => boolean | Promise<boolean>) | undefined
}

/** Structured metadata returned by {@link unfurlWebUrl} and the `unfurlUrl` action. */
export interface UnfurlResult {
  readonly url: string
  readonly title: string
  readonly description: string
  readonly image?: string | undefined
  readonly frameBlocked?: boolean
  readonly favicon?: string | undefined
  readonly siteName?: string | undefined
  readonly ok: boolean
}

/* jscpd:ignore-start -- workspace-knowledge and integrations do not depend on each other in package.json, so each parses IPv4. */
function parseIpv4Octets(ip: string): readonly [number, number, number, number] | undefined {
  const parts = ip.split('.')
  if (parts.length !== 4) return undefined
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return undefined
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined
    nums.push(n)
  }
  const [a, b, c, d] = nums
  if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined
  return [a, b, c, d]
}
/* jscpd:ignore-end */

function isPublicIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip)
  if (octets === undefined) return false
  const [a, b] = octets
  if (a === 0) return false // 0.0.0.0/8 unspecified
  if (a === 10) return false // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false // 100.64.0.0/10 CGNAT
  if (a === 127) return false // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && octets[2] === 0) return false // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && octets[2] === 2) return false // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return false // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false // 198.18.0.0/15 benchmark
  if (a >= 224) return false // multicast + reserved
  return true
}

function extractMappedIpv4(lowerIpv6: string): string | undefined {
  if (!lowerIpv6.startsWith('::ffff:')) return undefined
  const tail = lowerIpv6.slice('::ffff:'.length)
  if (tail.includes('.')) return tail
  const hexParts = tail.split(':')
  const [hiHex, loHex] = hexParts
  if (hexParts.length !== 2 || hiHex === undefined || loHex === undefined) return undefined
  const hi = Number.parseInt(hiHex, 16)
  const lo = Number.parseInt(loHex, 16)
  if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) return undefined
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

/**
 * Check whether an IPv4 or IPv6 address is publicly routable (rejecting loopback, private, link-local,
 * CGNAT, ULA, multicast, unspecified, and IPv4-mapped private addresses).
 * @param rawIp - IP address literal (with optional brackets or zone suffix).
 * @returns true only when `rawIp` is a valid public unicast IP address.
 */
export function isPublicIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/gu, '').split('%')[0] ?? ''
  const version = isIP(cleaned)
  if (version === 4) return isPublicIpv4(cleaned)
  if (version !== 6) return false
  const lower = cleaned.toLowerCase()
  if (lower === '::' || lower === '::1') return false
  const mapped = extractMappedIpv4(lower)
  if (mapped !== undefined) return isPublicIpv4(mapped)
  const firstGroup = lower.split(':')[0] ?? ''
  if (firstGroup === '') return false
  const head = Number.parseInt(firstGroup, 16)
  if (!Number.isInteger(head)) return false
  if ((head & 0xfe00) === 0xfc00) return false // fc00::/7 unique local
  if ((head & 0xffc0) === 0xfe80) return false // fe80::/10 link-local
  if ((head & 0xff00) === 0xff00) return false // ff00::/8 multicast
  if (head === 0x0100 && lower.startsWith('100::')) return false // discard prefix
  return true
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.+$/gu, '')
  if (lower === '' || lower === 'localhost' || lower === 'metadata.google.internal') return true
  if (lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal')) return true
  return false
}

function hostMatchesNoProxyRule(hostname: string, port: string, rule: string): boolean {
  const trimmed = rule.trim().toLowerCase()
  if (trimmed === '') return false
  if (trimmed === '*') return true
  let ruleHost = trimmed
  let rulePort = ''
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']')
    if (closeIdx > 0) {
      ruleHost = trimmed.slice(1, closeIdx)
      if (trimmed[closeIdx + 1] === ':') rulePort = trimmed.slice(closeIdx + 2)
    }
  } else {
    const colonIdx = trimmed.lastIndexOf(':')
    if (colonIdx > 0 && !trimmed.slice(0, colonIdx).includes(':')) {
      ruleHost = trimmed.slice(0, colonIdx)
      rulePort = trimmed.slice(colonIdx + 1)
    }
  }
  if (rulePort !== '' && rulePort !== port) return false
  const cleanRule = ruleHost.replace(/^\*?\./u, '').replace(/\.+$/gu, '')
  if (cleanRule === '') return false
  return hostname === cleanRule || hostname.endsWith(`.${cleanRule}`)
}

function isProxiedByEnv(target: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  const proxyRaw = target.protocol === 'https:'
    ? (env['HTTPS_PROXY'] ?? env['https_proxy'] ?? env['ALL_PROXY'] ?? env['all_proxy'] ?? '')
    : (env['HTTP_PROXY'] ?? env['http_proxy'] ?? env['ALL_PROXY'] ?? env['all_proxy'] ?? '')
  if (proxyRaw.trim() === '') return false
  const noProxyRaw = env['NO_PROXY'] ?? env['no_proxy'] ?? ''
  if (noProxyRaw.trim() === '') return true
  const bareHost = target.hostname.replace(/^\[|\]$/gu, '').toLowerCase().replace(/\.+$/gu, '')
  const effectivePort = target.port !== '' ? target.port : (target.protocol === 'https:' ? '443' : '80')
  const rules = noProxyRaw.split(',')
  return !rules.some(rule => hostMatchesNoProxyRule(bareHost, effectivePort, rule))
}

async function assertSafeUnfurlTarget(
  rawUrl: string,
  lookupFn: UnfurlDnsLookup,
  skipLocalDnsWhenProxied: boolean,
  allowStandIns: () => boolean | Promise<boolean>,
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch (_error: unknown) {
    // Reject syntactically invalid URLs before any network activity.
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'invalid-url' } })
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'unsupported-protocol' } })
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'credentials-forbidden' } })
  }
  const bareHost = parsed.hostname.replace(/^\[|\]$/gu, '')
  if (isBlockedHostname(bareHost)) {
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'private-host' } })
  }
  if (isIP(bareHost) !== 0) {
    if (!isPublicIpAddress(bareHost)) {
      throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'private-ip' } })
    }
    return parsed
  }
  // When an upstream HTTP(S) proxy routes this request, the proxy resolves the public origin;
  // local DNS can time out on firewalled hosts or return proxy Fake-IP ranges (198.18.0.0/15).
  if (skipLocalDnsWhenProxied && isProxiedByEnv(parsed)) {
    return parsed
  }
  let resolved: readonly { readonly address: string; readonly family: number }[]
  try {
    resolved = await lookupFn(bareHost, { all: true })
  } catch (_error: unknown) {
    // Let DNS lookup failures fall through to the caller's network fallback only if hostname wasn't private.
    return parsed
  }
  // A VPN that answers every name with a stand-in from 198.18.0.0/15 carries the request to the real site. Which site
  // that is cannot be checked here, so it needs a person's word.
  if (resolved.length > 0 && bareHost.includes('.') && resolved.every(entry => /^198\.1[89]\./u.test(entry.address))) {
    if (await allowStandIns()) return parsed
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'vpn-consent' } })
  }
  if (resolved.length === 0 || resolved.some(entry => !isPublicIpAddress(entry.address))) {
    throw new WorkspaceActionInvalid({ key: 'doc.unfurl-blocked', params: { reason: 'private-ip' } })
  }
  return parsed
}

function decodeHtmlEntities(raw: string): string {
  return decodeNumericReferences(raw)
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&apos;|&#39;/giu, "'")
    .replace(/&nbsp;/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function parseTagAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu
  for (let m = re.exec(tag); m !== null; m = re.exec(tag)) {
    const key = m[1]?.toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    if (key !== undefined) attrs[key] = decodeHtmlEntities(value)
  }
  return attrs
}

function resolveHttpAssetUrl(raw: string | undefined, base: URL): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const resolved = new URL(raw.trim(), base)
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.toString() : undefined
  } catch (_error: unknown) {
    // Ignore malformed og:image / favicon href attributes.
    return undefined
  }
}

function extractHtmlMetadata(html: string, finalUrl: URL): UnfurlResult {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(html)
  const docTitle = titleMatch?.[1] === undefined ? '' : decodeHtmlEntities(titleMatch[1])

  const metaByKey = new Map<string, string>()
  const metaRe = /<meta\b[^>]*>/giu
  for (let m = metaRe.exec(html); m !== null; m = metaRe.exec(html)) {
    const attrs = parseTagAttrs(m[0])
    const key = (attrs['property'] ?? attrs['name'] ?? attrs['itemprop'] ?? '').toLowerCase()
    const content = attrs['content']
    if (key !== '' && content !== undefined && content !== '' && !metaByKey.has(key)) {
      metaByKey.set(key, content)
    }
  }

  let faviconHref: string | undefined
  const linkRe = /<link\b[^>]*>/giu
  for (let m = linkRe.exec(html); m !== null; m = linkRe.exec(html)) {
    const attrs = parseTagAttrs(m[0])
    const rel = (attrs['rel'] ?? '').toLowerCase()
    const tokens = rel.split(/\s+/u)
    if (tokens.includes('icon') || rel === 'shortcut icon' || rel === 'apple-touch-icon' || rel === 'fluid-icon' || rel === 'mask-icon') {
      const resolved = resolveHttpAssetUrl(attrs['href'], finalUrl)
      if (resolved !== undefined) {
        faviconHref = resolved
        if (tokens.includes('icon')) break
      }
    }
  }

  const title = metaByKey.get('og:title') ?? metaByKey.get('twitter:title')
    ?? (docTitle === '' ? metaByKey.get('name') ?? finalUrl.hostname : docTitle)
  const description = metaByKey.get('og:description')
    ?? metaByKey.get('description')
    ?? metaByKey.get('twitter:description')
    ?? ''
  const image = resolveHttpAssetUrl(
    metaByKey.get('og:image')
    ?? metaByKey.get('og:image:secure_url')
    ?? metaByKey.get('og:image:url')
    ?? metaByKey.get('twitter:image')
    ?? metaByKey.get('twitter:image:src')
    ?? metaByKey.get('image'),
    finalUrl,
  )
  const siteName = metaByKey.get('og:site_name') ?? metaByKey.get('application-name') ?? finalUrl.hostname
  const favicon = faviconHref ?? `${finalUrl.origin}/favicon.ico`

  return {
    url: finalUrl.toString(),
    title: title.slice(0, 300),
    description: description.slice(0, 1000),
    ...(image === undefined ? {} : { image }),
    favicon,
    siteName: siteName.slice(0, 120),
    ok: true,
  }
}

/** Decode a page in the character set it declares; many Chinese sites still serve GBK. */
function decodePage(bytes: Buffer, contentType: string): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/iu.exec(contentType)?.[1]
    ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/iu.exec(bytes.subarray(0, 4096).toString('latin1'))?.[1]
  if (declared === undefined || /^utf-?8$/iu.test(declared)) return bytes.toString('utf8')
  try {
    return new TextDecoder(declared).decode(bytes)
  } catch (_unknownCharset: unknown) {
    // A name the decoder does not know reads as UTF-8.
    return bytes.toString('utf8')
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) {
    const text = await response.text()
    return text.slice(0, maxBytes)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      const remaining = maxBytes - received
      if (value.byteLength <= remaining) {
        chunks.push(value)
        received += value.byteLength
      } else {
        chunks.push(value.subarray(0, remaining))
        received += remaining
        break
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return decodePage(Buffer.concat(chunks), response.headers.get('content-type') ?? '')
}

function fallbackUnfurl(url: URL): UnfurlResult {
  return {
    url: url.toString(),
    title: url.hostname,
    description: '',
    siteName: url.hostname,
    favicon: `${url.origin}/favicon.ico`,
    ok: false,
  }
}

function isFrameEmbeddingBlocked(headers: Headers): boolean {
  const xfo = headers.get('x-frame-options') ?? ''
  if (/\b(?:deny|sameorigin|allow-from)\b/iu.test(xfo)) return true
  const csp = headers.get('content-security-policy') ?? ''
  const faMatch = /(?:^|[;,])\s*frame-ancestors\s+([^;,]+)/iu.exec(csp)
  if (faMatch?.[1] !== undefined) {
    const tokens = faMatch[1].trim().toLowerCase().split(/\s+/u)
    const allowsPublicHttps = tokens.includes('*') || tokens.includes('https:') || tokens.includes('http:')
    if (!allowsPublicHttps) return true
  }
  return false
}

function oembedEndpointFor(target: URL): { endpoint: string; siteName: string; favicon?: string } | null {
  const host = target.hostname.toLowerCase().replace(/^www\./u, '')
  const encoded = encodeURIComponent(target.toString())
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com') {
    return {
      endpoint: `https://publish.twitter.com/oembed?url=${encoded}&omit_script=true`,
      siteName: 'X',
      favicon: 'https://abs.twimg.com/favicons/twitter.3.ico',
    }
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
    return {
      endpoint: `https://www.youtube.com/oembed?url=${encoded}&format=json`,
      siteName: 'YouTube',
      favicon: 'https://www.youtube.com/favicon.ico',
    }
  }
  if (host === 'vimeo.com') {
    return { endpoint: `https://vimeo.com/api/oembed.json?url=${encoded}`, siteName: 'Vimeo' }
  }
  if (host === 'figma.com') {
    return {
      endpoint: `https://www.figma.com/api/oembed?url=${encoded}`,
      siteName: 'Figma',
      favicon: 'https://static.figma.com/app/icon/1/favicon.png',
    }
  }
  if (host === 'loom.com') {
    return { endpoint: `https://www.loom.com/v1/oembed?url=${encoded}`, siteName: 'Loom' }
  }
  if (host === 'open.spotify.com' || host === 'spotify.com') {
    return { endpoint: `https://open.spotify.com/oembed?url=${encoded}`, siteName: 'Spotify' }
  }
  return null
}

async function tryOembedFallback(
  target: URL,
  fetchFn: typeof globalThis.fetch,
  timeoutMs: number,
  maxBytes: number,
): Promise<UnfurlResult | null> {
  const spec = oembedEndpointFor(target)
  if (spec === null) return null
  try {
    const resp = await fetchFn(spec.endpoint, {
      method: 'GET',
      signal: AbortSignal.timeout(Math.min(timeoutMs, 4_000)),
      headers: { Accept: 'application/json' },
    })
    if (!resp.ok) return null
    const raw = await readBoundedText(resp, Math.min(maxBytes, 128 * 1024))
    const data = JSON.parse(raw) as Record<string, unknown>
    const rawTitle = typeof data['title'] === 'string' ? data['title'].trim() : ''
    const author = typeof data['author_name'] === 'string' ? data['author_name'].trim() : ''
    const provider = typeof data['provider_name'] === 'string' && data['provider_name'].trim() !== ''
      ? data['provider_name'].trim()
      : spec.siteName
    const htmlSnippet = typeof data['html'] === 'string' ? data['html'] : ''
    const strippedSnippet = htmlSnippet !== ''
      ? decodeHtmlEntities(htmlSnippet.replace(/<br\s*\/?>/giu, ' ').replace(/<[^>]+>/gu, ' '))
      : ''
    const title = rawTitle !== ''
      ? rawTitle
      : author !== ''
        ? `${author} (${provider})`
        : target.hostname
    const description = strippedSnippet !== ''
      ? strippedSnippet
      : (author !== '' && rawTitle !== '' ? author : '')
    const thumb = typeof data['thumbnail_url'] === 'string'
      ? resolveHttpAssetUrl(data['thumbnail_url'], target)
      : undefined
    return {
      url: target.toString(),
      title: title.slice(0, 300),
      description: description.slice(0, 1000),
      ...(thumb === undefined ? {} : { image: thumb }),
      favicon: spec.favicon ?? `${target.origin}/favicon.ico`,
      siteName: provider.slice(0, 120),
      ok: true,
    }
  } catch (_oembedErr: unknown) {
    return null
  }
}

function isBareHostTitle(title: string, target: URL): boolean {
  const clean = title.trim().toLowerCase()
  const host = target.hostname.toLowerCase()
  const bare = host.replace(/^www\./u, '')
  return clean === '' || clean === host || clean === bare || clean === 'x' || clean === 'twitter'
}

/**
 * Fetch and parse Open Graph / HTML bookmark metadata for a public HTTP(S) URL with strict SSRF protection,
 * manual redirect re-validation, bounded body reads, and graceful fallback on network/HTTP failures.
 * @param rawUrl - user-supplied URL string.
 * @param options - optional timeout, size cap, redirect cap, and fetch/DNS adapters.
 * @returns extracted bookmark metadata or a safe fallback card when the remote host is unreachable.
 * @throws WorkspaceActionInvalid with `doc.unfurl-blocked` when the URL violates SSRF or protocol rules.
 */
export async function unfurlWebUrl(rawUrl: string, options: UnfurlOptions = {}): Promise<UnfurlResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_UNFURL_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_UNFURL_BYTES
  const maxRedirects = options.maxRedirects ?? MAX_UNFURL_REDIRECTS
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const lookupFn = options.lookupFn ?? dnsLookup
  const allowProxyDnsSkip = options.lookupFn === undefined
  const allowOembed = options.fetchFn === undefined
  const allowStandIns = options.allowStandIns ?? (() => false)

  let current = await assertSafeUnfurlTarget(rawUrl, lookupFn, allowProxyDnsSkip, allowStandIns)
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let response: Response
    try {
      response = await fetchFn(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en-US,en;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      })
    } catch (_error: unknown) {
      if (allowOembed) {
        const viaOembed = await tryOembedFallback(current, fetchFn, timeoutMs, maxBytes)
        if (viaOembed !== null) return viaOembed
      }
      // Network, timeout, or DNS failure degrades gracefully into a hostname bookmark card.
      return fallbackUnfurl(current)
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (location === null || hop === maxRedirects) return fallbackUnfurl(current)
      let nextUrl: URL
      try {
        nextUrl = new URL(location, current)
      } catch (_error: unknown) {
        // Malformed redirect Location header returns safe fallback.
        return fallbackUnfurl(current)
      }
      current = await assertSafeUnfurlTarget(nextUrl.toString(), lookupFn, allowProxyDnsSkip, allowStandIns)
      continue
    }

    const restricted = isFrameEmbeddingBlocked(response.headers)
    if (!response.ok) {
      if (allowOembed) {
        const viaOembed = await tryOembedFallback(current, fetchFn, timeoutMs, maxBytes)
        if (viaOembed !== null) return restricted ? { ...viaOembed, frameBlocked: true } : viaOembed
      }
      const fb = fallbackUnfurl(current)
      return restricted ? { ...fb, frameBlocked: true } : fb
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (contentType !== '' && !contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      return {
        url: current.toString(),
        title: current.pathname.split('/').filter(Boolean).at(-1) ?? current.hostname,
        description: '',
        siteName: current.hostname,
        favicon: `${current.origin}/favicon.ico`,
        ...(restricted ? { frameBlocked: true } : {}),
        ok: true,
      }
    }
    try {
      const html = await readBoundedText(response, maxBytes)
      let metadata = extractHtmlMetadata(html, current)
      if (allowOembed && isBareHostTitle(metadata.title, current)) {
        const viaOembed = await tryOembedFallback(current, fetchFn, timeoutMs, maxBytes)
        if (viaOembed !== null) {
          metadata = {
            ...metadata,
            title: viaOembed.title,
            description: metadata.description || viaOembed.description,
            ...(metadata.image ? { image: metadata.image } : viaOembed.image ? { image: viaOembed.image } : {}),
            favicon: viaOembed.favicon || metadata.favicon,
            siteName: viaOembed.siteName || metadata.siteName,
          }
        }
      }
      return restricted ? { ...metadata, frameBlocked: true } : metadata
    } catch (_error: unknown) {
      // Truncated or aborted stream degrades gracefully.
      return fallbackUnfurl(current)
    }
  }
  return fallbackUnfurl(current)
}

function syncedBlockEntity(row: SyncedBlockRecord): WorkspaceEntity {
  return {
    id: EntityId(row.id),
    rev: row.rev,
    content: row.content,
    ...(row.sourceDocId === undefined ? {} : { sourceDocId: row.sourceDocId }),
    ...(row.referencedBy === undefined ? {} : { referencedBy: [...row.referencedBy] }),
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  }
}

function summarizeSyncedBlock(entity: WorkspaceEntity): EntitySummary {
  const raw = typeof entity['content'] === 'string' ? entity['content'].trim() : ''
  const firstLine = raw.split('\n').find(line => line.trim() !== '')?.replace(/^#+\s*/u, '').trim() ?? ''
  const title = firstLine === '' ? 'Synced block' : firstLine.slice(0, 80)
  return {
    title,
    badge: 'synced',
    icon: 'doc',
    href: `orsus://${SYNCED_BLOCK_KIND}/${String(entity.id)}`,
  }
}

function syncedBlockAdapter(ports: KnowledgePorts): KindAdapter {
  return {
    descriptor: {
      summary: 'Cross-page synced content block shared across Space documents.',
      searchableFields: ['content'],
      summarize: summarizeSyncedBlock,
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = [...scopedTable(ports.domain.table('synced_block'), actor.spaceId).entries()]
        .map(([, row]) => row)
        .filter(row => row.spaceId === actor.spaceId)
      return pageById(rows, filter, syncedBlockEntity)
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = scopedTable(ports.domain.table('synced_block'), actor.spaceId).get(id)
      return row !== undefined && row.spaceId === actor.spaceId ? syncedBlockEntity(row) : undefined
    },
  }
}

function docAssetEntity(row: DocAssetRecord): WorkspaceEntity {
  return {
    id: EntityId(row.id),
    rev: row.rev,
    ...(row.docId === undefined ? {} : { docId: row.docId }),
    name: row.name,
    mediaType: row.mediaType,
    size: row.size,
    sha256: row.sha256,
    uri: `orsus://${DOC_ASSET_KIND}/${row.id}`,
    by: row.by,
    at: row.at,
  }
}

function summarizeDocAsset(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['name'] === 'string' && entity['name'].trim() !== ''
    ? entity['name'].trim()
    : 'Media asset'
  const badge = typeof entity['mediaType'] === 'string' && entity['mediaType'].trim() !== ''
    ? entity['mediaType'].trim()
    : undefined
  return {
    title,
    ...(badge === undefined ? {} : { badge }),
    icon: 'attachment',
    href: `orsus://${DOC_ASSET_KIND}/${String(entity.id)}`,
  }
}

function docAssetAdapter(ports: KnowledgePorts): KindAdapter {
  const isVisible = (row: DocAssetRecord, actor: WorkspaceActor): boolean =>
    row.spaceId === actor.spaceId && (row.docId === undefined || canRead(ports, row.docId, actor))
  return {
    descriptor: {
      summary: 'Uploaded binary media asset referenced by Space document blocks.',
      searchableFields: ['name', 'mediaType'],
      summarize: summarizeDocAsset,
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = [...scopedTable(ports.domain.table('doc_asset'), actor.spaceId).entries()]
        .map(([, row]) => row)
        .filter(row => isVisible(row, actor))
      return pageById(rows, filter, docAssetEntity)
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = scopedTable(ports.domain.table('doc_asset'), actor.spaceId).get(id)
      return row !== undefined && isVisible(row, actor) ? docAssetEntity(row) : undefined
    },
  }
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = raw.trim()
  const match = /^data:[^;,]+;base64,(.*)$/su.exec(trimmed)
  return (match?.[1] ?? trimmed).replace(/\s+/gu, '')
}

function decodeBase64Strict(raw: string): Buffer {
  const body = stripDataUrlPrefix(raw)
  if (body === '' || body.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(body)) {
    throw new WorkspaceActionInvalid({ key: 'doc.asset-invalid-base64' })
  }
  const bytes = Buffer.from(body, 'base64')
  if (bytes.byteLength === 0) throw new WorkspaceActionInvalid({ key: 'doc.asset-empty' })
  if (bytes.byteLength > MAX_DOC_ASSET_BYTES) {
    throw new WorkspaceActionInvalid({ key: 'doc.asset-too-large', params: { limit: MAX_DOC_ASSET_BYTES } })
  }
  return bytes
}

function safeExtension(fileName: string): string {
  const ext = extname(fileName).toLowerCase()
  return /^\.[a-z0-9]{1,12}$/u.test(ext) ? ext : ''
}

function resolveContainedAssetPath(root: string, storagePath: string): string | undefined {
  const assetsRoot = resolve(root, ASSETS_DIR)
  const target = resolve(root, storagePath)
  const rel = relative(assetsRoot, target)
  if (rel === '' || rel.startsWith('..') || rel.includes('/') || rel.includes('\\')) return undefined
  return target
}

/**
 * Register Notion-level document block kinds and actions: `synced_block`, `doc_asset`,
 * `upsertSyncedBlock`, `getSyncedBlock`, `unfurlUrl`, `uploadDocAsset`, and `getDocAsset`.
 * @param workspace - workspace domain service.
 * @param ports - knowledge ports.
 * @returns one disposer removing every block registration.
 */
export function registerDocBlocks(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const sk = workspace.schemaKit

  const upsertSyncedBlockFields = {
    id: sk.optional(sk.string({ trim: true, min: 1, max: 120, aliases: ['blockId', 'syncedBlockId'], description: 'Existing synced block id, or omit to create a new synced block.' })),
    content: sk.prose({ max: 200_000, aliases: ['text', 'body'], description: 'Shared Markdown or block content synchronized across referencing pages.' }),
    sourceDocId: sk.optional(sk.entityRef(DOC_KIND, { aliases: ['docId'], description: 'Optional originating doc id.' })),
    referencedBy: sk.optional(sk.array(sk.entityRef(DOC_KIND), { description: 'Optional doc ids currently referencing this synced block.' })),
  }
  const upsertSyncedBlockInput = sk.object(upsertSyncedBlockFields, {
    description: 'Create or update a Space-scoped cross-page synced block and broadcast its new revision.',
  })
  type UpsertSyncedBlockInput = InferObject<typeof upsertSyncedBlockFields>

  const getSyncedBlockFields = {
    id: sk.string({ trim: true, min: 1, max: 120, aliases: ['blockId', 'syncedBlockId'], description: 'Synced block id to read.' }),
  }
  const getSyncedBlockInput = sk.object(getSyncedBlockFields, {
    description: 'Read one persisted cross-page synced block in the active Space.',
  })
  type GetSyncedBlockInput = InferObject<typeof getSyncedBlockFields>

  const unfurlUrlFields = {
    url: sk.string({ trim: true, min: 1, max: 2048, description: 'Public HTTP/HTTPS URL to unfurl into a bookmark preview card.' }),
    asked: sk.optional(sk.boolean({ description: 'A person pasted or reloaded this link just now. Ignored for agents.' })),
  }
  const unfurlUrlInput = sk.object(unfurlUrlFields, {
    description: 'Fetch SSRF-guarded Open Graph and HTML metadata for a Web Bookmark block.',
  })
  type UnfurlUrlInput = InferObject<typeof unfurlUrlFields>

  const uploadDocAssetFields = {
    docId: sk.optional(sk.entityRef(DOC_KIND, { aliases: ['doc', 'pageId'], description: 'Optional owning document id.' })),
    name: sk.string({ trim: true, min: 1, max: 300, aliases: ['fileName'], description: 'Original file name.' }),
    mediaType: sk.string({ trim: true, min: 1, max: 200, aliases: ['mimeType', 'contentType'], description: 'MIME media type (e.g. image/png, application/pdf).' }),
    dataBase64: sk.string({ min: 1, aliases: ['data', 'base64'], description: 'Base64-encoded binary content (or data: URI).' }),
  }
  const uploadDocAssetInput = sk.object(uploadDocAssetFields, {
    description: 'Store a binary media asset outside Markdown JSON and return a canonical orsus://doc_asset/<id> reference.',
  })
  type UploadDocAssetInput = InferObject<typeof uploadDocAssetFields>

  const getDocAssetFields = {
    id: sk.entityRef(DOC_ASSET_KIND, { aliases: ['assetId'], description: 'Uploaded doc asset id or orsus://doc_asset/<id> URI.' }),
    includeData: sk.optional(sk.boolean({ description: 'Include base64 payload and data URL (defaults to true).' })),
    includePreview: sk.optional(sk.boolean({ description: 'Include extracted HTML/table/text inline preview for Office/CSV/Markdown/JSON/text assets.' })),
  }
  const getDocAssetInput = sk.object(getDocAssetFields, {
    description: 'Read a stored document media asset and its binary payload in the active Space.',
  })
  type GetDocAssetInput = InferObject<typeof getDocAssetFields>

  const previewDocAssetFields = {
    id: sk.optional(sk.entityRef(DOC_ASSET_KIND, { aliases: ['assetId'], description: 'Stored doc asset id or URI.' })),
    name: sk.optional(sk.string({ trim: true, min: 1, max: 300, description: 'File name when previewing inline base64 bytes.' })),
    mediaType: sk.optional(sk.string({ trim: true, min: 1, max: 200, description: 'MIME type when previewing inline base64 bytes.' })),
    dataBase64: sk.optional(sk.string({ min: 1, aliases: ['data', 'base64'], description: 'Optional inline base64 bytes to preview directly.' })),
  }
  const previewDocAssetInput = sk.object(previewDocAssetFields, {
    description: 'Extract an inline HTML, table, Markdown, JSON, or text preview for a stored or inline Office/text document asset.',
    refine: data => data['id'] === undefined && data['dataBase64'] === undefined
      ? "Provide either 'id' (stored doc asset id) or 'dataBase64' (inline payload)."
      : undefined,
  })
  type PreviewDocAssetInput = InferObject<typeof previewDocAssetFields>

  type SyncedBlockValue = {
    readonly id: string
    readonly content: string
    readonly rev: number
    readonly updatedAt: number
    readonly updatedBy: string
    readonly sourceDocId?: string
    readonly referencedBy?: readonly string[]
  }

  type DocAssetValue = {
    readonly id: string
    readonly name: string
    readonly mediaType: string
    readonly size: number
    readonly sha256: string
    readonly uri: string
    readonly by: string
    readonly at: number
    readonly docId?: string
    readonly dataBase64?: string
    readonly dataUrl?: string
    readonly preview?: DocumentAssetPreview
  }

  const normalizeAssetId = (raw: string): string => {
    const parsed = parseEntityUri(raw)
    return parsed !== undefined && parsed.kind === DOC_ASSET_KIND ? parsed.id : raw.trim()
  }

  const loadAssetBytes = async (row: DocAssetRecord, spaceId: string): Promise<Buffer | undefined> => {
    if (row.storagePath !== undefined) {
      const root = ports.rootOf(spaceId)
      const abs = root === undefined ? undefined : resolveContainedAssetPath(root, row.storagePath)
      if (abs !== undefined) {
        try {
          return await readFile(abs)
        } catch (_error: unknown) {
          // Fall back to KV blob table if disk file is missing.
        }
      }
    }
    const b64 = scopedTable(ports.domain.table('doc_asset_blob'), spaceId).get(row.id)?.dataBase64
    return b64 === undefined ? undefined : Buffer.from(b64, 'base64')
  }

  const formatSyncedBlock = (row: SyncedBlockRecord): SyncedBlockValue => ({
    id: row.id,
    content: row.content,
    rev: row.rev,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    ...(row.sourceDocId === undefined ? {} : { sourceDocId: row.sourceDocId }),
    ...(row.referencedBy === undefined ? {} : { referencedBy: [...row.referencedBy] }),
  })

  const disposers = [
    workspace.registerKind(SYNCED_BLOCK_KIND, syncedBlockAdapter(ports)),
    workspace.registerKind(DOC_ASSET_KIND, docAssetAdapter(ports)),
    workspace.registerAction('upsertSyncedBlock', {
      authority: 'routine',
      area: 'knowledge',
      kind: SYNCED_BLOCK_KIND,
      summary: 'Create or update a cross-page synced block and broadcast its updated revision.',
      lockKeys: (input, actor) => input.id === undefined ? [] : [`synced_block:${actor.spaceId}:${input.id}`],
      input: upsertSyncedBlockInput,
      plan(input, actor) {
        if (input.sourceDocId !== undefined) {
          const page = ports.space.getPage(input.sourceDocId)
          if (page === undefined || page.spaceId !== actor.spaceId || page.lifecycle === 'purged') {
            throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
          }
          requireAction(ports, input.sourceDocId, actor, 'write')
        }
        const blockId = input.id ?? `sb-${randomUUID().slice(0, 12)}`
        const before = scopedTable(ports.domain.table('synced_block'), actor.spaceId).get(blockId)
        return {
          target: { kind: SYNCED_BLOCK_KIND, id: EntityId(blockId), label: blockId },
          text: { key: 'doc.synced-block-updated', params: { id: blockId } },
          async apply() {
            const latest = scopedTable(ports.domain.table('synced_block'), actor.spaceId).get(blockId)
            const sourceDocId = input.sourceDocId ?? latest?.sourceDocId
            const mergedRefs = input.referencedBy !== undefined
              ? [...new Set(input.referencedBy)]
              : latest?.referencedBy === undefined
                ? (sourceDocId === undefined ? undefined : [sourceDocId])
                : [...latest.referencedBy]
            const next: SyncedBlockRecord = {
              id: blockId,
              spaceId: actor.spaceId,
              content: input.content,
              ...(sourceDocId === undefined ? {} : { sourceDocId }),
              ...(mergedRefs === undefined ? {} : { referencedBy: mergedRefs }),
              updatedBy: actor.id,
              updatedAt: ports.now(),
              rev: (latest?.rev ?? 0) + 1,
            }
            await ports.domain.transaction((tx) => {
              scopedTxTable(tx.table('synced_block'), actor.spaceId).put(blockId, next)
            })
            return {
              value: formatSyncedBlock(next),
              patches: [{ kind: SYNCED_BLOCK_KIND, id: EntityId(blockId), rev: next.rev, op: 'put' }],
            }
          },
          ...(before === undefined
            ? {}
            : {
              inverse: () => ({
                action: 'upsertSyncedBlock',
                input: { id: blockId, content: before.content },
              }),
            }),
        }
      },
    } satisfies ActionDefinition<UpsertSyncedBlockInput, SyncedBlockValue>),

    workspace.registerAction('getSyncedBlock', {
      authority: 'routine',
      area: 'knowledge',
      kind: SYNCED_BLOCK_KIND,
      summary: 'Read a persisted cross-page synced block in the active Space.',
      input: getSyncedBlockInput,
      plan(input, actor) {
        return {
          silent: true,
          reads: true,
          target: { kind: SYNCED_BLOCK_KIND, id: EntityId(input.id), label: input.id },
          text: { key: 'doc.synced-block-read', params: { id: input.id } },
          apply() {
            const row = scopedTable(ports.domain.table('synced_block'), actor.spaceId).get(input.id)
            return Promise.resolve({
              value: row !== undefined && row.spaceId === actor.spaceId ? formatSyncedBlock(row) : null,
              patches: [],
            })
          },
        }
      },
    } satisfies ActionDefinition<GetSyncedBlockInput, SyncedBlockValue | null>),

    workspace.registerAction('unfurlUrl', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Unfurl Open Graph and HTML preview metadata for a safe public HTTP/HTTPS URL.',
      input: unfurlUrlInput,
      plan(input, actor) {
        const askedByPerson = input.asked === true && actor.kind === 'human' && actor.agentAuthored !== true
        return {
          silent: true,
          reads: true,
          target: { kind: DOC_KIND, id: EntityId('bookmark'), label: input.url },
          text: { key: 'doc.url-unfurled', params: { url: input.url } },
          async apply() {
            const result = await unfurlWebUrl(input.url, {
              allowStandIns: () => askedByPerson || (ports.vpnConsented?.() ?? false),
            })
            return { value: result, patches: [] }
          },
        }
      },
    } satisfies ActionDefinition<UnfurlUrlInput, UnfurlResult>),

    workspace.registerAction('uploadDocAsset', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_ASSET_KIND,
      summary: 'Upload a binary document media asset outside Markdown JSON and return its canonical URI.',
      input: uploadDocAssetInput,
      plan(input, actor) {
        if (input.docId !== undefined) {
          const page = ports.space.getPage(input.docId)
          if (page === undefined || page.spaceId !== actor.spaceId || page.lifecycle === 'purged') {
            throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
          }
          requireAction(ports, input.docId, actor, 'write')
        }
        const bytes = decodeBase64Strict(input.dataBase64)
        const assetId = `ast-${randomUUID().slice(0, 12)}`
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        return {
          target: { kind: DOC_ASSET_KIND, id: EntityId(assetId), label: input.name },
          text: { key: 'doc.asset-uploaded', params: { name: input.name } },
          async apply() {
            const root = ports.rootOf(actor.spaceId)
            let storagePath: string | undefined
            if (root !== undefined) {
              const fileName = `${assetId}${safeExtension(input.name)}`
              const dir = join(root, ASSETS_DIR)
              await mkdir(dir, { recursive: true })
              await writeFile(join(dir, fileName), bytes)
              storagePath = `${ASSETS_DIR}/${fileName}`
            }
            const at = ports.now()
            const row: DocAssetRecord = {
              id: assetId,
              spaceId: actor.spaceId,
              ...(input.docId === undefined ? {} : { docId: input.docId }),
              name: input.name,
              mediaType: input.mediaType,
              size: bytes.byteLength,
              sha256,
              ...(storagePath === undefined ? {} : { storagePath }),
              by: actor.id,
              at,
              rev: 1,
            }
            const normalizedBase64 = storagePath === undefined ? bytes.toString('base64') : undefined
            await ports.domain.transaction((tx) => {
              scopedTxTable(tx.table('doc_asset'), actor.spaceId).put(assetId, row)
              if (normalizedBase64 !== undefined) {
                scopedTxTable(tx.table('doc_asset_blob'), actor.spaceId).put(assetId, {
                  id: assetId,
                  spaceId: actor.spaceId,
                  dataBase64: normalizedBase64,
                })
              }
            })
            return {
              value: {
                id: assetId,
                name: row.name,
                mediaType: row.mediaType,
                size: row.size,
                sha256: row.sha256,
                uri: `orsus://${DOC_ASSET_KIND}/${assetId}`,
                by: row.by,
                at: row.at,
                ...(row.docId === undefined ? {} : { docId: row.docId }),
              },
              patches: [{ kind: DOC_ASSET_KIND, id: EntityId(assetId), rev: row.rev, op: 'put' }],
            }
          },
        }
      },
    } satisfies ActionDefinition<UploadDocAssetInput, DocAssetValue>),

    workspace.registerAction('getDocAsset', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_ASSET_KIND,
      summary: 'Read a stored document media asset and its binary payload in the active Space.',
      input: getDocAssetInput,
      plan(input, actor) {
        return {
          silent: true,
          reads: true,
          viewerGrant: true,
          target: { kind: DOC_ASSET_KIND, id: EntityId(input.id), label: input.id },
          text: { key: 'doc.asset-read', params: { id: input.id } },
          async apply() {
            const assetId = normalizeAssetId(input.id)
            const row = scopedTable(ports.domain.table('doc_asset'), actor.spaceId).get(assetId)
            if (row === undefined || row.spaceId !== actor.spaceId) return { value: null, patches: [] }
            if (row.docId !== undefined && !canRead(ports, row.docId, actor)) return { value: null, patches: [] }
            let dataBase64: string | undefined
            let preview: DocumentAssetPreview | undefined
            if (input.includeData !== false || input.includePreview === true) {
              const bytes = await loadAssetBytes(row, actor.spaceId)
              if (bytes !== undefined) {
                if (input.includeData !== false) dataBase64 = bytes.toString('base64')
                if (input.includePreview === true) preview = extractDocumentPreview(row.name, row.mediaType, bytes)
              }
            }
            return {
              value: {
                id: row.id,
                name: row.name,
                mediaType: row.mediaType,
                size: row.size,
                sha256: row.sha256,
                uri: `orsus://${DOC_ASSET_KIND}/${row.id}`,
                by: row.by,
                at: row.at,
                ...(row.docId === undefined ? {} : { docId: row.docId }),
                ...(dataBase64 === undefined ? {} : { dataBase64, dataUrl: `data:${row.mediaType};base64,${dataBase64}` }),
                ...(preview === undefined ? {} : { preview }),
              },
              patches: [],
            }
          },
        }
      },
    } satisfies ActionDefinition<GetDocAssetInput, DocAssetValue | null>),

    workspace.registerAction('previewDocAsset', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_ASSET_KIND,
      summary: 'Extract an inline HTML, table, Markdown, JSON, or text preview for a stored or inline Office/text document asset.',
      input: previewDocAssetInput,
      plan(input, actor) {
        return {
          silent: true,
          reads: true,
          target: { kind: DOC_ASSET_KIND, id: EntityId(input.id ?? 'inline'), label: input.name ?? input.id ?? 'preview' },
          text: { key: 'doc.asset-previewed', params: { name: input.name ?? input.id ?? 'asset' } },
          async apply() {
            if (input.id !== undefined) {
              const assetId = normalizeAssetId(input.id)
              const row = scopedTable(ports.domain.table('doc_asset'), actor.spaceId).get(assetId)
              if (row === undefined || row.spaceId !== actor.spaceId) return { value: null, patches: [] }
              if (row.docId !== undefined && !canRead(ports, row.docId, actor)) return { value: null, patches: [] }
              const bytes = await loadAssetBytes(row, actor.spaceId)
              if (bytes === undefined) return { value: null, patches: [] }
              return { value: extractDocumentPreview(row.name, row.mediaType, bytes), patches: [] }
            }
            if (input.dataBase64 === undefined) return { value: null, patches: [] }
            const bytes = decodeBase64Strict(input.dataBase64)
            return {
              value: extractDocumentPreview(input.name ?? 'document.txt', input.mediaType ?? 'text/plain', bytes),
              patches: [],
            }
          },
        }
      },
    } satisfies ActionDefinition<PreviewDocAssetInput, DocumentAssetPreview | null>),
  ]

  return () => { for (const dispose of disposers) dispose() }
}
