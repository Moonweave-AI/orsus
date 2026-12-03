import { networkInterfaces } from 'node:os'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { runGitCredentialHelper } from '../src/git-credential.ts'
import {
  bootEgressHarness,
  GIT_CLIENT_LIMITS,
  MemoryCredentials,
  parseErrorPayload,
  startLoopbackHttpsUpstream,
  type BootedEgressHarness,
  type LoopbackHttpsUpstream,
} from './support/harness.ts'

interface Reply { readonly statusCode: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }

async function send(
  target: { readonly socketPath: string } | { readonly url: string },
  path: string,
  options: { method?: string; headers?: Record<string, string | string[]>; body?: string } = {},
): Promise<Reply> {
  return await new Promise((resolve, reject) => {
    const where = 'socketPath' in target
      ? { socketPath: target.socketPath }
      : { hostname: new URL(target.url).hostname.replace(/^\[|\]$/g, ''), port: Number(new URL(target.url).port) }
    const req = httpRequest({ ...where, path, method: options.method ?? 'GET', headers: { ...(options.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(options.body)) }), ...options.headers } }, (res) => {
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

const HAS_IPV6_LOOPBACK = Object.values(networkInterfaces()).some(list => list?.some(info => info.address === '::1'))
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
      '/svc/%2e%2e/secret', '/svc/%2E%2E', '/svc/a%2fb', '/svc/a%5cb', '/svc/%zz', '/svc/a\\b', '/svc/%00', '/Bad.Name/x', '/', '/_git/x',
    ]) {
      const reply = await send(address, path)
      expect(reply.statusCode, path).toBe(400)
      expect(parseErrorPayload(reply.body).error.code).toBe('EGRESS_INPUT_INVALID')
    }
    expect(upstream.requests).toHaveLength(0)
  })

  it('strips caller authorization and gateway token, replaces injected names case-insensitively, and redacts echoed secrets', async () => {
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
      headers: { authorization: 'Bearer spoof', 'x-api-key': 'spoof', 'x-cantilune-gateway-token': 'x', 'x-keep': 'k' },
    })
    expect(header.statusCode).toBe(200)
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined()
    expect(upstream.requests[0]?.headers['x-api-key']).toBe(SECRET)
    expect(upstream.requests[0]?.headers['x-cantilune-gateway-token']).toBeUndefined()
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
    expect(attachment.env.CANTILUNE_GATEWAY_TOKEN).toBeDefined()
    expect(attachment.env).toMatchObject({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '/usr/local/bin/git-credential-cantilune',
      GIT_TERMINAL_PROMPT: '0',
    })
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
    const disabledGit = await send(address, '/_git/credential', {
      method: 'POST',
      body: JSON.stringify({ protocol: 'https', host: 'github.com' }),
    })
    expect(disabledGit.statusCode).toBe(403)
  })

  it('requires the per-attachment token on the TCP listener and binds IPv6 loopback when asked', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream)
    const { address, attachment } = await attach(harness, 'env-tcp')
    const url = address.tcpUrl!
    expect((await send({ url }, '/svc/x')).statusCode).toBe(403)
    expect((await send({ url }, '/svc/x', { headers: { 'x-cantilune-gateway-token': 'wrong' } })).statusCode).toBe(403)
    expect((await send({ url }, '/svc/x', { headers: { 'x-cantilune-gateway-token': attachment.env.CANTILUNE_GATEWAY_TOKEN! } })).statusCode).toBe(200)
    // A header repeated by the client is not a string and never matches.
    const repeated = await send({ url }, '/svc/x', { headers: { 'x-cantilune-gateway-token': [attachment.env.CANTILUNE_GATEWAY_TOKEN!, 'x'] } })
    expect(repeated.statusCode).toBe(403)
    expect(JSON.stringify(harness.ctx.egress.listAudit({ environmentId: EnvironmentId('env-tcp') }))).not.toContain(attachment.env.CANTILUNE_GATEWAY_TOKEN!)

    if (HAS_IPV6_LOOPBACK) {
      const v6 = await bootEgressHarness({ config: { dnsForwarderEnabled: false, gatewayTcpHost: '::1', gatewayAdvertiseIp: '::1' } })
      cleanups.push(() => v6.dispose())
      const v6Env = EnvironmentId('env-v6')
      const v6Attachment = await v6.ctx.egress.attach({ environmentId: v6Env, networkName: 'net-v6', policy: { posture: 'balanced' } })
      cleanups.push(() => v6Attachment.release())
      expect(v6.ctx.egress.getGatewayAddress(v6Env)?.tcpUrl).toMatch(/^http:\/\/\[::1\]:\d+$/)
    }
  })

  it('fails attach and releases the Unix listener when the TCP listener cannot bind', async () => {
    const busy = await bootEgressHarness({ config: { dnsForwarderEnabled: false, gatewayTcpHost: '127.0.0.1' } })
    cleanups.push(() => busy.dispose())
    const first = await busy.ctx.egress.attach({ environmentId: EnvironmentId('env-busy-1'), networkName: 'n1', policy: { posture: 'balanced' } })
    cleanups.push(() => first.release())
    const port = Number(new URL(busy.ctx.egress.getGatewayAddress(EnvironmentId('env-busy-1'))!.tcpUrl!).port)
    const clash = await bootEgressHarness({ config: { dnsForwarderEnabled: false, gatewayTcpHost: '127.0.0.1', gatewayTcpPort: port } })
    cleanups.push(() => clash.dispose())
    await expect(clash.ctx.egress.attach({ environmentId: EnvironmentId('env-busy-2'), networkName: 'n2', policy: { posture: 'balanced' } })).rejects.toThrow()
    expect(clash.ctx.egress.getGatewayAddress(EnvironmentId('env-busy-2'))).toBeUndefined()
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

  it('rejects malformed git credential requests and enforces host, port, protocol, path, taint, and size limits', async () => {
    const upstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())
    const harness = await boot(upstream, {
      gitCredentialMaxBodyBytes: 256,
      gitServices: {
        gh_org: { host: 'github.com', pathPrefix: 'moonweave', credentialRef: 'GH', username: 'org', allowedAgents: ['agent-1'], allowWhenTainted: true },
        gh_deep: { host: 'github.com', pathPrefix: 'moonweave/deep', credentialRef: 'GH', username: 'deep', allowedAgents: ['agent-1'] },
        gh: { host: 'github.com', credentialRef: 'GH', allowedAgents: ['agent-1'] },
        gh_absent: { host: 'absent.test', credentialRef: 'NOPE', allowedAgents: ['agent-1'] },
        gh_other: { host: 'other.test', credentialRef: 'GH', allowedAgents: ['someone-else'] },
      },
    }, { API_SECRET: SECRET, GH: 'ghp_secret_value' })
    const { address, environmentId } = await attach(harness, 'env-git')
    const post = (body: unknown, method = 'POST') => send(address, '/_git/credential', { method, body: typeof body === 'string' ? body : JSON.stringify(body) })
    const base = { protocol: 'https', host: 'github.com' }

    expect((await post('{}', 'GET')).statusCode).toBe(405)
    expect((await post('not json')).statusCode).toBe(400)
    expect((await post('null')).statusCode).toBe(400)
    expect((await post({ protocol: 'https' })).statusCode).toBe(400)
    expect((await post({ host: 'github.com' })).statusCode).toBe(400)
    expect((await post({ ...base, protocol: 'http' })).statusCode).toBe(400)
    expect((await post({ ...base, host: 'github.com:8443' })).statusCode).toBe(400)
    expect((await post({ ...base, host: 'github.com:443:1' })).statusCode).toBe(400)
    expect((await post({ ...base, host: 'under_score' })).statusCode).toBe(400)
    expect((await post({ ...base, path: 'a/../b' })).statusCode).toBe(400)
    expect((await post({ ...base, path: 'a%2fb' })).statusCode).toBe(400)
    expect((await post({ ...base, host: 'x'.repeat(400) })).statusCode).toBe(413)

    const ok = await post({ ...base, host: 'github.com:443' })
    expect(ok.statusCode).toBe(200)
    expect(JSON.parse(ok.body)).toEqual({ username: 'x-access-token', password: 'ghp_secret_value' })
    expect(ok.headers['cache-control']).toBe('no-store')

    for (const [path, username] of [
      ['moonweave', 'org'], ['moonweave.git', 'org'], ['/moonweave/repo.git/', 'org'], ['moonweave.git/info', 'org'],
      ['moonweave/deep/repo', 'deep'], ['moonweave/other', 'org'], ['moonweaveevil/repo', 'x-access-token'], ['other/repo', 'x-access-token'],
    ] as const) {
      const reply = await post({ ...base, path })
      expect((JSON.parse(reply.body) as { username: string }).username, path).toBe(username)
    }

    expect((await post({ protocol: 'https', host: 'other.test' })).statusCode).toBe(403)
    expect((await post({ protocol: 'https', host: 'absent.test' })).statusCode).toBe(403)

    harness.ctx.egress.setTainted(environmentId, true, 'test')
    expect((await post(base)).statusCode).toBe(403)
    expect((await post({ ...base, path: 'moonweave/repo' })).statusCode).toBe(200)
    const audit = JSON.stringify(harness.ctx.egress.listAudit({ environmentId }))
    expect(audit).not.toContain('ghp_secret_value')

    await expect(runGitCredentialHelper('get', 'protocol=https\nhost=absent.test\n\n', { kind: 'unix', socketPath: address.socketPath }, GIT_CLIENT_LIMITS))
      .rejects.toMatchObject({ code: 'CREDENTIAL_NOT_GRANTED' })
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
        gatewayTcpHost: '',
        services: { local: { upstream: `https://localhost:${upstream.port}/d`, credentialRef: 'API_SECRET', inject: { kind: 'header', name: 'X-Api-Key' }, allowedAgents: ['agent-1'] } },
      },
    })
    cleanups.push(() => direct.dispose())
    const directEnv = await attach(direct, 'env-direct')
    expect(directEnv.address.tcpUrl).toBeUndefined()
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
