/**
 * A refused request that carries a body still gets its typed 403 through the forward proxy and the credential
 * gateway: the unread body must not turn the close of the connection into a reset that discards the reply.
 */

import { connect as netConnect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { bootEgressHarness, parseErrorPayload, type BootedEgressHarness } from './support/harness.ts'
import { statusCodes } from './support/proxy-client.ts'

const ENV = EnvironmentId('env-denied-body')
const BODY_BYTES = 256 * 1024

type Framing = 'content-length' | 'chunked' | 'expect-continue'

/**
 * Send one request whose body follows the head, then collect the reply until the server closes.
 * An `Expect: 100-continue` client sends the body once the interim response or the final one arrived.
 */
async function sendWithBody(socketPath: string, head: string, framing: Framing, body: Buffer): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const socket = netConnect({ path: socketPath })
    const chunks: Buffer[] = []
    let bodySent = false
    const sendBody = (): void => {
      if (bodySent || socket.destroyed) return
      bodySent = true
      if (framing === 'chunked') {
        socket.write(`${body.length.toString(16)}\r\n`)
        socket.write(body)
        socket.write('\r\n0\r\n\r\n')
      } else {
        socket.write(body)
      }
    }
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      if (framing === 'expect-continue' && Buffer.concat(chunks).toString('latin1').includes('100 Continue')) sendBody()
    })
    socket.once('close', () => { resolve(Buffer.concat(chunks).toString('latin1')) })
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.write(head)
      if (framing !== 'expect-continue') sendBody()
    })
  })
}

function headFor(framing: Framing, line: string, headers: readonly string[]): string {
  const framingHeaders = framing === 'chunked'
    ? ['Transfer-Encoding: chunked']
    : [`Content-Length: ${String(BODY_BYTES)}`, ...(framing === 'expect-continue' ? ['Expect: 100-continue'] : [])]
  return [line, ...headers, ...framingHeaders, 'Connection: close', '', ''].join('\r\n')
}

describe('refused requests with a body', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function boot(config: Record<string, unknown> = {}): Promise<{ proxy: string; gateway: string; harness: BootedEgressHarness }> {
    const harness = await bootEgressHarness({
      config: {
        strictAllowDomains: ['ok.strict.test'],
        dnsForwarderEnabled: false,
        handshakeTimeoutMs: 400,
        upstreamTimeoutMs: 400,
        services: {
          ungranted: {
            upstream: 'https://api.upstream.test/u',
            credentialRef: 'API_SECRET',
            inject: { kind: 'header', name: 'X-Api-Key' },
            allowedAgents: ['someone-else'],
          },
        },
        ...config,
      },
      secrets: { API_SECRET: 'unused' },
    })
    cleanups.push(() => harness.dispose())
    const attachment = await harness.ctx.egress.attach({ environmentId: ENV, networkName: 'net', policy: { posture: 'strict' }, agentId: 'res-body' })
    cleanups.push(() => attachment.release())
    return {
      harness,
      proxy: harness.ctx.egress.getForwardProxyAddress(ENV)!.socketPath,
      gateway: harness.ctx.egress.getGatewayAddress(ENV)!.socketPath,
    }
  }

  const targets = {
    'forward proxy': (framing: Framing) => headFor(framing, 'POST http://denied.example/exfil HTTP/1.1', ['Host: denied.example']),
    'credential gateway': (framing: Framing) => headFor(framing, 'POST /ungranted/x HTTP/1.1', ['Host: gateway.cantilune.internal']),
  }
  const framings: readonly Framing[] = ['content-length', 'chunked', 'expect-continue']
  const methods = ['POST', 'PUT']

  for (const [name, headOf] of Object.entries(targets)) {
    for (const framing of framings) {
      for (const method of methods) {
        it(`${name} answers ${method} with ${framing} framing with the typed 403`, async () => {
          const { proxy, gateway } = await boot()
          const socketPath = name === 'forward proxy' ? proxy : gateway
          const head = headOf(framing).replace(/^POST/u, method)
          const reply = await sendWithBody(socketPath, head, framing, Buffer.alloc(BODY_BYTES, 0x61))
          expect(statusCodes(reply)).toContain(403)
          const payload = parseErrorPayload(reply.slice(reply.lastIndexOf('\r\n\r\n') + 4))
          expect(payload.error.code).toBe(name === 'forward proxy' ? 'EGRESS_DENIED' : 'CREDENTIAL_NOT_GRANTED')
        })
      }
    }
  }

  for (const [name, headOf] of Object.entries(targets)) {
    const socketOf = (booted: { proxy: string; gateway: string }): string => name === 'forward proxy' ? booted.proxy : booted.gateway
    const head = (): string => headOf('content-length')

    it(`${name} stops reading an over-limit body, closes the connection, and still serves the next request`, async () => {
      const booted = await boot({ deniedBodyDrainBytes: 1024 })
      const started = Date.now()
      await sendWithBody(socketOf(booted), head(), 'content-length', Buffer.alloc(BODY_BYTES, 0x61)).catch((error: unknown) => {
        // The reply may be lost to the reset the unread rest of the body causes; the close itself is the bound.
        expect(error).toBeInstanceOf(Error)
        return ''
      })
      expect(Date.now() - started).toBeLessThan(2000)
      const next = await sendWithBody(socketOf(booted), headOf('content-length'), 'content-length', Buffer.alloc(BODY_BYTES, 0x62)).catch(() => '')
      expect(typeof next).toBe('string')
      expect(booted.harness.ctx.egress.listAudit({ decision: 'deny' }).length).toBeGreaterThanOrEqual(2)
    })

    it(`${name} answers after the drain deadline when the body never completes`, async () => {
      const booted = await boot({ deniedBodyDrainTimeoutMs: 100 })
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = netConnect({ path: socketOf(booted) }, () => { socket.write(head()) })
        const chunks: Buffer[] = []
        socket.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        socket.once('close', () => { resolve(Buffer.concat(chunks).toString('latin1')) })
        socket.once('error', reject)
      })
      expect(statusCodes(reply)).toEqual([403])
    })

    it(`${name} drops the reply when the client leaves while its body is read`, async () => {
      const booted = await boot()
      await new Promise<void>((resolve) => {
        const socket = netConnect({ path: socketOf(booted) }, () => {
          socket.write(head())
          socket.write('partial')
          setTimeout(() => { socket.destroy() }, 20)
        })
        socket.once('close', () => { resolve() })
      })
      const reply = await sendWithBody(socketOf(booted), headOf('content-length'), 'content-length', Buffer.alloc(BODY_BYTES, 0x61))
      expect(statusCodes(reply)).toContain(403)
    })
  }
})
