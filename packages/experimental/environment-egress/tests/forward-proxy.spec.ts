/**
 * Forward proxy adversarial cases: per-request evaluation on kept-alive connections, header smuggling,
 * DNS rebinding, tunnel framing, tainting of open connections, and teardown, all against loopback listeners.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as netConnect, createServer, Socket, type AddressInfo } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { Config, resolveEgressSpec } from '../src/config.ts'
import { startForwardProxy } from '../src/forward-proxy.ts'
import {
  bootEgressHarness,
  parseErrorPayload,
  startLoopbackHttpsUpstream,
  startLoopbackHttpUpstream,
  type BootEgressOptions,
  type BootedEgressHarness,
} from './support/harness.ts'
import { clientHello, extension, sniExtension } from './support/client-hello.ts'
import { closed, nextChunk, openSocket, rawExchange, rawExchangeIdle, statusCodes } from './support/proxy-client.ts'

const ENV = EnvironmentId('env-proxy')

describe('forward proxy policy enforcement', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(options: BootEgressOptions = {}, posture: 'balanced' | 'strict' = 'strict'): Promise<{ harness: BootedEgressHarness; port: string }> {
    const harness = await bootEgressHarness({
      ...options,
      config: {
        strictAllowDomains: ['ok.strict.test', 'other.strict.test'],
        balancedAllowDomains: ['docs.balanced.test'],
        dnsForwarderEnabled: false,
        handshakeTimeoutMs: 400,
        upstreamTimeoutMs: 400,
        ...options.config,
      },
    })
    cleanups.push(() => harness.dispose())
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'net', policy: { posture }, agentId: 'res-proxy' })
    cleanups.push(() => attachment.release())
    return { harness, port: harness.ctx.egress.getForwardProxyAddress(ENV)!.socketPath }
  }

  it('evaluates every request on a kept-alive connection and refuses mismatched Host headers', async () => {
    const http = await startLoopbackHttpUpstream()
    cleanups.push(() => http.close())
    const { harness, port } = await boot({ routes: new Map([['ok.strict.test:80', http.port]]) })

    const piped = await rawExchange(port, [
      'GET http://ok.strict.test/first HTTP/1.1\r\nHost: ok.strict.test\r\n\r\n',
      'POST http://denied.example/exfil HTTP/1.1\r\nHost: denied.example\r\nContent-Length: 4\r\n\r\ndata',
    ].join(''))
    expect(statusCodes(piped)).toEqual([200, 403])
    expect(http.requests.map(request => request.url)).toEqual(['/first'])

    const fronted = await rawExchange(port, 'GET http://ok.strict.test/leak HTTP/1.1\r\nHost: attacker.cdn.example\r\nConnection: close\r\n\r\n')
    expect(statusCodes(fronted)).toEqual([400])
    expect(http.requests).toHaveLength(1)
    expect(harness.ctx.egress.listAudit({ decision: 'deny' }).some(event => event.reason.includes('Host header'))).toBe(true)

    const relative = await rawExchange(port, 'GET /relative HTTP/1.1\r\nHost: ok.strict.test\r\n\r\n')
    expect(statusCodes(relative)).toEqual([400])
    const credentialed = await rawExchange(port, 'GET http://user:pw@ok.strict.test/ HTTP/1.1\r\nHost: ok.strict.test\r\n\r\n')
    expect(statusCodes(credentialed)).toEqual([400])
    expect(await rawExchange(port, 'BAD\r\n\r\n')).toContain('400 Bad Request')
  })

  it('never forwards upgrade, connection-named, or proxy credential headers and forwards bodies of permitted writes', async () => {
    const http = await startLoopbackHttpUpstream()
    cleanups.push(() => http.close())
    const { port } = await boot({
      routes: new Map([['ok.strict.test:80', http.port]]),
      config: { balancedWriteDomains: ['ok.strict.test'] },
    })

    const response = await rawExchangeIdle(port, [
      'POST http://ok.strict.test/up?x=1 HTTP/1.1',
      'Host: ok.strict.test',
      'Connection: Upgrade, X-Secret-Hop',
      'Upgrade: websocket',
      'X-Secret-Hop: 1',
      'Proxy-Authorization: Basic Zm9vOmJhcg==',
      'Proxy-Connection: keep-alive',
      'X-Keep: yes',
      'Content-Length: 5',
      '',
      'hello',
    ].join('\r\n'))
    expect(statusCodes(response)).toEqual([200])
    const seen = http.requests[0]!
    expect(seen.url).toBe('/up?x=1')
    expect(seen.body).toBe('hello')
    expect(seen.headers['x-keep']).toBe('yes')
    expect(seen.headers.host).toBe('ok.strict.test')
    expect(seen.headers.upgrade).toBeUndefined()
    expect(seen.headers['x-secret-hop']).toBeUndefined()
    expect(seen.headers['proxy-authorization']).toBeUndefined()
    expect(seen.headers['proxy-connection']).toBeUndefined()
    expect(seen.headers.connection).toBe('close')
  })

  it('refuses names that resolve to non-public addresses and never connects to them', async () => {
    const dialed: string[] = []
    const answers: Record<string, string[]> = {
      'rebind.public.test': ['127.0.0.1'],
      'meta.public.test': ['169.254.169.254'],
      'mapped.public.test': ['::ffff:7f00:1'],
      'mixed.public.test': ['93.184.216.34', '10.0.0.1'],
      'empty.public.test': [],
      'junk.public.test': ['not-an-ip'],
    }
    const { harness, port } = await boot({
      config: { balancedAllowDomains: Object.keys(answers) },
      dnsResolver: async host => answers[host] ?? [],
      connectAddress: (target) => {
        dialed.push(`${target.host}:${target.port}`)
        return netConnect({ host: '127.0.0.1', port: 9 })
      },
    }, 'balanced')

    for (const host of ['rebind.public.test', 'meta.public.test', 'mapped.public.test', 'mixed.public.test']) {
      const denied = await rawExchange(port, `GET http://${host}/latest/meta-data/ HTTP/1.1\r\nHost: ${host}\r\n\r\n`)
      expect(statusCodes(denied), host).toEqual([403])
      expect(parseErrorPayload(denied.slice(denied.indexOf('\r\n\r\n') + 4)).error.code).toBe('EGRESS_DENIED')
      const tunnel = await openSocket(port)
      tunnel.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`)
      expect(await nextChunk(tunnel)).toContain('200 Connection Established')
      tunnel.write(clientHello(sniExtension(host)))
      await closed(tunnel)
    }
    for (const host of ['empty.public.test', 'junk.public.test']) {
      expect(statusCodes(await rawExchange(port, `GET http://${host}/ HTTP/1.1\r\nHost: ${host}\r\n\r\n`)), host).toEqual([502])
    }
    expect(dialed).toEqual([])
    expect(harness.ctx.egress.listAudit({ component: 'forward-proxy' }).some(event => event.reason.includes('private or internal address'))).toBe(true)
  })

  it('refuses numeric host spellings and IP literals before any dial', async () => {
    const dialed: string[] = []
    const { port } = await boot({
      dnsResolver: async () => ['93.184.216.34'],
      connectAddress: (target) => {
        dialed.push(target.host)
        return netConnect({ host: '127.0.0.1', port: 9 })
      },
    }, 'balanced')
    for (const authority of ['2130706433:443', '0177.0.0.1:443', '0x7f.1:443', '127.0.0.1:443', '[::ffff:7f00:1]:443', '[0:0:0:0:0:0:0:1]:443']) {
      expect(statusCodes(await rawExchange(port, `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)), authority).toEqual([403])
    }
    for (const host of ['2130706433', '0177.0.0.1', '[::ffff:7f00:1]']) {
      expect(statusCodes(await rawExchange(port, `GET http://${host}/ HTTP/1.1\r\nHost: ${host}\r\n\r\n`)), host).toEqual([403])
    }
    expect(dialed).toEqual([])
  })

  it('requires a matching, unencrypted ClientHello inside CONNECT and inspects raw TLS the same way', async () => {
    const tls = await startLoopbackHttpsUpstream(['ok.strict.test', 'other.strict.test'])
    cleanups.push(() => tls.close())
    const { harness, port } = await boot({ routes: new Map([['ok.strict.test:443', tls.port], ['other.strict.test:443', tls.port]]) })

    async function connectThen(authority: string, payload: Buffer | undefined, sameWrite = false): Promise<string> {
      const socket = await openSocket(port)
      const head = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`
      socket.write(sameWrite && payload !== undefined ? Buffer.concat([Buffer.from(head), payload]) : head)
      const first = await nextChunk(socket)
      if (!sameWrite && payload !== undefined) socket.write(payload)
      const chunks = [first]
      socket.on('data', (chunk: Buffer) => { chunks.push(chunk.toString('latin1')) })
      await closed(socket)
      return chunks.join('')
    }

    const ech = Buffer.concat([sniExtension('ok.strict.test'), extension(0xfe0d, Buffer.alloc(8))])
    expect(await connectThen('ok.strict.test:443', clientHello(ech))).toBe('HTTP/1.1 200 Connection Established\r\n\r\n')
    expect(await connectThen('ok.strict.test:443', clientHello(ech), true)).toBe('HTTP/1.1 200 Connection Established\r\n\r\n')
    expect(await connectThen('ok.strict.test:443', clientHello(Buffer.concat([sniExtension('ok.strict.test'), sniExtension('other.strict.test')])))).toContain('200 Connection')
    expect(await connectThen('ok.strict.test:443', clientHello(undefined))).toContain('200 Connection')
    expect(await connectThen('ok.strict.test:443', clientHello(sniExtension('other.strict.test')))).toContain('200 Connection')
    expect(await connectThen('ok.strict.test:443', clientHello(sniExtension('café.test')))).toContain('200 Connection')
    expect(await connectThen('ok.strict.test:80', Buffer.from('GET / HTTP/1.1\r\nHost: evil.example\r\n\r\n'))).toBe('HTTP/1.1 200 Connection Established\r\n\r\n')
    expect(await connectThen('ok.strict.test:443', Buffer.from([0x16, 3, 1, 0, 4, 1, 0, 0, 200]))).toContain('200 Connection')
    expect(tls.connectionCount()).toBe(0)

    const reasons = harness.ctx.egress.listAudit({ component: 'forward-proxy', decision: 'deny' }).map(event => event.reason).join('\n')
    expect(reasons).toContain('ECH or ESNI')
    expect(reasons).toContain('repeats the server_name extension')
    expect(reasons).toContain('omitted SNI')
    expect(reasons).toContain("does not match CONNECT host 'ok.strict.test'")
    expect(reasons).toContain("'an invalid name'")
    expect(reasons).toContain('must start with a TLS ClientHello')
    expect(reasons).toContain('exceeds record boundary')

    // Raw TLS (not CONNECT): encrypted names, missing names, and malformed records are refused before dialing.
    for (const payload of [clientHello(ech), clientHello(undefined), Buffer.from([0x16, 3, 1, 0, 4, 1, 0, 0, 200])]) {
      expect(await rawExchange(port, payload)).toBe('')
    }
    expect(tls.connectionCount()).toBe(0)
  })

  it('closes clients that stall, overflow the inspection buffer, or end before sending a request', async () => {
    const { port } = await boot({ config: { maxClientHelloBytes: 512 } })
    const stalled = await openSocket(port)
    await closed(stalled)
    // A TLS record larger than the inspection buffer is dropped; other protocols reach the HTTP parser's own limits.
    expect(await rawExchange(port, Buffer.alloc(2048, 0x16))).toBe('')
    expect(statusCodes(await rawExchange(port, Buffer.alloc(2048, 0x41)))).toEqual([400])
    const early = await openSocket(port)
    early.end()
    await closed(early)

    const partial = await openSocket(port)
    partial.write('CONNECT ok.strict.test:443 HTTP/1.1\r\nHost: ok.strict.test:443\r\n\r\n')
    expect(await nextChunk(partial)).toContain('200')
    partial.write(Buffer.from([0x16, 3, 1, 0xff, 0xff, 1]))
    await closed(partial)
    const silent = await openSocket(port)
    silent.write('CONNECT ok.strict.test:443 HTTP/1.1\r\nHost: ok.strict.test:443\r\n\r\n')
    await nextChunk(silent)
    await closed(silent)
  })

  it('closes already-open tunnels and in-flight exchanges when the environment is tainted or its policy narrows', async () => {
    const tls = await startLoopbackHttpsUpstream(['ok.strict.test', 'docs.balanced.test'])
    const hang = await startLoopbackHttpUpstream()
    cleanups.push(() => tls.close(), () => hang.close())
    const { harness, port } = await boot({
      routes: new Map([['ok.strict.test:443', tls.port], ['docs.balanced.test:443', tls.port], ['docs.balanced.test:80', hang.port]]),
      config: { upstreamTimeoutMs: 5_000 },
    }, 'balanced')
    await harness.ctx.egress.setPolicy(ENV, { agentId: 'res-proxy', posture: 'balanced', allowedWriteDomains: ['docs.balanced.test'] })

    async function tunnel(host: string): Promise<{ raw: Socket; secure: Socket }> {
      const socket = await openSocket(port)
      socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`)
      expect(await nextChunk(socket)).toContain('200')
      const secure = tlsConnect({ socket, servername: host, ca: [tls.cert.certPem] })
      await new Promise<void>((resolve, reject) => {
        secure.once('secureConnect', () => { resolve() })
        secure.once('error', reject)
      })
      return { raw: socket, secure }
    }

    const strictTunnel = await tunnel('ok.strict.test')
    const balancedTunnel = await tunnel('docs.balanced.test')
    const midRequest = await openSocket(port)
    midRequest.write('POST http://docs.balanced.test/slow HTTP/1.1\r\nHost: docs.balanced.test\r\nContent-Length: 100\r\n\r\npartial')
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })

    harness.ctx.egress.setTainted(ENV, true, 'untrusted content')
    await closed(balancedTunnel.secure)
    await closed(midRequest)
    expect(strictTunnel.raw.destroyed).toBe(false)
    const revoked = harness.ctx.egress.listAudit({ component: 'forward-proxy' }).filter(event => event.action === 'tunnel-revoke')
    expect(revoked.map(event => event.target).sort()).toEqual(['docs.balanced.test:443', 'docs.balanced.test:80'])
    expect(revoked.every(event => event.decision === 'deny' && event.tainted)).toBe(true)

    await harness.ctx.egress.setPolicy(ENV, { agentId: 'res-proxy', posture: 'strict', deny: ['ok.strict.test'] })
    await closed(strictTunnel.secure)
    harness.ctx.egress.setTainted(ENV, false)
  })

  it('opens any public domain while a person-approved browsing grant is held and closes its tunnels when the last holder releases it', async () => {
    const tls = await startLoopbackHttpsUpstream(['news.public.test'])
    cleanups.push(() => tls.close())
    const { harness, port } = await boot({
      routes: new Map([['news.public.test:443', tls.port]]),
      config: { upstreamTimeoutMs: 5_000, denyDomains: ['blocked.public.test'] },
    }, 'balanced')
    const egress = harness.ctx.egress
    egress.setTainted(ENV, true, 'untrusted content')

    const before = await openSocket(port)
    before.write('CONNECT news.public.test:443 HTTP/1.1\r\nHost: news.public.test:443\r\n\r\n')
    expect(await nextChunk(before)).toContain('403')

    const grant = { approvedBy: { kind: 'human' as const, id: 'person' }, reason: 'Approved web browsing for this turn.' }
    egress.openWebBrowsing(ENV, 'session-a', grant)
    egress.openWebBrowsing(ENV, 'session-b', grant)
    expect(egress.isWebBrowsingOpen(ENV)).toBe(true)
    const socket = await openSocket(port)
    socket.write('CONNECT news.public.test:443 HTTP/1.1\r\nHost: news.public.test:443\r\n\r\n')
    expect(await nextChunk(socket)).toContain('200')
    const secure = tlsConnect({ socket, servername: 'news.public.test', ca: [tls.cert.certPem] })
    await new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', () => { resolve() })
      secure.once('error', reject)
    })
    const denied = await openSocket(port)
    denied.write('CONNECT blocked.public.test:443 HTTP/1.1\r\nHost: blocked.public.test:443\r\n\r\n')
    expect(await nextChunk(denied)).toContain('403')

    egress.closeWebBrowsing(ENV, 'session-a', 'Turn ended.')
    expect(egress.isWebBrowsingOpen(ENV)).toBe(true)
    expect(socket.destroyed).toBe(false)
    egress.closeWebBrowsing(ENV, 'session-b', 'Turn ended.')
    egress.closeWebBrowsing(ENV, 'session-b', 'Turn ended.')
    expect(egress.isWebBrowsingOpen(ENV)).toBe(false)
    await closed(secure)
    const changes = egress.listAudit({ environmentId: ENV }).filter(event => event.action === 'browsing-change')
    expect(changes.map(event => event.target)).toEqual(['open', 'open', 'closed'])
    expect(changes.every(event => event.tainted && event.posture === 'strict')).toBe(true)
    egress.setTainted(ENV, false)
  })

  it('serves the proxy on a Unix socket only and tears down open sockets on release', async () => {
    const hang = await startLoopbackHttpUpstream()
    cleanups.push(() => hang.close())
    const { harness, port } = await boot({
      routes: new Map([['ok.strict.test:80', hang.port]]),
      config: { balancedWriteDomains: ['ok.strict.test'] },
    })
    const address = harness.ctx.egress.getForwardProxyAddress(ENV)!
    expect(address).toEqual({ socketPath: port })

    const idle = await openSocket(port)
    const busy = await openSocket(port)
    busy.write('POST http://ok.strict.test/x HTTP/1.1\r\nHost: ok.strict.test\r\nContent-Length: 50\r\n\r\nabc')
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    await harness.dispose()
    await closed(idle)
    await closed(busy)
  })

  it('stops waiting for an upstream that never connects or never answers', async () => {
    const unconnected = (): Socket => Object.defineProperty(new Socket(), 'connecting', { value: true })
    const { port } = await boot({
      dnsResolver: async () => ['93.184.216.34'],
      connectAddress: unconnected,
      config: { balancedWriteDomains: [], upstreamTimeoutMs: 100 },
    }, 'balanced')

    const tunnel = await openSocket(port)
    tunnel.write('CONNECT docs.balanced.test:443 HTTP/1.1\r\nHost: docs.balanced.test:443\r\n\r\n')
    await nextChunk(tunnel)
    tunnel.write(clientHello(sniExtension('docs.balanced.test')))
    await closed(tunnel)
    expect(statusCodes(await rawExchange(port, 'GET http://docs.balanced.test/ HTTP/1.1\r\nHost: docs.balanced.test\r\n\r\n'))).toEqual([502])
  })
  it('closes only the affected connection when a request handler fails, and survives client resets', async () => {
    let failing = true
    const socketDirectory = await mkdtemp(join(tmpdir(), 'orsus-fp-'))
    cleanups.push(() => rm(socketDirectory, { recursive: true, force: true }))
    const spec = resolveEgressSpec(Config({ socketRoot: '/tmp/eg' }), { runtimeDir: undefined, tmpDir: '/tmp', platform: 'linux' })
    const handle = await startForwardProxy({
      environmentId: ENV,
      spec,
      socketPath: join(socketDirectory, 'p.sock'),
      readAgentId: () => 'res-proxy',
      evaluateDomain: (host) => {
        if (failing) throw new Error('policy store unavailable')
        return { allowed: false, host, effectivePosture: 'strict', tainted: false, reasonCode: 'denied-not-allowed', message: 'denied' }
      },
      recordAudit: () => undefined,
      resolveHost: async () => [],
    })
    cleanups.push(() => handle.close())
    const port = handle.endpoint.socketPath

    expect(await rawExchange(port, 'GET http://a.test/ HTTP/1.1\r\nHost: a.test\r\n\r\n')).toBe('')
    expect(await rawExchange(port, 'CONNECT a.test:443 HTTP/1.1\r\nHost: a.test:443\r\n\r\n')).toBe('')
    expect(await rawExchange(port, clientHello(sniExtension('a.test')))).toBe('')

    const reset = await openSocket(port)
    reset.destroy()
    await closed(reset)
    failing = false
    expect(statusCodes(await rawExchange(port, 'GET http://a.test/ HTTP/1.1\r\nHost: a.test\r\n\r\n'))).toEqual([403])
  })

  it('records invalid names, explicit ports, and malformed CONNECT authorities without dialing', async () => {
    const { harness, port } = await boot({ dnsResolver: async () => ['93.184.216.34'] }, 'balanced')
    expect(statusCodes(await rawExchange(port, 'GET http://under_score.test/ HTTP/1.1\r\nHost: under_score.test\r\n\r\n'))).toEqual([403])
    expect(statusCodes(await rawExchange(port, 'GET http://ok.strict.test:81/ HTTP/1.1\r\nHost: ok.strict.test:81\r\n\r\n'))).toEqual([403])
    expect(await rawExchange(port, clientHello(sniExtension('under_score.test')))).toBe('')
    for (const authority of ['[::1]', '[::1]x', '[::1]:99999', '[]:443', 'ok.strict.test', 'ok.strict.test:0', ':443']) {
      const reply = await rawExchange(port, `CONNECT ${authority} HTTP/1.1\r\nHost: x\r\n\r\n`)
      expect(statusCodes(reply), authority).toHaveLength(1)
    }
    const targets = harness.ctx.egress.listAudit({ component: 'forward-proxy' }).map(event => event.target)
    expect(targets).toContain('under_score.test:80')
    expect(targets).toContain('ok.strict.test:81')
  })

  it('drops clients whose ClientHello never completes or outgrows the inspection buffer', async () => {
    const { harness, port } = await boot({ config: { maxClientHelloBytes: 512 } }, 'balanced')
    const header = Buffer.from([0x16, 3, 1, 0x07, 0xd0, 1, 0, 0x07, 0xcc])
    expect(await rawExchange(port, Buffer.concat([header, Buffer.alloc(512 - header.length, 0)]))).toBe('')

    const partial = await openSocket(port)
    partial.write(Buffer.concat([header, Buffer.alloc(100, 0)]))
    await closed(partial)
    expect(harness.ctx.egress.listAudit({ component: 'forward-proxy' })).toBeDefined()
  })

  it('contains an upstream that resets mid-response and accepts an already-connected upstream socket', async () => {
    const resetting = createServer((socket) => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc')
        setTimeout(() => { socket.resetAndDestroy() }, 30)
      })
    })
    await new Promise<void>((resolve) => { resetting.listen(0, '127.0.0.1', resolve) })
    cleanups.push(async () => { await new Promise<void>((resolve) => { resetting.close(() => { resolve() }) }) })
    const ready = await startLoopbackHttpUpstream()
    cleanups.push(() => ready.close())

    const preconnected: { socket?: Socket } = {}
    const { port } = await boot({
      dnsResolver: async host => host === 'ok.strict.test' ? ['198.51.100.1'] : ['198.51.100.2'],
      connectAddress: ({ host }) => host === '198.51.100.1'
        ? netConnect({ host: '127.0.0.1', port: (resetting.address() as AddressInfo).port })
        : preconnected.socket!,
    })
    preconnected.socket = netConnect({ host: '127.0.0.1', port: ready.port })
    await new Promise<void>((resolve) => { preconnected.socket?.once('connect', () => { resolve() }) })

    const torn = await rawExchange(port, 'GET http://ok.strict.test/ HTTP/1.1\r\nHost: ok.strict.test\r\n\r\n')
    expect(torn).toContain('200 OK')
    expect(statusCodes(await rawExchangeIdle(port, 'GET http://other.strict.test/direct HTTP/1.1\r\nHost: other.strict.test\r\n\r\n'))).toEqual([200])
    expect(ready.requests[0]?.url).toBe('/direct')
  })

  it('relays a ClientHello split across several segments over an already-connected upstream and drops an upstream that stalls', async () => {
    const open = new Set<Socket>()
    const track = (socket: Socket): void => {
      open.add(socket)
      socket.once('close', () => { open.delete(socket) })
    }
    const echo = createServer((socket) => { track(socket); socket.pipe(socket) })
    const silent = createServer(track)
    for (const server of [echo, silent]) {
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      cleanups.push(async () => {
        for (const socket of open) socket.destroy()
        await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      })
    }

    const preconnected: { socket?: Socket } = {}
    const { port } = await boot({
      dnsResolver: async host => host === 'ok.strict.test' ? ['198.51.100.1'] : ['198.51.100.2'],
      connectAddress: ({ host }) => host === '198.51.100.1'
        ? preconnected.socket!
        : netConnect({ host: '127.0.0.1', port: (silent.address() as AddressInfo).port }),
    })
    preconnected.socket = netConnect({ host: '127.0.0.1', port: (echo.address() as AddressInfo).port })
    await new Promise<void>((resolve) => { preconnected.socket?.once('connect', () => { resolve() }) })

    const hello = clientHello(sniExtension('ok.strict.test'))
    const tunnel = await openSocket(port)
    tunnel.write('CONNECT ok.strict.test:443 HTTP/1.1\r\nHost: ok.strict.test:443\r\n\r\n')
    expect(await nextChunk(tunnel)).toContain('200 Connection Established')
    const received: Buffer[] = []
    tunnel.on('data', (chunk: Buffer) => { received.push(chunk) })
    tunnel.write(hello.subarray(0, 20))
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    tunnel.write(hello.subarray(20, 60))
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    tunnel.write(hello.subarray(60))
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
    expect(Buffer.concat(received).equals(hello)).toBe(true)
    tunnel.destroy()

    const stalled = await rawExchange(port, 'GET http://other.strict.test/slow HTTP/1.1\r\nHost: other.strict.test\r\n\r\n')
    expect(statusCodes(stalled)).toEqual([502])
  })

  it('closes a tunnel whose host has no usable address or whose upstream refuses the connection', async () => {
    const unused = createServer()
    await new Promise<void>((resolve) => { unused.listen(0, '127.0.0.1', resolve) })
    const { port: refusedPort } = unused.address() as AddressInfo
    await new Promise<void>((resolve) => { unused.close(() => { resolve() }) })
    const { port } = await boot({
      dnsResolver: async host => host === 'ok.strict.test' ? ['93.184.216.34'] : [],
      connectAddress: () => netConnect({ host: '127.0.0.1', port: refusedPort }),
    })
    for (const host of ['ok.strict.test', 'other.strict.test']) {
      const tunnel = await openSocket(port)
      tunnel.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`)
      expect(await nextChunk(tunnel)).toContain('200 Connection Established')
      tunnel.write(clientHello(sniExtension(host)))
      await closed(tunnel)
    }
  })
})
