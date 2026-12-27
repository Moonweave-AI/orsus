/**
 * Host check of one web page for the Web browser tab: may it be embedded, and what does it say.
 * Plain `fetch` takes the proxy that `orsus-http-proxy` installed at launch from the environment or the system.
 */
import { isLoopbackHostname, type PageInspection } from './types.ts'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_LINES = 200
const TIMEOUT_MS = 10_000

/**
 * Whether framing headers allow the Orsus page to embed the response.
 * @param headers - upstream response headers.
 * @param applicationOrigin - origin that would frame the page.
 * @returns false for any `X-Frame-Options`, or `frame-ancestors` that does not admit the origin.
 */
export function allowsEmbedding(headers: Headers, applicationOrigin: string): boolean {
  const policies = (headers.get('content-security-policy') ?? '').split(/[;,]/u)
    .map(part => part.trim().split(/\s+/u)).filter(([name]) => name?.toLowerCase() === 'frame-ancestors')
  // `frame-ancestors` replaces `X-Frame-Options` when both are sent.
  if (policies.length > 0) {
    const scheme = new URL(applicationOrigin).protocol
    return policies.every(([, ...sources]) => sources.some(source =>
      source === '*' || source === scheme || source.replace(/\/$/u, '') === applicationOrigin))
  }
  return headers.get('x-frame-options') === null
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' }

function decode(text: string): string {
  return text.replace(/&(#x?[\da-f]+|\w+);/giu, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
      return code <= 0x10FFFF ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  }).replace(/\s+/gu, ' ').trim()
}

/**
 * Extract plain text from an HTML document; no markup reaches the client.
 * @param html - document source.
 * @returns title, description and text blocks.
 */
export function readableText(html: string): { title: string; description: string; text: string[] } {
  const title = decode(/<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html)?.[1] ?? '')
  const description = decode(/<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["']([^"']*)["']/iu.exec(html)?.[1] ?? '')
  const text = html
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/<(script|style|noscript|template|svg|head|nav|footer)\b[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<\/?(?:p|div|h[1-6]|li|tr|br|section|article|header|main|pre|blockquote)\b[^>]*>/giu, '\n')
    .replace(/<[^>]*>/gu, ' ')
    .split('\n').map(decode).filter(line => line.length > 1).slice(0, MAX_LINES)
  return { title, description, text }
}

async function readBounded(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  if (size >= MAX_BYTES) await reader.cancel()
  const bytes = Buffer.concat(chunks).subarray(0, MAX_BYTES)
  return decoderFor(response.headers.get('content-type') ?? '', bytes.subarray(0, 4096)).decode(bytes)
}

// The Host bridge gives every request a placeholder URL, so the application's address comes from its headers.
function applicationOf(request: Request): URL {
  const host = request.headers.get('host')
  for (const value of [request.headers.get('origin'), request.headers.get('referer'), host === null ? null : `http://${host}`]) {
    if (value !== null && URL.canParse(value)) return new URL(value)
  }
  return new URL(request.url)
}

// The request comes from this computer, so a loopback address on the application's port is the Orsus server.
function reaches(target: URL, application: URL): boolean {
  return target.host === application.host || (isLoopbackHostname(target.hostname) && target.port === application.port)
}

// Pages in a charset such as GBK would turn into unreadable text if decoded as UTF-8.
function decoderFor(contentType: string, head: Uint8Array): TextDecoder {
  const declared = /charset\s*=\s*["']?([\w.:-]+)/iu.exec(contentType)?.[1]
    ?? /<meta\b[^>]*charset\s*=\s*["']?([\w.:-]+)/iu.exec(new TextDecoder('latin1').decode(head))?.[1]
  try {
    return new TextDecoder(declared ?? 'utf-8')
  } catch (_unknownCharset) {
    return new TextDecoder()
  }
}

/**
 * Answer `GET /api/sidebar-browser.page?url=...` on the authenticated connection; `secure=1` says the framing
 * application is HTTPS, so an HTTP page is reported `insecure` with its text.
 * @param request - incoming request; its `Origin`, `Referer` or `Host` names the framing application, which is never fetched.
 * @returns the inspection as JSON, or 400 for an address the browser does not load.
 */
export async function handlePageInspect(request: Request): Promise<Response> {
  const own = new URL(request.url)
  const raw = own.searchParams.get('url') ?? ''
  if (!URL.canParse(raw)) return new Response(null, { status: 400 })
  let target = new URL(raw)
  const application = applicationOf(request)
  const answer = (value: PageInspection): Response =>
    Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } })
  const secure = own.searchParams.get('secure') === '1'
  // For a person on another computer, a loopback address means their computer, which the Host cannot check.
  if (isLoopbackHostname(target.hostname) && !isLoopbackHostname(application.hostname)) {
    return answer({ embeddable: true, reachable: true, title: '', description: '', text: [] })
  }
  // Loopback HTTP is exempt from mixed-content blocking.
  const insecure = (): boolean => secure && target.protocol === 'http:' && !isLoopbackHostname(target.hostname)
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)])
  try {
    // Redirects are followed by hand so that none of them reaches the Orsus server itself.
    for (let hop = 0; hop < 10; hop++) {
      if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.username !== '' || target.password !== ''
        || reaches(target, application)) return new Response(null, { status: 400 })
      const upstream = await fetch(target, { redirect: 'manual', signal, headers: { Accept: 'text/html,*/*;q=0.8' } })
      const location = upstream.headers.get('location')
      if (upstream.status >= 300 && upstream.status < 400 && location !== null) {
        await upstream.body?.cancel()
        target = new URL(location, target)
        continue
      }
      // The frame may not start downloads, so an attachment would leave it empty.
      const embeddable = !insecure() && allowsEmbedding(upstream.headers, application.origin)
        && !/^\s*attachment/iu.test(upstream.headers.get('content-disposition') ?? '')
      const report = { embeddable, reachable: true, ...insecure() ? { insecure: true } : {} }
      if (embeddable || !/html/iu.test(upstream.headers.get('content-type') ?? '')) {
        await upstream.body?.cancel()
        return answer({ ...report, title: '', description: '', text: [] })
      }
      return answer({ ...report, ...readableText(await readBounded(upstream)) })
    }
  } catch (_unchecked) {
    // The Host's route differs from the browser's (PAC, SOCKS, VPN, another computer), so this is not "unreachable".
  }
  return answer({ embeddable: false, reachable: false, ...insecure() ? { insecure: true } : {},
    title: '', description: '', text: [] })
}
