/** The DevTools probe over a fake browser: page visits after the baseline, cookie digests, failures, and teardown. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { socketProbeOpener, type BrowserProbe } from '../src/takeover-probe.ts'
import { CdpClient } from './support/cdp-client.ts'
import { FakeBrowser } from './support/fake-browser.ts'

const OPTIONS = { requestTimeoutMs: 200, maxMessageBytes: 1024 * 1024, graceMs: 200, clock: systemClock }

describe('socketProbeOpener', () => {
  let browser: FakeBrowser
  let endpoint: string
  const open: BrowserProbe[] = []
  const signal = new AbortController().signal

  const attach = async (options = OPTIONS, at = endpoint, abort: AbortSignal = signal): Promise<BrowserProbe> => {
    const probe = await socketProbeOpener(options)(at, abort)
    open.push(probe)
    return probe
  }
  const info = (targetId: string, url: string, type = 'page') => ({ targetInfo: { targetId, browserContextId: 'c', type, url } })
  const flush = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20) })

  beforeEach(async () => {
    browser = new FakeBrowser()
    endpoint = `http://127.0.0.1:${await browser.listen()}`
  })
  afterEach(async () => {
    await Promise.all(open.splice(0).map(probe => probe.close()))
    await browser.close()
  })

  it('records navigations after attaching, once per change, and only http pages', async () => {
    const probe = await attach()
    expect(browser.requests.map(request => request.method)).toEqual(['Target.setDiscoverTargets'])
    browser.emit('Target.targetCreated', info('t1', 'about:blank'))
    browser.emit('Target.targetInfoChanged', info('t1', 'https://a.test/login?x=1'))
    browser.emit('Target.targetInfoChanged', info('t1', 'https://a.test/login?x=1'))
    browser.emit('Target.targetInfoChanged', info('t1', 'chrome://newtab/'))
    browser.emit('Target.targetInfoChanged', info('t2', 'https://b.test/', 'service_worker'))
    browser.emit('Target.targetInfoChanged', { targetInfo: { type: 'page' } })
    browser.emit('Target.targetInfoChanged', { other: true })
    browser.emit('Page.loadEventFired', {})
    await flush()
    expect(probe.visited()).toEqual(['https://a.test/login?x=1'])
  })

  it('reads cookies with a digest of the value, never the value', async () => {
    const probe = await attach()
    const client = await CdpClient.connect(`ws://127.0.0.1:${browser.port}/devtools/browser/fake`)
    await client.send('Storage.setCookies', { cookies: [
      { name: 'sid', value: 'secret', domain: '.a.test', path: '/p' },
      { name: 'bare', value: '', domain: 'b.test', path: '/' },
    ] })
    const cookies = await probe.cookies()
    expect(cookies.map(({ name, domain, path }) => ({ name, domain, path }))).toEqual([
      { name: 'sid', domain: '.a.test', path: '/p' }, { name: 'bare', domain: 'b.test', path: '/' },
    ])
    expect(JSON.stringify(cookies)).not.toContain('secret')
    expect(cookies[0]?.digest).toMatch(/^[0-9a-f]{64}$/u)
    expect(cookies[0]?.digest).not.toBe(cookies[1]?.digest)
    await client.close()
  })

  it('fails requests the browser refuses, leaves unanswered, or answers with no result', async () => {
    const probe = await attach()
    browser.failMethods.add('Storage.getCookies')
    await expect(probe.cookies()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT', message: expect.stringContaining('nope') as string })
    browser.failMethods.delete('Storage.getCookies')
    browser.noResult.add('Storage.getCookies')
    await expect(probe.cookies()).rejects.toThrow('no result')
    browser.noResult.delete('Storage.getCookies')
    browser.ignored.add('Storage.getCookies')
    await expect(probe.cookies()).rejects.toThrow('Storage.getCookies timed out')
  })

  it('rejects a missing or partial cookie listing', async () => {
    const probe = await attach()
    browser.replies.set('Storage.getCookies', { result: { cookies: 'none' } })
    await expect(probe.cookies()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    browser.replies.set('Storage.getCookies', { result: { cookies: [
      { name: 'valid', value: 'secret', domain: '.a.test', path: '/' },
      { name: 'partial', domain: '.a.test' },
    ] } })
    await expect(probe.cookies()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
  })

  it('reports an error reply without a message', async () => {
    const probe = await attach()
    browser.replies.set('Storage.getCookies', { error: { code: 1 } })
    await expect(probe.cookies()).rejects.toThrow('refused a request: no result')
  })

  it('ends pending requests when the browser sends a message over the size limit', async () => {
    const probe = await attach({ ...OPTIONS, maxMessageBytes: 256 })
    browser.ignored.add('Storage.getCookies')
    const pending = probe.cookies()
    const outcome = expect(pending).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    await flush()
    for (const client of browser.clients) client.send('x'.repeat(1024))
    await outcome
  })

  it('rejects pending and later requests when the connection ends', async () => {
    const probe = await attach()
    browser.dropMethods.add('Storage.getCookies')
    await expect(probe.cookies()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    expect(probe.visited()).toBeUndefined()
    await expect(probe.cookies()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
  })

  it('ignores frames that are not DevTools messages and replies nobody asked for', async () => {
    const probe = await attach()
    for (const client of browser.clients) { client.send('not json'); client.send('[1]'); client.send(JSON.stringify({ id: 4242, result: {} })) }
    await flush()
    expect(probe.visited()).toEqual([])
  })

  it('fails loudly when the endpoint does not answer or has no WebSocket address', async () => {
    browser.refuse = 1
    await expect(attach()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT', message: expect.stringContaining('did not answer') as string })
    browser.rawVersion = '{"Browser":"x"}'
    await expect(attach()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    browser.rawVersion = '[]'
    await expect(attach()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    browser.rawVersion = JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x' })
    await expect(attach()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT', message: expect.stringContaining('did not answer') as string })
    await expect(attach(OPTIONS, 'http://127.0.0.1:1')).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
  })

  it('closes the socket when the discovery request fails or the attachment is cancelled', async () => {
    browser.failMethods.add('Target.setDiscoverTargets')
    await expect(attach()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    browser.failMethods.clear()
    const abort = new AbortController()
    const attaching = attach(OPTIONS, endpoint, abort.signal)
    abort.abort(new Error('cancelled'))
    await expect(attaching).rejects.toThrow()
    const probe = await attach(OPTIONS, endpoint, abort.signal).catch(() => undefined)
    expect(probe).toBeUndefined()
  })

  it('closes when the attachment signal aborts after it opened, and close is idempotent', async () => {
    const abort = new AbortController()
    const probe = await attach(OPTIONS, endpoint, abort.signal)
    abort.abort(new Error('stop'))
    await probe.close()
    await probe.close()
    await expect(probe.cookies()).rejects.toThrow()
  })

  it('terminates a socket that does not close within the grace period', async () => {
    const clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    const probe = await attach({ ...OPTIONS, clock })
    for (const client of browser.clients) client.close = () => {}
    const closing = probe.close()
    await clock.advance(OPTIONS.graceMs)
    await closing
  })
})
