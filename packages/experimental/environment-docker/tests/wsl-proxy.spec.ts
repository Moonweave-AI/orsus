/** A Windows proxy made reachable for an installation inside WSL2, with local stand-ins. */
import { createServer as createHttpServer } from 'node:http'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { expect, it, onTestFinished } from 'vitest'
import { reachFromWsl, type WslShell } from '../src/wsl-proxy.ts'

const shell = (loopbackReachable: boolean, gateway: string): WslShell => async argv => argv[0] === 'bash'
  ? { code: loopbackReachable ? 0 : 1, output: '' }
  : { code: 0, output: `${gateway}\n` }

it('passes a proxy on another computer and a mirrored loopback as they are', async () => {
  for (const [proxy, mirrored] of [['http://proxy.example:8080', false], ['socks5h://127.0.0.1:1080', true]] as const) {
    const reached = await reachFromWsl(proxy, shell(mirrored, ''))
    expect(reached.env).toEqual({ http_proxy: proxy, https_proxy: proxy })
    await reached.close()
  }
})

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => { server.close() })
  return (server.address() as AddressInfo).port
}

/** Send `bytes` and resolve the first answer. */
function ask(socket: Socket, bytes: string | Buffer): Promise<Buffer> {
  return new Promise((resolve) => {
    socket.once('data', (chunk: Buffer) => { resolve(chunk) })
    socket.write(bytes)
  })
}

const closed = (port: number, host: string) =>
  expect(new Promise((resolve, reject) => { connect(port, host, () => { resolve(true) }).once('error', reject) }))
    .rejects.toThrow('ECONNREFUSED')

it('relays a loopback HTTP proxy only for the client that has the secret, until the installation ends', async () => {
  const seen: (string | undefined)[] = []
  const upstream = createHttpServer((req, res) => { seen.push(req.headers['proxy-authorization'], req.url); res.end('package') })
  upstream.on('connect', (req, socket) => {
    seen.push(req.headers['proxy-authorization'], req.url)
    socket.write('HTTP/1.1 200 OK\r\n\r\n')
    socket.pipe(socket)
  })
  // 127.0.0.1 stands for the Windows address of the WSL network.
  const reached = await reachFromWsl(`http://127.0.0.1:${String(await listen(upstream))}`, shell(false, '127.0.0.1'))
  const relay = new URL(reached.env['http_proxy'] ?? '')
  expect(relay.password).toMatch(/^[0-9a-f]{48}$/u)
  const secret = `Proxy-Authorization: Basic ${Buffer.from(`${relay.username}:${relay.password}`).toString('base64')}\r\n`
  const open = () => connect(Number(relay.port), relay.hostname)
  const get = (header: string) => `GET http://archive.invalid/x HTTP/1.1\r\nHost: archive.invalid\r\n${header}\r\n`
  const tunnel = (header: string) => `CONNECT archive.invalid:443 HTTP/1.1\r\n${header}\r\n`
  for (const refused of [get(''), tunnel(''), get('Proxy-Authorization: Basic d3Jvbmc6d3Jvbmc=\r\n')]) {
    const stranger = open()
    expect((await ask(stranger, refused)).toString()).toContain('407')
    stranger.destroy()
  }
  expect(seen).toEqual([])
  const apt = open()
  expect((await ask(apt, get(secret))).toString()).toContain('package')
  apt.destroy()
  const secure = open()
  expect((await ask(secure, tunnel(secret))).toString()).toContain('200')
  expect((await ask(secure, 'hello')).toString()).toBe('hello')
  secure.destroy()
  // The secret stays on this PC.
  expect(seen).toEqual([undefined, 'http://archive.invalid/x', undefined, 'archive.invalid:443'])
  await reached.close()
  await closed(Number(relay.port), relay.hostname)
  await expect(reachFromWsl('http://127.0.0.1:9', shell(false, 'nothing'))).rejects.toThrow('could not be read')
})

it('asks the same secret of a client of a relayed SOCKS proxy', async () => {
  const greetings: Buffer[] = []
  const upstream = createServer((socket) => {
    socket.once('data', (greeting) => {
      greetings.push(greeting)
      socket.write(Buffer.from([5, 0]))
      socket.pipe(socket)
    })
  })
  const reached = await reachFromWsl(`socks5h://127.0.0.1:${String(await listen(upstream))}`, shell(false, '127.0.0.1'))
  const relay = new URL(reached.env['https_proxy'] ?? '')
  const stranger = connect(Number(relay.port), relay.hostname)
  expect([...await ask(stranger, Buffer.from([5, 1, 0]))]).toEqual([5, 0xff])
  stranger.destroy()
  const zeroMethods = connect(Number(relay.port), relay.hostname)
  expect([...await ask(zeroMethods, Buffer.from([5, 0]))]).toEqual([5, 0xff])
  zeroMethods.destroy()
  const emptyCredentials = connect(Number(relay.port), relay.hostname)
  await ask(emptyCredentials, Buffer.from([5, 1, 2]))
  expect([...await ask(emptyCredentials, Buffer.from([1, 0, 0]))]).toEqual([1, 1])
  emptyCredentials.destroy()
  const guess = connect(Number(relay.port), relay.hostname)
  await ask(guess, Buffer.from([5, 1, 2]))
  expect([...await ask(guess, Buffer.from([1, 1, 97, 1, 98]))]).toEqual([1, 1])
  guess.destroy()
  expect(greetings).toEqual([])
  const curl = connect(Number(relay.port), relay.hostname)
  expect([...await ask(curl, Buffer.from([5, 1, 2]))]).toEqual([5, 2])
  const signIn = Buffer.concat([
    Buffer.from([1, relay.username.length]), Buffer.from(relay.username),
    Buffer.from([relay.password.length]), Buffer.from(relay.password),
  ])
  expect([...await ask(curl, signIn)]).toEqual([1, 0])
  expect((await ask(curl, 'request')).toString()).toBe('request')
  curl.destroy()
  await reached.close()
  await closed(Number(relay.port), relay.hostname)
})
