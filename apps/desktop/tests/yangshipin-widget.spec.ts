/** The dedicated verification document has no application authority and forwards only official callback fields. */
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { serveYangshipinWidget } from '../src/yangshipin-widget.ts'

const state = 'yangshipin.' + 'a'.repeat(43)
const url = `cantilune-app://yangshipin-widget/challenge?state=${state}`

it('serves an uncached isolated document with only the local attempt nonce', async () => {
  const response = serveYangshipinWidget(new Request(url))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('content-security-policy')).toContain('frame-ancestors cantilune-app://app')
  expect(response.headers.get('content-security-policy')).not.toContain('default-src *')
  expect(response.headers.get('content-security-policy')).toContain('worker-src blob:')
  const html = await response.text()
  expect(html).toContain(state)
  expect(html).not.toMatch(/cctvh5|baseUrl|yangshipin\.cn|ipcRenderer|dshDesktop/u)
  expect(await serveYangshipinWidget(new Request(url, { method: 'HEAD' })).text()).toBe('')
})

it('rejects other hosts, paths, extra arguments and malformed local attempts', () => {
  for (const target of [url.replace('yangshipin-widget', 'app'), url.replace('/challenge', '/assets/file')]) {
    expect(serveYangshipinWidget(new Request(target)).status).toBe(404)
  }
  for (const target of [url + '&extra=x', url + '&state=' + state, url.replace(state, 'another'),
    url.replace(state, encodeURIComponent('<script>bad()</script>'))]) {
    expect(serveYangshipinWidget(new Request(target)).status).toBe(400)
  }
  expect(serveYangshipinWidget(new Request(url, { method: 'POST' })).status).toBe(405)
})

it('rejects ports, user information and fragments on the isolated document URL', () => {
  for (const target of [url.replace('yangshipin-widget', 'yangshipin-widget:8080'), url + '#x',
    url.replace('yangshipin-widget', 'owner@yangshipin-widget'), url.replace('yangshipin-widget', ':secret@yangshipin-widget')]) {
    const request = new Request(url)
    // Electron supplies a serialized protocol URL; Node's Request constructor rejects user information before that entry point.
    Object.defineProperty(request, 'url', { value: target })
    expect(serveYangshipinWidget(request).status).toBe(404)
  }
})

it('dynamically loads the publisher SDK and rejects fallback results before targeting the application origin', async () => {
  const html = await serveYangshipinWidget(new Request(url)).text()
  const inline = /<script[^>]*>([\s\S]*)<\/script>/u.exec(html)?.[1]
  if (!inline) throw new Error('Missing verification bootstrap')
  const loader: { src: string; onload?: () => void; onerror?: () => void } = { src: '' }
  const posted = vi.fn<(value: { kind: string }, target: string) => void>()
  let callback: ((result: unknown) => void) | undefined
  const show = vi.fn()
  class Captcha {
    constructor(id: string, result: (value: unknown) => void, options: unknown) {
      expect(id).toBe('2041992472')
      expect(options).toEqual({ needFeedBack: false })
      callback = result
    }
    show = show
  }
  runInNewContext(inline, { window: { TencentCaptcha: Captcha }, parent: { postMessage: posted },
    document: { createElement: () => loader, head: { appendChild: () => { loader.onload?.() } } } })
  expect(loader.src).toBe('https://turing.captcha.qcloud.com/TCaptcha.js')
  expect(show).toHaveBeenCalledTimes(1)
  if (!callback) throw new Error('Missing SDK callback')
  for (const value of [{ ret: 2 }, { ret: 0, ticket: 'trerror_fallback', randstr: 'random' },
    { ret: 0, ticket: 'ticket', randstr: 'random', errorCode: 1001 }, { ret: 0, ticket: 'ticket', randstr: '' }]) callback(value)
  expect(posted.mock.calls.map(([value]) => value.kind)).toEqual(['failed', 'failed', 'failed', 'failed'])
  callback({ ret: 0, ticket: 'ticket', randstr: 'random' })
  expect(posted).toHaveBeenLastCalledWith({ type: 'yangshipin-tencent', state, kind: 'verified', ticket: 'ticket', randStr: 'random' }, 'cantilune-app://app')
})
