/**
 * Forward proxy exchanges are owned from the moment their destination is allowed: a taint change, a departing
 * client, or a closing proxy while the handshake or the name resolution is still pending destroys the exchange and
 * never opens an upstream connection. Re-attaching an environment never removes the socket of its successor.
 */

import { connect as netConnect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { clientHello, sniExtension } from './support/client-hello.ts'
import { sendGateway } from './support/gateway-client.ts'
import {
  bootEgressHarness,
  startLoopbackHttpUpstream,
  type BootedEgressHarness,
} from './support/harness.ts'
import { closed, nextChunk, openSocket, rawExchangeIdle, statusCodes } from './support/proxy-client.ts'

const ENV = EnvironmentId('env-life')
const HOST = 'docs.balanced.test'

function wait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms) })
}

/** Resolver that parks every lookup until `open()`, reports when one arrived, and ignores abort signals. */
function parkedResolver() {
  let open!: () => void
  const gate = new Promise<void>((resolve) => { open = resolve })
  let arrived!: () => void
  const lookups = new Promise<void>((resolve) => { arrived = resolve })
  return {
    open,
    lookups,
    resolver: async (): Promise<readonly string[]> => {
      arrived()
      await gate
      return ['93.184.216.34']
    },
  }
}

describe('forward proxy exchange ownership', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(
    options: Parameters<typeof bootEgressHarness>[0] = {},
  ): Promise<{ harness: BootedEgressHarness; port: string; dialed: string[]; release: () => Promise<void> }> {
    const dialed: string[] = []
    const harness = await bootEgressHarness({
      connectAddress: (target) => {
        dialed.push(`${target.host}:${target.port}`)
        return netConnect({ host: '127.0.0.1', port: 9 })
      },
      ...options,
      config: {
        strictAllowDomains: ['ok.strict.test'],
        balancedAllowDomains: [HOST],
        dnsForwarderEnabled: false,
        handshakeTimeoutMs: 2_000,
        upstreamTimeoutMs: 400,
        ...options.config,
      },
    })
    cleanups.push(() => harness.dispose())
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'net', policy: { posture: 'balanced' }, agentId: 'res-life' })
    let released = false
    const release = async (): Promise<void> => {
      released = true
      await attachment.release()
    }
    cleanups.push(async () => { if (!released) await attachment.release() })
    return { harness, port: harness.ctx.egress.getForwardProxyAddress(ENV)!.socketPath, dialed, release }
  }

  function revoked(harness: BootedEgressHarness): readonly string[] {
    return harness.ctx.egress.listAudit({ component: 'forward-proxy' })
      .filter(event => event.action === 'tunnel-revoke')
      .map(event => `${event.decision}:${event.target}`)
  }

  it('destroys a CONNECT tunnel that is still waiting for its ClientHello when the environment is tainted', async () => {
    const { harness, port } = await boot()
    const tunnel = await openSocket(port)
    tunnel.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`)
    expect(await nextChunk(tunnel)).toContain('200 Connection Established')

    harness.ctx.egress.setTainted(ENV, true, 'untrusted web content')
    await closed(tunnel)
    expect(revoked(harness)).toEqual([`deny:${HOST}:443`])
  })

  it('destroys a tunnel whose name is still resolving when the environment is tainted, and never dials', async () => {
    const parked = parkedResolver()
    const { harness, port, dialed } = await boot({ dnsResolver: parked.resolver })
    const connect = await openSocket(port)
    connect.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`)
    await nextChunk(connect)
    connect.write(clientHello(sniExtension(HOST)))
    const raw = await openSocket(port)
    raw.write(clientHello(sniExtension(HOST)))
    await parked.lookups
    await wait(50)

    harness.ctx.egress.setTainted(ENV, true)
    await closed(connect)
    await closed(raw)
    parked.open()
    await wait(100)
    expect(dialed).toEqual([])
    expect([...revoked(harness)].sort()).toEqual([`deny:${HOST}:443`, `deny:${HOST}:443`])
  })

  it('destroys a plain HTTP request whose name is still resolving when the environment is tainted, and never dials', async () => {
    const parked = parkedResolver()
    const { harness, port, dialed } = await boot({ dnsResolver: parked.resolver })
    const client = await openSocket(port)
    client.write(`GET http://${HOST}/ HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`)
    await parked.lookups
    await wait(50)

    harness.ctx.egress.setTainted(ENV, true)
    await closed(client)
    parked.open()
    await wait(100)
    expect(dialed).toEqual([])
    expect(revoked(harness)).toEqual([`deny:${HOST}:80`])
  })

  it('opens no upstream connection for a client that left while its name was resolving', async () => {
    const parked = parkedResolver()
    const { port, dialed } = await boot({ dnsResolver: parked.resolver })
    const tunnel = await openSocket(port)
    tunnel.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`)
    await nextChunk(tunnel)
    tunnel.write(clientHello(sniExtension(HOST)))
    const plain = await openSocket(port)
    plain.write(`GET http://${HOST}/ HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`)
    await parked.lookups
    await wait(50)

    tunnel.destroy()
    plain.destroy()
    await wait(50)
    parked.open()
    await wait(100)
    expect(dialed).toEqual([])
  })

  it('opens no upstream connection and finishes closing when the proxy closes while a name resolves', async () => {
    const parked = parkedResolver()
    const { port, dialed, release } = await boot({ dnsResolver: parked.resolver })
    const tunnel = await openSocket(port)
    tunnel.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`)
    await nextChunk(tunnel)
    tunnel.write(clientHello(sniExtension(HOST)))
    const plain = await openSocket(port)
    plain.write(`GET http://${HOST}/ HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`)
    await parked.lookups
    await wait(50)

    const releasing = release()
    await wait(50)
    parked.open()
    await releasing
    await closed(tunnel)
    await closed(plain)
    expect(dialed).toEqual([])
  })

  it('answers a plain HTTP request whose headers and body arrive in one chunk larger than the ClientHello limit', async () => {
    const http = await startLoopbackHttpUpstream()
    cleanups.push(() => http.close())
    const { port } = await boot({
      routes: new Map([['ok.strict.test:80', http.port]]),
      connectAddress: undefined,
      config: { maxClientHelloBytes: 1_024, balancedWriteDomains: ['ok.strict.test'], balancedAllowDomains: ['ok.strict.test'] },
    })
    const body = 'b'.repeat(4_000)
    const reply = await rawExchangeIdle(port, [
      'POST http://ok.strict.test/upload HTTP/1.1',
      'Host: ok.strict.test',
      `Content-Length: ${body.length}`,
      '',
      body,
    ].join('\r\n'))
    expect(statusCodes(reply)).toEqual([200])
    expect(http.requests[0]?.body).toBe(body)
  })

  it('keeps the successor socket when a release overlaps a re-attach of the same environment', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: false } })
    cleanups.push(() => harness.dispose())
    const request = { environmentId: ENV, networkName: 'net', policy: { posture: 'balanced' }, agentId: 'res-life' } as const
    const first = await harness.ctx.egress.attach(request)
    const releasing = first.release()
    const second = await harness.ctx.egress.attach(request)
    cleanups.push(() => second.release())
    await releasing

    const { socketPath } = harness.ctx.egress.getGatewayAddress(ENV)!
    expect((await sendGateway(socketPath, '/unknown/path')).statusCode).toBe(403)
    // Releasing the replaced attachment again changes nothing for the live one.
    await first.release()
    expect((await sendGateway(socketPath, '/unknown/path')).statusCode).toBe(403)
  })
})
