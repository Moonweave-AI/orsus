/** What the Host reports about a page before the built-in browser opens it: framing rules, readable text and refused addresses. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowsEmbedding, handlePageInspect, readableText } from '../src/page-inspect.ts'

afterEach(() => { vi.unstubAllGlobals() })

describe('embedding and text', () => {
  it('reads framing headers', () => {
    const headers = (value: Record<string, string>): boolean => allowsEmbedding(new Headers(value), 'https://orsus.example')
    expect(headers({})).toBe(true)
    expect(headers({ 'x-frame-options': 'SAMEORIGIN' })).toBe(false)
    expect(headers({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" })).toBe(false)
    expect(headers({ 'content-security-policy': 'frame-ancestors https:', 'x-frame-options': 'DENY' })).toBe(true)
  })

  it('returns text without markup or scripts', () => {
    expect(readableText('<title>A &amp; B</title><script>steal()</script><p>Hello <b>there</b></p>'))
      .toEqual({ title: 'A & B', description: '', text: ['A & B', 'Hello there'] })
  })

  it('never fetches the application server, also not through a redirect', async () => {
    const fetched = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:5000/api' } }))
    vi.stubGlobal('fetch', fetched)
    const inspect = (url: string): Promise<Response> =>
      handlePageInspect(new Request(`http://localhost:5000/api/sidebar-browser.page?url=${encodeURIComponent(url)}`))
    expect((await inspect('file:///etc/passwd')).status).toBe(400)
    expect((await inspect('http://localhost:5000/')).status).toBe(400)
    expect(fetched).not.toHaveBeenCalled()
    expect((await inspect('https://example.com/')).status).toBe(400)
    expect(fetched).toHaveBeenCalledOnce()
  })
})

describe('this computer under its other names', () => {
  // The Host bridge builds request URLs on a placeholder origin; only the headers name the application.
  const inspect = (url: string, host: string): Promise<Response> => handlePageInspect(new Request(
    `http://orsus.internal/api/sidebar-browser.page?url=${encodeURIComponent(url)}`, { headers: { host } }))

  it('refuses the application named by the Host header', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    expect((await inspect('http://127.0.0.1:5000/api', 'localhost:5000')).status).toBe(400)
    expect((await inspect('http://192.168.1.4:5000/', '192.168.1.4:5000')).status).toBe(400)
    expect(fetched).not.toHaveBeenCalled()
  })

  it('does not look up a loopback address for a person on another computer', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    expect(await (await inspect('http://localhost:3000/', 'orsus.example')).json()).toMatchObject({ embeddable: true })
    expect(fetched).not.toHaveBeenCalled()
  })

  it('previews attachments and reads a GBK page', async () => {
    // "中文" in GBK.
    const body = Uint8Array.from([0x3C, 0x70, 0x3E, 0xD6, 0xD0, 0xCE, 0xC4, 0x3C, 0x2F, 0x70, 0x3E])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body,
      { headers: { 'content-type': 'text/html; charset=gbk', 'x-frame-options': 'DENY' } })))
    expect(await (await inspect('https://example.com/', 'localhost:5000')).json()).toMatchObject({ text: ['中文'] })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { headers: { 'content-disposition': 'attachment' } })))
    expect(await (await inspect('https://example.com/a.zip', 'localhost:5000')).json()).toMatchObject({ embeddable: false })
  })
})

describe('pages the Host cannot vouch for', () => {
  const inspect = (query: string): Promise<Response> => handlePageInspect(new Request(
    `http://orsus.internal/api/sidebar-browser.page?${query}`, { headers: { host: 'orsus.example' } }))

  it('gives the text of an HTTP page to an HTTPS application, also after a redirect', async () => {
    const fetched = vi.fn(async (url: URL) => url.protocol === 'https:'
      ? new Response(null, { status: 301, headers: { location: 'http://old.example/' } })
      : new Response('<p>Hello</p>', { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', fetched)
    const url = `url=${encodeURIComponent('https://new.example/')}`
    expect(await (await inspect(`${url}&secure=1`)).json()).toMatchObject({ insecure: true, embeddable: false, text: ['Hello'] })
    expect(await (await inspect(url)).json()).toMatchObject({ embeddable: true })
  })

  it('reports a failed fetch as unchecked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const report: unknown = await (await inspect(`url=${encodeURIComponent('https://intranet.example/')}`)).json()
    expect(report).toMatchObject({ embeddable: false, reachable: false })
  })
})
