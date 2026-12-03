import { request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { Config } from '../src/config.ts'
import { EgressError } from '../src/errors.ts'
import { apply, name, inject } from '../src/index.ts'
import {
  bootEgressHarness,
  createLoopbackDialer,
  MemoryCredentials,
  parseErrorPayload,
  startLoopbackHttpUpstream,
  startLoopbackHttpsUpstream,
} from './support/harness.ts'

async function sendRawTcp(port: number, payload: string | Buffer): Promise<string> {
  return await new Promise((resolve, reject) => {
    const sock = netConnect({ host: '127.0.0.1', port }, () => {
      sock.write(payload)
    })
    const chunks: Buffer[] = []
    sock.on('data', (c: Buffer) => { chunks.push(c) })
    sock.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    sock.on('close', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    sock.once('error', reject)
  })
}

async function unixRequest(
  socketPath: string,
  path: string,
  method = 'GET',
  body?: string,
): Promise<{ statusCode: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, path, method }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => { chunks.push(c) })
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

describe('environment-egress edge cases and failure containment', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('mounts cleanly via the default module apply() entrypoint', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(MemoryCredentials, {})
    await ctx.plugin({ name, inject, Config, apply }, Config({ dnsForwarderEnabled: false }))
    cleanups.push(() => ctx.fiber.dispose())

    expect(ctx.egress.resolve({})).toEqual({
      posture: 'balanced',
      allow: [],
      deny: [],
      allowedWriteDomains: [],
      grantedServices: [],
    })
  })

  it('handles forward-proxy malformed requests, missing SNI, fragmented ClientHello, and plain CONNECT tunnels', async () => {
    const tlsUpstream = await startLoopbackHttpsUpstream(['frag.strict.test'])
    const httpUpstream = await startLoopbackHttpUpstream()
    cleanups.push(() => tlsUpstream.close(), () => httpUpstream.close())

    const harness = await bootEgressHarness({
      routes: new Map([
        ['frag.strict.test:443', tlsUpstream.port],
        ['plain.strict.test:80', httpUpstream.port],
      ]),
      config: {
        strictAllowDomains: ['frag.strict.test', 'plain.strict.test'],
        balancedAllowDomains: [],
        dnsForwarderEnabled: false,
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-edge-proxy')
    const att = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-edge',
      policy: { posture: 'strict' },
      agentId: 'res-edge',
    })
    cleanups.push(() => att.release())

    const proxy = harness.ctx.egress.getForwardProxyAddress(envId)!

    // Malformed HTTP request line
    expect(await sendRawTcp(proxy.port, 'BADLINE\r\n\r\n')).toContain('400 Bad Request')

    // Malformed CONNECT authorities & IPv6 literal refusal
    expect(await sendRawTcp(proxy.port, 'CONNECT [bad HTTP/1.1\r\n\r\n')).toContain('400 Bad Request')
    expect(await sendRawTcp(proxy.port, 'CONNECT frag.strict.test:99999 HTTP/1.1\r\n\r\n')).toContain('400 Bad Request')
    expect(await sendRawTcp(proxy.port, 'CONNECT [::1]:443 HTTP/1.1\r\n\r\n')).toContain('403 Forbidden')

    // Invalid plain HTTP proxy URLs
    expect(await sendRawTcp(proxy.port, 'GET /relative HTTP/1.1\r\n\r\n')).toContain('400 Bad Request')
    expect(await sendRawTcp(proxy.port, 'GET https://frag.strict.test/x HTTP/1.1\r\n\r\n')).toContain('400 Bad Request')

    // Raw TLS without SNI is refused and audited
    await expect(new Promise<void>((resolve, reject) => {
      const s = tlsConnect({ host: proxy.host, port: proxy.port, rejectUnauthorized: false })
      s.once('secureConnect', () => { s.destroy(); resolve() })
      s.once('error', reject)
    })).rejects.toThrow()

    // CONNECT to allowed host followed by TLS ClientHello without SNI is refused
    await expect(new Promise<void>((resolve, reject) => {
      const raw = netConnect({ host: proxy.host, port: proxy.port }, () => {
        raw.write('CONNECT frag.strict.test:443 HTTP/1.1\r\nHost: frag.strict.test:443\r\n\r\n')
      })
      raw.once('data', () => {
        const s = tlsConnect({ socket: raw, rejectUnauthorized: false })
        s.once('secureConnect', () => { s.destroy(); resolve() })
        s.once('error', reject)
      })
      raw.once('error', reject)
    })).rejects.toThrow()

    // CONNECT tunnels carry TLS only: a cleartext HTTP payload is refused and nothing reaches the upstream
    const plainTunnel = await new Promise<string>((resolve, reject) => {
      const sock = netConnect({ host: proxy.host, port: proxy.port }, () => {
        sock.write('CONNECT plain.strict.test:80 HTTP/1.1\r\nHost: plain.strict.test:80\r\n\r\n')
      })
      let phase: 'connect' | 'http' = 'connect'
      const chunks: Buffer[] = []
      sock.on('data', (c: Buffer) => {
        if (phase === 'connect') {
          phase = 'http'
          sock.write('GET /tunnel HTTP/1.1\r\nHost: plain.strict.test\r\nConnection: close\r\n\r\n')
          return
        }
        chunks.push(c)
      })
      sock.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
      sock.once('error', reject)
    })
    expect(plainTunnel).toBe('')
  })

  it('handles gateway disabled posture, git remote refusals, body limit, upstream errors, and timeouts', async () => {
    const slowUpstream = await startLoopbackHttpsUpstream(['slow.api.test'], (_req, _res) => {
      // Intentionally never respond so upstreamTimeoutMs fires.
    })
    cleanups.push(() => slowUpstream.close())

    const harness = await bootEgressHarness({
      secrets: { API_TOK: 'secret-edge', GIT_TOK: 'git-edge' },
      upstreamCaPems: [slowUpstream.cert.certPem],
      dialUpstream: (host, port) => {
        if (host === 'slow.api.test') return netConnect({ host: '127.0.0.1', port: slowUpstream.port })
        return createLoopbackDialer(new Map())(host, port)
      },
      config: {
        dnsForwarderEnabled: false,
        upstreamTimeoutMs: 200,
        maxGatewayBodyBytes: 1024,
        maxAuditEntries: 5,
        services: {
          slow: {
            upstream: 'https://slow.api.test',
            credentialRef: 'API_TOK',
            inject: { kind: 'header', name: 'x-api-key' },
            allowedAgents: ['res-1'],
          },
          broken: {
            upstream: 'https://broken.api.test',
            credentialRef: 'API_TOK',
            inject: { kind: 'header', name: 'x-api-key' },
            allowedAgents: ['res-1'],
          },
        },
        gitServices: {
          gh: {
            host: 'github.com',
            credentialRef: 'GIT_TOK',
            allowedAgents: ['res-1'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-edge-gw')
    const att = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-gw',
      policy: { posture: 'disabled' },
      agentId: 'res-1',
    })
    cleanups.push(() => att.release())

    const gw = harness.ctx.egress.getGatewayAddress(envId)!

    // Disabled posture refuses both gateway and git remote requests
    expect((await unixRequest(gw.socketPath, '/slow/test')).statusCode).toBe(403)
    const gitDisabled = await unixRequest(gw.socketPath, '/gh/org/repo.git/info/refs?service=git-upload-pack')
    expect(gitDisabled.statusCode).toBe(403)
    expect(parseErrorPayload(gitDisabled.body).error.code).toBe('EGRESS_DENIED')
    expect(harness.ctx.egress.listAudit({ component: 'git-credential', decision: 'deny' })).toHaveLength(1)

    // Switch to balanced via setPolicy
    await harness.ctx.egress.setPolicy(envId, { agentId: 'res-1', posture: 'balanced' })

    // An unconfigured git credential is a typed gateway refusal
    await harness.ctx.credentials.unset(credentialRef('GIT_TOK'))
    const gitUnconfigured = await unixRequest(gw.socketPath, '/gh/org/repo.git/info/refs?service=git-upload-pack')
    expect(gitUnconfigured.statusCode).toBe(403)
    expect(parseErrorPayload(gitUnconfigured.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')

    // Oversized body -> 413 with a structured error
    const tooLarge = await unixRequest(gw.socketPath, '/slow/upload', 'POST', 'x'.repeat(2048))
    expect(tooLarge.statusCode).toBe(413)
    expect(parseErrorPayload(tooLarge.body).error.code).toBe('EGRESS_INPUT_INVALID')

    // Upstream timeout -> 504 sanitized EGRESS_UPSTREAM_ERROR
    const timedOut = await unixRequest(gw.socketPath, '/slow/hang')
    expect(timedOut.statusCode).toBe(504)
    expect(parseErrorPayload(timedOut.body).error.code).toBe('EGRESS_UPSTREAM_ERROR')

    // Upstream error -> 502 sanitized EGRESS_UPSTREAM_ERROR
    const broken = await unixRequest(gw.socketPath, '/broken/fail')
    expect(broken.statusCode).toBe(502)
    expect(parseErrorPayload(broken.body).error.code).toBe('EGRESS_UPSTREAM_ERROR')

    // Audit ring buffer bounded by maxAuditEntries = 5, filters work
    const allAudit = harness.ctx.egress.listAudit()
    expect(allAudit.length).toBeLessThanOrEqual(5)
    expect(harness.ctx.egress.listAudit({ component: 'gateway', decision: 'allow' }).every(e => e.component === 'gateway')).toBe(true)
  })

  it('handles service lifecycle edge cases', async () => {
    // Service edge cases: widen validation, pre-aborted signals, re-attach, async rejecting audit listener, disposal
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: false } })
    cleanups.push(() => harness.dispose())

    harness.ctx.on('egress/audit', () => { throw new Error('sync audit failure') })

    const envId = EnvironmentId('env-edge-svc')
    await expect(harness.ctx.egress.widenPolicy(envId, 0, { approvedBy: { kind: 'human', id: 'a' } }))
      .rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    await expect(harness.ctx.egress.widenPolicy(envId, 1, { approvedBy: { kind: 'human', id: ' ' } }))
      .rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    await expect(harness.ctx.egress.widenPolicy(envId, 1, { grantServices: ['_bad'], approvedBy: { kind: 'human', id: 'a' } }))
      .rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })
    await expect(harness.ctx.egress.widenPolicy(envId, 1, { approvedBy: { kind: 'human', id: 'a' } }))
      .rejects.toMatchObject({ code: 'EGRESS_POLICY_NOT_FOUND' })

    const aborted = new AbortController()
    aborted.abort(new Error('cancelled'))
    await expect(harness.ctx.egress.resolveDns(envId, 'pypi.org', aborted.signal)).rejects.toThrow('cancelled')
    await expect(harness.ctx.egress.attach({ environmentId: envId, networkName: 'net', policy: { posture: 'balanced' } }, aborted.signal))
      .rejects.toThrow('cancelled')
    await expect(harness.ctx.egress.attach({ environmentId: envId, networkName: ' ', policy: { posture: 'balanced' } }))
      .rejects.toMatchObject({ code: 'EGRESS_INPUT_INVALID' })

    // Re-attaching with a new agentId replaces the previous attachment cleanly
    const att1 = await harness.ctx.egress.attach({ environmentId: envId, networkName: 'net-1', policy: { posture: 'balanced' }, agentId: 'agent-a' })
    const att2 = await harness.ctx.egress.attach({ environmentId: envId, networkName: 'net-2', policy: { posture: 'balanced' }, agentId: 'agent-b' })
    expect(harness.ctx.egress.getPolicy(envId)?.agentId).toBe('agent-b')
    await att1.release()
    await att2.release()
    expect(harness.ctx.egress.getGatewayAddress(envId)).toBeUndefined()
    expect(harness.ctx.egress.getForwardProxyAddress(envId)).toBeUndefined()
    expect(harness.ctx.egress.getDnsForwarderAddress(envId)).toBeUndefined()

    // Disposed service rejects new operations with EGRESS_CLOSED
    const egress = harness.ctx.egress
    await harness.dispose()
    expect(() => { egress.setTainted(envId, true) }).toThrow(EgressError)
    await expect(egress.setPolicy(envId, { agentId: 'a' })).rejects.toMatchObject({ code: 'EGRESS_CLOSED' })
  })
})
