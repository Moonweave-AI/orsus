/** A Windows proxy made reachable for an installation inside WSL2, with local stand-ins. */
import { spawn } from 'node:child_process'
import { createServer as createHttpServer, request } from 'node:http'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { expect, it, onTestFinished, vi } from 'vitest'
import { reachFromWsl, WslProxyError, type WslShell } from '../src/wsl-proxy.ts'
import { openWslTunnel } from '../src/wsl-tunnel.ts'

// What the reporter's machine printed: a Chinese notice from wsl.exe around the values of the distribution.
const NOTICE = 'wsl: 检测到 localhost 代理配置，但未镜像到 WSL。NAT 模式下的 WSL 不支持 localhost 代理。\n'
const ROUTE = 'default via 172.31.176.1 dev eth0 proto kernel\n'
const ADDRESS = '2: eth0    inet 172.31.183.214/20 brd 172.31.191.255 scope global eth0\\       valid_lft forever\n'
const adapter = (address: string) =>
  [{ family: 'IPv4' as const, internal: false, address, netmask: '255.255.240.0', mac: '', cidr: null }]
const ADAPTERS = {
  'vEthernet (WSL (Hyper-V firewall))': adapter('172.31.176.1'),
  Tailscale: adapter('100.101.102.103'),
}

interface Machine {
  mode?: string
  route?: string
  address?: string
  /** Addresses the distribution can connect to. */
  reachable?: readonly string[]
}

// The first start of bash and of each of its tools takes about a second on a fresh Windows computer.
vi.setConfig({ testTimeout: 30_000 })

/**
 * The check that a request gets through the tunnel runs here with this computer's bash. Like `timeout` in the
 * distribution, it gives up on an answer that never comes, so a lost answer fails the check instead of the test's time.
 */
const bash = (script: string): Promise<number> => new Promise((resolve) => {
  spawn('bash', ['-c', script], { stdio: 'ignore', timeout: 15_000 }).on('close', (code) => { resolve(code ?? 124) })
})

/** Runs a check with a pause before each of its commands, so that every answer is there before the next one starts. */
const slowly = (script: string): Promise<number> => bash(script.replaceAll(' && ', ' && sleep 0.3 && '))

function shell(machine: Machine, calls: string[] = [], check = bash): WslShell {
  return async (argv) => {
    calls.push(argv.join(' '))
    const say = (code: number, stdout: string) => ({ code, stdout, output: NOTICE + stdout })
    if (argv[0] === 'wslinfo') return say(0, machine.mode === undefined ? '' : `${machine.mode}\n`)
    if (argv[0] === 'timeout') {
      if (argv.at(-1)?.startsWith('exec 3<>') === true) return say(await check(argv.at(-1) ?? ''), '')
      const address = /\/dev\/tcp\/(.+)\/\d+$/u.exec(argv.at(-1) ?? '')?.[1] ?? ''
      return say(machine.reachable?.includes(address) === true ? 0 : 124, '')
    }
    return say(0, (argv.includes('route') ? machine.route : machine.address) ?? '')
  }
}

// The listener script runs here with this computer's Python, as it runs inside the distribution.
const start = (argv: readonly string[]) => spawn(argv[0] ?? '', argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] })
const noTunnel = () => spawn(process.execPath, ['-e', 'process.stdout.write("python3: not found\\n"); process.exitCode = 127'],
  { stdio: ['pipe', 'pipe', 'ignore'] })
/** A listener that fails as Python does: everything it says is on the error output. */
const crashing = () => spawn(process.execPath, ['-e', `process.stderr.write('wsl: notice\\nTraceback (most recent call last):\\n'
  + 'proxy http://ann:s3cret@127.0.0.1:9\\nOSError: [Errno 98] Address already in use\\n'); process.exitCode = 1`],
{ stdio: ['pipe', 'pipe', 'pipe'] })
/**
 * A listener that ends a connection as Windows does when bytes arrive after the relay closed its side: the answer that
 * is on its way is lost. It holds each answer back for a moment, so that later bytes always cross it.
 */
const resetting = () => spawn(process.execPath, ['-e', `
  let peer, pending = Buffer.alloc(0), received = 0
  const frame = (kind, data = Buffer.alloc(0)) => {
    const head = Buffer.alloc(9)
    head[0] = kind
    head.writeUInt32BE(1, 1)
    head.writeUInt32BE(data.length, 5)
    process.stdout.write(Buffer.concat([head, data]))
  }
  const server = require('node:net').createServer((socket) => {
    peer = socket.on('error', () => {})
    frame(1)
    socket.on('data', (data) => { if (received++ === 0) frame(2, data); else socket.destroy() })
  })
  server.listen(0, '127.0.0.1', () => process.stdout.write('ORSUS-TUNNEL ' + server.address().port + '\\n'))
  process.stdin.on('end', () => process.exit()).on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 9 && pending.length >= 9 + pending.readUInt32BE(5)) {
      const data = pending.subarray(9, 9 + pending.readUInt32BE(5))
      if (pending[0] === 2) setTimeout(() => { if (!peer.destroyed) peer.write(data) }, 900)
      pending = pending.subarray(9 + data.length)
    }
  })`], { stdio: ['pipe', 'pipe', 'ignore'] })
const none = () => ({})

it('passes a proxy on another computer and a mirrored loopback as they are', async () => {
  const mirrored = { mode: 'mirrored', reachable: ['127.0.0.1'] }
  for (const [proxy, machine] of [['http://proxy.example:8080', {}], ['socks5h://127.0.0.1:1080', mirrored]] as const) {
    const calls: string[] = []
    const reached = await reachFromWsl(proxy, shell(machine, calls), { start })
    expect(calls.some(call => call.includes('route'))).toBe(false)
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
  const reached = await reachFromWsl(`http://127.0.0.1:${String(await listen(upstream))}`, shell({ mode: 'nat', route: 'default via 127.0.0.1 dev eth0\n', reachable: ['127.0.0.1'] }),
    { start: noTunnel, interfaces: none })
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
})

it('reads the gateway and the adapter of the eth0 network from the reported outputs, whatever surrounds them', async () => {
  const calls: string[] = []
  const failure = await reachFromWsl('http://127.0.0.1:7890',
    shell({ mode: 'nat', route: ROUTE, address: ADDRESS }, calls),
    { start: noTunnel, interfaces: () => ADAPTERS }).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(WslProxyError)
  const { detail } = failure as WslProxyError
  expect(detail).toContain('default route: default via 172.31.176.1 dev eth0')
  expect(detail).toContain('eth0: 172.31.183.214/20')
  expect(detail).toContain('Tailscale=100.101.102.103')
  // This computer has no such address, so listening on the gateway fails here and is reported.
  expect(detail).toContain('172.31.176.1: listen')
  expect(detail).not.toContain('100.101.102.103:')
  expect(detail).toContain('tunnel: The tunnel process ended with code 127. python3: not found')
  expect(calls).toContain('ip -4 route show default')
  expect(calls.join()).not.toContain('$')
})

it.each(['http', 'socks5h'])('finds the tunnel of a %s proxy with a single write, since Windows drops an answer that later bytes cross', async (protocol) => {
  const reached = await reachFromWsl(`${protocol}://127.0.0.1:9`, shell({ mode: 'nat' }, [], slowly), { start: resetting, interfaces: none })
  expect(new URL(reached.env['http_proxy'] ?? '').protocol).toBe(`${protocol}:`)
  await reached.close()
})

it('takes the adapter of the eth0 network when there is no default route', async () => {
  const upstream = createHttpServer((_req, res) => { res.end() })
  const reached = await reachFromWsl(`http://127.0.0.1:${String(await listen(upstream))}`,
    shell({ mode: 'nat', address: '2: eth0 inet 127.0.0.9/8 scope global eth0\n', reachable: ['127.0.0.1'] }),
    { start: noTunnel, interfaces: () => ({ 'vEthernet (other name)': adapter('127.0.0.1') }) })
  expect(new URL(reached.env['http_proxy'] ?? '').hostname).toBe('127.0.0.1')
  await reached.close()
})

it('tries the tunnel over the process streams before any listener on the WSL address', async () => {
  const upstream = createHttpServer((_req, res) => { res.end('package'.repeat(100_000)) })
  const calls: string[] = []
  const interfaces = vi.fn(() => ADAPTERS)
  // Also a WSL that could connect to Windows gets the tunnel: it makes Windows ask the person nothing.
  const reached = await reachFromWsl(`http://127.0.0.1:${String(await listen(upstream))}`,
    shell({ mode: 'nat', route: ROUTE, address: ADDRESS, reachable: ['172.31.176.1'] }, calls), { start, interfaces })
  expect(interfaces).not.toHaveBeenCalled()
  expect(calls.some(call => call.includes('route'))).toBe(false)
  // `wsl.exe` gets each argument as it is only when it holds nothing the quoting on the way changes.
  expect(calls.join()).not.toMatch(/[$\\"]/u)
  const relay = new URL(reached.env['http_proxy'] ?? '')
  expect(relay.hostname).toBe('127.0.0.1')
  const authorization = `Basic ${Buffer.from(`${relay.username}:${relay.password}`).toString('base64')}`
  const download = () => new Promise<number>((resolve, reject) => {
    const headers = { 'proxy-authorization': authorization }
    request({ host: '127.0.0.1', port: Number(relay.port), path: 'http://archive.invalid/x', headers, agent: false }, (response) => {
      let length = 0
      response.on('data', (chunk: Buffer) => { length += chunk.length })
      response.on('end', () => { resolve(length) })
    }).on('error', reject).end()
  })
  expect(await Promise.all([download(), download()])).toEqual([700_000, 700_000])
  await reached.close()
  await expect.poll(() => new Promise<boolean>((resolve) => {
    connect(Number(relay.port), '127.0.0.1', () => { resolve(true) }).once('error', () => { resolve(false) })
  })).toBe(false)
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
  const reached = await reachFromWsl(`socks5h://127.0.0.1:${String(await listen(upstream))}`, shell({ mode: 'nat', route: 'default via 127.0.0.1 dev eth0\n', reachable: ['127.0.0.1'] }),
    { start: noTunnel, interfaces: none })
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

it('listens on the WSL address when the tunnel starts but carries nothing', async () => {
  // Stands for a `wsl.exe` that does not pass the bytes on: the port accepts and answers no request.
  const deaf = () => spawn(process.execPath, ['-e', `const server = require('net').createServer(socket => socket.destroy())
    server.listen(0, '127.0.0.1', () => process.stdout.write('ORSUS-TUNNEL ' + server.address().port + '\\n'))
    process.stdin.on('end', () => process.exit()).resume()`], { stdio: ['pipe', 'pipe', 'ignore'] })
  const upstream = createHttpServer((_req, res) => { res.end() })
  const calls: string[] = []
  const reached = await reachFromWsl(`http://127.0.0.1:${String(await listen(upstream))}`,
    shell({ mode: 'nat', route: 'default via 127.0.0.1 dev eth0\n', reachable: ['127.0.0.1'] }, calls),
    { start: deaf, interfaces: none })
  expect(calls).toContain('ip -4 route show default')
  await reached.close()
})

it('carries a SOCKS proxy through the tunnel', async () => {
  const upstream = createServer((socket) => { socket.once('data', () => { socket.write(Buffer.from([5, 0])) }) })
  const calls: string[] = []
  const reached = await reachFromWsl(`socks5h://127.0.0.1:${String(await listen(upstream))}`,
    shell({ mode: 'nat' }, calls), { start, interfaces: none })
  expect(calls.some(call => call.includes('route'))).toBe(false)
  await reached.close()
})

it('stops at a setup that was cancelled instead of trying other ways', async () => {
  const silent = () => spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'pipe', 'ignore'] })
  const cancel = new AbortController()
  cancel.abort(new Error('cancelled by the person'))
  const calls: string[] = []
  await expect(reachFromWsl('http://127.0.0.1:7890', shell({ mode: 'nat' }, calls),
    { start: silent, interfaces: none, signal: cancel.signal })).rejects.toThrow('cancelled by the person')
  expect(calls.some(call => call.includes('route'))).toBe(false)
})

it('says what the tunnel wrote to its error output, without sign-in data', async () => {
  const failed = await openWslTunnel(crashing(), 9, new AbortController().signal).catch((error: unknown) => String(error))
  expect(failed).toContain('OSError: [Errno 98] Address already in use')
  expect(failed).toContain('proxy http://127.0.0.1:9')
  expect(failed).not.toContain('s3cret')
  expect(failed).not.toContain('wsl: notice')
})
