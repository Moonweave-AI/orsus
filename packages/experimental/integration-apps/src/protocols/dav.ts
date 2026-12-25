/**
 * Shared WebDAV, CalDAV (RFC 4791 / RFC 6578), and CardDAV (RFC 6352) HTTP/XML protocol helpers over `AppHttp` and
 * `fast-xml-parser`.
 * @module
 */

import { clip } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppHttp, AppRequest, AppResponse } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser, XMLValidator } from 'fast-xml-parser'

/** One `<D:response>` entry extracted from a WebDAV `<D:multistatus>` document. */
export interface DavResponseEntry {
  /** Resource href as returned by the server. */
  readonly href: string
  /** Optional response-level HTTP status code (for example 404 in `sync-collection`). */
  readonly status?: number
  /** Properties from all 2xx `<D:propstat>` blocks, keyed by local XML tag name. */
  readonly props: Readonly<Record<string, unknown>>
}

/** Parsed WebDAV `<D:multistatus>` response. */
export interface DavMultistatus {
  /** Responses in server order. */
  readonly responses: readonly DavResponseEntry[]
  /** Optional collection-level `<D:sync-token>` (RFC 6578). */
  readonly syncToken?: string
}

/** Result of discovering a user's principal and CalDAV/CardDAV home collection. */
export interface DavHomeDiscovery {
  /** Principal href when advertised by the server. */
  readonly principalHref?: string
  /** Relative path to the discovered home collection (empty string for `baseUrl` itself). */
  readonly homePath: string
  /** Human-readable principal or root display name, when advertised. */
  readonly displayName?: string
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/**
 * Escape text for safe inclusion in XML elements and double-quoted attributes.
 * @param value - plain text.
 * @returns XML-escaped string.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;')
}

/**
 * Extract plain text from a parsed XML node value (string or `{ '#text': string }`).
 * @param value - parsed XML node value.
 * @returns string value, or `undefined` when absent.
 */
export function davText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (isRecord(value) && typeof value['#text'] === 'string') return value['#text']
  return undefined
}

/**
 * Extract a trimmed scalar text value from a parsed XML node.
 * @param value - parsed XML node value.
 * @returns trimmed non-empty string, or `undefined`.
 */
export function davTrimmedText(value: unknown): string | undefined {
  const text = davText(value)?.trim()
  return text === undefined || text === '' ? undefined : text
}

/**
 * Extract the first `<D:href>` value from a property such as `current-user-principal` or `calendar-home-set`.
 * @param value - parsed property value.
 * @returns href string, or `undefined`.
 */
export function davHref(value: unknown): string | undefined {
  for (const item of asArray(value)) {
    if (typeof item === 'string' && item.trim() !== '') return item.trim()
    if (isRecord(item)) {
      for (const href of asArray(item['href'])) {
        const text = davTrimmedText(href)
        if (text !== undefined) return text
      }
    }
  }
  return undefined
}

/**
 * Test whether a `<D:resourcetype>` property contains a given local tag name (such as `calendar` or `addressbook`).
 * @param props - properties of one DAV response entry.
 * @param typeName - local XML tag name to test for.
 * @returns true when the resource advertises that type.
 */
export function davHasResourceType(props: Readonly<Record<string, unknown>>, typeName: string): boolean {
  const resourceType = props['resourcetype']
  return isRecord(resourceType) && Object.hasOwn(resourceType, typeName)
}

function parseHttpStatus(statusLine: string | undefined): number | undefined {
  if (statusLine === undefined) return undefined
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/u.exec(statusLine.trim())
  return match === null ? undefined : Number(match[1])
}

/**
 * Parse a WebDAV XML `<D:multistatus>` body.
 * @param xml - raw XML text.
 * @returns parsed multistatus responses and optional sync token.
 * @throws IntegrationError `INTEGRATION_BAD_ANSWER` when the body is not valid multistatus XML.
 */
export function parseMultistatus(xml: string): DavMultistatus {
  // oxlint-disable-next-line typescript/no-deprecated -- The named successor is a second dependency with the same check.
  if (xml.trim() === '' || XMLValidator.validate(xml) !== true) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  const parsed: unknown = xmlParser.parse(xml)
  // A server with nothing to report answers with an empty element, such as `<multistatus xmlns="DAV:" />`.
  if (isRecord(parsed) && parsed['multistatus'] === '') return { responses: [] }
  if (!isRecord(parsed) || !isRecord(parsed['multistatus'])) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  const multistatus = parsed['multistatus']
  const syncToken = davTrimmedText(multistatus['sync-token'])
  const responses: DavResponseEntry[] = []

  for (const item of asArray(multistatus['response'])) {
    if (!isRecord(item)) continue
    const href = davTrimmedText(item['href'])
    if (href === undefined) continue
    const status = parseHttpStatus(davTrimmedText(item['status']))
    const props: Record<string, unknown> = {}
    for (const propstat of asArray(item['propstat'])) {
      if (!isRecord(propstat)) continue
      const propStatus = parseHttpStatus(davTrimmedText(propstat['status']))
      if (propStatus !== undefined && (propStatus < 200 || propStatus >= 300)) continue
      const prop = propstat['prop']
      if (!isRecord(prop)) continue
      for (const [key, value] of Object.entries(prop)) props[key] = value
    }
    responses.push({ href, ...status === undefined ? {} : { status }, props })
  }
  return { responses, ...syncToken === undefined ? {} : { syncToken } }
}

/**
 * Convert a server-returned DAV href (absolute path or full URL on the same server) into a decoded path relative to
 * `baseUrl`, safe to pass via `{+path}` `params`.
 * @param baseUrl - connection base URL.
 * @param href - DAV href or relative path.
 * @returns decoded path relative to `baseUrl` (empty string for `baseUrl` itself).
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when the href leaves the connected server or is malformed.
 */
export function davRelativePath(baseUrl: string, href: string): string {
  const base = new URL(baseUrl)
  const resolved = URL.canParse(href, `${baseUrl}/`) ? new URL(href, `${baseUrl}/`) : undefined
  if (resolved === undefined || resolved.origin !== base.origin) {
    throw new IntegrationError('The DAV path leaves the connected server', 'INTEGRATION_INVALID_INPUT')
  }
  const basePath = base.pathname.replace(/\/+$/u, '')
  if (resolved.pathname !== basePath && !resolved.pathname.startsWith(`${basePath}/`)) {
    throw new IntegrationError('The DAV path leaves the connected server', 'INTEGRATION_INVALID_INPUT')
  }
  const rawRelative = resolved.pathname.slice(basePath.length).replace(/^\/+/u, '')
  if (rawRelative === '') return ''
  try {
    const segments = rawRelative.split('/').map(segment => decodeURIComponent(segment))
    if (segments.some(segment => segment === '.' || segment === '..')) {
      throw new IntegrationError('The DAV path contains an invalid segment', 'INTEGRATION_INVALID_INPUT')
    }
    return segments.join('/')
  } catch (error: unknown) {
    if (error instanceof IntegrationError) throw error
    throw new IntegrationError('The DAV path is not validly percent-encoded', 'INTEGRATION_INVALID_INPUT', { cause: error })
  }
}

/**
 * Build an `AppRequest` target `{ path, params }` for a relative DAV path without ever joining unencoded strings.
 * @param relativePath - decoded path relative to `baseUrl`, or empty string for `baseUrl` itself.
 * @returns `path` and optional `params` fields for `AppRequest`.
 */
export function davTarget(relativePath: string): Pick<AppRequest, 'path' | 'params'> {
  const normalized = relativePath.replace(/^\/+/u, '')
  return normalized === '' ? { path: '' } : { path: '{+path}', params: { path: normalized } }
}

/**
 * Send a WebDAV `PROPFIND` request and parse its `<D:multistatus>` body.
 * @param http - connection HTTP client.
 * @param relativePath - path relative to `baseUrl` (empty string for root).
 * @param depth - WebDAV `Depth` header (`'0'` or `'1'`).
 * @param propBodyXml - XML elements placed inside `<D:prop>…</D:prop>`.
 * @param namespaces - extra `xmlns:*` attribute declarations on `<D:propfind>`.
 * @returns parsed multistatus response.
 */
export async function davPropfind(
  http: AppHttp,
  relativePath: string,
  depth: '0' | '1',
  propBodyXml: string,
  namespaces = '',
): Promise<DavMultistatus> {
  const ns = namespaces === '' ? '' : ` ${namespaces}`
  const xml = `<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"${ns}><D:prop>${propBodyXml}</D:prop></D:propfind>`
  const response = await http.send({
    ...davTarget(relativePath),
    method: 'PROPFIND',
    headers: { depth, accept: 'application/xml, text/xml' },
    body: { type: 'application/xml; charset=utf-8', data: xml },
    accept: [207],
  })
  return parseMultistatus(response.text())
}

/**
 * Send a WebDAV `REPORT` request and parse its `<D:multistatus>` body when the server answers 207/200.
 * @param http - connection HTTP client.
 * @param relativePath - path relative to `baseUrl`.
 * @param depth - WebDAV `Depth` header (`'0'` or `'1'`).
 * @param bodyXml - complete XML document of the report request.
 * @param accept - optional non-2xx error statuses to return without throwing (such as `[403, 410]` for expired sync tokens).
 * @returns status code, parsed multistatus (for 2xx), and raw text.
 */
export async function davReport(
  http: AppHttp,
  relativePath: string,
  depth: '0' | '1',
  bodyXml: string,
  accept: readonly number[] = [],
): Promise<{ readonly status: number; readonly multistatus?: DavMultistatus; readonly text: string }> {
  const response = await http.send({
    ...davTarget(relativePath),
    method: 'REPORT',
    headers: { depth, accept: 'application/xml, text/xml' },
    body: { type: 'application/xml; charset=utf-8', data: bodyXml },
    accept: [207, ...accept],
  })
  const text = response.text()
  if (response.status >= 200 && response.status < 300) {
    return { status: response.status, multistatus: parseMultistatus(text), text }
  }
  return { status: response.status, text }
}

/**
 * Discover a CalDAV `calendar-home-set` or CardDAV `addressbook-home-set` starting from `baseUrl`.
 * Follows `current-user-principal` when present and falls back to `baseUrl` itself when the member entered the home
 * collection URL directly.
 * @param http - connection HTTP client.
 * @param baseUrl - connection base URL.
 * @param homeTag - local tag name (`calendar-home-set` or `addressbook-home-set`).
 * @param homeNs - XML namespace URI (`urn:ietf:params:xml:ns:caldav` or `urn:ietf:params:xml:ns:carddav`).
 * @returns discovered principal, home collection relative path, and optional display name.
 */
export async function davDiscoverHome(
  http: AppHttp,
  baseUrl: string,
  homeTag: 'calendar-home-set' | 'addressbook-home-set',
  homeNs: string,
): Promise<DavHomeDiscovery> {
  const root = await davPropfind(
    http,
    '',
    '0',
    `<D:current-user-principal/><D:displayname/><D:resourcetype/><X:${homeTag}/>`,
    `xmlns:X="${homeNs}"`,
  )
  const first = root.responses[0]
  if (first === undefined) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  const rootDisplay = davTrimmedText(first.props['displayname'])
  const directHome = davHref(first.props[homeTag])
  if (directHome !== undefined) {
    return { homePath: davRelativePath(baseUrl, directHome), ...rootDisplay === undefined ? {} : { displayName: rootDisplay } }
  }
  const principalHref = davHref(first.props['current-user-principal'])
  if (principalHref !== undefined) {
    const principalPath = davRelativePath(baseUrl, principalHref)
    const principal = await davPropfind(
      http,
      principalPath,
      '0',
      `<D:displayname/><X:${homeTag}/>`,
      `xmlns:X="${homeNs}"`,
    )
    const pEntry = principal.responses[0]
    const displayName = davTrimmedText(pEntry?.props['displayname']) ?? rootDisplay
    const homeHref = davHref(pEntry?.props[homeTag])
    return {
      principalHref,
      homePath: homeHref === undefined ? '' : davRelativePath(baseUrl, homeHref),
      ...displayName === undefined ? {} : { displayName },
    }
  }
  return { homePath: '', ...rootDisplay === undefined ? {} : { displayName: rootDisplay } }
}

/**
 * Strip leading and trailing slashes so two relative paths can be compared for equality regardless of collection slash style.
 * @param path - relative path.
 * @returns normalized path without leading or trailing slashes.
 */
export function trimSlashes(path: string): string {
  return path.replace(/^\/+|\/+$/gu, '')
}

/**
 * Validate a relative CalDAV or CardDAV path and strip leading slashes.
 * @param value - caller-supplied relative path.
 * @returns normalized relative path without leading slashes.
 */
export function davSafePath(value: string): string {
  const normalized = value.replace(/^\/+/u, '')
  if (normalized === '' || normalized.split('/').some(part => part === '.' || part === '..')) {
    throw new IntegrationError('Path is not valid for this server', 'INTEGRATION_INVALID_INPUT')
  }
  return normalized
}

/**
 * Parse an HTTP date header or XML timestamp into an ISO-8601 string.
 * @param value - raw date string, or `undefined`.
 * @returns ISO-8601 timestamp, or `undefined` when blank or invalid.
 */
export function toIsoDate(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

/** Metadata and clipped UTF-8 text extracted from a downloaded file or object response. */
export interface TextObjectData {
  readonly size: number
  readonly contentType?: string
  readonly modified?: string
  readonly etag?: string
  readonly text: string
}

/**
 * Extract byte length, optional HTTP content metadata headers, and clipped UTF-8 text from an object response.
 * @param response - HTTP response carrying the text body.
 * @returns object size, present metadata headers, and clipped text.
 */
export function readTextObjectData(response: AppResponse): TextObjectData {
  const modified = toIsoDate(response.headers['last-modified'])
  const contentType = response.headers['content-type']
  const etag = response.headers['etag']
  return {
    size: response.bytes.byteLength,
    ...contentType === undefined ? {} : { contentType },
    ...modified === undefined ? {} : { modified },
    ...etag === undefined ? {} : { etag },
    text: clip(response.text(), 60_000),
  }
}
