/**
 * The anonymous page of a published Space text revision, and the one form it accepts: a comment from a visitor without an
 * account. Everything a request carries is untrusted text from the internet.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import { spacePublicDocuments } from '@moonweaveai/orsus-space'
import { blocksHtml, escapeHtml } from './public-page-html.ts'

/** Exact prefix served by the Space document publication adapter. */
export const publicDocumentPath = '/public-document'

/** Limits of public visitor comments. */
export interface PublicCommentLimits {
  /** Most characters of one comment. */
  readonly maxTextLength: number
  /** Most characters of a visitor's display name. */
  readonly maxNameLength: number
  /** Most comments one link accepts in an hour. */
  readonly perLinkPerHour: number
  /** Most comment posts one network address may make in an hour. */
  readonly perAddressPerHour: number
  /** Most public comments one page keeps. */
  readonly maxPerPage: number
  /** Addresses or CIDR ranges of the reverse proxies whose `X-Forwarded-For` names the visitor. */
  readonly trustedProxies: string[]
}

const HOUR_MS = 3_600_000
/** Most addresses or links the limiter remembers; the oldest is forgotten first, so memory stays bounded. */
const MAX_TRACKED = 10_000

/** Counts accepted events per key over a sliding hour, in memory: a restart starts the hour again. */
export class HourlyLimiter {
  private readonly seen = new Map<string, number[]>()

  /**
   * Count one event when the key is still under its limit.
   * @param key - network address or link.
   * @param limit - events allowed in an hour.
   * @returns whether the event is allowed.
   */
  take(key: string, limit: number): boolean {
    const since = Date.now() - HOUR_MS
    const recent = (this.seen.get(key) ?? []).filter(at => at > since)
    if (recent.length >= limit) return false
    recent.push(Date.now())
    this.seen.delete(key)
    this.seen.set(key, recent)
    const oldest = this.seen.keys().next()
    if (this.seen.size > MAX_TRACKED && oldest.done !== true) this.seen.delete(oldest.value)
    return true
  }
}

/** An address in one spelling: IPv6 compressed and in lower case, IPv4-mapped as IPv4; undefined when it is none. */
function normalAddress(value: string): string | undefined {
  const bare = value.split('%', 1).join('')
  const family = isIP(bare)
  if (family === 4) return bare
  if (family !== 6) return undefined
  const canonical = new URL(`http://[${bare}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(canonical)
  if (mapped === null) return canonical
  return mapped.slice(1).flatMap((group) => {
    const word = Number.parseInt(group, 16)
    return [word >> 8, word & 0xFF]
  }).join('.')
}

/** The key of one visitor: an IPv4 address, or the /64 network of an IPv6 address, which one visitor holds whole. */
function visitorKey(address: string): string {
  if (isIP(address) !== 6) return address
  const [head = '', tail] = address.split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => '0')
  return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`
}

/**
 * Read the configured reverse proxies.
 * @param entries - IP addresses or CIDR ranges.
 * @returns the list the route checks a connecting address against.
 * @throws TypeError - when an entry is neither an address nor a range.
 */
export function proxyList(entries: readonly string[]): BlockList {
  const list = new BlockList()
  for (const entry of entries) {
    const [address = '', prefix, ...rest] = entry.split('/')
    const family = isIP(address)
    const type = family === 4 ? 'ipv4' : 'ipv6'
    if (family === 0 || address.includes('%') || rest.length > 0
      || (prefix !== undefined && !(/^\d{1,3}$/u.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128)))) {
      throw new TypeError(`publicComments.trustedProxies: "${entry}" is not an IP address or CIDR range`)
    }
    if (prefix === undefined) list.addAddress(address, type)
    else list.addSubnet(address, Number(prefix), type)
  }
  return list
}

/**
 * Name the visitor a comment limit counts. Anyone can send `X-Forwarded-For`, so it is read only when the connecting
 * address is a trusted proxy, from the right, past further trusted proxies. A value that is not an address leaves the
 * connecting address.
 * @param peer - address of the connecting socket, if the socket has one.
 * @param forwarded - the `X-Forwarded-For` header.
 * @param proxies - trusted reverse proxies.
 * @returns the visitor's IPv4 address or IPv6 /64, or an empty string without any address.
 */
export function visitorOf(peer: string | undefined, forwarded: string | undefined, proxies: BlockList): string {
  const connecting = normalAddress(peer ?? '')
  if (connecting === undefined) return ''
  const trusted = (address: string): boolean => proxies.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6')
  if (forwarded === undefined || !trusted(connecting)) return visitorKey(connecting)
  let visitor = connecting
  for (const entry of forwarded.split(',').toReversed()) {
    const address = normalAddress(entry.trim())
    if (address === undefined) return visitorKey(connecting)
    visitor = address
    if (!trusted(address)) break
  }
  return visitorKey(visitor)
}

/** What the route needs besides the Host context. */
export interface PublicDocumentRoute {
  readonly limits: PublicCommentLimits
  /** The configured `trustedProxies`, as {@link proxyList} reads them. */
  readonly proxies: BlockList
  readonly addresses: HourlyLimiter
  readonly links: HourlyLimiter
}

type PublicDocumentLocale = 'en' | 'zh-CN'
type Failure = 'unavailable' | 'refused' | 'invalid' | 'too-long' | 'too-many' | 'full'

const copy = {
  en: {
    unavailable: 'Document unavailable.', refused: 'The comment was not sent from this page.',
    invalid: 'Write a comment before you send it.', 'too-long': 'The comment is too long.',
    'too-many': 'Too many comments were sent. Try again later.', full: 'This page takes no more comments.',
    heading: 'Public comments', none: 'No comments yet.', name: 'Name (optional)', text: 'Comment',
    send: 'Send', sent: 'Your comment was added.', visitor: 'Visitor', marker: 'public visitor',
    note: 'Anyone with this link can read these comments.',
    reference: '(internal link)', database: 'A database is part of this page. It is not shown on a public link.',
  },
  'zh-CN': {
    unavailable: '此文档不可用。', refused: '这条评论不是从本页面发出的。',
    invalid: '请先写下评论再发送。', 'too-long': '评论太长。',
    'too-many': '发送的评论过多，请稍后再试。', full: '本页面不再接收评论。',
    heading: '公开评论', none: '还没有评论。', name: '名字（可不填）', text: '评论',
    send: '发送', sent: '评论已添加。', visitor: '访客', marker: '公开访客',
    note: '任何拥有此链接的人都能看到这些评论。',
    reference: '（内部链接）', database: '本页面包含一个数据库，公开链接不显示其内容。',
  },
} as const

const statusOf: Readonly<Record<Failure, number>> = {
  unavailable: 404, refused: 403, invalid: 400, 'too-long': 413, 'too-many': 429, full: 409,
}

function pageLocale(acceptLanguage: string | undefined): PublicDocumentLocale {
  let selected: PublicDocumentLocale = 'en'
  let weight = 0
  for (const entry of acceptLanguage?.split(',') ?? []) {
    const [tag, ...parameters] = entry.split(';')
    const language = tag?.trim().toLowerCase().split('-')[0]
    if (language !== 'en' && language !== 'zh') continue
    const quality = parameters.map(parameter => parameter.trim().toLowerCase()).find(parameter => parameter.startsWith('q='))
    const candidate = quality === undefined ? 1 : Number(quality.slice(2))
    if (!(candidate > weight && candidate <= 1)) continue
    selected = language === 'zh' ? 'zh-CN' : 'en'
    weight = candidate
  }
  return selected
}

/** Refuse with one short plain-text line in the visitor's language. */
function fail(request: IncomingMessage, response: ServerResponse, failure: Failure): void {
  const locale = pageLocale(request.headers['accept-language'])
  response.writeHead(statusOf[failure], {
    'content-type': 'text/plain; charset=utf-8', 'content-language': locale, vary: 'Accept-Language',
  }).end(request.method === 'HEAD' ? undefined : copy[locale][failure])
}

/** Control characters other than newline and tab, and the marks that reorder displayed text. */
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/gu

function plain(value: string): string {
  return value.replaceAll('\r\n', '\n').replace(UNSAFE, '').trim()
}

/** Length in code points, so a limit never counts one character twice. */
const characters = (value: string): number => value.match(/[\s\S]/gu)?.length ?? 0

/**
 * Whether a browser says the post came from another site. A browser sends `Sec-Fetch-Site` or `Origin` with a form post;
 * the bearer in the address is what admits a client that sends neither.
 */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headers['sec-fetch-site']
  if (site !== undefined) return site !== 'same-origin' && site !== 'none'
  const origin = request.headers.origin
  return origin !== undefined && URL.parse(origin)?.host !== request.headers.host
}

/** Read a form body up to a byte limit; undefined when longer. A declared longer body stays unread, so the refusal still arrives. */
async function readBody(request: IncomingMessage, maxBytes: number): Promise<string | undefined> {
  if (Number(request.headers['content-length'] ?? 0) > maxBytes) return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > maxBytes) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function acceptComment(
  ctx: Context, request: IncomingMessage, response: ServerResponse, token: string, route: PublicDocumentRoute,
): Promise<void> {
  const { limits } = route
  const links = ctx.spaceRegistry[spacePublicDocuments]()
  const document = links.read(token)
  // A link that takes no comments is read-only: nothing is read from the post and no limit is spent.
  if (document === undefined) { fail(request, response, 'unavailable'); return }
  if (document.comments === undefined) { response.writeHead(405, { allow: 'GET, HEAD' }).end(); return }
  if (crossSite(request)) { fail(request, response, 'refused'); return }
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    fail(request, response, 'invalid')
    return
  }
  const forwarded = request.headers['x-forwarded-for']
  const visitor = visitorOf(request.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(',') : forwarded, route.proxies)
  if (!route.addresses.take(visitor, limits.perAddressPerHour)) {
    fail(request, response, 'too-many')
    return
  }
  // One character is at most four UTF-8 bytes, and each byte at most three characters once form-encoded.
  const body = await readBody(request, (limits.maxTextLength + limits.maxNameLength) * 12 + 64)
  if (body === undefined) { fail(request, response, 'too-long'); return }
  const form = new URLSearchParams(body)
  const text = plain(form.get('text') ?? '')
  const name = plain(form.get('name') ?? '').replaceAll(/\s+/gu, ' ')
  if (text === '') { fail(request, response, 'invalid'); return }
  if (characters(text) > limits.maxTextLength || characters(name) > limits.maxNameLength) {
    fail(request, response, 'too-long')
    return
  }
  if (!route.links.take(token, limits.perLinkPerHour)) { fail(request, response, 'too-many'); return }
  const outcome = await links.addComment(token, { text, ...(name === '' ? {} : { name }) }, limits.maxPerPage)
  if (outcome !== 'added') { fail(request, response, outcome); return }
  response.writeHead(303, { location: `${token}?sent` }).end()
}

/**
 * Serve one pinned plain-text document in an inert HTML shell, and take a visitor's comment when the link allows it.
 * @param ctx - Host with the authoritative publication ledger.
 * @param request - incoming anonymous HTTP request.
 * @param response - direct HTTP response.
 * @param route - comment limits and their counters.
 * @returns once the response was written.
 */
export async function servePublicDocument(
  ctx: Context, request: IncomingMessage, response: ServerResponse, route: PublicDocumentRoute,
): Promise<void> {
  const method = request.method
  response.setHeader('cache-control', 'private, no-store')
  response.setHeader('referrer-policy', 'no-referrer')
  response.setHeader('x-content-type-options', 'nosniff')
  response.setHeader('x-robots-tag', 'noindex, nofollow, noarchive')
  response.setHeader('content-security-policy',
    "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
    response.writeHead(405, { allow: 'GET, HEAD, POST' }).end()
    return
  }
  const url = URL.parse(request.url ?? '', 'http://invalid')
  const token = url?.pathname.startsWith(`${publicDocumentPath}/`) === true
    ? url.pathname.slice(publicDocumentPath.length + 1) : undefined
  if (url === null || token === undefined) { fail(request, response, 'unavailable'); return }
  if (method === 'POST') { await acceptComment(ctx, request, response, token, route); return }
  const document = ctx.spaceRegistry[spacePublicDocuments]().read(token)
  if (document === undefined) { fail(request, response, 'unavailable'); return }
  const locale = pageLocale(request.headers['accept-language'])
  if (document.comments !== undefined) {
    // The form may post to this origin only; without scripts, the sandbox allowances give the page nothing else.
    // The origin is sent with that post, and to no other site, so the Host can refuse a form on another page.
    response.setHeader('referrer-policy', 'same-origin')
    response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; "
      + "sandbox allow-forms allow-same-origin; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    response.setHeader('vary', 'Accept-Language')
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (method === 'HEAD') {
    response.end()
    return
  }
  const title = escapeHtml(document.title)
  response.end(`<!doctype html>
<html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;margin:0}main{max-width:68ch;margin:clamp(2rem,8vw,7rem) auto;padding:0 1.25rem}h1{font-size:2rem;line-height:1.2}h1,h2,h3,h4,h5,li,summary,blockquote,td,th{overflow-wrap:anywhere}p,small{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}pre{overflow:auto;padding:.75rem 1rem;border:1px solid}blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid}table{border-collapse:collapse}td,th{border:1px solid;padding:.25rem .75rem;text-align:left}section{margin-top:3rem;border-top:1px solid}input,textarea{display:block;box-sizing:border-box;width:100%;font:inherit;margin-bottom:1rem}button{font:inherit;padding:.25rem 1rem}</style>
<main><h1>${title}</h1>${blocksHtml(document.text, copy[locale])}${commentSection(document.comments, url, token, locale, route.limits)}</main></html>`)
}

type Comments = NonNullable<ReturnType<ReturnType<Context['spaceRegistry'][typeof spacePublicDocuments]>['read']>>['comments']

function commentSection(
  comments: Comments, url: URL, token: string, locale: PublicDocumentLocale, limits: PublicCommentLimits,
): string {
  if (comments === undefined) return ''
  const t = copy[locale]
  const list = comments.map((comment) => {
    const at = new Date(comment.createdAt).toISOString().slice(0, 16).replace('T', ' ')
    return `<li><small><strong>${escapeHtml(comment.name ?? t.visitor)}</strong> (${t.marker}) · ${at} UTC</small><p>${escapeHtml(comment.text)}</p></li>`
  }).join('')
  return `<section><h2>${t.heading}</h2><p>${t.note}</p>${url.searchParams.has('sent') ? `<p role="status">${t.sent}</p>` : ''}
${list === '' ? `<p>${t.none}</p>` : `<ul>${list}</ul>`}
<form method="post" action="${escapeHtml(token)}">
<label>${t.name}<input name="name" maxlength="${limits.maxNameLength}" autocomplete="nickname"></label>
<label>${t.text}<textarea name="text" rows="4" maxlength="${limits.maxTextLength}" required></textarea></label>
<button type="submit">${t.send}</button></form></section>`
}
