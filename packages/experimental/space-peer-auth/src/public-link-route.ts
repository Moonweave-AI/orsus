/** Anonymous GET of an explicitly published Space text revision. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import { spacePublicDocuments } from '@moonweaveai/cantilune-space'

/** Exact prefix served by the Space document publication adapter. */
export const publicDocumentPath = '/public-document'

type PublicDocumentLocale = 'en' | 'zh-CN'

const unavailableByLocale: Readonly<Record<PublicDocumentLocale, string>> = {
  en: 'Document unavailable.',
  'zh-CN': '此文档不可用。',
}

function failureLocale(acceptLanguage: string | undefined): PublicDocumentLocale {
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

/**
 * Serve one pinned plain-text document in an inert HTML shell.
 * @param ctx - Host with the authoritative publication ledger.
 * @param request - incoming anonymous HTTP request.
 * @param response - direct HTTP response.
 */
export function servePublicDocument(ctx: Context, request: IncomingMessage, response: ServerResponse): void {
  const method = request.method
  response.setHeader('cache-control', 'private, no-store')
  response.setHeader('referrer-policy', 'no-referrer')
  response.setHeader('x-content-type-options', 'nosniff')
  response.setHeader('x-robots-tag', 'noindex, nofollow, noarchive')
  response.setHeader('content-security-policy',
    "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' }).end()
    return
  }
  const url = URL.parse(request.url ?? '', 'http://invalid')
  const token = url?.pathname.slice(publicDocumentPath.length + 1)
  const document = token === undefined || !(url?.pathname.startsWith(`${publicDocumentPath}/`))
    ? undefined : ctx.spaceRegistry[spacePublicDocuments]().read(token)
  if (document === undefined) {
    const locale = failureLocale(request.headers['accept-language'])
    response.writeHead(404, {
      'content-type': 'text/plain; charset=utf-8',
      'content-language': locale,
      vary: 'Accept-Language',
    }).end(method === 'HEAD' ? undefined : unavailableByLocale[locale])
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  if (method === 'HEAD') {
    response.end()
    return
  }
  const title = escapeHtml(document.title)
  response.end(`<!doctype html>
<html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;margin:0}main{max-width:68ch;margin:clamp(2rem,8vw,7rem) auto;padding:0 1.25rem}h1{font-size:2rem;line-height:1.2;overflow-wrap:anywhere}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}</style>
<main><h1>${title}</h1><pre>${escapeHtml(document.text)}</pre></main></html>`)
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
