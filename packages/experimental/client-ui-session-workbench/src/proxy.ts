/**
 * Bounded HTML preview proxy for `GET /api/workbench.proxy?url=...` used as Browser tab fallback.
 * Strips frame-blocking headers (`X-Frame-Options` and CSP `frame-ancestors`) so previews render in iframes.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/proxy
 */

const MAX_PROXY_BYTES = 4 * 1024 * 1024
const PROXY_TIMEOUT_MS = 10_000

const STRIPPED_HEADERS = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
])

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Inject a `<base href="...">` tag into an HTML document when none is present.
 * @param html - fetched HTML body.
 * @param baseUrl - final resolved upstream URL.
 * @returns HTML with `<base>` inserted when applicable.
 */
export function injectBaseHref(html: string, baseUrl: string): string {
  if (/<base\b/i.test(html)) return html
  const tag = `<base href="${escapeHtmlAttr(baseUrl)}">`
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, match => `${match}${tag}`)
  }
  return `${tag}${html}`
}

/**
 * Handle `GET /api/workbench.proxy?url=...` requests for HTTP(S) HTML preview fallback.
 * @param request - authenticated incoming HTTP request.
 * @returns proxied response with framing headers stripped, or a clean error response.
 */
export async function handleWorkbenchProxy(request: Request): Promise<Response> {
  const rawUrl = new URL(request.url).searchParams.get('url') ?? ''
  let target: URL
  try {
    target = new URL(rawUrl)
  } catch (_invalidUrl) {
    return new Response('Invalid proxy URL', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return new Response('Only http and https URLs are supported', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  const timeoutSignal = AbortSignal.timeout(PROXY_TIMEOUT_MS)
  const signal = AbortSignal.any([request.signal, timeoutSignal])
  try {
    const upstream = await fetch(target.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    })
    const headers = new Headers()
    upstream.headers.forEach((value, key) => {
      if (!STRIPPED_HEADERS.has(key.toLowerCase())) headers.set(key, value)
    })
    headers.set('Cache-Control', 'private, no-store')

    const contentLength = Number.parseInt(upstream.headers.get('content-length') ?? '', 10)
    if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_BYTES) {
      return new Response('Upstream response exceeds preview size limit', {
        status: 413,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    const buffer = new Uint8Array(await upstream.arrayBuffer())
    if (buffer.byteLength > MAX_PROXY_BYTES) {
      return new Response('Upstream response exceeds preview size limit', {
        status: 413,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    const contentType = upstream.headers.get('content-type') ?? ''
    if (/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      const html = injectBaseHref(new TextDecoder('utf-8', { fatal: false }).decode(buffer), upstream.url || target.toString())
      headers.set('Content-Type', 'text/html; charset=utf-8')
      return new Response(html, { status: upstream.status, headers })
    }
    return new Response(buffer, { status: upstream.status, headers })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unable to reach target host'
    return new Response(`Preview proxy error: ${message}`, {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
    })
  }
}
