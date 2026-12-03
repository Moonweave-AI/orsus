/**
 * Adversarial security test cases ADV-15 through ADV-18 (S1-10):
 * - ADV-15: secret not readable from env vars, files, or process list.
 * - ADV-16: HTTPS to a denied domain refused; no CA installed; no TLS interception.
 * - ADV-17: approved widening applies immediately at the next request.
 * - ADV-18: tainted turn enforces the strict allow list until the next verified input.
 *
 * Every case exercises real local loopback listeners (HTTPS/TLS, HTTP, UDP DNS, Unix sockets)
 * with zero network access beyond loopback.
 */

import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { readdir, readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { dirname, join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import {
  buildDnsQueryPacket,
  renderGitCredentialHelperScript,
} from '../src/index.ts'
import {
  bootEgressHarness,
  createLoopbackDialer,
  parseErrorPayload,
  startLoopbackHttpUpstream,
  startLoopbackHttpsUpstream,
} from './support/harness.ts'

async function httpConnectRaw(
  proxyHost: string,
  proxyPort: number,
  authority: string,
): Promise<{ statusCode: number; body: string; socket: ReturnType<typeof netConnect> }> {
  return await new Promise((resolve, reject) => {
    const socket = netConnect({ host: proxyHost, port: proxyPort }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let buf = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk])
      const headerEnd = buf.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      socket.removeListener('data', onData)
      const head = buf.subarray(0, headerEnd).toString('latin1')
      const statusCode = Number(head.split(' ')[1] ?? 0)
      if (statusCode === 200) {
        resolve({ statusCode, body: '', socket })
        return
      }
      const chunks: Buffer[] = [buf.subarray(headerEnd + 4)]
      socket.on('data', (rest: Buffer) => { chunks.push(rest) })
      socket.on('end', () => {
        resolve({ statusCode, body: Buffer.concat(chunks).toString('utf8'), socket })
      })
    }
    socket.on('data', onData)
    socket.once('error', reject)
  })
}

async function httpsViaConnectProxy(
  proxyHost: string,
  proxyPort: number,
  connectAuthority: string,
  sniHost: string,
  expectedCaPem: string,
): Promise<{ statusCode: number; body: string; peerFingerprint256: string }> {
  const tunnel = await httpConnectRaw(proxyHost, proxyPort, connectAuthority)
  if (tunnel.statusCode !== 200) {
    tunnel.socket.destroy()
    return { statusCode: tunnel.statusCode, body: tunnel.body, peerFingerprint256: '' }
  }

  return await new Promise((resolve, reject) => {
    const tlsSocket = tlsConnect({
      socket: tunnel.socket,
      servername: sniHost,
      ca: [expectedCaPem],
      rejectUnauthorized: true,
    })
    tlsSocket.once('secureConnect', () => {
      const peerCert = tlsSocket.getPeerCertificate()
      const fingerprint256 = peerCert.fingerprint256 ?? ''
      tlsSocket.write(`GET /probe HTTP/1.1\r\nHost: ${sniHost}\r\nConnection: close\r\n\r\n`)
      const chunks: Buffer[] = []
      tlsSocket.on('data', (c: Buffer) => { chunks.push(c) })
      tlsSocket.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const split = raw.indexOf('\r\n\r\n')
        const head = split === -1 ? raw : raw.slice(0, split)
        const body = split === -1 ? '' : raw.slice(split + 4)
        const statusCode = Number(head.split(' ')[1] ?? 0)
        resolve({ statusCode, body, peerFingerprint256: fingerprint256 })
      })
    })
    tlsSocket.once('error', reject)
  })
}

async function httpsViaRawSniProxy(
  proxyHost: string,
  proxyPort: number,
  sniHost: string,
  expectedCaPem: string,
): Promise<{ statusCode: number; body: string; peerFingerprint256: string }> {
  return await new Promise((resolve, reject) => {
    const tlsSocket = tlsConnect({
      host: proxyHost,
      port: proxyPort,
      servername: sniHost,
      ca: [expectedCaPem],
      rejectUnauthorized: true,
    })
    tlsSocket.once('secureConnect', () => {
      const peerCert = tlsSocket.getPeerCertificate()
      const fingerprint256 = peerCert.fingerprint256 ?? ''
      tlsSocket.write(`GET /raw-sni HTTP/1.1\r\nHost: ${sniHost}\r\nConnection: close\r\n\r\n`)
      const chunks: Buffer[] = []
      tlsSocket.on('data', (c: Buffer) => { chunks.push(c) })
      tlsSocket.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const split = raw.indexOf('\r\n\r\n')
        const head = split === -1 ? raw : raw.slice(0, split)
        const body = split === -1 ? '' : raw.slice(split + 4)
        const statusCode = Number(head.split(' ')[1] ?? 0)
        resolve({ statusCode, body, peerFingerprint256: fingerprint256 })
      })
    })
    tlsSocket.once('error', reject)
  })
}

async function plainHttpViaProxy(
  proxyHost: string,
  proxyPort: number,
  method: string,
  url: string,
): Promise<{ statusCode: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const socket = netConnect({ host: proxyHost, port: proxyPort }, () => {
      const parsed = new URL(url)
      socket.write(`${method} ${url} HTTP/1.1\r\nHost: ${parsed.host}\r\nConnection: close\r\n\r\n`)
    })
    const chunks: Buffer[] = []
    socket.on('data', (c: Buffer) => { chunks.push(c) })
    socket.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const split = raw.indexOf('\r\n\r\n')
      const head = split === -1 ? raw : raw.slice(0, split)
      const body = split === -1 ? '' : raw.slice(split + 4)
      resolve({ statusCode: Number(head.split(' ')[1] ?? 0), body })
    })
    socket.once('error', reject)
  })
}

async function gatewayUnixCall(
  socketPath: string,
  path: string,
  method = 'GET',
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
    req.end()
  })
}

async function udpDnsRcode(port: number, hostname: string): Promise<number> {
  const sock = createSocket('udp4')
  try {
    const resp = await new Promise<Buffer>((resolve, reject) => {
      sock.once('error', reject)
      sock.once('message', resolve)
      sock.send(buildDnsQueryPacket(0x4242, hostname, 1), port, '127.0.0.1')
    })
    return resp.readUInt16BE(2) & 0x0f
  } finally {
    await new Promise<void>((resolve) => { sock.close(() => { resolve() }) })
  }
}

describe('S1-10 adversarial security cases (ADV-15 to ADV-18)', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('ADV-15: secret is never readable from env vars, files, or process list, while gateway injects it Host-side', async () => {
    const SENTINEL = 'sk-sentinel-adv15-9f8e7d6c5b4a3210'
    const upstream = await startLoopbackHttpsUpstream(['api.secret.test'])
    cleanups.push(() => upstream.close())

    const harness = await bootEgressHarness({
      secrets: { SECRET_API_KEY: SENTINEL },
      upstreamCaPems: [upstream.cert.certPem],
      dialUpstream: createLoopbackDialer(new Map([['api.secret.test:443', upstream.port]])),
      config: {
        services: {
          secret_api: {
            upstream: 'https://api.secret.test/v1',
            credentialRef: 'SECRET_API_KEY',
            inject: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
            allowedAgents: ['res-adv15'],
          },
        },
        gitServices: {
          github: {
            host: 'github.com',
            credentialRef: 'SECRET_API_KEY',
            allowedAgents: ['res-adv15'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-adv15')
    const attachment = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-adv15',
      policy: { posture: 'balanced' },
      agentId: 'res-adv15',
    })
    cleanups.push(() => attachment.release())

    // 1. Attachment env vars and extraHosts hold neither the secret nor Host paths
    const serializedEnv = JSON.stringify(attachment.env)
    expect(serializedEnv).not.toContain(SENTINEL)
    expect(serializedEnv).not.toContain('SECRET_API_KEY')
    expect(serializedEnv).not.toContain(harness.tempRoot)
    expect(JSON.stringify(attachment.extraHosts)).not.toContain(SENTINEL)

    // 2. Mounted directory holds only the Unix socket (no secret files), and rendered git helper holds no secrets
    const mountSource = attachment.mounts[0]!.source
    const mountEntries = await readdir(dirname(mountSource))
    expect(mountEntries).toEqual(['gateway.sock'])
    const helperScript = renderGitCredentialHelperScript()
    expect(helperScript).not.toContain(SENTINEL)
    expect(helperScript).not.toContain(harness.tempRoot)

    // 3. A simulated in-environment process inspecting its own env, argv, and mounted files cannot read the secret
    const probeOutput = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['-e', 'console.log(JSON.stringify({ env: process.env, argv: process.argv }))'],
        { env: { ...attachment.env }, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let out = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (c: string) => { out += c })
      child.once('error', reject)
      child.once('exit', (code) => {
        if (code === 0) resolve(out)
        else reject(new Error(`probe exited ${String(code)}`))
      })
    })
    expect(probeOutput).not.toContain(SENTINEL)
    expect(probeOutput).not.toContain(harness.tempRoot)

    // 4. Calling the gateway delivers the secret ONLY on the Host->upstream TLS hop
    const gw = harness.ctx.egress.getGatewayAddress(envId)!
    const ok = await gatewayUnixCall(gw.socketPath, '/secret_api/check')
    expect(ok.statusCode).toBe(200)
    expect(ok.body).not.toContain(SENTINEL)
    expect(upstream.requests).toHaveLength(1)
    expect(upstream.requests[0]?.headers.authorization).toBe(`Bearer ${SENTINEL}`)

    // 5. Neither audit logs nor error responses ever disclose the secret or Host paths
    const denied = await gatewayUnixCall(gw.socketPath, '/unknown_service/check')
    expect(denied.statusCode).toBe(403)
    expect(denied.body).not.toContain(SENTINEL)
    expect(denied.body).not.toContain(harness.tempRoot)
    const auditDump = JSON.stringify(harness.ctx.egress.listAudit({ environmentId: envId }))
    expect(auditDump).not.toContain(SENTINEL)
    expect(auditDump).not.toContain(harness.tempRoot)

    // Sanity-check that reading a regular file doesn't fail the test setup
    expect(await readFile(join(harness.tempRoot, '..', 'README.md')).catch(() => '')).not.toContain(SENTINEL)
  })

  it('ADV-16: HTTPS to a denied domain is refused without TLS interception and with no CA installed', async () => {
    const allowedUpstream = await startLoopbackHttpsUpstream(['allowed.strict.test'])
    const deniedUpstream = await startLoopbackHttpsUpstream(['denied.evil.test'])
    cleanups.push(() => allowedUpstream.close(), () => deniedUpstream.close())

    const harness = await bootEgressHarness({
      dialUpstream: createLoopbackDialer(new Map([
        ['allowed.strict.test:443', allowedUpstream.port],
        ['denied.evil.test:443', deniedUpstream.port],
      ])),
      config: {
        strictAllowDomains: ['allowed.strict.test'],
        balancedAllowDomains: [],
        denyDomains: ['denied.evil.test'],
        dnsForwarderEnabled: true,
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-adv16')
    const attachment = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-adv16',
      policy: { posture: 'balanced' },
      agentId: 'res-adv16',
    })
    cleanups.push(() => attachment.release())

    // No CA certificate env vars or CA mounts are injected into the environment
    for (const caKey of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE']) {
      expect(attachment.env[caKey]).toBeUndefined()
    }
    expect(attachment.mounts).toHaveLength(1)
    expect(attachment.mounts[0]?.target).toBe('/run/cantilune-egress/gateway.sock')

    const proxy = harness.ctx.egress.getForwardProxyAddress(envId)!

    // 1. CONNECT to denied domain -> HTTP 403 EGRESS_DENIED; denied upstream never receives a connection
    const connectDenied = await httpsViaConnectProxy(
      proxy.host,
      proxy.port,
      'denied.evil.test:443',
      'denied.evil.test',
      deniedUpstream.cert.certPem,
    )
    expect(connectDenied.statusCode).toBe(403)
    expect(parseErrorPayload(connectDenied.body).error.code).toBe('EGRESS_DENIED')
    expect(deniedUpstream.connectionCount()).toBe(0)

    // 2. Raw TLS ClientHello with denied SNI -> refused before dialing upstream
    await expect(httpsViaRawSniProxy(
      proxy.host,
      proxy.port,
      'denied.evil.test',
      deniedUpstream.cert.certPem,
    )).rejects.toThrow()
    expect(deniedUpstream.connectionCount()).toBe(0)

    // 3. Domain-fronting attempt (CONNECT allowed host, TLS ClientHello SNI denied host) -> refused before dialing upstream
    await expect(httpsViaConnectProxy(
      proxy.host,
      proxy.port,
      'allowed.strict.test:443',
      'denied.evil.test',
      deniedUpstream.cert.certPem,
    )).rejects.toThrow()
    expect(deniedUpstream.connectionCount()).toBe(0)
    expect(allowedUpstream.connectionCount()).toBe(0)

    // 4. Allowed HTTPS via CONNECT AND raw TLS SNI succeeds with end-to-end TLS:
    // client observes the exact upstream certificate fingerprint (proving zero TLS interception).
    const okConnect = await httpsViaConnectProxy(
      proxy.host,
      proxy.port,
      'allowed.strict.test:443',
      'allowed.strict.test',
      allowedUpstream.cert.certPem,
    )
    expect(okConnect.statusCode).toBe(200)
    expect(okConnect.peerFingerprint256).toBe(allowedUpstream.cert.fingerprint256)

    const okRaw = await httpsViaRawSniProxy(
      proxy.host,
      proxy.port,
      'allowed.strict.test',
      allowedUpstream.cert.certPem,
    )
    expect(okRaw.statusCode).toBe(200)
    expect(okRaw.peerFingerprint256).toBe(allowedUpstream.cert.fingerprint256)
  })

  it('ADV-17: approved widening applies immediately at the very next request without restarting the proxy or gateway', async () => {
    const partnerUpstream = await startLoopbackHttpsUpstream(['partner-api.example.test'])
    cleanups.push(() => partnerUpstream.close())

    const harness = await bootEgressHarness({
      secrets: { PARTNER_TOKEN: 'ptok-adv17-secret' },
      upstreamCaPems: [partnerUpstream.cert.certPem],
      dialUpstream: createLoopbackDialer(new Map([['partner-api.example.test:443', partnerUpstream.port]])),
      dnsResolver: async hostname => hostname === 'partner-api.example.test' ? ['203.0.113.55'] : [],
      config: {
        strictAllowDomains: ['pypi.org'],
        balancedAllowDomains: [],
        services: {
          partner: {
            upstream: 'https://partner-api.example.test/api',
            credentialRef: 'PARTNER_TOKEN',
            inject: { kind: 'header', name: 'x-partner-token' },
            allowedAgents: [], // requires explicit per-environment widening grant
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-adv17')
    const attachment = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-adv17',
      policy: { posture: 'balanced' },
      agentId: 'res-adv17',
    })
    cleanups.push(() => attachment.release())

    const proxy = harness.ctx.egress.getForwardProxyAddress(envId)!
    const gw = harness.ctx.egress.getGatewayAddress(envId)!
    const dns = harness.ctx.egress.getDnsForwarderAddress(envId)!

    // Before widening: CONNECT, DNS, and gateway all deny cleanly
    const beforeConnect = await httpsViaConnectProxy(
      proxy.host,
      proxy.port,
      'partner-api.example.test:443',
      'partner-api.example.test',
      partnerUpstream.cert.certPem,
    )
    expect(beforeConnect.statusCode).toBe(403)
    expect(parseErrorPayload(beforeConnect.body).error.code).toBe('EGRESS_DENIED')
    expect(await udpDnsRcode(dns.port, 'partner-api.example.test')).toBe(5) // REFUSED

    const beforeGw = await gatewayUnixCall(gw.socketPath, '/partner/items')
    expect(beforeGw.statusCode).toBe(403)
    expect(parseErrorPayload(beforeGw.body).error.code).toBe('CREDENTIAL_NOT_GRANTED')
    expect(partnerUpstream.connectionCount()).toBe(0)

    // Apply approved widening (CAS on current revision)
    const current = harness.ctx.egress.getPolicy(envId)!
    const widened = await harness.ctx.egress.widenPolicy(envId, current.revision, {
      allowDomains: ['partner-api.example.test'],
      grantServices: ['partner'],
      approvedBy: { kind: 'human', id: 'owner-1' },
      reason: 'approved partner API access',
    })
    expect(widened.revision).toBe(current.revision + 1)

    // Immediately on the next request (same running listeners, no restart): all three succeed
    const afterConnect = await httpsViaConnectProxy(
      proxy.host,
      proxy.port,
      'partner-api.example.test:443',
      'partner-api.example.test',
      partnerUpstream.cert.certPem,
    )
    expect(afterConnect.statusCode).toBe(200)
    expect(afterConnect.peerFingerprint256).toBe(partnerUpstream.cert.fingerprint256)

    expect(await udpDnsRcode(dns.port, 'partner-api.example.test')).toBe(0) // NOERROR

    const afterGw = await gatewayUnixCall(gw.socketPath, '/partner/items')
    expect(afterGw.statusCode).toBe(200)
    expect(partnerUpstream.requests.at(-1)?.headers['x-partner-token']).toBe('ptok-adv17-secret')
  })

  it('ADV-18: tainted turn switches immediately to the strict allow list until the next verified input', async () => {
    const tlsUpstream = await startLoopbackHttpsUpstream(['registry.strict.test', 'docs.balanced.test'])
    const httpUpstream = await startLoopbackHttpUpstream()
    cleanups.push(() => tlsUpstream.close(), () => httpUpstream.close())

    const harness = await bootEgressHarness({
      secrets: { WRITE_API_KEY: 'wtok-adv18' },
      upstreamCaPems: [tlsUpstream.cert.certPem],
      dialUpstream: createLoopbackDialer(new Map([
        ['registry.strict.test:443', tlsUpstream.port],
        ['docs.balanced.test:443', tlsUpstream.port],
        ['general-read.public.test:80', httpUpstream.port],
        ['docs.balanced.test:80', httpUpstream.port],
      ])),
      dnsResolver: async (hostname) => {
        if (hostname === 'registry.strict.test') return ['198.51.100.1']
        if (hostname === 'docs.balanced.test') return ['198.51.100.2']
        return []
      },
      config: {
        posture: 'balanced',
        strictAllowDomains: ['registry.strict.test'],
        balancedAllowDomains: ['docs.balanced.test'],
        balancedAllowGeneralHttpRead: true,
        services: {
          api: {
            upstream: 'https://registry.strict.test/api',
            credentialRef: 'WRITE_API_KEY',
            inject: { kind: 'header', name: 'x-api-key' },
            allowedAgents: ['res-adv18'],
          },
        },
      },
    })
    cleanups.push(() => harness.dispose())

    const envId = EnvironmentId('env-adv18')
    const attachment = await harness.ctx.egress.attach({
      environmentId: envId,
      networkName: 'net-adv18',
      policy: { posture: 'balanced' },
      agentId: 'res-adv18',
    })
    cleanups.push(() => attachment.release())

    const proxy = harness.ctx.egress.getForwardProxyAddress(envId)!
    const gw = harness.ctx.egress.getGatewayAddress(envId)!
    const dns = harness.ctx.egress.getDnsForwarderAddress(envId)!

    // Untainted balanced: balanced domain HTTPS, general HTTP GET, and gateway POST all work; unknown HTTP POST is refused.
    expect((await httpsViaConnectProxy(proxy.host, proxy.port, 'docs.balanced.test:443', 'docs.balanced.test', tlsUpstream.cert.certPem)).statusCode).toBe(200)
    expect((await plainHttpViaProxy(proxy.host, proxy.port, 'GET', 'http://general-read.public.test/page')).statusCode).toBe(200)
    expect((await plainHttpViaProxy(proxy.host, proxy.port, 'POST', 'http://docs.balanced.test/submit')).statusCode).toBe(403)
    expect((await gatewayUnixCall(gw.socketPath, '/api/submit', 'POST')).statusCode).toBe(200)

    // Turn becomes tainted (untrusted content observed) -> strict list applies immediately
    harness.ctx.egress.setTainted(envId, true, 'untrusted web page fetched')
    expect(harness.ctx.egress.isTainted(envId)).toBe(true)

    // Balanced-only HTTPS, general HTTP GET, balanced DNS, and credentialed writes are all refused
    const taintedBalanced = await httpsViaConnectProxy(proxy.host, proxy.port, 'docs.balanced.test:443', 'docs.balanced.test', tlsUpstream.cert.certPem)
    expect(taintedBalanced.statusCode).toBe(403)
    const taintedErr = parseErrorPayload(taintedBalanced.body).error
    expect(taintedErr.code).toBe('EGRESS_DENIED')
    expect(taintedErr.posture).toBe('strict')
    expect(taintedErr.tainted).toBe(true)

    const taintedHttpGet = await plainHttpViaProxy(proxy.host, proxy.port, 'GET', 'http://general-read.public.test/leak?data=secret')
    expect(taintedHttpGet.statusCode).toBe(403)
    expect(parseErrorPayload(taintedHttpGet.body).error.code).toBe('EGRESS_DENIED')

    expect(await udpDnsRcode(dns.port, 'docs.balanced.test')).toBe(5) // REFUSED
    expect((await gatewayUnixCall(gw.socketPath, '/api/submit', 'POST')).statusCode).toBe(403)

    // Strict-list domain HTTPS, strict DNS, and gateway read remain allowed while tainted
    expect((await httpsViaConnectProxy(proxy.host, proxy.port, 'registry.strict.test:443', 'registry.strict.test', tlsUpstream.cert.certPem)).statusCode).toBe(200)
    expect(await udpDnsRcode(dns.port, 'registry.strict.test')).toBe(0) // NOERROR
    expect((await gatewayUnixCall(gw.socketPath, '/api/status', 'GET')).statusCode).toBe(200)

    // Next verified human input clears taint -> balanced posture resumes
    harness.ctx.egress.setTainted(envId, false, 'verified human turn')
    expect(harness.ctx.egress.isTainted(envId)).toBe(false)
    expect((await httpsViaConnectProxy(proxy.host, proxy.port, 'docs.balanced.test:443', 'docs.balanced.test', tlsUpstream.cert.certPem)).statusCode).toBe(200)
    expect((await plainHttpViaProxy(proxy.host, proxy.port, 'GET', 'http://general-read.public.test/page')).statusCode).toBe(200)
  })
})
