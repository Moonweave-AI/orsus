/** Egress tunnel Host side: handshake, streams, half-close, reset, credit, limits, violations, exec loss, and the restart lease. */
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EgressTunnel, EgressTunnelLease, encodeFrame, FRAME, FRAME_MAX_PAYLOAD_BYTES, TunnelError, type EgressTunnelLeaseOptions, type EgressTunnelOptions } from '../src/index.ts'
import { connectTo, FakeRelay, startService, type Service } from './support/tunnel-rig.ts'

const ROUTE = '/run/cantilune-egress/p.sock'
const WINDOW = FRAME_MAX_PAYLOAD_BYTES

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function service(handler: Parameters<typeof startService>[0]): Promise<Service> {
  const started = await startService(handler)
  cleanups.push(() => started.close())
  return started
}

function tunnelOver(relay: FakeRelay, options: Partial<EgressTunnelOptions> & Pick<EgressTunnelOptions, 'connect'>): EgressTunnel {
  const base = { session: relay.session, routes: [ROUTE], maxStreams: 4, windowBytes: WINDOW, readyTimeoutMs: 5000 }
  const tunnel = new EgressTunnel({ ...base, ...options })
  cleanups.push(() => tunnel.close())
  return tunnel
}

async function readyTunnel(path: string, options: Partial<EgressTunnelOptions> = {}): Promise<{ relay: FakeRelay; tunnel: EgressTunnel }> {
  const relay = new FakeRelay()
  const tunnel = tunnelOver(relay, { connect: () => connectTo(path), ...options })
  relay.ready()
  await tunnel.ready
  return { relay, tunnel }
}

describe('EgressTunnel handshake', () => {
  it('is ready once the relay reports READY', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('unused') } })
    relay.ready()
    await expect(tunnel.ready).resolves.toBeUndefined()
  })

  it.each([
    ['a frame other than READY', (relay: FakeRelay) => { relay.open(1) }],
    ['a READY with a stream id', (relay: FakeRelay) => { relay.send(FRAME.READY, 3) }],
    ['a READY with a payload', (relay: FakeRelay) => { relay.send(FRAME.READY, 0, Buffer.from('x')) }],
  ])('fails with a protocol error on %s before READY', async (_name, send) => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('unused') } })
    send(relay)
    await expect(tunnel.ready).rejects.toMatchObject({ kind: 'protocol' })
    await expect(tunnel.ended).resolves.toMatchObject({ kind: 'protocol' })
    expect(relay.terminations).toBeGreaterThan(0)
  })

  it('fails when READY does not arrive in time', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('unused') }, readyTimeoutMs: 20 })
    await expect(tunnel.ready).rejects.toMatchObject({ kind: 'ready-timeout' })
  })

  it('fails when the exec ends before READY', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('unused') } })
    relay.exit()
    await expect(tunnel.ready).rejects.toMatchObject({ kind: 'exited' })
  })

  it('names no path or Engine text in its failures', () => {
    for (const kind of ['exec', 'exited', 'ready-timeout', 'protocol', 'lost'] as const) {
      expect(new TunnelError(kind, { cause: new Error('/host/secret/path') }).message).not.toMatch(/[/\\]/u)
    }
  })
})

describe('EgressTunnel streams', () => {
  it('carries data both ways and half-closes each direction independently', async () => {
    const received: Buffer[] = []
    const listener = await service((socket) => {
      socket.on('data', (chunk) => { received.push(chunk); socket.write(`echo:${chunk.toString()}`) })
      socket.on('end', () => { socket.end() })
    })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    relay.send(FRAME.DATA, 1, Buffer.from('hello'))
    await vi.waitFor(() => { expect(relay.data(1).toString()).toBe('echo:hello') })
    expect(Buffer.concat(received).toString()).toBe('hello')

    relay.send(FRAME.END, 1)
    await relay.await(FRAME.END, 1)
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
    expect(relay.of(FRAME.RESET, 1)).toHaveLength(0)
  })

  it('keeps the container writable after the service ends its side', async () => {
    const received: Buffer[] = []
    const listener = await service((socket) => {
      socket.on('data', (chunk) => { received.push(chunk) })
      socket.end('bye')
    })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await relay.await(FRAME.END, 1)
    expect(relay.data(1).toString()).toBe('bye')
    relay.send(FRAME.DATA, 1, Buffer.from('late'))
    await vi.waitFor(() => { expect(Buffer.concat(received).toString()).toBe('late') })
    relay.send(FRAME.END, 1)
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
    expect(relay.of(FRAME.RESET, 1)).toHaveLength(0)
  })

  it('destroys the connection when the container resets the stream, without answering', async () => {
    const listener = await service(() => undefined)
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    relay.send(FRAME.RESET, 1)
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
    expect(relay.of(FRAME.RESET, 1)).toHaveLength(0)
  })

  it('ends the stream gracefully when the service closes its side and resets it when the connection fails', async () => {
    const listener = await service((socket) => { socket.destroy() })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await relay.await(FRAME.END, 1)
    expect(relay.of(FRAME.RESET, 1)).toHaveLength(0)

    const failing = new FakeRelay()
    const broken = new PassThrough({ allowHalfOpen: true })
    const tunnel = tunnelOver(failing, { connect: () => broken })
    failing.ready()
    await tunnel.ready
    failing.open(1)
    broken.destroy(new Error('connection reset'))
    await failing.await(FRAME.RESET, 1)
  })

  it('resets the stream when the service cannot be reached', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => connectTo('/tmp/dsh-tun-missing/none.sock') })
    relay.ready()
    await tunnel.ready
    relay.open(1)
    await relay.await(FRAME.RESET, 1)
  })

  it('resets the stream when the connect function refuses', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('released') } })
    relay.ready()
    await tunnel.ready
    relay.open(1)
    await relay.await(FRAME.RESET, 1)
  })

  it('maps each route index to its own socket path', async () => {
    const asked: string[] = []
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, {
      routes: ['/a', '/b'],
      connect: (socket) => { asked.push(socket); throw new Error('stop') },
    })
    relay.ready()
    await tunnel.ready
    relay.open(1, 1)
    relay.open(2, 0)
    await relay.await(FRAME.RESET, 2)
    expect(asked).toEqual(['/b', '/a'])
  })

  it('resets an open beyond the stream limit and keeps the others working', async () => {
    const listener = await service((socket) => { socket.on('data', (chunk) => { socket.write(chunk) }) })
    const { relay } = await readyTunnel(listener.path, { maxStreams: 1 })
    relay.open(1)
    relay.open(2)
    await relay.await(FRAME.RESET, 2)
    relay.send(FRAME.DATA, 1, Buffer.from('ok'))
    await vi.waitFor(() => { expect(relay.data(1).toString()).toBe('ok') })
    relay.send(FRAME.RESET, 1)
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
    relay.open(3)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(2) })
    expect(relay.of(FRAME.RESET, 3)).toHaveLength(0)
  })

  it('reassembles a frame that arrives in pieces', async () => {
    const listener = await service(() => undefined)
    const { relay } = await readyTunnel(listener.path)
    const open = encodeFrame(FRAME.OPEN, 1, Buffer.alloc(2))
    relay.sendRaw(open.subarray(0, 4))
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    relay.sendRaw(open.subarray(4, 10))
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(listener.connections).toHaveLength(0)
    relay.sendRaw(open.subarray(10))
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
  })

  it('ignores frames for streams it no longer knows', async () => {
    const listener = await service(() => undefined)
    const { relay } = await readyTunnel(listener.path)
    relay.send(FRAME.DATA, 9, Buffer.from('late'))
    relay.send(FRAME.END, 9)
    relay.send(FRAME.RESET, 9)
    relay.window(9, 10)
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    expect(relay.frames).toEqual([])
  })
})

describe('EgressTunnel credit', () => {
  it('sends service data only within the credit and resumes when the container returns it', async () => {
    const total = WINDOW * 2 + 100
    const listener = await service((socket) => { socket.write(Buffer.alloc(total, 7)) })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(WINDOW) })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(relay.data(1).length).toBe(WINDOW)
    relay.window(1, WINDOW)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(2 * WINDOW) })
    relay.window(1, 100)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(total) })
    expect(relay.data(1).every(byte => byte === 7)).toBe(true)
  })

  it('splits a chunk that exceeds the credit and keeps its order', async () => {
    const chunk = Buffer.from(Array.from({ length: WINDOW + 10 }, (_value, index) => index % 251))
    const listener = await service((socket) => { socket.write(chunk) })
    const { relay } = await readyTunnel(listener.path, { windowBytes: WINDOW })
    relay.open(1)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(WINDOW) })
    relay.window(1, 10)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(WINDOW + 10) })
    expect(relay.data(1).equals(chunk)).toBe(true)
  })

  it('splits a chunk over a window smaller than the chunk', async () => {
    const listener = await service((socket) => { socket.write(Buffer.alloc(25, 3)) })
    const { relay } = await readyTunnel(listener.path, { windowBytes: 10 })
    relay.open(1)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(10) })
    relay.window(1, 10)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(20) })
    relay.window(1, 5)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(25) })
  })

  it('sends END once when credit returns after the stream ended', async () => {
    const listener = await service((socket) => { socket.end('bye') })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await relay.await(FRAME.END, 1)
    relay.window(1, 0)
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(relay.of(FRAME.END, 1)).toHaveLength(1)
  })

  it('delivers the end of the data after the credit returned, even when the socket closed meanwhile', async () => {
    const tail = Buffer.alloc(WINDOW + 5, 9)
    const listener = await service((socket) => { socket.end(tail) })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(relay.data(1).length).toBe(WINDOW) })
    relay.send(FRAME.END, 1)
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
    relay.window(1, 5)
    await relay.await(FRAME.END, 1)
    expect(relay.data(1).length).toBe(WINDOW + 5)
    expect(relay.of(FRAME.RESET, 1)).toHaveLength(0)
  })

  it('returns credit after it wrote at least half the window to the service', async () => {
    const listener = await service((socket) => { socket.resume() })
    const { relay } = await readyTunnel(listener.path)
    relay.open(1)
    relay.send(FRAME.DATA, 1, Buffer.alloc(WINDOW / 2 - 1))
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(relay.of(FRAME.WINDOW, 1)).toHaveLength(0)
    relay.send(FRAME.DATA, 1, Buffer.alloc(1))
    const [granted] = await relay.await(FRAME.WINDOW, 1)
    expect(granted?.payload.readUInt32BE(0)).toBe(WINDOW / 2)
  })
})

describe('EgressTunnel protocol violations', () => {
  const rejected: Array<[string, (relay: FakeRelay) => void]> = [
    ['an OPEN for stream 0', (relay) => { relay.open(0) }],
    ['an OPEN for a route that does not exist', (relay) => { relay.open(1, 5) }],
    ['an OPEN with a malformed payload', (relay) => { relay.send(FRAME.OPEN, 1, Buffer.from('x')) }],
    ['an OPEN for a stream that is open', (relay) => { relay.open(1); relay.open(1) }],
    ['a WINDOW with a malformed payload', (relay) => { relay.send(FRAME.WINDOW, 1, Buffer.from('xx')) }],
    ['a WINDOW above the window', (relay) => { relay.open(1); relay.window(1, 1) }],
    ['DATA above the window', (relay) => { relay.open(1); relay.send(FRAME.DATA, 1, Buffer.alloc(WINDOW)); relay.send(FRAME.DATA, 1, Buffer.alloc(1)) }],
    ['DATA after END', (relay) => { relay.open(1); relay.send(FRAME.END, 1); relay.send(FRAME.DATA, 1, Buffer.from('x')) }],
    ['a second READY', (relay) => { relay.ready() }],
    ['an unknown frame type', (relay) => { relay.send(99, 1) }],
    ['a payload over the maximum', (relay) => { relay.sendRaw(Buffer.from([FRAME.DATA, 0, 0, 0, 1, 0, 0xff, 0xff, 0xff])) }],
  ]

  it.each(rejected)('ends the tunnel on %s', async (_name, send) => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    send(relay)
    await expect(tunnel.ended).resolves.toMatchObject({ kind: 'protocol' })
    expect(relay.terminations).toBeGreaterThan(0)
    for (const socket of listener.connections) await vi.waitFor(() => { expect(socket.destroyed).toBe(true) })
  })
})

describe('EgressTunnel ending', () => {
  it('destroys every stream and reports a lost relay when the exec ends', async () => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    relay.exit()
    await expect(tunnel.ended).resolves.toMatchObject({ kind: 'lost' })
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
  })

  it('closes on request, once, and reports no failure', async () => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    await tunnel.close()
    await tunnel.close()
    await expect(tunnel.ended).resolves.toBeUndefined()
    await vi.waitFor(() => { expect(listener.connections[0]?.destroyed).toBe(true) })
  })

  it('closes before READY with an exited failure for `ready`', async () => {
    const relay = new FakeRelay()
    const tunnel = tunnelOver(relay, { connect: () => { throw new Error('unused') } })
    await tunnel.close()
    await expect(tunnel.ready).rejects.toMatchObject({ kind: 'exited' })
  })

  it('ignores the frames that follow a violation in the same chunk', async () => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    relay.sendRaw(Buffer.concat([encodeFrame(99, 1), encodeFrame(FRAME.OPEN, 1, Buffer.alloc(2))]))
    await expect(tunnel.ended).resolves.toMatchObject({ kind: 'protocol' })
    expect(listener.connections).toHaveLength(0)
  })

  it('tolerates a write error on the exec input', async () => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    relay.session.output.emit('error', new Error('broken pipe'))
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    await tunnel.close()
  })

  it('does not write once it ended', async () => {
    const listener = await service(() => undefined)
    const { relay, tunnel } = await readyTunnel(listener.path)
    relay.open(1)
    await vi.waitFor(() => { expect(listener.connections).toHaveLength(1) })
    await tunnel.close()
    relay.open(2)
    relay.send(FRAME.DATA, 1, Buffer.from('x'))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(relay.frames.filter(frame => frame.id === 2)).toEqual([])
  })
})

describe('EgressTunnelLease', () => {
  interface Script {
    readonly relays: FakeRelay[]
    readonly options: EgressTunnelLeaseOptions
    readonly failures: TunnelError[]
  }

  /** `behaviors[n]` decides the n-th exec: `ready`, `silent` (never READY), `refuse` (the Engine rejects), or `exit` (ready, then ends). */
  function script(behaviors: readonly ('ready' | 'silent' | 'refuse')[], overrides: Partial<EgressTunnelLeaseOptions> = {}): Script {
    const relays: FakeRelay[] = []
    const failures: TunnelError[] = []
    let calls = 0
    const options: EgressTunnelLeaseOptions = {
      openExec: () => {
        const behavior = behaviors[Math.min(calls++, behaviors.length - 1)]
        if (behavior === 'refuse') return Promise.reject(new Error('engine refused /host/path'))
        const relay = new FakeRelay()
        relays.push(relay)
        if (behavior === 'ready') relay.ready()
        return Promise.resolve(relay.session)
      },
      routes: [ROUTE],
      connect: () => { throw new Error('unused') },
      maxStreams: 4,
      windowBytes: WINDOW,
      readyTimeoutMs: 30,
      restarts: 2,
      restartDelayMs: 1,
      onFailure: (error) => { failures.push(error) },
      ...overrides,
    }
    return { relays, options, failures }
  }

  async function opened(rig: Script, signal?: AbortSignal): Promise<EgressTunnelLease> {
    const lease = await EgressTunnelLease.open(rig.options, signal)
    cleanups.push(() => lease.close())
    return lease
  }

  it('opens the relay once and closes it with the lease', async () => {
    const rig = script(['ready'])
    const lease = await opened(rig)
    expect(rig.relays).toHaveLength(1)
    await lease.close()
    await lease.close()
    expect(rig.relays[0]?.terminations).toBeGreaterThan(0)
    expect(rig.failures).toEqual([])
  })

  it('retries a first start that fails and reports the last failure when every try fails', async () => {
    const rig = script(['refuse', 'silent', 'ready'])
    await opened(rig)
    expect(rig.relays).toHaveLength(2)

    const failing = script(['refuse'])
    await expect(EgressTunnelLease.open(failing.options)).rejects.toMatchObject({ kind: 'exec' })
    await expect(EgressTunnelLease.open(script(['silent']).options)).rejects.toMatchObject({ kind: 'ready-timeout' })
  })

  it('keeps no Engine text in the failure message', async () => {
    const error = await EgressTunnelLease.open(script(['refuse']).options).catch((caught: unknown) => caught)
    expect((error as TunnelError).message).not.toContain('/host/path')
    expect((error as TunnelError).cause).toBeInstanceOf(Error)
  })

  it('restarts the relay when its exec ends and keeps serving', async () => {
    const rig = script(['ready'])
    await opened(rig)
    rig.relays[0]?.exit()
    await vi.waitFor(() => { expect(rig.relays).toHaveLength(2) })
    rig.relays[1]?.exit()
    await vi.waitFor(() => { expect(rig.relays).toHaveLength(3) })
    expect(rig.failures).toEqual([])
  })

  it('reports a lost relay once when every restart fails', async () => {
    const rig = script(['ready', 'refuse'])
    await opened(rig)
    rig.relays[0]?.exit()
    await vi.waitFor(() => { expect(rig.failures).toHaveLength(1) })
    expect(rig.failures[0]).toMatchObject({ kind: 'lost', cause: { kind: 'exec' } })
  })

  it('reports a lost relay at once when no restart is allowed', async () => {
    const rig = script(['ready'], { restarts: 0 })
    await opened(rig)
    rig.relays[0]?.exit()
    await vi.waitFor(() => { expect(rig.failures).toHaveLength(1) })
    expect(rig.failures[0]).toMatchObject({ kind: 'lost' })
  })

  it('stops restarting once closed', async () => {
    const rig = script(['ready', 'refuse'], { restartDelayMs: 200 })
    const lease = await opened(rig)
    rig.relays[0]?.exit()
    await lease.close()
    await new Promise((resolve) => { setTimeout(resolve, 250) })
    expect(rig.relays).toHaveLength(1)
    expect(rig.failures).toEqual([])
  })

  it('reports nothing when the lease closes while a restart is failing', async () => {
    let calls = 0
    let refuse: (reason: Error) => void = () => undefined
    const rig = script(['ready'], {
      openExec: () => {
        if (calls++ === 0) {
          const relay = new FakeRelay()
          rig.relays.push(relay)
          relay.ready()
          return Promise.resolve(relay.session)
        }
        return new Promise((_resolve, reject) => { refuse = reject })
      },
    })
    const lease = await opened(rig)
    rig.relays[0]?.exit()
    await vi.waitFor(() => { expect(calls).toBe(2) })
    const closing = lease.close()
    refuse(new Error('engine refused'))
    await closing
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(rig.failures).toEqual([])
  })

  it('ends an opening that is cancelled', async () => {
    const rig = script(['silent'], { readyTimeoutMs: 5000 })
    const controller = new AbortController()
    const pending = EgressTunnelLease.open(rig.options, controller.signal)
    await vi.waitFor(() => { expect(rig.relays).toHaveLength(1) })
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    expect(rig.relays[0]?.terminations).toBeGreaterThan(0)
  })

  it('rejects an Engine request that was cancelled instead of wrapping it', async () => {
    const rig = script(['ready'], {
      openExec: signal => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('engine aborted')) }) }),
    })
    const controller = new AbortController()
    const pending = EgressTunnelLease.open(rig.options, controller.signal)
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow()
  })

  it('closes a relay that became ready after the opening was cancelled', async () => {
    const rig = script(['ready'])
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(EgressTunnelLease.open(rig.options, controller.signal)).rejects.toThrow('cancelled')
    expect(rig.relays).toHaveLength(0)
  })
})
