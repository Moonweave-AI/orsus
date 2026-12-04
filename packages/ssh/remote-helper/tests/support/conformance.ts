/** Behavior every HelperTransport must exhibit when driven by RemoteHelperClient and the real framing. */
import { once } from 'node:events'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import {
  RemoteHelperClient, RemoteHelperTransportError, SshRpcPeer, streamEndpointSchema, transportLabel,
  type RemoteHelperConnection, type SshStreamEndpoint,
} from '../../src/index.ts'
import { FAKE_HELPER_HASH } from './fake-helper.ts'
import { HARNESS_TIMEOUT_MS, type TransportHarness } from './harnesses.ts'

const echoSchema = z.object({ n: z.number() })

/**
 * Register the shared conformance suite for one transport.
 * @param kind - expected `HelperTransport.kind`.
 * @param create - builds a fresh harness for each test.
 * @param skip - true on platforms where the transport cannot run.
 */
export function describeTransportConformance(kind: string, create: () => Promise<TransportHarness>, skip = false): void {
  // The real helper processes and sockets exceed the default 5 s timeout on a loaded host.
  describe.skipIf(skip)(`HelperTransport conformance: ${kind}`, { timeout: 30_000 }, () => {
    async function connect(): Promise<{ harness: TransportHarness; client: RemoteHelperConnection }> {
      const harness = await create()
      const client = new RemoteHelperClient(harness.transport, {
        launch: { kind: 'executable' }, helperHash: FAKE_HELPER_HASH, workspace: '/workspace',
        requestTimeoutMs: HARNESS_TIMEOUT_MS, maxFrameBytes: 64 * 1024, maxPending: 8, leaseMs: 60_000,
      })
      onTestFinished(async () => {
        await client.dispose()
        await harness.dispose()
      })
      return { harness, client }
    }
    const openStream = (client: RemoteHelperConnection, mode: 'echo' | 'flood'): Promise<SshStreamEndpoint> =>
      client.request('stream.open', mode, streamEndpointSchema)

    it('declares its kind and completes the verified handshake', async () => {
      const { harness, client } = await connect()
      expect(harness.transport.kind).toBe(kind)
      expect((await client.ready).hash).toBe(FAKE_HELPER_HASH)
      expect(await client.request('echo', { n: 7 }, echoSchema)).toEqual({ n: 7 })
    })

    it('carries a TLS-PSK authenticated data stream both ways', async () => {
      const { harness, client } = await connect()
      const stream = await client.connectStream(await openStream(client, 'echo'))
      stream.resume()
      const reply = once(stream, 'data')
      stream.write('ping')
      expect(String((await reply)[0])).toBe('ping')
      stream.destroy()
      await vi.waitFor(async () => { expect(await harness.events()).toContain('echo:closed') })
    })

    it('refuses a data stream authenticated with the wrong per-stream key', async () => {
      const { harness, client } = await connect()
      const endpoint = await openStream(client, 'echo')
      const forged = { ...endpoint, capability: (endpoint.capability[0] === '0' ? '1' : '0') + endpoint.capability.slice(1) }
      await expect(client.connectStream(forged)).rejects.toThrow()
      expect(await harness.events()).not.toContain('echo:secure')
      expect(await client.request('echo', { n: 1 }, echoSchema)).toEqual({ n: 1 })
    })

    it('cancels a request in the middle of a live stream without disturbing the stream', async () => {
      const { harness, client } = await connect()
      const stream = await client.connectStream(await openStream(client, 'flood'))
      stream.resume()
      await once(stream, 'data')
      const controller = new AbortController()
      const pending = client.request('hang', {}, z.null(), controller.signal, true)
      await vi.waitFor(async () => { expect(await harness.events()).toContain('hang:started') })
      controller.abort()
      await expect(pending).rejects.toThrow('cancelled')
      await vi.waitFor(async () => { expect(await harness.events()).toContain('hang:cancelled') })
      await once(stream, 'data')
      expect(stream.destroyed).toBe(false)
      expect(await client.request('echo', { n: 2 }, echoSchema)).toEqual({ n: 2 })
      stream.destroy()
      await vi.waitFor(async () => { expect(await harness.events()).toContain('flood:closed') })
    })

    it('aborts stream establishment and stays usable', async () => {
      const { client } = await connect()
      const endpoint = await openStream(client, 'echo')
      const controller = new AbortController()
      const pending = client.connectStream(endpoint, controller.signal)
      controller.abort(new Error('caller gave up'))
      await expect(pending).rejects.toThrow()
      expect(await client.request('echo', { n: 3 }, echoSchema)).toEqual({ n: 3 })
    })

    it('reports an unconfirmed outcome when the helper crashes mid-request', async () => {
      const { client } = await connect()
      await client.ready
      const inflight = client.request('hang', {}, z.null(), undefined, true)
      const crashed = client.request('crash', {}, z.null(), undefined, true)
      const failures = await Promise.allSettled([inflight, crashed])
      const expectedLabel = transportLabel(kind)
      for (const failure of failures) {
        expect(failure.status).toBe('rejected')
        const reason: unknown = (failure as PromiseRejectedResult).reason
        expect(reason).toBeInstanceOf(RemoteHelperTransportError)
        expect(String(reason)).toMatch(/outcome.*unknown|unknown/u)
        expect(String(reason)).toContain(expectedLabel)
        if (kind !== 'ssh') expect(String(reason)).not.toContain('SSH ')
      }
      await expect(client.request('echo', { n: 4 }, echoSchema)).rejects.toThrow()
      await expect(client.connectStream({ path: '/x', capability: '0'.repeat(64) })).rejects.toThrow()
    })

    it('notifies close listeners of carrier loss and releases every carrier resource on dispose', async () => {
      const harness = await create()
      onTestFinished(async () => { await harness.dispose() })
      const channel = await harness.transport.open()
      const lost = Promise.withResolvers<Error>()
      channel.onClose((error) => { lost.resolve(error) })
      const peer = new SshRpcPeer(channel.input, channel.output, 64 * 1024, 8)
      const crash = peer.request('crash', {}, z.null()).catch((error: unknown) => error)
      expect((await lost.promise).message).toMatch(/unknown/u)
      expect(String(await crash)).toMatch(/unknown/u)
      await channel.close()
      await channel.close()
      await harness.transport.close()
      expect(harness.quiescent()).toBe(true)
    })

    it('leaves nothing running after an orderly dispose', async () => {
      const { harness, client } = await connect()
      await client.ready
      const stream = await client.connectStream(await openStream(client, 'echo'))
      expect(stream.destroyed).toBe(false)
      await client.dispose()
      expect(stream.destroyed).toBe(true)
      expect(harness.quiescent()).toBe(true)
    })
  })
}
