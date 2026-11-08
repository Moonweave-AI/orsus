import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b18.ts'

const NEKO = Uint8Array.from([0x82, 0xcb, 0x82, 0xb1])

function command(flow: 'F3' | 'F4' | 'F5') {
  const selected = feeds.find(entry => entry.sourceName === '2chan Futaba')?.commands[flow]
  if (!selected || selected.driver !== 'local') throw new Error(`Missing Futaba ${flow}`)
  return selected
}

function htmlResponse(bytes: Uint8Array<ArrayBuffer>, status = 200): Response {
  return new Response(bytes, { status, headers: { 'content-type': 'text/html; charset=Shift_JIS' } })
}

function page(parts: readonly (string | Uint8Array)[]): Uint8Array<ArrayBuffer> {
  const chunks = parts.map(part => typeof part === 'string' ? Buffer.from(part, 'ascii') : Buffer.from(part))
  return new Uint8Array(Buffer.concat(chunks))
}

describe('Futaba catalogs', () => {
  const catalog = [
    "<table id='cattable'><tr><td><a href='res/1445924896.htm'><img></a><br><small>",
    NEKO,
    "</small></td><td><a href='res/1445924896.htm'><small>Duplicate</small></td>",
    "<td><a href='res/1445920000.htm'><small>   </small></td>",
    "<td><a href='res/12.htm'><small>Short</small></td></tr></table>",
  ]

  it('decodes Shift_JIS subjects and drops blank rows', async () => {
    const hot = command('F4')
    const fresh = command('F5')
    const hotFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(catalog)))
    const freshFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(catalog)))
    const expected = [{ id: '1445924896', title: 'ねこ', url: 'https://may.2chan.net/b/res/1445924896.htm' }]
    expect(await hot.read({ page: null, args: {}, fetch: hotFetch })).toEqual(expected)
    expect(await fresh.read({ page: null, args: {}, fetch: freshFetch })).toEqual(expected)
    expect(requestUrl(hotFetch.mock.calls[0]?.[0])).toContain('sort=6')
    expect(requestUrl(freshFetch.mock.calls[0]?.[0])).toContain('sort=1')
  })

  it('rejects a response that is not a catalog', async () => {
    const hot = command('F4')
    const denied = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(['nope']), 503))
    await expect(hot.read({ page: null, args: {}, fetch: denied })).rejects.toThrow('Invalid Futaba hot catalog')
    const empty = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(['<html></html>'])))
    await expect(hot.read({ page: null, args: {}, fetch: empty })).rejects.toThrow('Invalid Futaba hot catalog')
    const fresh = command('F5')
    const missing = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(['<html></html>'])))
    await expect(fresh.read({ page: null, args: {}, fetch: missing })).rejects.toThrow('Invalid Futaba new catalog')
  })
})

describe('Futaba boards', () => {
  const boards = command('F3')

  it('keeps 2chan board links and drops other anchors', async () => {
    const body = page([
      '<a href="https://may.2chan.net/27/futaba.htm" target="cont">',
      NEKO,
      '</a>',
      '<a href="https://www.2chan.net/ktinv.htm" target="cont">A &amp; B</a>',
      '<a href="https://may.2chan.net/../secret.htm" target="cont">Escape</a>',
      '<a href="https://evil.test/a.htm" target="cont">Off</a>',
      '<a href="http://may.2chan.net/b/futaba.htm" target="cont">Insecure</a>',
      '<a href="https://may.2chan.net/b/futaba.htm" target="cont">   </a>',
    ])
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(body))
    expect(await boards.read({ page: null, args: {}, fetch })).toEqual([
      { id: 'https://may.2chan.net/27/futaba.htm', title: 'ねこ', url: 'https://may.2chan.net/27/futaba.htm' },
      { id: 'https://www.2chan.net/ktinv.htm', title: 'A & B', url: 'https://www.2chan.net/ktinv.htm' },
    ])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe('https://www.2chan.net/bbsmenu.html')
  })

  it('rejects a response that is not the board menu', async () => {
    const denied = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(['nope']), 404))
    await expect(boards.read({ page: null, args: {}, fetch: denied })).rejects.toThrow('Invalid Futaba boards')
    const empty = vi.fn<typeof globalThis.fetch>().mockResolvedValue(htmlResponse(page(['<html></html>'])))
    await expect(boards.read({ page: null, args: {}, fetch: empty })).rejects.toThrow('Invalid Futaba boards')
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
