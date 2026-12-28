/**
 * The line that separates what a server account's start-up files print from the output of the program the
 * client started. A non-interactive command still runs `.bashrc`, `.zshenv` or `.cshrc` on many servers.
 * @module @moonweaveai/orsus-ssh/start-marker
 */

import { randomBytes } from 'node:crypto'
import { Transform, type TransformCallback } from 'node:stream'
import { RemoteHelperTransportError } from '@moonweaveai/orsus-remote-helper'

/** Most output skipped before the marker; a server that prints more is refused. */
export const START_NOISE_LIMIT = 1024 * 1024
const SHOWN_BYTES = 200

/** Keeps the bytes before the marker from the reader and passes everything after it unchanged. */
export class StartMarkerFilter extends Transform {
  /** Command that prints the marker; put it before the remote command. */
  readonly print: string
  private readonly marker: Buffer
  private seen = false
  private readonly arrival = Promise.withResolvers<undefined>()
  /** Resolves when the marker arrives, which is when the server has signed the client in. */
  readonly started: Promise<undefined> = this.arrival.promise
  private held: Buffer = Buffer.alloc(0)
  private first: Buffer = Buffer.alloc(0)
  private skipped = 0

  constructor() {
    super()
    const name = `orsus-start-${randomBytes(16).toString('hex')}`
    this.print = `echo ${name};`
    this.marker = Buffer.from(`${name}\n`)
  }

  /**
   * Hold back output until the marker, and pass on what follows it.
   * @param chunk - next output of the remote shell.
   * @param _encoding - unused; chunks are buffers.
   * @param done - receives the bytes to pass on.
   */
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    if (this.seen) {
      done(null, chunk)
      return
    }
    if (this.first.length < SHOWN_BYTES) this.first = Buffer.concat([this.first, chunk]).subarray(0, SHOWN_BYTES)
    const held = Buffer.concat([this.held, chunk])
    const at = held.indexOf(this.marker)
    if (at >= 0) {
      this.seen = true
      this.arrival.resolve(undefined)
      this.held = Buffer.alloc(0)
      const rest = held.subarray(at + this.marker.length)
      done(null, rest.length === 0 ? undefined : rest)
      return
    }
    this.skipped += chunk.length
    // A marker can arrive in two parts, so its possible beginning is kept.
    this.held = held.subarray(-(this.marker.length - 1))
    done(this.skipped > START_NOISE_LIMIT
      ? new RemoteHelperTransportError(this.fault() as string, 'TRANSPORT_PROTOCOL_ERROR') : null)
  }

  /**
   * Say why the program's output never began.
   * @returns what happened and what to do, or `undefined` once the marker has arrived.
   */
  fault(): string | undefined {
    if (this.seen) return undefined
    return noStartText(this.first.toString('utf8'))
  }
}

/**
 * Word a connection whose program never printed its marker. The first line is Orsus's own, for a surface
 * to translate.
 * @param printed - the beginning of what the server printed instead.
 * @returns what happened and what to do.
 */
export function noStartText(printed: string): string {
  const shown = printed.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, SHOWN_BYTES)
  return `\x1eorsus-ssh:no-start-marker ${shown}\nThe Orsus helper on the SSH server did not start. `
    + `${shown === '' ? 'The server printed nothing' : `The server printed "${shown}"`} and the line that announces the helper never came. `
    + 'A shell start-up file on the server (.bashrc, .zshenv or .cshrc) that waits for input, ends the shell or starts another program '
    + 'does this: make it return early for non-interactive sessions, then connect again.'
}
