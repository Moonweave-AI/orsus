import { once } from 'node:events'
import { connect, createServer, type Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { resolvePublicAddresses } from '@moonweaveai/cantilune-web-fetch-http'
import { feedInstanceOrigin } from '../src/feed-instance-origin.ts'
import { openFeedInstanceNetwork } from '../src/feed-instance-network.ts'

const origin = 'https://forum.example.org'
const address = { address: '93.184.216.34', family: 4 } as const

it('canonicalizes an exact HTTPS hostname without accepting a different resource', () => {
  expect(feedInstanceOrigin(' https://Forum.Example.org/ ')).toBe(origin)
  for (const value of [
    'http://forum.example.org', 'https://forum.example.org:443', 'https://forum.example.org/topic/..',
    'https://user@forum.example.org', 'https://forum.example.org?q=1', 'https://forum.example.org#fragment',
    'https://localhost', 'https://forum.local', 'https://2130706433', 'https://[::1]', 'https://forum.example.org.',
  ]) expect(feedInstanceOrigin(value)).toBeUndefined()
})

it('refuses mixed public and private DNS answers before creating a connection', async () => {
  const dial = vi.fn(() => { throw new Error('Unexpected dial') })
  const controller = new AbortController()
  await expect(openFeedInstanceNetwork(origin, controller.signal, {
    resolve: (host, signal) => resolvePublicAddresses(host, signal, async () => [address, { address: '10.1.2.3', family: 4 }]),
    connect: dial,
  })).rejects.toThrow('non-public')
  expect(dial).not.toHaveBeenCalled()
})

it('cancels an unresolved hostname without opening a tunnel', async () => {
  const dial = vi.fn(() => { throw new Error('Unexpected dial') })
  const controller = new AbortController()
  const startup = openFeedInstanceNetwork(origin, controller.signal, {
    resolve: (host, signal) => resolvePublicAddresses(host, signal, async () => new Promise(() => {})),
    connect: dial,
  })
  controller.abort()
  await expect(startup).rejects.toThrow()
  expect(dial).not.toHaveBeenCalled()
})

it('connects only the exact authority to a pinned address and closes both tunnel ends', async () => {
  const peers = new Set<Socket>()
  const upstream = createServer((socket) => {
    peers.add(socket)
    socket.on('close', () => { peers.delete(socket) })
    socket.pipe(socket)
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const destination = upstream.address()
  if (!destination || typeof destination === 'string') throw new Error('Missing upstream fixture address')
  const lookups: unknown[] = []
  const dial = vi.fn((port: number) => connect({ host: '127.0.0.1', port }))
  const network = await openFeedInstanceNetwork(origin, new AbortController().signal, {
    resolve: async () => [address],
    connect(options) {
      expect(options.host).toBe('forum.example.org')
      expect(options.port).toBe(443)
      options.lookup?.('forum.example.org', { all: true }, (_error, result) => { lookups.push(result) })
      return dial(destination.port)
    },
  })
  const clients = new Set<Socket>()
  const proxy = new URL(network.proxyRules)
  const request = (authority: string) => {
    const socket = connect({ host: proxy.hostname, port: Number(proxy.port) })
    clients.add(socket)
    socket.once('connect', () => { socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`) })
    return socket
  }
  try {
    const denied = request('127.0.0.1:443')
    await once(denied, 'close')
    expect(dial).not.toHaveBeenCalled()
    const connected = request('forum.example.org:443')
    const response: unknown = (await once(connected, 'data'))[0]
    expect(String(response)).toContain('200 Connection Established')
    expect(lookups).toEqual([[address]])
    connected.write('encrypted fixture bytes')
    const echo: unknown = (await once(connected, 'data'))[0]
    expect(String(echo)).toBe('encrypted fixture bytes')
    const closed = once(connected, 'close')
    const peerClosed = Promise.all([...peers].map(socket => once(socket, 'close')))
    await network.close()
    await Promise.all([closed, peerClosed])
  } finally {
    await network.close()
    for (const client of clients) client.destroy()
    for (const socket of peers) socket.destroy()
    await new Promise<void>((resolve) => { upstream.close(() => { resolve() }) })
  }
})
