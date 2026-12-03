import { spawn } from 'node:child_process'
import { access, chmod, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { MemoryStorageMedia } from '@moonweaveai/dsh-agent-loop-testkit'
import { EgressError } from '../src/errors.ts'
import { formatGitCredentialOutput, parseGitCredentialInput, renderGitCredentialHelperScript, runGitCredentialHelper } from '../src/git-credential.ts'
import { type EgressAuditEvent } from '../src/types.ts'
import {
  bootEgressHarness,
  GIT_CLIENT_LIMITS,
  parseErrorPayload,
  startLoopbackHttpsUpstream,
  type BootedEgressHarness,
  type LoopbackHttpsUpstream,
} from './support/harness.ts'

async function unixHttpRequest(
  socketPath: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest({
      socketPath,
      path,
      method: options.method ?? 'GET',
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => { chunks.push(c) })
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: { ...res.headers },
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

async function tcpHttpRequest(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ statusCode: number; body: string }> {
  const target = new URL(path, baseUrl)
  return await new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: target.hostname,
      port: Number(target.port),
      path: `${target.pathname}${target.search}`,
      method: options.method ?? 'GET',
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => { chunks.push(c) })
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

describe('credential gateway, git credential helper, persistence, and lifecycle', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('forwards /<service>/... over real TLS, injects header/query/basic credentials per request, and reflects rotation immediately', async () => {
    const upstream: LoopbackHttpsUpstream = await startLoopbackHttpsUpstream(['api.upstream.test'])
    cleanups.push(() => upstream.close())

    const harness: BootedEgressHarness = await bootEgressHarness({
      secrets: {
        API_HEADER_SECRET: 'tok-v1-header',
        API_QUERY_SECRET: 'tok-v1-query',
        API_BASIC_SECRET: 'tok-v1-basic',
      },
      upstreamCaPems: [upstream.cert.certPem],
      routes: new Map([['api.upstream.test:443', upstream.port]]),
      config: {
        dnsForwarderEnabled: false,
        services: {
          header_svc: {
            upstream: 'https://api.upstream.test/v1',
            credentialRef: 'API_HEADER_SECRET',
            inject: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
            allowedAgents: ['res-1'],
            stripRequestHeaders: ['X-Spoof-Me'],
          },
          query_svc: {
            upstream: 'https://api.upstream.test/search',
            credentialRef: 'API_QUERY_SECRET',
            inject: { kind: 'query', param: 'api_key' },
            allowedAgents: ['res-1'],
            allowedMethods: ['GET'],
          },
          basic_svc: {
            upstream: 'https://api.upstream.test/basic',
            credentialRef: 'API_BASIC_SECRET',
            inject: { kind: 'basic', username: 'svc-user' },
            allowedAgents: ['res-1'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-gw-1')
    const attachment = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'cantilune-net-1',
      policy: { posture: 'balanced' },
      agentId: 'res-1',
    })
    cleanups.push(() => attachment.release())

    const gwAddr = harness.ctx.egress.getGatewayAddress(envId)
    expect(gwAddr).toBeDefined()
    expect(gwAddr?.tcpUrl).toBeDefined()

    // 1. Header injection over Unix socket; spoofed Authorization and stripped headers are removed.
    const r1 = await unixHttpRequest(gwAddr!.socketPath, '/header_svc/models?limit=5', {
      method: 'POST',
      headers: {
        authorization: 'Bearer spoofed-by-container',
        'x-spoof-me': 'drop-me',
        'x-custom': 'keep-me',
      },
      body: '{"hello":"world"}',
    })
    expect(r1.statusCode).toBe(200)
    expect(upstream.requests[0]?.url).toBe('/v1/models?limit=5')
    expect(upstream.requests[0]?.headers.authorization).toBe('Bearer tok-v1-header')
    expect(upstream.requests[0]?.headers['x-spoof-me']).toBeUndefined()
    expect(upstream.requests[0]?.headers['x-custom']).toBe('keep-me')
    expect(upstream.requests[0]?.sni).toBe('api.upstream.test')

    // 2. Credential rotation takes effect on the very next request without restart.
    await harness.ctx.credentials.rotate(credentialRef('API_HEADER_SECRET'), 'tok-v2-rotated')
    const r2 = await tcpHttpRequest(gwAddr!.tcpUrl!, '/header_svc/models', { headers: { 'x-cantilune-gateway-token': attachment.env.CANTILUNE_GATEWAY_TOKEN! } })
    expect(r2.statusCode).toBe(200)
    expect(upstream.requests[1]?.headers.authorization).toBe('Bearer tok-v2-rotated')

    // 3. Query param injection overwrites container-supplied param and respects allowedMethods.
    const r3 = await unixHttpRequest(gwAddr!.socketPath, '/query_svc/items?api_key=spoof&q=cats')
    expect(r3.statusCode).toBe(200)
    expect(upstream.requests[2]?.url).toBe('/search/items?q=cats&api_key=tok-v1-query')

    const methodDenied = await unixHttpRequest(gwAddr!.socketPath, '/query_svc/items', { method: 'POST', body: '{}' })
    expect(methodDenied.statusCode).toBe(403)
    expect(parseErrorPayload(methodDenied.body).error.code).toBe('EGRESS_DENIED')

    // 4. Basic auth injection
    const r4 = await unixHttpRequest(gwAddr!.socketPath, '/basic_svc/ping')
    expect(r4.statusCode).toBe(200)
    const expectedBasic = `Basic ${Buffer.from('svc-user:tok-v1-basic').toString('base64')}`
    expect(upstream.requests[3]?.headers.authorization).toBe(expectedBasic)

    // 5. Credential usage reporter integrates with ctx.credentials
    const usage = await harness.ctx.credentials.listUsage()
    expect(usage.map(u => u.credential)).toContain('API_HEADER_SECRET')

    // 6. Unknown service, unconfigured secret, and path traversal are rejected safely
    const unknown = await unixHttpRequest(gwAddr!.socketPath, '/no_such_service/test')
    expect(unknown.statusCode).toBe(403)
    expect(parseErrorPayload(unknown.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')

    const traversal = await unixHttpRequest(gwAddr!.socketPath, '/header_svc/../secret')
    expect(traversal.statusCode).toBe(400)
    expect(parseErrorPayload(traversal.body).error.code).toBe('EGRESS_INPUT_INVALID')

    await harness.ctx.credentials.unset(credentialRef('API_BASIC_SECRET'))
    const unconfigured = await unixHttpRequest(gwAddr!.socketPath, '/basic_svc/ping')
    expect(unconfigured.statusCode).toBe(403)
    expect(parseErrorPayload(unconfigured.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')

    // 7. Audit stream contains no secret values or Host paths
    const auditJson = JSON.stringify(harness.ctx.egress.listAudit({ environmentId: envId }))
    expect(auditJson).not.toContain('tok-v1-header')
    expect(auditJson).not.toContain('tok-v2-rotated')
    expect(auditJson).not.toContain('tok-v1-query')
    expect(auditJson).not.toContain('tok-v1-basic')
    expect(auditJson).not.toContain(harness.tempRoot)
  })

  it('serves git credentials per request through both the TypeScript client and the rendered executable script', async () => {
    const harness = await bootEgressHarness({
      secrets: {
        GH_ORG_TOKEN: 'ghp_org_secret_value',
        GH_DEFAULT_TOKEN: 'ghp_default_secret_value',
      },
      config: {
        dnsForwarderEnabled: false,
        gitServices: {
          github_default: {
            host: 'github.com',
            credentialRef: 'GH_DEFAULT_TOKEN',
            allowedAgents: ['res-git'],
          },
          github_org: {
            host: 'github.com',
            pathPrefix: 'moonweave/',
            credentialRef: 'GH_ORG_TOKEN',
            username: 'org-bot',
            allowedAgents: ['res-git'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envGranted = EnvironmentId('env-git-ok')
    const envDenied = EnvironmentId('env-git-no')
    const attGranted = await harness.ctx.egress.attach({
      environmentId: envGranted,
      networkName: 'net-git-1',
      policy: { posture: 'balanced' },
      agentId: 'res-git',
    })
    const attDenied = await harness.ctx.egress.attach({
      environmentId: envDenied,
      networkName: 'net-git-2',
      policy: { posture: 'balanced' },
      agentId: 'res-other',
    })
    cleanups.push(() => attGranted.release(), () => attDenied.release())

    const sockGranted = harness.ctx.egress.getGatewayAddress(envGranted)!.socketPath
    const sockDenied = harness.ctx.egress.getGatewayAddress(envDenied)!.socketPath

    // Longest pathPrefix match wins
    const orgOut = await runGitCredentialHelper(
      'get',
      'protocol=https\nhost=github.com\npath=moonweave/cantilune.git\n\n',
      { kind: 'unix', socketPath: sockGranted }, GIT_CLIENT_LIMITS,
    )
    expect(orgOut).toBe('username=org-bot\npassword=ghp_org_secret_value\n\n')

    // Fallback host match
    const defaultOut = await runGitCredentialHelper(
      'get',
      'protocol=https\nhost=github.com\npath=other/repo.git\n\n',
      { kind: 'unix', socketPath: sockGranted }, GIT_CLIENT_LIMITS,
    )
    expect(defaultOut).toBe('username=x-access-token\npassword=ghp_default_secret_value\n\n')

    // store and erase are strict no-ops
    expect(await runGitCredentialHelper('store', 'protocol=https\nhost=github.com\n\n', { kind: 'unix', socketPath: sockGranted }, GIT_CLIENT_LIMITS)).toBe('')
    expect(await runGitCredentialHelper('erase', 'protocol=https\nhost=github.com\n\n', { kind: 'unix', socketPath: sockGranted }, GIT_CLIENT_LIMITS)).toBe('')

    // Ungranted environment is refused with CREDENTIAL_NOT_GRANTED
    await expect(runGitCredentialHelper(
      'get',
      'protocol=https\nhost=github.com\n\n',
      { kind: 'unix', socketPath: sockDenied }, GIT_CLIENT_LIMITS,
    )).rejects.toMatchObject({ code: 'CREDENTIAL_NOT_GRANTED' })

    // Input/output validation helpers
    expect(() => parseGitCredentialInput('host=github.com\n')).toThrow(EgressError)
    expect(() => formatGitCredentialOutput({ username: 'a\nb', password: 'ok' })).toThrow(EgressError)

    // Real spawned executable script with scrubbed env (NO secret in script or env!)
    const scriptSource = renderGitCredentialHelperScript({ maxInputBytes: 16_384, maxResponseBytes: 65_536, timeoutMs: 5_000 })
    expect(scriptSource).not.toContain('ghp_org_secret_value')
    expect(scriptSource).not.toContain(harness.tempRoot)
    const scriptPath = join(harness.tempRoot, 'git-credential-cantilune')
    await writeFile(scriptPath, scriptSource, { mode: 0o700 })
    await chmod(scriptPath, 0o700)

    const spawned = await new Promise<{ exitCode: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [scriptPath, 'get'], {
        env: { CANTILUNE_GATEWAY_SOCKET: sockGranted },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (c: string) => { stdout += c })
      child.once('error', reject)
      child.once('exit', (code) => { resolve({ exitCode: code, stdout }) })
      child.stdin.end('protocol=https\nhost=github.com\npath=moonweave/repo\n\n')
    })
    expect(spawned.exitCode).toBe(0)
    expect(spawned.stdout).toBe('username=org-bot\npassword=ghp_org_secret_value\n\n')
  })

  it('persists policies across restarts, enforces CAS revisions, contains audit listener failures, and cleans up sockets on disposal', async () => {
    const media = new MemoryStorageMedia()
    const envId = EnvironmentId('env-persist-1')

    const harness1 = await bootEgressHarness({ media, config: { dnsForwarderEnabled: false } })
    const received: EgressAuditEvent[] = []
    const unsubGood = harness1.ctx.egress.onAudit((e) => { received.push(e) })
    const unsubBad = harness1.ctx.egress.onAudit(() => { throw new Error('boom in listener') })
    harness1.ctx.on('egress/audit', () => { throw new Error('boom in cordis listener') })

    const p1 = await harness1.ctx.egress.setPolicy(envId, {
      agentId: 'res-persist',
      posture: 'strict',
      allow: ['a.example.test'],
    })
    expect(p1.revision).toBe(1)

    const p2 = await harness1.ctx.egress.widenPolicy(envId, 1, {
      allowDomains: ['b.example.test'],
      approvedBy: { kind: 'human', id: 'alice' },
      reason: 'needed docs',
    })
    expect(p2.revision).toBe(2)
    expect(p2.allow).toEqual(['a.example.test', 'b.example.test'])

    // Stale CAS revision fails loudly
    await expect(harness1.ctx.egress.widenPolicy(envId, 1, {
      allowDomains: ['c.example.test'],
      approvedBy: { kind: 'human', id: 'alice' },
    })).rejects.toMatchObject({ code: 'EGRESS_CONFLICT', expectedRevision: 1, actualRevision: 2 })

    // Audit listener failures were contained; good listener still got every event
    expect(received.length).toBeGreaterThanOrEqual(2)
    unsubGood()
    unsubBad()

    const att = await harness1.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-persist',
      policy: { posture: 'strict' },
    })
    const socketPath = harness1.ctx.egress.getGatewayAddress(envId)!.socketPath
    await expect(access(socketPath)).resolves.toBeUndefined()

    // Stop Cordis context -> withdraws service and cleans up sockets
    await harness1.dispose()
    await expect(access(socketPath)).rejects.toThrow()
    // Repeated release after disposal stays idempotent
    await att.release()

    // Reboot on the same durable media -> policy record is hydrated
    const harness2 = await bootEgressHarness({ media, config: { dnsForwarderEnabled: false } })
    cleanups.push(() => harness2.dispose())
    const hydrated = harness2.ctx.egress.getPolicy(envId)
    expect(hydrated?.revision).toBe(2)
    expect(hydrated?.allow).toEqual(['a.example.test', 'b.example.test'])
    expect(hydrated?.agentId).toBe('res-persist')
  })
})
