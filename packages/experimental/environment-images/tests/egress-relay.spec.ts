import { createSocket } from 'node:dgram'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseRoutes, startRelay } from '../images/env-core/egress-relay.mjs'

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
