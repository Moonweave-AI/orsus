/** The Host loopback endpoint of one Agent over a fake browser. */
import { createServer } from 'node:http'
import { request } from 'node:http'
import { connect } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BrowserEnvironmentError } from '../src/errors.ts'
import type { EnvironmentBrowser } from '../src/chromium.ts'
import { CdpGateway, type GatewayTarget } from '../src/gateway.ts'
import { CdpClient } from './support/cdp-client.ts'
import { createRig, startBrowser, type Rig } from './support/harness.ts'

const TOKEN = 'a'.repeat(48)

interface Reply { status: number; body: string }

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      response.on('end', () => { resolve({ status: response.statusCode as number, body: Buffer.concat(chunks).toString('utf8') }) })
    })
    outgoing.on('error', reject)
    outgoing.end()
  })
}

function upgradeStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: '127.0.0.1', port, path,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    })
    outgoing.on('response', (response) => { resolve(String(response.statusCode)); response.resume() })
    outgoing.on('upgrade', (_response, socket) => { socket.destroy(); resolve('101') })
    outgoing.on('error', reject)
    outgoing.end()
  })
}

describe('CdpGateway', () => {
  let rig: Rig
  let browser: EnvironmentBrowser
  let contextId: string
  let gateway: CdpGateway
  let readyCalls = 0
  let readyFailure: Error | undefined

  async function listen(maxConnections = 4): Promise<CdpGateway> {
    return await CdpGateway.listen({
      port: 0, token: TOKEN, maxConnections, maxMessageBytes: 1024 * 1024,
      ready: (): Promise<GatewayTarget> => {
        readyCalls += 1
        return readyFailure === undefined ? Promise.resolve({ browser, contextId }) : Promise.reject(readyFailure)
      },
    })
  }

  beforeEach(async () => {
    rig = await createRig()
    browser = await startBrowser(rig)
    contextId = (await browser.call('Target.createBrowserContext', {})).browserContextId as string
    readyFailure = undefined
    readyCalls = 0
    gateway = await listen()
  })
  afterEach(async () => {
    await gateway.close()
    await browser.stop()
    await rig.dispose()
  })

  it('serves discovery with its own WebSocket URL and refuses everything else', async () => {
    const version = await get(gateway.port, '/json/version')
    expect(version.status).toBe(200)
    expect(JSON.parse(version.body)).toEqual({
      Browser: 'FakeChrome/1.0', 'Protocol-Version': '1.3', 'User-Agent': 'fake',
      webSocketDebuggerUrl: `ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`,
    })
    expect(gateway.endpoint).toBe(`http://127.0.0.1:${gateway.port}`)
    expect((await get(gateway.port, '/json/version/?x=1')).status).toBe(200)
    expect((await get(gateway.port, '/json/list')).status).toBe(404)
    expect((await get(gateway.port, '/json/version', {}, 'POST')).status).toBe(404)
    expect((await get(gateway.port, '/json/version', { host: 'evil.example:80' })).status).toBe(403)
    expect((await get(gateway.port, '/json/version', { host: `localhost:${gateway.port}` })).status).toBe(200)
    expect((await get(gateway.port, '/json/version', { host: `[::1]:${gateway.port}` })).status).toBe(200)
  })

  it('omits version fields the browser did not report', async () => {
    rig.browser.versionOverride = { webSocketDebuggerUrl: 'ws://x/devtools/browser/fake' }
    expect(JSON.parse((await get(gateway.port, '/json/version')).body)).toEqual({
      webSocketDebuggerUrl: `ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`,
    })
  })

  it('reports a browser that cannot start as a bad gateway without internal detail', async () => {
    readyFailure = new BrowserEnvironmentError('Chromium did not become ready', 'BROWSER_ENV_START')
    const typed = await get(gateway.port, '/json/version')
    expect(typed.status).toBe(502)
    expect((JSON.parse(typed.body) as { error: string }).error).toBe('BROWSER_ENV_START: Chromium did not become ready')
    readyFailure = new Error('/Users/someone/secret path')
    const untyped = await get(gateway.port, '/json/version')
    expect((JSON.parse(untyped.body) as { error: string }).error).toBe('The browser is not available.')
    expect(await upgradeStatus(gateway.port, `/devtools/browser/${TOKEN}`)).toBe('502')
  })

  it('scopes cookies and targets to the context of each endpoint', async () => {
    const second = (await browser.call('Target.createBrowserContext', {})).browserContextId as string
    const otherGateway = await CdpGateway.listen({
      port: 0, token: TOKEN, maxConnections: 2, maxMessageBytes: 1024, ready: () => Promise.resolve({ browser, contextId: second }),
    })
    const a = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    const b = await CdpClient.connect(`ws://127.0.0.1:${otherGateway.port}/devtools/browser/${TOKEN}`)
    await a.send('Storage.setCookies', { cookies: [{ name: 'who', value: 'a', domain: '127.0.0.1' }] })
    await b.send('Storage.setCookies', { cookies: [{ name: 'who', value: 'b', domain: '127.0.0.1' }] })
    expect((await a.send('Storage.getCookies')).cookies).toEqual([{ name: 'who', value: 'a', domain: '127.0.0.1' }])
    expect((await b.send('Storage.getCookies')).cookies).toEqual([{ name: 'who', value: 'b', domain: '127.0.0.1' }])
    await expect(a.send('Storage.getCookies', { browserContextId: second })).rejects.toThrow('browser context not found')
    const { targetId } = await a.send('Target.createTarget', { url: 'about:blank' })
    const bTargets = await b.send('Target.getTargets')
    expect(bTargets.targetInfos).toEqual([])
    expect(((await a.send('Target.getTargets')).targetInfos as Array<{ targetId: string }>).map(info => info.targetId)).toEqual([targetId])
    expect(a.events.some(event => event.method === 'Target.targetCreated')).toBe(true)
    expect(b.events).toEqual([])
    await a.close()
    await b.close()
    await otherGateway.close()
  })

  it('releases pages of other contexts that the browser attached to this connection', async () => {
    const client = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    await client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    const foreign = rig.browser.openPage('someone-elses-context')
    await expect.poll(() => rig.browser.detached).toEqual([`session-${foreign}`])
    expect(rig.browser.resumed).toEqual([`session-${foreign}`])
    expect(client.events).toEqual([])
    await client.close()
  })

  it('refuses upgrades from browsers, wrong paths, wrong hosts, and beyond the connection limit', async () => {
    const path = `/devtools/browser/${TOKEN}`
    expect(await upgradeStatus(gateway.port, path, { origin: 'http://evil.example' })).toBe('403')
    expect(await upgradeStatus(gateway.port, path, { host: 'evil.example' })).toBe('403')
    expect(await upgradeStatus(gateway.port, '/devtools/browser/other')).toBe('404')
    const limited = await listen(1)
    const only = await CdpClient.connect(`ws://127.0.0.1:${limited.port}/devtools/browser/${TOKEN}`)
    expect(limited.openConnections).toBe(1)
    expect(await upgradeStatus(limited.port, path)).toBe('503')
    await only.close()
    await limited.close()
  })

  it('ends a connection that sends something other than a JSON text frame', async () => {
    const text = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    text.raw('not json')
    await expect.poll(() => text.closed).toBe(true)
    const binary = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    binary.raw(Buffer.from([1, 2, 3]))
    await expect.poll(() => binary.closed).toBe(true)
    await expect.poll(() => gateway.openConnections).toBe(0)
  })

  it('closes the client when the browser connection ends and the browser side when the client leaves', async () => {
    const client = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    await client.send('Target.getTargets')
    expect(rig.browser.clients.size).toBe(1)
    await client.close()
    await expect.poll(() => rig.browser.clients.size).toBe(0)
    const again = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    await again.send('Target.getTargets')
    rig.browser.dropMethods.add('Test.drop')
    again.raw(JSON.stringify({ id: 99, method: 'Target.getTargets' }))
    for (const upstream of rig.browser.clients) upstream.terminate()
    await expect.poll(() => again.closed).toBe(true)
  })

  it('ends a connection when the browser sends something that is not CDP JSON', async () => {
    const client = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    await client.send('Target.getTargets')
    for (const upstream of rig.browser.clients) upstream.send('garbage')
    await expect.poll(() => client.closed).toBe(true)
  })

  it('queues messages sent before the browser connection opens and terminates connections on demand', async () => {
    const client = await CdpClient.connect(`ws://127.0.0.1:${gateway.port}/devtools/browser/${TOKEN}`)
    const answers = await Promise.all([client.send('Target.getTargets'), client.send('Target.getTargets'), client.send('Target.getTargets')])
    expect(answers).toHaveLength(3)
    gateway.terminateConnections()
    await expect.poll(() => client.closed).toBe(true)
  })

  it('survives a client that resets the connection while the browser starts', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const slow = await CdpGateway.listen({
      port: 0, token: TOKEN, maxConnections: 1, maxMessageBytes: 1024,
      ready: async () => { started.resolve(undefined); await release.promise; return { browser, contextId } },
    })
    const socket = connect({ host: '127.0.0.1', port: slow.port })
    socket.on('error', () => {})
    socket.write([
      `GET /devtools/browser/${TOKEN} HTTP/1.1`, `Host: 127.0.0.1:${slow.port}`, 'Connection: Upgrade', 'Upgrade: websocket',
      'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', '', '',
    ].join('\r\n'))
    await started.promise
    socket.resetAndDestroy()
    await new Promise(resolve => setTimeout(resolve, 20))
    release.resolve(undefined)
    await slow.close()
  })

  it('reports a port that cannot be bound', async () => {
    const taken = createServer()
    await new Promise<void>(resolve => taken.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const port = (taken.address() as { port: number }).port
    const options = { port, token: TOKEN, maxConnections: 1, maxMessageBytes: 1, ready: () => Promise.resolve({ browser, contextId }) }
    await expect(CdpGateway.listen(options))
      .rejects.toMatchObject({ code: 'BROWSER_ENV_LISTEN' })
    await new Promise<void>(resolve => taken.close(() => { resolve() }))
    expect(readyCalls).toBe(0)
  })
})
