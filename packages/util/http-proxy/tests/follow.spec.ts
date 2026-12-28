/** The system proxy is followed while the process runs: switched on, changed to SOCKS or PAC, and off again. */
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installProxyFromEnvironment, proxyEnvironmentForChild, proxyRouteFor, refreshProxyRoute,
} from '../src/index.ts'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

async function listen(server: Server): Promise<number> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => { sockets.add(socket) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => { for (const socket of sockets) socket.destroy(); server.close() })
  return (server.address() as AddressInfo).port
}

/** A SOCKS5 proxy that records the requested name and connects every destination to `port`. */
async function socksProxy(names: string[], port: number): Promise<number> {
  return await listen(createTcpServer((client) => {
    client.once('data', () => {
      client.write(Buffer.from([5, 0]))
      client.once('data', (request) => {
        names.push(request.subarray(5, 5 + (request[4] ?? 0)).toString())
        const upstream = connect(port, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
          client.pipe(upstream).pipe(client)
        })
        upstream.on('error', () => { client.destroy() })
        client.on('close', () => { upstream.destroy() })
      })
    })
  }))
}

describe.each(['darwin', 'win32', 'linux'] as const)('the followed system proxy of %s', (platform) => {
  const output = (settings: { http?: number; socks?: number; pac?: boolean }): string => {
    if (platform === 'darwin') {
      return [
        '<dictionary> {',
        ...(settings.http === undefined ? [] : ['  HTTPEnable : 1', '  HTTPProxy : 127.0.0.1', `  HTTPPort : ${String(settings.http)}`]),
        ...(settings.socks === undefined ? [] : ['  SOCKSEnable : 1', '  SOCKSProxy : 127.0.0.1', `  SOCKSPort : ${String(settings.socks)}`]),
        ...(settings.pac ? ['  ProxyAutoConfigEnable : 1', '  ProxyAutoConfigURLString : http://pac.invalid/p'] : []),
        '}',
      ].join('\n')
    }
    if (platform === 'win32') {
      const server = settings.http !== undefined ? `127.0.0.1:${String(settings.http)}`
        : settings.socks !== undefined ? `socks=127.0.0.1:${String(settings.socks)}` : undefined
      return [
        ...(server === undefined ? [] : ['    ProxyEnable    REG_DWORD    0x1', `    ProxyServer    REG_SZ    ${server}`]),
        ...(settings.pac ? ['    AutoConfigURL    REG_SZ    http://pac.invalid/p'] : []),
      ].join('\r\n')
    }
    const port = settings.http ?? settings.socks
    return [
      `org.gnome.system.proxy mode '${settings.pac ? 'auto' : port === undefined ? 'none' : 'manual'}'`,
      ...(settings.pac ? ["org.gnome.system.proxy autoconfig-url 'http://pac.invalid/p'"] : []),
      ...(settings.http === undefined ? [] : ["org.gnome.system.proxy.http host '127.0.0.1'", `org.gnome.system.proxy.http port ${String(settings.http)}`]),
      ...(settings.socks === undefined ? [] : ["org.gnome.system.proxy.socks host '127.0.0.1'", `org.gnome.system.proxy.socks port ${String(settings.socks)}`]),
    ].join('\n')
  }

  it('routes each request by the setting of that moment', async () => {
    const seen: string[] = []
    const http = await listen(createServer((req, res) => { seen.push(req.url ?? ''); res.end('proxied') }))
    const origin = await listen(createServer((_req, res) => { res.end('origin') }))
    const names: string[] = []
    const socks = await socksProxy(names, origin)
    let settings: Parameters<typeof output>[0] = {}
    let pac = ''
    const dispose = await installProxyFromEnvironment(
      { systemProxy: true, get: () => undefined }, () => {},
      { platform, query: async () => output(settings), readPac: async () => pac, freshMs: 0 },
    )
    cleanup.push(dispose)
    const url = new URL('http://site.invalid/a')
    const read = async (): Promise<string> => {
      // A reading already under way serves the request; let it end before the changed setting is asked for.
      await new Promise(setImmediate)
      return await (await fetch(url)).text()
    }

    await refreshProxyRoute()
    expect(proxyRouteFor(url)).toEqual({ proxied: false })
    expect(proxyEnvironmentForChild()).toMatchObject({ HTTP_PROXY: undefined, https_proxy: undefined })

    settings = { http }
    expect(await read()).toBe('proxied')
    expect(seen).toEqual(['http://site.invalid/a'])
    expect(proxyEnvironmentForChild()).toMatchObject({ HTTP_PROXY: `http://127.0.0.1:${String(http)}`, NODE_USE_ENV_PROXY: '1' })

    settings = { socks }
    expect(await read()).toBe('origin')
    expect(names).toEqual(['site.invalid'])
    expect(proxyEnvironmentForChild()).not.toHaveProperty('NODE_USE_ENV_PROXY')
    // The settings name no exception, yet a child must reach this computer's own services directly.
    expect(proxyEnvironmentForChild()['NO_PROXY']).toContain('127.0.0.1')

    settings = { pac: true }
    pac = `function FindProxyForURL() { return "PROXY 127.0.0.1:${String(http)}" }`
    expect(await read()).toBe('proxied')

    settings = {}
    await expect(read()).rejects.toThrow('fetch failed')
  })
})

it('leaves a proxy named by the environment in force and never reads the system', async () => {
  const seen: string[] = []
  const http = await listen(createServer((req, res) => { seen.push(req.url ?? ''); res.end('given') }))
  let queried = 0
  const dispose = await installProxyFromEnvironment(
    { systemProxy: false, get: name => name === 'HTTP_PROXY' ? { value: `http://127.0.0.1:${String(http)}` } : undefined },
    () => {}, { query: async () => { queried += 1; return '' } },
  )
  cleanup.push(dispose)
  expect(await (await fetch('http://site.invalid/b')).text()).toBe('given')
  expect(queried).toBe(0)
})
