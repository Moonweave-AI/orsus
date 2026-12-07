/** The VNC opener reaches a loopback server through a relay process and releases process and lease exactly once. */
import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { relayVncOpener } from '../src/vnc.ts'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { eid, fakeOf } from './support/helpers.ts'
import { relayWorld, type RelayWorld } from './support/relay-world.ts'

describe('relayVncOpener', () => {
  let server: Server
  let connections: Socket[]
  let world: RelayWorld

  beforeEach(async () => {
    connections = []
    server = createServer((socket) => { connections.push(socket); socket.write('RFB 003.008\n'); socket.on('data', data => socket.write(data)) })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    world = relayWorld(tmpdir(), (server.address() as AddressInfo).port)
  })
  afterEach(async () => {
    for (const socket of connections) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  const open = (): ReturnType<ReturnType<typeof relayVncOpener>> =>
    relayVncOpener(() => Promise.resolve(world.world), { relayCommand: 'node', port: 5900, graceMs: 1000 })(eid('env-a'), '/work', new AbortController().signal)

  it('carries bytes both ways and releases the process and the lease once', async () => {
    const channel = await open()
    const received = await new Promise<string>((resolve) => { channel.socket.once('data', (data: Buffer) => { resolve(data.toString('utf8')) }) })
    expect(received).toBe('RFB 003.008\n')
    const echoed = new Promise<string>((resolve) => { channel.socket.once('data', (data: Buffer) => { resolve(data.toString('utf8')) }) })
    channel.socket.write('ping')
    expect(await echoed).toBe('ping')
    await Promise.all([channel.close(), channel.close()])
    expect(world.closed).toBe(1)
    expect(world.relays).toBe(1)
  })

  it('releases the lease when the world cannot start a relay', async () => {
    const failing = relayVncOpener(
      () => Promise.resolve({
        ...world.world,
        subprocess: fakeOf<SubprocessRuntime>({ spawn: () => { throw new Error('no process') } }),
      }),
      { relayCommand: 'node', port: 5900, graceMs: 1000 },
    )
    await expect(failing(eid('env-a'), '/work', new AbortController().signal)).rejects.toThrow('no process')
    expect(world.closed).toBe(1)
  })
})
