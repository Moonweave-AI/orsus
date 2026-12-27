/** One set of behaviours for the proxy, PAC file and VPN of a macOS, Windows or Linux PC, with local stand-ins. */
import { createServer as createHttpServer, request } from 'node:http'
import { connect, createServer, Socket, type AddressInfo, type Server } from 'node:net'
import type { NetworkInterfaceInfo } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { HostRoute, readSystemProxy } from '../src/host-route.ts'
import { singlePacProxy, readPacFile } from '@moonweaveai/orsus-http-proxy'
import { bootEgressHarness, startLoopbackHttpUpstream } from './support/harness.ts'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

interface Settings { http?: number; socks?: number; pac?: string; except?: string }

/** What each operating system's settings command prints for the same choice. */
const OUTPUT = {
  darwin: ({ http, socks, pac, except }: Settings): string => [
    '<dictionary> {',
    ...except === undefined ? [] : ['  ExceptionsList : <array> {', `    0 : ${except}`, '  }'],
    ...http === undefined ? [] : ['  HTTPSEnable : 1', '  HTTPSProxy : 127.0.0.1', `  HTTPSPort : ${http}`],
    ...socks === undefined ? [] : ['  SOCKSEnable : 1', '  SOCKSProxy : 127.0.0.1', `  SOCKSPort : ${socks}`],
    ...pac === undefined ? [] : ['  ProxyAutoConfigEnable : 1', `  ProxyAutoConfigURLString : ${pac}`],
    '}',
  ].join('\n'),
  win32: ({ http, socks, pac, except }: Settings): string => [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    `    ProxyEnable    REG_DWORD    0x${http === undefined && socks === undefined ? 0 : 1}`,
    ...http === undefined ? [] : [`    ProxyServer    REG_SZ    127.0.0.1:${http}`],
    ...socks === undefined ? [] : [`    ProxyServer    REG_SZ    socks=127.0.0.1:${socks}`],
    ...pac === undefined ? [] : [`    AutoConfigURL    REG_SZ    ${pac}`],
    ...except === undefined ? [] : [`    ProxyOverride    REG_SZ    ${except};<local>`],
  ].join('\r\n'),
  linux: ({ http, socks, pac, except }: Settings): string => [
    `org.gnome.system.proxy mode '${pac !== undefined ? 'auto' : http === undefined && socks === undefined ? 'none' : 'manual'}'`,
    ...pac === undefined ? [] : [`org.gnome.system.proxy autoconfig-url '${pac}'`],
    ...except === undefined ? [] : [`org.gnome.system.proxy ignore-hosts ['${except}']`],
    ...http === undefined ? [] : ["org.gnome.system.proxy.https host '127.0.0.1'", `org.gnome.system.proxy.https port ${http}`],
    ...socks === undefined ? [] : ["org.gnome.system.proxy.socks host '127.0.0.1'", `org.gnome.system.proxy.socks port ${socks}`],
  ].join('\n'),
}

async function listen(server: Server): Promise<number> {
  const peers = new Set<Socket>()
  server.on('connection', (socket) => { peers.add(socket) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => {
    for (const peer of peers) peer.destroy()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/** A SOCKS5 proxy that records the requested name and then echoes. */
async function socksProxy(names: string[]): Promise<number> {
  return await listen(createServer((socket) => {
    socket.once('data', () => {
      socket.write(Buffer.from([5, 0]))
      socket.once('data', (ask: Buffer) => {
        const host = ask[3] === 1 ? [...ask.subarray(4, 8)].join('.')
          : ask[3] === 4 ? ask.subarray(4, 20).toString('hex') : ask.subarray(5, 5 + (ask[4] ?? 0)).toString()
        names.push(host + ':' + String(ask.readUInt16BE(ask.length - 2)))
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
        socket.pipe(socket)
      })
    })
  }))
}

const source = new URL('https://allowed.example/path')
const never = new AbortController().signal

async function roundTrip(route: HostRoute, address = '93.184.216.34'): Promise<string | undefined> {
  const client = new Socket()
  cleanup.push(() => client.destroy())
  const tunnel = await route.tunnel(source, address, client, never, 1000)
  if (tunnel === undefined) return undefined
  cleanup.push(() => tunnel.destroy())
  return await new Promise((resolve) => {
    tunnel.once('data', (chunk: Buffer) => { resolve(chunk.toString()) })
    tunnel.write('hello')
  })
}

describe.each(['darwin', 'win32', 'linux'] as const)('the proxy settings of %s', (platform) => {
  const routeFor = (settings: () => Settings, pac?: string): HostRoute => new HostRoute(
    {}, () => readSystemProxy(platform, async () => OUTPUT[platform](settings())), async () => pac ?? '',
  )

  it('follows a proxy that is switched on, stopped and switched off', async () => {
    let settings: Settings = {}
    const route = routeFor(() => settings)
    expect(await route.inspect()).toEqual({ via: 'direct' })
    const proxy = createServer()
    settings = { http: await listen(proxy) }
    expect(await route.inspect()).toEqual({ via: 'proxy' })
    await new Promise((resolve) => { proxy.close(resolve) })
    expect(await route.inspect()).toEqual({ via: 'proxy', problem: 'proxy-unreachable' })
    settings = {}
    expect(await route.inspect()).toEqual({ via: 'direct' })
  })

  it('sends the checked address to a SOCKS-only proxy and honors the exceptions list', async () => {
    const names: string[] = []
    let settings: Settings = { socks: await socksProxy(names) }
    const route = routeFor(() => settings)
    expect(await roundTrip(route)).toBe('hello')
    // A name here would let the proxy's own lookup lead to a private address.
    expect(names).toEqual(['93.184.216.34:443'])
    expect(await roundTrip(route, '2606:4700::1111')).toBe('hello')
    expect(names[1]).toBe('26064700000000000000000000001111:443')
    // Only the VPN can translate its stand-in address, so the name is sent.
    expect(await roundTrip(route, '198.18.0.7')).toBe('hello')
    expect(names[2]).toBe('allowed.example:443')
    settings = { ...settings, except: 'allowed.example' }
    expect(await roundTrip(route)).toBeUndefined()
    expect(names).toHaveLength(3)
  })

  it('sends the public name to an HTTP proxy when DNS returned a VPN stand-in address', async () => {
    const targets: string[] = []
    const proxy = createHttpServer()
    proxy.on('connect', (req, socket) => {
      targets.push(req.url ?? '')
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(socket)
    })
    const settings: Settings = { http: await listen(proxy) }
    const route = routeFor(() => settings)
    expect(await roundTrip(route, '93.184.216.34')).toBe('hello')
    expect(await roundTrip(route, '198.18.0.7')).toBe('hello')
    expect(targets).toEqual(['93.184.216.34:443', 'allowed.example:443'])
  })

  it('follows a PAC file that names one proxy and says when a file needs its script', async () => {
    const names: string[] = []
    const port = await socksProxy(names)
    const settings = { pac: 'http://127.0.0.1:1/proxy.pac' }
    const simple = `function FindProxyForURL(url, host) { return "SOCKS5 127.0.0.1:${port}; DIRECT" }`
    expect(await roundTrip(routeFor(() => settings, simple))).toBe('hello')
    expect(names).toEqual(['93.184.216.34:443'])
    const two = 'function FindProxyForURL(u, h) { return h ? "PROXY a.example:1" : "PROXY b.example:2" }'
    expect(await routeFor(() => settings, two).inspect()).toEqual({ via: 'proxy', problem: 'pac-unsupported' })
  })
})

it('reads the one proxy of common PAC files and reads the file from its address', async () => {
  expect(singlePacProxy('var proxy = "PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:7890"; return proxy;')).toBe('http://127.0.0.1:7890')
  expect(singlePacProxy('return "DIRECT";')).toBe('direct')
  expect(singlePacProxy('return choose(host);')).toBeUndefined()
  const server = createHttpServer((_req, res) => { res.end('return "DIRECT"') })
  expect(await readPacFile(`http://127.0.0.1:${await listen(server)}/p.pac`)).toBe('return "DIRECT"')
})

const tunnelInterface = (): Record<string, NetworkInterfaceInfo[]> => ({
  utun4: [{ address: '198.18.0.1', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: null }],
})

describe.each(['darwin', 'win32', 'linux'] as const)('a VPN in fake IP mode on %s', (platform) => {
  it('stays refused until the person allows it, and is refused again after withdrawal', async () => {
    const upstream = await startLoopbackHttpUpstream()
    cleanup.push(() => upstream.close())
    const answers: Record<string, readonly string[]> = {
      'allowed.example': ['198.18.0.7'],
      'mixed.example': ['198.18.0.7', '93.184.216.34'],
      'home.example': ['192.168.1.1'],
      'printer.local': ['198.18.0.8'],
    }
    const media = new MemoryStorageMedia()
    const options = {
      media,
      network: { platform, query: async () => OUTPUT[platform]({}), interfaces: tunnelInterface },
      dnsResolver: async (host: string) => answers[host] ?? [],
      connectAddress: () => connect(upstream.port, '127.0.0.1'),
    }
    const environmentId = EnvironmentId('vpn')
    const attach = async () => {
      const harness = await bootEgressHarness(options)
      cleanup.push(() => harness.dispose())
      const { egress } = harness.ctx
      await egress.attach({ environmentId, networkName: 'n', agentId: 'a', policy: { posture: 'balanced', allow: Object.keys(answers) } })
      return { harness, egress }
    }
    const get = (path: string): Promise<number | undefined> => new Promise((resolve, reject) => {
      request({ socketPath: path, path: 'http://allowed.example/', headers: { host: 'allowed.example' } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      }).once('error', reject).end()
    })

    const first = await attach()
    const proxyPath = () => first.egress.getForwardProxyAddress(environmentId)!.socketPath
    expect(await first.egress.networkStatus()).toEqual({ route: 'vpn', vpnConsent: false })
    await expect(first.egress.resolveDns(environmentId, 'allowed.example')).rejects.toMatchObject({ code: 'EGRESS_VPN_CONSENT_REQUIRED' })
    expect(await get(proxyPath())).toBe(403)
    expect(await first.egress.networkStatus()).toEqual({ route: 'none', cause: 'vpn-consent', vpnConsent: false })

    await first.egress.setVpnConsent(true)
    expect(await first.egress.resolveDns(environmentId, 'allowed.example')).toEqual(['198.18.0.7'])
    expect(await get(proxyPath())).toBe(200)
    expect(await first.egress.networkStatus()).toEqual({ route: 'vpn', vpnConsent: true })
    for (const host of ['mixed.example', 'home.example', 'printer.local']) {
      await expect(first.egress.resolveDns(environmentId, host)).rejects.toMatchObject({ code: 'EGRESS_DENIED' })
    }
    expect(first.egress.evaluateDomain(environmentId, '198.18.0.7')).toMatchObject({ allowed: false })
    await first.harness.ctx.fiber.dispose()

    const again = await attach()
    expect((await again.egress.networkStatus()).vpnConsent).toBe(true)
    await again.egress.setVpnConsent(false)
    await expect(again.egress.resolveDns(environmentId, 'allowed.example')).rejects.toMatchObject({ code: 'EGRESS_VPN_CONSENT_REQUIRED' })
  })
})

it('says that there is no connection when only loopback is up', async () => {
  const harness = await bootEgressHarness({ network: { platform: 'linux', query: async () => '', interfaces: () => ({}) } })
  cleanup.push(() => harness.dispose())
  expect(await harness.ctx.egress.networkStatus()).toEqual({ route: 'none', cause: 'offline', vpnConsent: false })
})
