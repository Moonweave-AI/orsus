import { createSocket } from 'node:dgram'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PassThrough } from 'node:stream'
import { FRAME, FRAME_HEADER_BYTES, FRAME_MAX_PAYLOAD_BYTES, FrameDecoder, encodeFrame, parseRoutes, parseTunnelArguments, startRelay, startTunnelRelay } from '../images/env-core/egress-relay.mjs'

function listenOnSocket(server: Server, path: string): Promise<void> {
  return new Promise((resolve) => { server.listen(path, resolve) })
}

describe('egress relay', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function scratch(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'rl-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    return directory
  }

  function own(server: Server): void {
    cleanups.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
  }

  it('parses route arguments and rejects malformed ones', () => {
    expect(parseRoutes(['tcp:3128=/run/e/p.sock', 'dns:5353=/run/e/d.sock'])).toEqual([
      { kind: 'tcp', port: 3128, socket: '/run/e/p.sock' },
      { kind: 'dns', port: 5353, socket: '/run/e/d.sock' },
    ])
    expect(() => parseRoutes([])).toThrow('no routes')
    expect(() => parseRoutes(['tcp:0=/x'])).toThrow('invalid route')
    expect(() => parseRoutes(['tcp:70000=/x'])).toThrow('invalid route')
    expect(() => parseRoutes(['udp:53=/x'])).toThrow('invalid route')
    expect(() => parseRoutes(['tcp:80=relative'])).toThrow('invalid route')
  })

  it('copies a TCP connection to the Unix socket in both directions', async () => {
    const directory = await scratch()
    const path = join(directory, 'p.sock')
    const upstream = createServer((socket: Socket) => {
      socket.on('data', (chunk) => { socket.write(`echo:${chunk.toString()}`) })
      socket.on('error', () => undefined)
    })
    own(upstream)
    await listenOnSocket(upstream, path)
    const relay = await startRelay([{ kind: 'tcp', port: 0, socket: path }])
    cleanups.push(() => relay.close())
    const port = relay.ports[0]!
    expect(port).toBeGreaterThan(0)

    const reply = await new Promise<string>((resolve, reject) => {
      const client = connect(port, '127.0.0.1', () => { client.write('ping') })
      client.on('data', (chunk) => { resolve(chunk.toString()); client.destroy() })
      client.on('error', reject)
    })
    expect(reply).toBe('echo:ping')
  })

  it('preserves responses when the client half-closes its write side before the upstream answers', async () => {
    const directory = await scratch()
    const path = join(directory, 'half.sock')
    const upstream = createServer({ allowHalfOpen: true }, (socket: Socket) => {
      const chunks: Buffer[] = []
      socket.on('data', (chunk) => { chunks.push(chunk) })
      socket.on('end', () => {
        setTimeout(() => {
          socket.end(`reply:${Buffer.concat(chunks).toString('utf8')}`)
        }, 25)
      })
      socket.on('error', () => undefined)
    })
    own(upstream)
    await listenOnSocket(upstream, path)
    const relay = await startRelay([{ kind: 'tcp', port: 0, socket: path }])
    cleanups.push(() => relay.close())

    const received = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      const client = connect({ port: relay.ports[0]!, host: '127.0.0.1', allowHalfOpen: true }, () => {
        client.end('GET / HTTP/1.1\r\n\r\n')
      })
      client.on('data', (chunk) => { chunks.push(chunk) })
      client.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
      client.on('error', reject)
    })
    expect(received).toBe('reply:GET / HTTP/1.1\r\n\r\n')
  })

  it('delivers an early upstream error response even while the client keeps writing', async () => {
    const directory = await scratch()
    const path = join(directory, 'early.sock')
    const earlyReply = 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 14\r\n\r\naccess refused'
    const upstream = createServer((socket: Socket) => {
      socket.once('data', () => {
        socket.end(earlyReply)
      })
      socket.on('error', () => undefined)
    })
    own(upstream)
    await listenOnSocket(upstream, path)
    const relay = await startRelay([{ kind: 'tcp', port: 0, socket: path }])
    cleanups.push(() => relay.close())

    const received = await new Promise<string>((resolve) => {
      const chunks: Buffer[] = []
      const client = connect(relay.ports[0]!, '127.0.0.1', () => {
        client.write('POST /upload HTTP/1.1\r\n\r\nchunk-1')
        setTimeout(() => {
          if (!client.destroyed && client.writable) client.write('chunk-2')
        }, 15)
      })
      client.on('data', (chunk) => { chunks.push(chunk) })
      client.on('error', () => undefined)
      client.on('close', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    })
    expect(received).toBe(earlyReply)
  })

  it('closes an abandoned half-open TCP relay pair after the idle timeout', async () => {
    const directory = await scratch()
    const path = join(directory, 'idle.sock')
    const upstreamSockets: Socket[] = []
    const upstream = createServer({ allowHalfOpen: true }, (socket: Socket) => {
      upstreamSockets.push(socket)
      socket.on('error', () => undefined)
    })
    own(upstream)
    cleanups.push(async () => { for (const socket of upstreamSockets) socket.destroy() })
    await listenOnSocket(upstream, path)
    const relay = await startRelay([{ kind: 'tcp', port: 0, socket: path }], { tcpIdleTimeoutMs: 50 })
    cleanups.push(() => relay.close())

    await new Promise<void>((resolve) => {
      const client = connect({ port: relay.ports[0]!, host: '127.0.0.1', allowHalfOpen: true }, () => {
        client.end('abandoned')
      })
      client.on('error', () => undefined)
      client.on('close', () => { resolve() })
    })
  })

  it('closes the client when the Unix socket is missing', async () => {
    const directory = await scratch()
    const relay = await startRelay([{ kind: 'tcp', port: 0, socket: join(directory, 'absent.sock') }])
    cleanups.push(() => relay.close())
    await new Promise<void>((resolve) => {
      const client = connect(relay.ports[0]!, '127.0.0.1')
      client.on('error', () => undefined)
      client.on('close', () => { resolve() })
    })
  })

  it('frames each UDP datagram as one length-prefixed stream message and returns the reply', async () => {
    const directory = await scratch()
    const path = join(directory, 'd.sock')
    const seen: Buffer[] = []
    const upstream = createServer((socket: Socket) => {
      let pending = Buffer.alloc(0)
      socket.on('error', () => undefined)
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk])
        if (pending.length < 2 || pending.length < 2 + pending.readUInt16BE(0)) return
        const message = pending.subarray(2, 2 + pending.readUInt16BE(0))
        seen.push(Buffer.from(message))
        const reply = Buffer.concat([Buffer.from('R:'), message])
        const frame = Buffer.alloc(2 + reply.length)
        frame.writeUInt16BE(reply.length, 0)
        reply.copy(frame, 2)
        socket.write(frame.subarray(0, 3))
        socket.write(frame.subarray(3))
      })
    })
    own(upstream)
    await listenOnSocket(upstream, path)
    const relay = await startRelay([{ kind: 'dns', port: 0, socket: path }])
    cleanups.push(() => relay.close())
    const port = relay.ports[0]!
    expect(port).toBeGreaterThan(0)

    const client = createSocket('udp4')
    cleanups.push(() => new Promise<void>((resolve) => { client.close(() => { resolve() }) }))
    const reply = new Promise<string>((resolve) => { client.once('message', (message) => { resolve(message.toString()) }) })
    client.send('query', port, '127.0.0.1')
    expect(await reply).toBe('R:query')
    expect(seen.map(String)).toEqual(['query'])
  })

  it('drops DNS datagrams when the Unix socket is unreachable and keeps serving', async () => {
    const directory = await scratch()
    const relay = await startRelay([{ kind: 'dns', port: 0, socket: join(directory, 'absent.sock') }])
    cleanups.push(() => relay.close())
    const port = relay.ports[0]!
    const client = createSocket('udp4')
    cleanups.push(() => new Promise<void>((resolve) => { client.close(() => { resolve() }) }))
    await new Promise<void>((resolve) => { client.send('x', port, '127.0.0.1', () => { resolve() }) })
    await new Promise<void>((resolve) => { client.send(Buffer.alloc(0), port, '127.0.0.1', () => { resolve() }) })
  })

  it('stops already started routes when a later port is taken', async () => {
    const directory = await scratch()
    const busy = createServer()
    own(busy)
    await new Promise<void>((resolve) => { busy.listen(0, '127.0.0.1', resolve) })
    const taken = (busy.address() as { port: number }).port
    const tcpServersBefore = process.getActiveResourcesInfo().filter(kind => kind === 'TCPSERVERWRAP').length
    await expect(startRelay([
      { kind: 'tcp', port: 0, socket: join(directory, 'a.sock') },
      { kind: 'tcp', port: taken, socket: join(directory, 'b.sock') },
    ])).rejects.toThrow()
    expect(process.getActiveResourcesInfo().filter(kind => kind === 'TCPSERVERWRAP').length).toBe(tcpServersBefore)
  })
})

describe('egress relay tunnel mode', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  /** Run a tunnel relay over pass-through pipes; `frames` collects what the relay sends to the Host. */
  async function tunnel(options: { maxStreams?: number; windowBytes?: number } = {}) {
    const input = new PassThrough()
    const output = new PassThrough()
    const frames: { type: number; id: number; payload: Buffer }[] = []
    const decoder = new FrameDecoder()
    output.on('data', (chunk: Buffer) => { decoder.push(chunk, (type, id, payload) => { frames.push({ type, id, payload }) }) })
    const relay = await startTunnelRelay([{ kind: 'tcp', port: 0, socket: '/run/e/p.sock' }], {
      input, output, maxStreams: options.maxStreams ?? 4, windowBytes: options.windowBytes ?? FRAME_MAX_PAYLOAD_BYTES,
    })
    cleanups.push(() => relay.close())
    const port = relay.ports[0]!
    const send = (type: number, id: number, payload?: Buffer): void => { input.write(encodeFrame(type, id, payload)) }
    const wait = async (type: number, id: number): Promise<void> => {
      await vi.waitFor(() => { expect(frames.some(frame => frame.type === type && frame.id === id)).toBe(true) })
    }
    return { relay, port, frames, send, wait, input }
  }

  function dial(port: number): Socket {
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
    socket.on('error', () => undefined)
    cleanups.push(() => { socket.destroy(); return Promise.resolve() })
    return socket
  }

  it('parses the tunnel arguments and rejects bad ones', () => {
    expect(parseTunnelArguments(['--max-streams=8', '--window=16384', 'tcp:3128=/p.sock'])).toEqual({ maxStreams: 8, windowBytes: 16_384, routes: ['tcp:3128=/p.sock'] })
    expect(() => parseTunnelArguments(['--window=16384', '--max-streams=8'])).toThrow('--max-streams')
    expect(() => parseTunnelArguments(['--max-streams=0', '--window=16384'])).toThrow('--max-streams')
    expect(() => parseTunnelArguments(['--max-streams=8', '--window=16383'])).toThrow('--window')
    expect(() => parseTunnelArguments(['--max-streams=8'])).toThrow('--window')
  })

  it('decodes frames split across chunks and refuses an oversized payload', () => {
    const decoder = new FrameDecoder()
    const seen: number[] = []
    const frame = encodeFrame(FRAME.DATA, 3, Buffer.from('payload'))
    expect(decoder.push(frame.subarray(0, 4), () => undefined)).toBeUndefined()
    expect(decoder.push(frame.subarray(4, FRAME_HEADER_BYTES + 2), () => undefined)).toBeUndefined()
    const rest = Buffer.concat([frame.subarray(FRAME_HEADER_BYTES + 2), encodeFrame(FRAME.END, 3)])
    expect(decoder.push(rest, (type) => { seen.push(type) })).toBeUndefined()
    expect(seen).toEqual([FRAME.DATA, FRAME.END])
    expect(new FrameDecoder().push(Buffer.from([FRAME.DATA, 0, 0, 0, 1, 0, 0, 0x40, 1]), () => undefined)).toBe('frame payload too long')
  })

  it('reports READY once bound, opens a stream per accepted connection, and relays both directions', async () => {
    const { frames, port, send, wait } = await tunnel()
    expect(frames[0]).toMatchObject({ type: FRAME.READY, id: 0 })
    const client = dial(port)
    await wait(FRAME.OPEN, 1)
    expect(frames.find(frame => frame.type === FRAME.OPEN)?.payload.readUInt16BE(0)).toBe(0)
    client.write('hello')
    await vi.waitFor(() => { expect(Buffer.concat(frames.filter(frame => frame.type === FRAME.DATA).map(frame => frame.payload)).toString()).toBe('hello') })
    const received = new Promise<Buffer>((resolve) => { client.once('data', resolve) })
    send(FRAME.DATA, 1, Buffer.from('world'))
    expect((await received).toString()).toBe('world')
    send(FRAME.END, 1)
    client.end()
    await wait(FRAME.END, 1)
  })

  it('stalls writes at zero credit and resumes when the Host returns credit', async () => {
    const { frames, port, send, wait } = await tunnel()
    const client = dial(port)
    await wait(FRAME.OPEN, 1)
    client.write(Buffer.alloc(FRAME_MAX_PAYLOAD_BYTES + 100, 1))
    const sent = (): number => frames.filter(frame => frame.type === FRAME.DATA).reduce((total, frame) => total + frame.payload.length, 0)
    await vi.waitFor(() => { expect(sent()).toBe(FRAME_MAX_PAYLOAD_BYTES) })
    const credit = Buffer.alloc(4)
    credit.writeUInt32BE(100, 0)
    send(FRAME.WINDOW, 1, credit)
    await vi.waitFor(() => { expect(sent()).toBe(FRAME_MAX_PAYLOAD_BYTES + 100) })
  })

  it('returns credit as the client consumes data', async () => {
    const { frames, port, send, wait } = await tunnel()
    const client = dial(port)
    client.resume()
    await wait(FRAME.OPEN, 1)
    send(FRAME.DATA, 1, Buffer.alloc(FRAME_MAX_PAYLOAD_BYTES / 2, 2))
    await wait(FRAME.WINDOW, 1)
    expect(frames.find(frame => frame.type === FRAME.WINDOW)?.payload.readUInt32BE(0)).toBe(FRAME_MAX_PAYLOAD_BYTES / 2)
  })

  it('closes the client when the Host resets the stream, without answering the reset', async () => {
    const { port, send, wait, frames } = await tunnel()
    const client = dial(port)
    await wait(FRAME.OPEN, 1)
    send(FRAME.RESET, 1)
    await once(client, 'end')
    expect(frames.filter(frame => frame.type === FRAME.RESET)).toEqual([])
  })

  it('tells the Host that the client wrote its last byte when the client closes', async () => {
    const { port, wait } = await tunnel()
    const client = dial(port)
    await wait(FRAME.OPEN, 1)
    client.destroy()
    await wait(FRAME.END, 1)
  })

  it('ignores frames for unknown streams and a WINDOW with a bad payload', async () => {
    const { port, send, wait, frames } = await tunnel()
    send(FRAME.DATA, 7, Buffer.from('x'))
    send(FRAME.END, 7)
    send(FRAME.RESET, 7)
    const client = dial(port)
    await wait(FRAME.OPEN, 1)
    send(FRAME.WINDOW, 1, Buffer.from('xx'))
    send(99, 1)
    client.write('still works')
    await vi.waitFor(() => { expect(frames.some(frame => frame.type === FRAME.DATA)).toBe(true) })
  })

  it('refuses connections beyond the stream limit', async () => {
    const { port, wait, frames } = await tunnel({ maxStreams: 1 })
    dial(port)
    await wait(FRAME.OPEN, 1)
    const second = dial(port)
    await once(second, 'end')
    expect(frames.filter(frame => frame.type === FRAME.OPEN)).toHaveLength(1)
  })

  it('closes when its input ends', async () => {
    const { relay, input } = await tunnel()
    input.end()
    await relay.closed
  })
})
