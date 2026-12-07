import { readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import {
  bootEgressHarness,
  MemoryCredentials,
  parseErrorPayload,
  startLoopbackHttpsUpstream,
  type BootedEgressHarness,
  type LoopbackHttpsUpstream,
} from './support/harness.ts'

interface Reply { readonly statusCode: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }

async function send(
  target: { readonly socketPath: string },
  path: string,
  options: { method?: string; headers?: Record<string, string | string[]>; body?: string } = {},
): Promise<Reply> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath: target.socketPath, path, method: options.method ?? 'GET', headers: { ...(options.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(options.body)) }), ...options.headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, headers: { ...res.headers }, body: Buffer.concat(chunks).toString('utf8') })
      })
      res.on('aborted', () => { reject(new Error('response aborted')) })
    })
    req.on('error', (error) => { reject(new Error(`${options.method ?? 'GET'} ${path}: ${error.message}`)) })
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

const SECRET = 'sec ret+/=value'

describe('credential gateway hardening', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(
    upstream: LoopbackHttpsUpstream,
    config: Record<string, unknown> = {},
    secrets: Record<string, string> = { API_SECRET: SECRET },
  ): Promise<BootedEgressHarness> {
    const harness = await bootEgressHarness({
      secrets,
      upstreamCaPems: [upstream.cert.certPem],
      routes: new Map([['api.upstream.test:443', upstream.port], ['api.upstream.test:8443', upstream.port]]),
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 400,
        services: {
          svc: {
            upstream: 'https://api.upstream.test/v1',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['agent-1'],
          },
          qsvc: {
            upstream: 'https://api.upstream.test/q',
            credentialRef: 'API_SECRET',
            inject: { kind: 'query', param: 'Api_Key' },
            allowedAgents: ['agent-1'],
          },
          bsvc: {
            upstream: 'https://api.upstream.test/b',
            credentialRef: 'API_SECRET',
            inject: { kind: 'basic', username: 'u' },
            allowedAgents: ['agent-1'],
            allowWriteWhenTainted: true,
          },
          rsvc: {
            upstream: 'https://api.upstream.test',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['agent-1'],
          },
          psvc: {
            upstream: 'https://api.upstream.test:8443/p',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['agent-1'],
          },
          ungranted: {
            upstream: 'https://api.upstream.test/u',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['someone-else'],
          },
        },
        ...config,
      },
    })
    cleanups.push(() => harness.dispose())
    return harness
  }

  async function attach(harness: BootedEgressHarness, id: string, posture: 'balanced' | 'strict' | 'disabled' = 'balanced') {
    const environmentId = EnvironmentId(id)
    const attachment = await harness.ctx.egress.attach({
      environmentId,
      networkName: `net-${id}`,
      policy: { posture },
      agentId: 'agent-1',
    })
    cleanups.push(() => attachment.release())
    return { environmentId, attachment, address: harness.ctx.egress.getGatewayAddress(environmentId)! }
  }

  it('rejects traversal, encoded separators, backslashes, malformed escapes, and invalid service names', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { address } = await attach(harness, 'env-routes')
    for (const path of [
      '/svc/%2e%2e/secret', '/svc/%2E%2E', '/svc/a%2fb', '/svc/a%5cb', '/svc/%zz', '/svc/a\\b', '/svc/%00', '/Bad.Name/x', '/', '/_git/x', '/_git/credential',
    ]) {
      const reply = await send(address, path)
      expect(reply.statusCode, path).toBe(400)
      expect(parseErrorPayload(reply.body).error.code).toBe('EGRESS_INPUT_INVALID')
    }
    expect(upstream.requests).toHaveLength(0)
  })

  it('strips caller authorization, replaces injected names case-insensitively, and redacts echoed secrets', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'], (_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'x-echo-raw': `v=${SECRET}`,
        'x-echo-url': `v=${encodeURIComponent(SECRET)}`,
        'x-echo-b64': Buffer.from(SECRET).toString('base64'),
        'set-cookie': [`a=${SECRET}`, 'b=ok'],
        connection: 'keep-alive',
      })
      res.end('done')
    })
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { address, attachment } = await attach(harness, 'env-inject')

    const header = await send(address, '/svc/items', {
      headers: { authorization: 'Bearer spoof', 'x-api-key': 'spoof', 'x-keep': 'k' },
    })
    expect(header.statusCode).toBe(200)
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined()
    expect(upstream.requests[0]?.headers['x-api-key']).toBe(SECRET)
    expect(upstream.requests[0]?.headers['x-keep']).toBe('k')
    expect(header.headers['x-echo-raw']).toBe('v=[redacted]')
    expect(header.headers['x-echo-url']).toBe('v=[redacted]')
    expect(header.headers['x-echo-b64']).toBe('[redacted]')
    expect(header.headers['set-cookie']).toEqual(['a=[redacted]', 'b=ok'])
    expect(JSON.stringify(header)).not.toContain(SECRET)

    const query = await send(address, '/qsvc/x?API_KEY=spoof&api_key=spoof2&n=1', { headers: { authorization: 'Basic spoof' } })
    expect(query.statusCode).toBe(200)
    const forwarded = new URL(upstream.requests[1]!.url, 'https://x.test')
    expect(forwarded.searchParams.getAll('Api_Key')).toEqual([SECRET])
    expect([...forwarded.searchParams.keys()].filter(key => key.toLowerCase() === 'api_key')).toHaveLength(1)
    expect(upstream.requests[1]?.headers.authorization).toBeUndefined()

    const basic = await send(address, '/bsvc', { headers: { authorization: 'Basic spoof' } })
    expect(basic.statusCode).toBe(200)
    expect(upstream.requests[2]?.headers.authorization).toBe(`Basic ${Buffer.from(`u:${SECRET}`).toString('base64')}`)
    expect(upstream.requests[2]?.url).toBe('/b')
    expect(attachment.env.CANTILUNE_GATEWAY_TOKEN).toBeUndefined()
    expect(attachment.env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(attachment.env.GIT_CONFIG_PARAMETERS).toBeUndefined()
    expect(attachment.env.GIT_CREDENTIAL_HELPER).toBeUndefined()
    expect(JSON.stringify(attachment.env)).not.toContain(SECRET)
  })

  it('refuses ungranted services, disabled posture, missing credentials, and credentialed writes while tainted', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream, {}, { API_SECRET: SECRET })
    const { address, environmentId } = await attach(harness, 'env-deny')

    const ungranted = await send(address, '/ungranted/x')
    expect(ungranted.statusCode).toBe(403)

    harness.ctx.egress.setTainted(environmentId, true, 'test')
    const taintedWrite = await send(address, '/svc/x', { method: 'POST', body: '{}' })
    expect(taintedWrite.statusCode).toBe(403)
    const taintedRead = await send(address, '/svc/x')
    expect(taintedRead.statusCode).toBe(200)
    const allowedWrite = await send(address, '/bsvc/x', { method: 'POST', body: '{}' })
    expect(allowedWrite.statusCode).toBe(200)
    harness.ctx.egress.setTainted(environmentId, false)

    await harness.ctx.credentials.unset(credentialRef('API_SECRET'))
    const missing = await send(address, '/svc/x')
    expect(missing.statusCode).toBe(403)

    await harness.ctx.egress.setPolicy(environmentId, { agentId: 'agent-1', posture: 'disabled' })
    const disabled = await send(address, '/svc/x')
    expect(disabled.statusCode).toBe(403)
    expect(parseErrorPayload(disabled.body).error.message).toContain('disabled')
  })

  it('opens no listener except Unix sockets in the environment directory and unlinks them on release', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: true } })
    cleanups.push(() => harness.dispose())
    const open = (kind: string): number => process.getActiveResourcesInfo().filter(name => name === kind).length
    const before = { tcp: open('TCPServerWrap'), udp: open('UDPWrap'), pipe: open('PipeWrap') }
    const attachment = await harness.ctx.egress.attach({ environmentId: EnvironmentId('env-sockets'), networkName: 'net-sockets', policy: { posture: 'balanced' } })
    const address = harness.ctx.egress.getGatewayAddress(EnvironmentId('env-sockets'))!
    const directory = dirname(address.socketPath)
    expect((await readdir(directory)).sort()).toEqual(['d.sock', 'g.sock', 'p.sock'])
    // The attachment adds one Unix server per socket and no TCP server or UDP socket.
    expect(open('TCPServerWrap')).toBe(before.tcp)
    expect(open('UDPWrap')).toBe(before.udp)
    expect(open('PipeWrap')).toBe(before.pipe + 3)
    expect(attachment.mounts).toEqual([{ source: directory, target: '/run/cantilune-egress', readOnly: true }])
    expect(attachment.relays).toEqual([
      { kind: 'tcp', port: 3128, socket: '/run/cantilune-egress/p.sock' },
      { kind: 'tcp', port: 8123, socket: '/run/cantilune-egress/g.sock' },
      { kind: 'dns', port: 5353, socket: '/run/cantilune-egress/d.sock' },
    ])
    expect(attachment.env.CANTILUNE_GATEWAY_URL).toBe('http://gateway.cantilune.internal:8123')
    expect(attachment.env.HTTPS_PROXY).toBe('http://127.0.0.1:3128')
    expect(attachment.env.CANTILUNE_DNS_SERVER).toBe('127.0.0.1:5353')
    expect(attachment.extraHosts).toEqual(['gateway.cantilune.internal:127.0.0.1'])
    await attachment.release()
    expect(open('PipeWrap')).toBe(before.pipe)
    expect(await readdir(dirname(directory))).toEqual([])
  })

  it('answers 502 without upstream detail, 504 on timeout, and aborts upstream work when the client leaves or the gateway closes', async () => {
    let hold = false
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'], (req, res) => {
      if (req.url?.endsWith('/cut')) {
        res.writeHead(200, { 'content-length': '100' })
        res.write('partial')
        setTimeout(() => { req.socket.destroy() }, 20)
        return
      }
      if (req.url?.endsWith('/stall')) {
        res.writeHead(200)
        res.write('first')
        return
      }
      if (hold || req.url?.endsWith('/hang')) return
      res.end('ok')
    })
    cleanups.push(() => upstream.close())

    const untrusted = await boot(upstream)
    const { address, attachment: upAttachment } = await attach(untrusted, 'env-up')
    expect((await send(address, '/svc/hang')).statusCode).toBe(504)
    await expect(send(address, '/svc/cut')).rejects.toThrow()
    await expect(send(address, '/svc/stall')).rejects.toThrow()

    const noCa = await bootEgressHarness({
      secrets: { API_SECRET: SECRET },
      routes: new Map([['api.upstream.test:443', upstream.port]]),
      config: {
        dnsForwarderEnabled: false,
        services: { svc: { upstream: 'https://api.upstream.test/v1', credentialRef: 'API_SECRET', inject: { kind: 'header', name: 'X-Api-Key' }, allowedAgents: ['agent-1'] } },
      },
    })
    cleanups.push(() => noCa.dispose())
    const noCaAddress = (await attach(noCa, 'env-noca')).address
    const untrustedReply = await send(noCaAddress, '/svc/x')
    expect(untrustedReply.statusCode).toBe(502)
    expect(untrustedReply.body).not.toMatch(/certificate|SELF_SIGNED|UNABLE_TO/i)

    // A client that disconnects mid-request releases the upstream request; closing then completes promptly.
    hold = true
    await new Promise<void>((resolve) => {
      const req = httpRequest({ socketPath: address.socketPath, path: '/svc/slow', method: 'GET' })
      req.on('error', () => { resolve() })
      req.end()
      setTimeout(() => { req.destroy() }, 60)
    })
    const hanging = send(address, '/svc/hang-again').then(() => 'replied', () => 'dropped')
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    await upAttachment.release()
    expect(await hanging).toBe('dropped')
    expect(untrusted.ctx.egress.getGatewayAddress(EnvironmentId('env-up'))).toBeUndefined()
  })

  it('stops a request whose credential lookup finishes after the gateway began closing', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { address, attachment } = await attach(harness, 'env-closing')
    const credentials = harness.ctx.credentials
    if (!(credentials instanceof MemoryCredentials)) throw new Error('expected the in-memory credential provider')
    let open!: () => void
    credentials.gate = new Promise<void>((resolve) => { open = resolve })
    const pending = send(address, '/svc/x').then(() => 'replied', () => 'dropped')
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const releasing = attachment.release()
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    open()
    await releasing
    expect(await pending).toBe('dropped')
    expect(upstream.requests).toHaveLength(0)
  })

  it('forwards to root and explicit-port upstreams and dials without the test connector', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test', 'localhost'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { address } = await attach(harness, 'env-shapes')
    expect((await send(address, '/rsvc')).statusCode).toBe(200)
    expect(upstream.requests[0]?.url).toBe('/')
    expect((await send(address, '/psvc/x')).statusCode).toBe(200)
    expect(upstream.requests[1]?.url).toBe('/p/x')

    const direct = await bootEgressHarness({
      secrets: { API_SECRET: SECRET },
      upstreamCaPems: [upstream.cert.certPem],
      config: {
        dnsForwarderEnabled: false,
        services: { local: { upstream: `https://localhost:${upstream.port}/d`, credentialRef: 'API_SECRET', inject: { kind: 'header', name: 'X-Api-Key' }, allowedAgents: ['agent-1'] } },
      },
    })
    cleanups.push(() => direct.dispose())
    const directEnv = await attach(direct, 'env-direct')
    expect((await send(directEnv.address, '/local/x')).statusCode).toBe(200)
    expect(upstream.requests[2]?.url).toBe('/d/x')
  })

  it('answers 413 for bodies that exceed the limit across several chunks and survives a client that drops mid-body', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream, { maxGatewayBodyBytes: 1024 })
    const { address } = await attach(harness, 'env-body')
    const reply = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ socketPath: address.socketPath, path: '/svc/x', method: 'POST', headers: { 'content-length': '4000' } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      let sent = 0
      const timer = setInterval(() => {
        if (sent >= 4) { clearInterval(timer); req.end(); return }
        req.write('x'.repeat(1000))
        sent++
      }, 15)
    })
    expect(reply).toBe(413)

    await new Promise<void>((resolve) => {
      const req = httpRequest({ socketPath: address.socketPath, path: '/svc/x', method: 'POST', headers: { 'content-length': '500' } })
      req.on('error', () => { resolve() })
      req.write('short')
      setTimeout(() => { req.destroy() }, 40)
    })
    await new Promise<void>((resolve) => { setTimeout(resolve, 60) })
    expect(upstream.requests).toHaveLength(0)
    expect((await send(address, '/svc/x')).statusCode).toBe(200)
  })
})
