import { createCipheriv } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a09.ts'

const TOKEN = 'abcDEF0123456789tokenVALUE12'
const KEY = Buffer.from(')b7Z*$+)/T}$9>/L')

function seal(payload: unknown): string {
  const iv = Buffer.from(`news${TOKEN}`.slice(0, 16))
  const raw = deflateSync(Buffer.from(JSON.stringify(payload)))
  const pad = (16 - (raw.length % 16)) % 16
  const padded = pad === 0 ? raw : Buffer.concat([raw, Buffer.alloc(pad)])
  const cipher = createCipheriv('aes-128-cbc', KEY, iv)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
}

function reader(flow: 'F4' | 'F5') {
  const command = feeds[0]?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing CryptoPanic ${flow}`)
  return command
}

function session(secret: string) {
  return vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response('ok', { headers: { 'set-cookie': `csrftoken=${TOKEN}; Path=/` } }))
    .mockResolvedValueOnce(Response.json({ s: secret }))
}

describe('CryptoPanic stream', () => {
  const rows = {
    k: ['kind', 'pk', 'title', 'url', 'published_at'],
    l: [
      ['sponsored', 1, 'Ad', 'https://cryptopanic.com/ad', '2026-11-05T00:00:00Z'],
      ['link', 42, '  Hello\nworld ', 'https://example.com/story', '2026-11-05T08:40:15+00:00'],
      ['link', 43, 'Plain', 'http://example.com/story', '2026-11-05T08:40:15+00:00'],
      ['link', 'nope', 'Bad id', 'https://example.com/bad', '2026-11-05T08:40:15+00:00'],
      ['link', 44, '   ', 'https://example.com/blank', '2026-11-05T08:40:15+00:00'],
    ],
  }

  it('reads the latest and hot streams and drops malformed rows', async () => {
    const latest = reader('F5')
    const hot = reader('F4')
    const latestFetch = session(seal(rows))
    const hotFetch = session(seal(rows))
    const expected = [{ id: '42', title: 'Hello world', url: 'https://example.com/story', publishedAt: '2026-11-05T08:40:15+00:00' }]
    expect(await latest.read({ page: null, args: {}, fetch: latestFetch })).toEqual(expected)
    expect(await hot.read({ page: null, args: {}, fetch: hotFetch })).toEqual(expected)
    const latestBody = latestFetch.mock.calls[1]?.[1]?.body
    const hotBody = hotFetch.mock.calls[1]?.[1]?.body
    if (typeof latestBody !== 'string' || typeof hotBody !== 'string') throw new Error('Expected CryptoPanic form bodies')
    expect(latestBody).toContain('module')
    expect(latestBody).not.toContain('hot')
    expect(hotBody).toContain('hot')
  })

  it('rejects a session or stream that cannot be read', async () => {
    const latest = reader('F5')
    const missing = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('ok'))
    await expect(latest.read({ page: null, args: {}, fetch: missing })).rejects.toThrow('Invalid CryptoPanic session')
    const denied = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(latest.read({ page: null, args: {}, fetch: denied })).rejects.toThrow('Invalid CryptoPanic session')
    const failed = session('abc')
    failed.mockReset()
      .mockResolvedValueOnce(new Response('ok', { headers: { 'set-cookie': `csrftoken=${TOKEN}; Path=/` } }))
      .mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(latest.read({ page: null, args: {}, fetch: failed })).rejects.toThrow('Invalid CryptoPanic stream')
    const broken = session('abc')
    broken.mockReset()
      .mockResolvedValueOnce(new Response('ok', { headers: { 'set-cookie': `csrftoken=${TOKEN}; Path=/` } }))
      .mockResolvedValueOnce(Response.json({ status: true }))
    await expect(latest.read({ page: null, args: {}, fetch: broken })).rejects.toThrow('Invalid CryptoPanic stream')
    const garbage = session(seal({ k: 'no', l: [] }))
    await expect(latest.read({ page: null, args: {}, fetch: garbage })).rejects.toThrow('Invalid CryptoPanic stream')
    const cipher = session('zzzz')
    await expect(latest.read({ page: null, args: {}, fetch: cipher })).rejects.toThrow('Invalid CryptoPanic stream')
  })
})
