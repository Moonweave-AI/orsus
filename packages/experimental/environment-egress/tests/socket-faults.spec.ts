/** Failure paths of the Unix socket listeners: a socket that cannot be opened up, a loose socket root, and connection faults. */

import { chmod, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { connect as netConnect, createServer, Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { buildDnsQueryPacket, startDnsForwarder } from '../src/dns.ts'
import { listenServer } from '../src/gateway.ts'
import { bootEgressHarness } from './support/harness.ts'

const failingChmod = vi.hoisted(() => ({ message: undefined as string | undefined }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    chmod: async (...args: Parameters<typeof actual.chmod>) => {
      if (failingChmod.message !== undefined && String(args[0]).endsWith('.sock')) throw new Error(failingChmod.message)
      await actual.chmod(...args)
    },
  }
})

function frame(packet: Buffer): Buffer {
  const out = Buffer.alloc(2 + packet.length)
  out.writeUInt16BE(packet.length, 0)
  packet.copy(out, 2)
  return out
}

describe('socket listener faults', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    failingChmod.message = undefined
    vi.restoreAllMocks()
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function tempDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-sf-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    return directory
  }

  /** Collect every socket a net server accepts from now on. */
  function acceptedSockets(): Socket[] {
    const accepted: Socket[] = []
    // eslint-disable-next-line @typescript-eslint/unbound-method -- `emit` is called on the receiving server below
    const emit = Server.prototype.emit as (this: Server, event: string | symbol, ...args: unknown[]) => boolean
    vi.spyOn(Server.prototype, 'emit').mockImplementation(function (this: Server, event: string | symbol, ...args: unknown[]) {
      if (event === 'connection') accepted.push(args[0] as Socket)
      return emit.call(this, event, ...args)
    })
    return accepted
  }

  it('fails the attachment with EGRESS_UPSTREAM_ERROR when the socket root is open to other users', async () => {
    const root = join(await tempDirectory(), 'open')
    await mkdir(root, { mode: 0o755 })
    await chmod(root, 0o755)
    const harness = await bootEgressHarness({ config: { socketRoot: root } })
    cleanups.push(() => harness.dispose())
    await expect(harness.ctx.egress.attach({ environmentId: EnvironmentId('env-open'), networkName: 'n', policy: { posture: 'balanced' } }))
      .rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
  })

  it('releases every socket and fails with EGRESS_UPSTREAM_ERROR when a socket cannot be opened up', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: true } })
    cleanups.push(() => harness.dispose())
    failingChmod.message = 'chmod refused'
    const environmentId = EnvironmentId('env-chmod')
    const rejection = harness.ctx.egress.attach({ environmentId, networkName: 'n', policy: { posture: 'balanced' } })
    await expect(rejection).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    expect(harness.ctx.egress.getGatewayAddress(environmentId)).toBeUndefined()
    failingChmod.message = undefined
    const attachment = await harness.ctx.egress.attach({ environmentId, networkName: 'n', policy: { posture: 'balanced' } })
    expect((await readdir(attachment.mounts[0]!.source)).sort()).toEqual(['d.sock', 'g.sock', 'p.sock'])
    await attachment.release()
  })

  it('rejects when a server cannot bind its socket path', async () => {
    const directory = await tempDirectory()
    await expect(listenServer(createServer(), join(directory, 'absent', 'x.sock'))).rejects.toThrow(/listen/)
  })

  it('serves a DNS message split across chunks and drops the reply of a client that left', async () => {
    const directory = await tempDirectory()
    const socketPath = join(directory, 'd.sock')
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const forwarder = await startDnsForwarder({
      socketPath,
      ttlSeconds: 5,
      idleTimeoutMs: 5000,
      maxMessageBytes: 4096,
      maxPendingBytes: 65_536,
      maxInFlightPerSocket: 64,
      maxConnections: 64,
      resolve: async (hostname) => {
        if (hostname === 'slow.test') await held
        return ['93.184.216.34']
      },
    })
    cleanups.push(() => forwarder.close())

    const split = frame(buildDnsQueryPacket(7, 'split.test'))
    const reply = await new Promise<Buffer>((resolve, reject) => {
      const client = netConnect({ path: socketPath }, () => {
        client.write(split.subarray(0, 1))
        setTimeout(() => { client.write(split.subarray(1, 9)) }, 20)
        setTimeout(() => { client.write(split.subarray(9)) }, 40)
      })
      client.once('data', (chunk) => { client.destroy(); resolve(chunk) })
      client.once('error', reject)
    })
    expect(reply.readUInt16BE(2)).toBe(7)

    const leaver = netConnect({ path: socketPath })
    await new Promise<void>((resolve) => { leaver.once('connect', () => { leaver.write(frame(buildDnsQueryPacket(8, 'slow.test'))); resolve() }) })
    await new Promise<void>((resolve) => { setTimeout(resolve, 30) })
    leaver.destroy()
    await new Promise<void>((resolve) => { leaver.once('close', () => { resolve() }) })
    release()
  })

  it('destroys a DNS connection that reports a socket error', async () => {
    const directory = await tempDirectory()
    const socketPath = join(directory, 'd.sock')
    const forwarder = await startDnsForwarder({
      socketPath,
      ttlSeconds: 5,
      idleTimeoutMs: 5000,
      maxMessageBytes: 4096,
      maxPendingBytes: 65_536,
      maxInFlightPerSocket: 64,
      maxConnections: 64,
      resolve: async () => [],
    })
    cleanups.push(() => forwarder.close())
    const accepted = acceptedSockets()
    const client = netConnect({ path: socketPath })
    await new Promise<void>((resolve) => { client.once('connect', () => { resolve() }) })
    await vi.waitFor(() => { expect(accepted).toHaveLength(1) })
    accepted[0]!.emit('error', new Error('connection fault'))
    expect(accepted[0]!.destroyed).toBe(true)
    client.destroy()
  })

  it('destroys a forward-proxy connection that reports a socket error', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: false } })
    cleanups.push(() => harness.dispose())
    const environmentId = EnvironmentId('env-proxy-fault')
    const attachment = await harness.ctx.egress.attach({ environmentId, networkName: 'n', policy: { posture: 'balanced' } })
    cleanups.push(() => attachment.release())
    const accepted = acceptedSockets()
    const client = netConnect({ path: harness.ctx.egress.getForwardProxyAddress(environmentId)!.socketPath })
    await new Promise<void>((resolve) => { client.once('connect', () => { resolve() }) })
    await vi.waitFor(() => { expect(accepted).toHaveLength(1) })
    accepted[0]!.emit('error', new Error('connection fault'))
    expect(accepted[0]!.destroyed).toBe(true)
    client.destroy()
  })
})
