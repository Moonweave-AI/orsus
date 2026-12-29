/** Clients that open their own sockets reach the server through an HTTP or SOCKS proxy. */
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment, proxiedSocket } from '../src/index.ts'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

async function listen(server: Server): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => { sockets.add(socket) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => { for (const socket of sockets) socket.destroy(); server.close() })
  return (server.address() as AddressInfo).port
}

const greeting = async (socket: Socket): Promise<string> =>
  await new Promise((resolve, reject) => { socket.once('data', (data) => { resolve(data.toString()) }).once('error', reject) })

describe('a socket through the installed proxy', () => {
  it('asks an HTTP proxy for a tunnel, with its sign-in, and leaves loopback direct', async () => {
    const asked: (string | undefined)[] = []
    const target = await listen(createTcpServer((socket) => { socket.end('hello') }))
    const proxy = createServer()
    proxy.on('connect', (request, client: Socket) => {
      asked.push(request.url, request.headers['proxy-authorization'])
      const upstream = connect(target, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n')
        upstream.pipe(client)
      })
    })
    const port = await listen(proxy)
    cleanup.push(await installProxyFromEnvironment({
      systemProxy: false, get: name => name === 'HTTP_PROXY' ? { value: `http://user:pass@127.0.0.1:${String(port)}` } : undefined,
    }, () => {}))
    const socket = await proxiedSocket(new URL('ws://speech.invalid/v1'), AbortSignal.timeout(5000))
    expect(socket).toBeDefined()
    if (socket === undefined) return
    expect(await greeting(socket)).toBe('hello')
    expect(asked).toEqual(['speech.invalid:80', `Basic ${Buffer.from('user:pass').toString('base64')}`])
    expect(await proxiedSocket(new URL('ws://127.0.0.1:1/v1'), AbortSignal.timeout(5000))).toBeUndefined()
  })

  it('preserves tunnel bytes that arrive in the same TCP packet as the 200 CONNECT header', async () => {
    const proxy = createServer()
    proxy.on('connect', (_request, client: Socket) => {
      client.end('HTTP/1.1 200 OK\r\n\r\nhello')
    })
    const port = await listen(proxy)
    cleanup.push(await installProxyFromEnvironment({
      systemProxy: false, get: name => name === 'HTTP_PROXY' ? { value: `http://127.0.0.1:${String(port)}` } : undefined,
    }, () => {}))
    const socket = await proxiedSocket(new URL('ws://speech.invalid/v1'), AbortSignal.timeout(5000))
    expect(socket).toBeDefined()
    if (socket === undefined) return
    expect(await greeting(socket)).toBe('hello')
  })

  it('reports a proxy that refuses', async () => {
    const proxy = createServer()
    proxy.on('connect', (_request, client: Socket) => { client.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
    const port = await listen(proxy)
    cleanup.push(await installProxyFromEnvironment({
      systemProxy: true, get: () => undefined,
    }, () => {}, {
      platform: 'win32', query: async () => `    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:${String(port)}\r\n`,
    }))
    await expect(proxiedSocket(new URL('ws://speech.invalid/v1'), AbortSignal.timeout(5000))).rejects.toThrow('status 403')
  })
})
