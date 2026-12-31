/**
 * Many byte streams over one process's standard input and output, so that a server needs one signed-in SSH
 * connection and a container one Engine exec. Each frame is `[u32 payload length][u32 stream][u8 type][payload]`.
 * Stream 0 carries the helper's administrative frames; every other stream is opened by the client on one helper socket.
 */

import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { Duplex, PassThrough, type Readable, type Writable } from 'node:stream'

/** Command word that starts the helper with all its streams on one connection. */
export const STREAM_MUX_COMMAND = 'mux'

const HEADER_BYTES = 9
const CHUNK_BYTES = 32 * 1024
/** Bytes a stream may send before the other side has taken them, so one unread stream holds back only itself. */
const WINDOW_BYTES = 256 * 1024
const FRAME = { open: 1, data: 2, end: 3, reset: 4, credit: 5 } as const

/** One stream of a mux connection. */
class MuxStream extends Duplex {
  private credit = WINDOW_BYTES
  private consumed = 0
  private blocked: (() => void) | undefined
  /** Set once the other side knows the stream is over, or the connection is gone. */
  settled = false

  constructor(private readonly id: number, private readonly send: (id: number, type: number, payload?: Buffer) => void) {
    super({ allowHalfOpen: true })
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error) => void): void {
    let offset = 0
    const step = (): void => {
      while (offset < chunk.length) {
        if (this.credit <= 0) {
          this.blocked = step
          return
        }
        const part = chunk.subarray(offset, offset + Math.min(CHUNK_BYTES, this.credit))
        offset += part.length
        this.credit -= part.length
        this.send(this.id, FRAME.data, part)
      }
      done()
    }
    step()
  }

  override _final(done: () => void): void {
    this.send(this.id, FRAME.end)
    done()
  }

  override _read(): void {
    if (this.consumed === 0) return
    const taken = Buffer.alloc(4)
    taken.writeUInt32BE(this.consumed)
    this.consumed = 0
    this.send(this.id, FRAME.credit, taken)
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    // A stream that ended both ways needs no word; a reset would discard what the other side still holds.
    if (!this.settled && !(this.readableEnded && this.writableFinished)) this.send(this.id, FRAME.reset)
    this.settled = true
    this.blocked = undefined
    done(error)
  }

  /** Bytes from the other side; their credit goes back once the reader wants more. */
  accept(payload: Buffer): void {
    this.consumed += payload.length
    if (this.push(payload)) this._read()
  }

  /** The other side took `bytes`, so that many more may be sent. */
  grant(bytes: number): void {
    this.credit += bytes
    const resume = this.blocked
    this.blocked = undefined
    resume?.()
  }
}

/** One side of a mux connection over a reader and a writer. */
export class StreamMux {
  private readonly streams = new Map<number, MuxStream>()
  private held: Buffer = Buffer.alloc(0)
  private nextId = 1
  private failed = false
  /** Administrative bytes of stream 0, without flow control: the other side always reads them. */
  readonly control: Duplex

  /**
   * @param input - frames from the other side.
   * @param output - frames to the other side.
   * @param accept - receives a stream the other side opened; absent refuses every open.
   */
  constructor(input: Readable, private readonly output: Writable,
    private readonly accept?: (stream: Duplex, path: string) => void) {
    const incoming = new PassThrough()
    const control = new Duplex({
      allowHalfOpen: true,
      read: () => { incoming.resume() },
      write: (chunk: Buffer, _encoding, done) => {
        this.send(0, FRAME.data, chunk)
        done()
      },
      final: (done) => {
        this.send(0, FRAME.end)
        done()
      },
    })
    incoming.on('data', (chunk: Buffer) => { if (!control.push(chunk)) incoming.pause() })
    incoming.on('end', () => { control.push(null) })
    this.control = control
    this.incoming = incoming
    input.on('data', (chunk: Buffer) => { this.receive(chunk) })
    const lost = (): void => { this.close() }
    input.once('end', lost)
    input.once('close', lost)
    output.on('error', lost)
  }

  private readonly incoming: PassThrough

  /**
   * Open a stream the other side connects to `path`.
   * @param path - helper socket path.
   * @returns the stream; it is destroyed when the other side refuses it or the connection ends.
   */
  open(path: string): Duplex {
    const stream = this.add(this.nextId++)
    if (this.failed) stream.destroy(new Error('The helper connection is closed'))
    else this.send(stream.id, FRAME.open, Buffer.from(path))
    return stream.duplex
  }

  /** End every stream; the underlying reader and writer belong to the caller. */
  close(): void {
    if (this.failed) return
    this.failed = true
    this.incoming.end()
    for (const stream of this.streams.values()) {
      stream.settled = true
      stream.destroy()
    }
    this.streams.clear()
  }

  private add(id: number): { readonly id: number; readonly duplex: MuxStream; destroy(error: Error): void } {
    const stream = new MuxStream(id, (streamId, type, payload) => { this.send(streamId, type, payload) })
    // A refused or reset stream reports through `close`; whoever reads it sees the end of the data.
    stream.on('error', () => {})
    this.streams.set(id, stream)
    stream.once('close', () => { this.streams.delete(id) })
    return { id, duplex: stream, destroy: (error) => { stream.destroy(error) } }
  }

  private send(id: number, type: number, payload: Buffer = Buffer.alloc(0)): void {
    if (this.failed || this.output.destroyed || this.output.writableEnded) return
    const header = Buffer.alloc(HEADER_BYTES)
    header.writeUInt32BE(payload.length, 0)
    header.writeUInt32BE(id, 4)
    header.writeUInt8(type, 8)
    this.output.write(Buffer.concat([header, payload]))
  }

  private receive(chunk: Buffer): void {
    this.held = this.held.length === 0 ? chunk : Buffer.concat([this.held, chunk])
    while (!this.failed && this.held.length >= HEADER_BYTES) {
      const length = this.held.readUInt32BE(0)
      // Every sender cuts into chunks, except the administrative stream whose own frames are bounded.
      if (this.held.length < HEADER_BYTES + length) return
      const id = this.held.readUInt32BE(4)
      const type = this.held.readUInt8(8)
      const payload = this.held.subarray(HEADER_BYTES, HEADER_BYTES + length)
      this.held = this.held.subarray(HEADER_BYTES + length)
      if (id === 0) {
        if (type === FRAME.data) this.incoming.write(payload)
        else if (type === FRAME.end) this.incoming.end()
        continue
      }
      if (type === FRAME.open) {
        if (this.accept === undefined) this.send(id, FRAME.reset)
        else this.accept(this.add(id).duplex, payload.toString('utf8'))
        continue
      }
      const stream = this.streams.get(id)
      if (stream === undefined) continue
      if (type === FRAME.data) stream.accept(payload)
      else if (type === FRAME.end) stream.push(null)
      else if (type === FRAME.credit) stream.grant(payload.readUInt32BE(0))
      else if (type === FRAME.reset) {
        stream.settled = true
        stream.destroy()
      }
    }
  }
}

/**
 * Serve the helper side of a mux connection: stream 0 is the helper's own input and output, every other stream
 * is joined to the helper socket it names.
 * @param input - frames from the client.
 * @param output - frames to the client.
 * @returns the mux, whose `control` stream the helper serves.
 */
export function serveStreamMux(input: Readable, output: Writable): StreamMux {
  return new StreamMux(input, output, (stream, path) => {
    void lstat(path).then((info) => {
      const segments = path.slice(1).split('/')
      if (!path.startsWith('/') || segments.some(segment => segment === '' || segment === '.' || segment === '..')
        || !info.isSocket() || (process.getuid !== undefined && info.uid !== process.getuid())) {
        throw new Error('not a socket of the helper user')
      }
      const socket = createConnection({ path, allowHalfOpen: true })
      socket.on('error', () => { stream.destroy() })
      socket.once('close', () => { if (!socket.readableEnded) stream.destroy() })
      stream.once('close', () => { socket.destroy() })
      socket.pipe(stream)
      stream.pipe(socket)
    }).catch((_refused: unknown) => { stream.destroy() })
  })
}
