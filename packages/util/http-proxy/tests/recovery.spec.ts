/** Requests survive a proxy app that drops connections, stops, or starts again. */
import { getDefaultResultOrder } from 'node:dns'
import { createServer } from 'node:http'
import { getDefaultAutoSelectFamilyAttemptTimeout, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment, proxyRouteFor } from '../src/index.ts'
import { isRecoverable, refusedPort } from '../src/recovery.ts'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

/** A forwarding proxy that breaks the first `broken` requests after it has read them. */
async function proxyApp(broken: number, port = 0): Promise<{ port: number; seen: string[]; stop: () => void }> {
  const seen: string[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((request, response) => {
    seen.push(request.method ?? '')
    if (seen.length <= broken) request.socket.destroy()
    else response.end('answer')
  })
  server.on('connection', (socket) => { sockets.add(socket) })
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve) })
  const stop = (): void => {
    for (const socket of sockets) socket.destroy()
    server.close()
  }
  cleanup.push(stop)
  return { port: (server.address() as AddressInfo).port, seen, stop }
}

const named = (port: number) => ({
  systemProxy: false, get: (name: string) => name === 'HTTP_PROXY' ? { value: `http://127.0.0.1:${String(port)}` } : undefined,
})
const windowsSettings = (port: number): string =>
  `    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:${String(port)}\r\n`

describe('a proxy app that drops connections', () => {
  it.each(['named by the environment', 'followed from the system'])('repeats a read, %s', async (kind) => {
    const app = await proxyApp(2)
    cleanup.push(await installProxyFromEnvironment(
      kind === 'followed from the system' ? { systemProxy: true, get: () => undefined } : named(app.port),
      () => {}, { platform: 'win32', query: async () => windowsSettings(app.port) },
    ))
    expect(await (await fetch('http://site.invalid/a')).text()).toBe('answer')
    expect(app.seen).toEqual(['GET', 'GET', 'GET'])
  })

  it('gives up after three attempts and reports the failure', async () => {
    const app = await proxyApp(9)
    cleanup.push(await installProxyFromEnvironment(named(app.port), () => {}))
    await expect(fetch('http://site.invalid/a')).rejects.toMatchObject({ cause: { code: 'UND_ERR_SOCKET' } })
    expect(app.seen).toHaveLength(3)
  })

  it('never sends a change to the server twice', async () => {
    const app = await proxyApp(1)
    cleanup.push(await installProxyFromEnvironment(named(app.port), () => {}))
    await expect(fetch('http://site.invalid/a', { method: 'POST', body: 'x' })).rejects.toThrow('fetch failed')
    expect(app.seen).toEqual(['POST'])
  })

  it('stops repeating once the caller gave up', async () => {
    const app = await proxyApp(9)
    cleanup.push(await installProxyFromEnvironment(named(app.port), () => {}))
    const controller = new AbortController()
    const request = fetch('http://site.invalid/a', { signal: controller.signal })
    setTimeout(() => { controller.abort() }, 250)
    await expect(request).rejects.toThrow()
    await new Promise((resolve) => { setTimeout(resolve, 700) })
    expect(app.seen.length).toBeLessThan(3)
  })
})

describe('a proxy app that is not running', () => {
  it('connects directly while the system still names it, and uses it again later', async () => {
    const origin = await proxyApp(0)
    const app = await proxyApp(0)
    app.stop()
    const reports: string[] = []
    cleanup.push(await installProxyFromEnvironment(
      { systemProxy: true, get: () => undefined }, (message) => { reports.push(message) },
      { platform: 'win32', query: async () => windowsSettings(app.port), stoppedMs: 300 },
    ))
    const url = new URL(`http://loopback.test:${String(origin.port)}/a`)
    await expect(fetch(url, { method: 'POST', body: 'x' })).rejects.toMatchObject({ cause: { code: 'ENOTFOUND' } })
    expect(proxyRouteFor(url)).toEqual({ proxied: false })
    expect(reports).toEqual([expect.stringContaining('is not running')])

    const again = await proxyApp(0, app.port)
    await new Promise((resolve) => { setTimeout(resolve, 350) })
    expect(await (await fetch(url)).text()).toBe('answer')
    expect(again.seen).toEqual(['GET'])
  })

  it('keeps to a proxy the person named in the environment', async () => {
    const app = await proxyApp(0)
    app.stop()
    cleanup.push(await installProxyFromEnvironment(named(app.port), () => {}))
    await expect(fetch('http://site.invalid/a')).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } })
    expect(proxyRouteFor(new URL('http://site.invalid/a'))).toMatchObject({ proxied: true })
  })
})

it('does not hold up requests while the settings command is slow', async () => {
  const app = await proxyApp(0)
  let slow = false
  cleanup.push(await installProxyFromEnvironment(
    { systemProxy: true, get: () => undefined }, () => {},
    {
      platform: 'win32', freshMs: 0,
      query: async () => {
        if (slow) await new Promise((resolve) => { setTimeout(resolve, 1200) })
        return windowsSettings(app.port)
      },
    },
  ))
  slow = true
  const started = performance.now()
  expect(await (await fetch('http://site.invalid/a')).text()).toBe('answer')
  expect(performance.now() - started).toBeLessThan(1000)
})

it('gives every address one second and restores the defaults of the process', async () => {
  const before = [getDefaultResultOrder(), getDefaultAutoSelectFamilyAttemptTimeout()]
  const dispose = await installProxyFromEnvironment({ systemProxy: false, get: () => undefined }, () => {})
  expect([getDefaultResultOrder(), getDefaultAutoSelectFamilyAttemptTimeout()]).toEqual(['ipv4first', 1000])
  await dispose()
  expect([getDefaultResultOrder(), getDefaultAutoSelectFamilyAttemptTimeout()]).toEqual(before)
})

it('tells an unsent request from a broken one', () => {
  const fail = (code: string, extra: object = {}): Error => new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code, ...extra }) })
  expect(isRecoverable('POST', true, fail('UND_ERR_CONNECT_TIMEOUT'))).toBe(true)
  expect(isRecoverable('POST', true, new Error('Proxy response (502) !== 200 when HTTP Tunneling'))).toBe(true)
  expect(isRecoverable('POST', true, fail('ECONNRESET'))).toBe(false)
  expect(isRecoverable('get', false, fail('ECONNRESET'))).toBe(true)
  expect(isRecoverable('GET', false, fail('CERT_HAS_EXPIRED'))).toBe(false)
  expect(refusedPort(new AggregateError([Object.assign(new Error('x'), { code: 'ECONNREFUSED', port: 7890 })], 'all failed'))).toBe(7890)
  expect(refusedPort(fail('ECONNRESET', { port: 7890 }))).toBeUndefined()
})
