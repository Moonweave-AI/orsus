/** Host proxy selection, pinned destinations, credential containment and cancellation. */
import { createServer } from 'node:http'
import { connect, Socket, type AddressInfo } from 'node:net'
import { expect, it, vi } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { bootEgressHarness, startLoopbackHttpsUpstream } from './support/harness.ts'
import { sendGateway } from './support/gateway-client.ts'
import { HostRoute, readSystemProxy } from '../src/host-route.ts'

const source = new URL('https://allowed.example/path')
const destination = '198.51.100.8'

it('honors explicit network exceptions and rejects unsupported proxy configurations', async () => {
  const client = new Socket()
  const signal = new AbortController().signal
  try {
    const direct = new HostRoute({})
    expect(await direct.inspect()).toEqual({ via: 'direct' })
    expect(await direct.tunnel(source, destination, client, signal, 500)).toBeUndefined()
    const excepted = new HostRoute({ HTTPS_PROXY: 'http://127.0.0.1:8080', NO_PROXY: 'allowed.example' })
    expect(await excepted.proxyFor(source)).toBeUndefined()
    expect(await excepted.tunnel(source, destination, client, signal, 500)).toBeUndefined()
    const refused = new HostRoute({ HTTPS_PROXY: 'socks4://127.0.0.1:1122' })
    expect(await refused.inspect()).toEqual({ via: 'proxy', problem: 'proxy-unsupported' })
    await expect(refused.tunnel(source, destination, client, signal, 500)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    const unsafe = new HostRoute({ HTTPS_PROXY: 'http://user:secret@proxy.example' })
    await expect(unsafe.tunnel(source, destination, client, signal, 500)).rejects.toThrow('Proxy unavailable')
  } finally {
    client.destroy()
  }
})

it('names the destination to the proxy, contains rejection details, and retries only through the selected Host proxy', async () => {
  const proxy = createServer()
  const observed: string[] = []
  const client = new Socket()
  const shutdown = new AbortController()
  proxy.on('connect', (req, socket) => {
    observed.push(req.url ?? '')
    if (observed.length === 1) socket.end('HTTP/1.1 407 private-proxy-error\r\n\r\n')
    else socket.end('HTTP/1.1 200 OK\r\n\r\n')
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  try {
    const host = 'http://user:fixture-value@127.0.0.1:' + String((proxy.address() as AddressInfo).port)
    const route = new HostRoute({ HTTPS_PROXY: host })
    await expect(route.tunnel(source, destination, client, shutdown.signal, 1000)).rejects.toMatchObject({
      code: 'EGRESS_UPSTREAM_ERROR', message: 'Proxy unavailable. Check the proxy of this computer and retry.',
    })
    expect(await route.inspect()).toEqual({ via: 'proxy', problem: 'proxy-refused' })
    const tunnel = await route.tunnel(source, destination, client, shutdown.signal, 1000)
    tunnel?.destroy()
    expect(await route.inspect()).toEqual({ via: 'proxy' })
    expect(observed).toEqual([source.hostname + ':443', source.hostname + ':443'])
    shutdown.abort()
    await expect(route.tunnel(source, destination, client, shutdown.signal, 1000)).rejects.toThrow('Proxy unavailable')
    expect(observed).toHaveLength(2)
  } finally {
    client.destroy()
    proxy.close()
  }
})

it('keeps proxy authentication outside the TLS gateway request and preserves the upstream server name', async () => {
  const server = await startLoopbackHttpsUpstream(['api.upstream.test'])
  const proxy = createServer()
  const targets: string[] = []
  proxy.on('connect', (req, client) => {
    targets.push(req.url ?? '')
    const peer = connect(server.port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      client.pipe(peer).pipe(client)
    })
    client.on('close', () => { peer.destroy() })
    peer.on('error', () => { client.destroy() })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  try {
    vi.stubEnv('https_proxy', 'http://user:proxy-secret@127.0.0.1:' + String((proxy.address() as AddressInfo).port))
    vi.stubEnv('no_proxy', 'localhost')
    const environmentId = EnvironmentId('host-route-gateway')
    const harness = await bootEgressHarness({
      secrets: { SERVICE_TOKEN: 'fixture-api-token' },
      upstreamCaPems: [server.cert.certPem],
      config: {
        services: {
          sample: {
            upstream: 'https://api.upstream.test', credentialRef: 'SERVICE_TOKEN',
            inject: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' }, allowedAgents: ['test-user'],
          },
        },
      },
    })
    try {
      const { egress } = harness.ctx
      expect(await egress.networkStatus()).toEqual({ route: 'proxy', vpnConsent: false })
      const attachment = await egress.attach({ environmentId, networkName: 'route-test', agentId: 'test-user', policy: { posture: 'strict' } })
      expect(JSON.stringify(attachment.env)).not.toContain('proxy-secret')
      const response = await sendGateway(egress.getGatewayAddress(environmentId)!.socketPath, '/sample/data')
      expect(response.statusCode).toBe(200)
      expect(targets).toEqual(['api.upstream.test:443'])
      expect(server.requests[0]?.headers.authorization).toBe('Bearer fixture-api-token')
      expect(server.requests[0]?.headers['proxy-authorization']).toBeUndefined()
      await attachment.release()
    } finally {
      await harness.dispose()
    }
  } finally {
    vi.unstubAllEnvs()
    proxy.close()
    await server.close()
  }
})

it('bounds a stalled proxy handshake and releases an abandoned request', async () => {
  const proxy = createServer()
  const client = new Socket()
  const shutdown = new AbortController()
  const peers = new Set<Socket>()
  proxy.on('connection', (socket) => {
    peers.add(socket)
    socket.once('close', () => { peers.delete(socket) })
  })
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  try {
    const route = new HostRoute({ HTTPS_PROXY: 'http://127.0.0.1:' + String((proxy.address() as AddressInfo).port) })
    await expect(route.tunnel(source, destination, client, shutdown.signal, 100)).rejects.toThrow('Proxy unavailable')
    const waiting = route.tunnel(source, destination, client, shutdown.signal, 30000)
    client.destroy()
    await expect(waiting).rejects.toThrow('Proxy unavailable')
  } finally {
    client.destroy()
    shutdown.abort()
    for (const peer of peers) peer.destroy()
    proxy.close()
  }
})

it('refreshes OS routing between connections and refuses unavailable settings until recovery', async () => {
  const client = new Socket()
  const signal = new AbortController().signal
  const read = vi.fn<() => Promise<Record<string, string>>>()
    .mockResolvedValueOnce({ HTTPS_PROXY: 'http://user:secret@proxy.example' })
    .mockRejectedValueOnce(new Error('unsupported system proxy'))
    .mockResolvedValue({})
  const route = new HostRoute({}, read)
  try {
    await expect(route.tunnel(source, destination, client, signal, 500)).rejects.toThrow('Proxy unavailable')
    await expect(route.tunnel(source, destination, client, signal, 500)).rejects.toThrow('Proxy unavailable')
    await expect(route.tunnel(source, destination, client, signal, 500)).resolves.toBeUndefined()
    expect(await route.inspect()).toEqual({ via: 'direct' })
  } finally {
    client.destroy()
  }
})

it('reads the system proxy of Windows and Linux at the time of each connection', async () => {
  const registry = (enabled: number) => async () => [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    `    ProxyEnable    REG_DWORD    0x${enabled}`, '    ProxyServer    REG_SZ    127.0.0.1:7890', '',
  ].join('\r\n')
  expect(await readSystemProxy('win32', registry(0))).toEqual({})
  expect(await readSystemProxy('win32', registry(1))).toMatchObject({ HTTP_PROXY: 'http://127.0.0.1:7890' })
  const missing = () => Promise.reject(new Error('spawn gsettings ENOENT'))
  expect(await readSystemProxy('linux', missing)).toEqual({})
  await expect(readSystemProxy('darwin', missing)).rejects.toThrow('ENOENT')
})
