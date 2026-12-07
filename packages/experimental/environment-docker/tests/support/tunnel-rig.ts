/** Fakes for the egress tunnel specs: a scripted relay exec, a Unix-socket service, and a frame log. */
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { vi } from 'vitest'
import type { ExecSession } from '@moonweaveai/cantilune-remote-helper'
import { encodeFrame, FRAME, FrameDecoder } from '../../src/index.ts'

export interface LoggedFrame {
  readonly type: number
  readonly id: number
  readonly payload: Buffer
}

/** An exec session whose stdout the test writes frames into and whose stdin the test reads frames from. */
export class FakeRelay {
  readonly session: ExecSession
  readonly frames: LoggedFrame[] = []
  terminations = 0
  private readonly input = new PassThrough()
  private readonly output = new PassThrough()
  private readonly exited = Promise.withResolvers<undefined>()

  constructor() {
    const decoder = new FrameDecoder()
    this.output.on('data', (chunk: Buffer) => { decoder.push(chunk, (type, id, payload) => { this.frames.push({ type, id, payload }) }) })
    this.session = {
      input: this.input,
      output: this.output,
      exited: this.exited.promise,
      terminate: () => {
        this.terminations++
        this.exit()
        return Promise.resolve()
      },
    }
  }

  /** Send a frame from the container to the Host. */
  send(type: number, id: number, payload?: Buffer): void {
    this.input.write(encodeFrame(type, id, payload))
  }

  /** Send raw bytes from the container to the Host. */
  sendRaw(bytes: Buffer): void {
    this.input.write(bytes)
  }

  ready(): void {
    this.send(FRAME.READY, 0)
  }

  open(id: number, route = 0): void {
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(route, 0)
    this.send(FRAME.OPEN, id, payload)
  }

  window(id: number, bytes: number): void {
    const payload = Buffer.alloc(4)
    payload.writeUInt32BE(bytes, 0)
    this.send(FRAME.WINDOW, id, payload)
  }

  /** The exec ends, as when the relay crashes or the container stops. */
  exit(): void {
    this.input.end()
    this.exited.resolve(undefined)
  }

  /** Frames of `type` for stream `id` sent so far. */
  of(type: number, id: number): LoggedFrame[] {
    return this.frames.filter(frame => frame.type === type && frame.id === id)
  }

  /** Wait for a frame of `type` for stream `id` and return all such frames. */
  async await(type: number, id: number, count = 1): Promise<LoggedFrame[]> {
    await vi.waitFor(() => { if (this.of(type, id).length < count) throw new Error(`no frame ${type} for stream ${id}`) })
    return this.of(type, id)
  }

  /** Bytes of DATA frames sent for stream `id`. */
  data(id: number): Buffer {
    return Buffer.concat(this.of(FRAME.DATA, id).map(frame => frame.payload))
  }
}

/** A Unix-socket server standing in for an egress listener. */
export interface Service {
  readonly path: string
  readonly connections: Socket[]
  close(): Promise<void>
}

/**
 * Listen on a fresh socket.
 * @param handler - called for each accepted connection.
 */
export async function startService(handler: (socket: Socket) => void): Promise<Service> {
  const directory = await mkdtemp('/tmp/dsh-tun-')
  const path = join(directory, 's.sock')
  const connections: Socket[] = []
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    connections.push(socket)
    socket.on('error', () => undefined)
    const builtIn = socket.listenerCount('end')
    handler(socket)
    // Unless the handler answers the peer's end itself, answer it with our own, so a closed tunnel stream closes this connection too.
    if (socket.listenerCount('end') === builtIn) socket.on('end', () => { socket.end() })
    socket.resume()
  })
  await new Promise<void>((resolve) => { server.listen(path, resolve) })
  return {
    path,
    connections,
    close: async () => {
      for (const socket of connections) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      await rm(directory, { recursive: true, force: true })
    },
  }
}

/** Connect to a service the way the egress attachment does. */
export function connectTo(path: string): Socket {
  return createConnection({ path, allowHalfOpen: true })
}
