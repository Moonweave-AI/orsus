/**
 * A network where only the proxy can look names up: with the person's permission a public name goes to the proxy by
 * name; without it, and for names of the home or company network, nothing is sent. Runs on the real listener of each
 * system (a named pipe on Windows).
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { Config, resolveEgressSpec } from '../src/config.ts'
import { startForwardProxy } from '../src/forward-proxy.ts'
import { HostRoute } from '../src/host-route.ts'
import { isPublicName } from '../src/policy.ts'
import { environmentSocketPaths, prepareSocketDirectory } from '../src/sockets.ts'

it('tells public names from names of the home or company network', () => {
  expect(isPublicName('site.example.com')).toBe(true)
  for (const host of ['localhost', 'a.localhost', 'nas', 'printer.local', 'db.internal', 'tv.lan', 'x.home.arpa', '10.0.0.1', '::1']) {
    expect(isPublicName(host), host).toBe(false)
  }
})

it('sends an unresolvable public name to the proxy only with permission', async () => {
  const targets: string[] = []
  const upstream = createServer()
  upstream.on('connect', (req, socket) => {
    targets.push(req.url ?? '')
    socket.write('HTTP/1.1 200 OK\r\n\r\n')
    socket.once('data', () => { socket.end('HTTP/1.1 200 OK\r\ncontent-length: 4\r\nconnection: close\r\n\r\nsite') })
  })
  await new Promise<void>((resolve) => { upstream.listen(0, '127.0.0.1', resolve) })
  const root = await mkdtemp(join(tmpdir(), 'n-'))
  const paths = environmentSocketPaths(root, 'env-names')
  await prepareSocketDirectory(root, paths.directory)
  let allowed = false
  let routed = true
  const seen: string[] = []
  const address = `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}`
  const route = new HostRoute({}, async () => routed ? { HTTP_PROXY: address } : {})
  const proxy = await startForwardProxy({
    environmentId: EnvironmentId('env-names'),
    spec: resolveEgressSpec(Config({ socketRoot: root }), { runtimeDir: undefined, tmpDir: tmpdir(), uid: process.geteuid?.() }),
    socketPath: paths.proxy,
    readAgentId: () => 'agent',
    evaluateDomain: host => ({ allowed: true, host, message: 'allowed', effectivePosture: 'balanced', tainted: false, reasonCode: 'allowed-balanced' }),
    recordAudit: () => {},
    resolveHost: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) },
    route,
    vpn: { allowed: () => allowed, seen: (answers) => { seen.push(answers) } },
  })
  onTestFinished(async () => {
    await proxy.close()
    upstream.closeAllConnections()
    upstream.close()
    await rm(root, { recursive: true, force: true })
  })
  const get = (host: string) => new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const req = request({ socketPath: paths.proxy, path: `http://${host}/`, headers: { host }, agent: false }, (res) => {
      let body = ''
      res.on('data', (chunk: Buffer) => { body += chunk.toString() })
      res.on('end', () => { resolve({ status: res.statusCode, body }) })
    })
    req.on('error', reject)
    req.end()
  })

  const refused = await get('site.example.com')
  expect(refused.status).toBe(403)
  expect(refused.body).toContain('EGRESS_VPN_CONSENT_REQUIRED')
  expect(seen).toEqual(['unresolved'])
  expect(targets).toEqual([])

  allowed = true
  expect(await get('site.example.com')).toEqual({ status: 200, body: 'site' })
  expect(targets).toEqual(['site.example.com:80'])

  for (const host of ['printer.local', 'nas', 'router.home.arpa']) expect((await get(host)).status).toBe(502)
  routed = false
  expect((await get('site.example.com')).status).toBe(502)
  expect(targets).toHaveLength(1)
})
