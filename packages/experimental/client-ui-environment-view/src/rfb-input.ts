/** Validates the viewer-to-server side of the loopback RFB stream before forwarding complete messages. @module */

import { EnvironmentViewError } from './errors.ts'
import type { TakeoverId } from './types.ts'

const VERSIONS = ['RFB 003.003\n', 'RFB 003.007\n', 'RFB 003.008\n']
type MessageKind = 'protocol' | 'framebuffer' | 'pointer' | 'input' | 'automatic'

/** One viewer's RFB framing. Supports the shared, None-security negotiation used by the environment desktop. */
export class RfbInput {
  private phase: 'version' | 'security' | 'shared' | 'messages' = 'version'
  private server = Buffer.alloc(0)
  private version = -1
  private pending: Buffer = Buffer.alloc(0)
  private authority: TakeoverId | undefined

  /** @param maxBytes - maximum buffered client message size. */
  constructor(private readonly maxBytes: number) {}

  /**
   * Retain the expected server handshake prefix for validating the next viewer message.
   * @param chunk - bytes from the server before forwarding them to the viewer.
   */
  observe(chunk: Buffer): void {
    if (this.phase === 'messages') return
    // A security offer has a one-byte count followed by at most 255 type bytes.
    this.server = Buffer.concat([this.server, chunk.subarray(0, 256 - this.server.length)])
  }

  /**
   * Forward complete permitted messages. A privileged message must start and end under the same takeover.
   * @param chunk - decoded uplink bytes.
   * @param current - reads this connection's current input authority.
   * @param write - sends a message after checking its authority at dispatch.
   * @returns whether any message of the person was refused. What the viewer sends by itself is dropped unreported.
   */
  async accept(
    chunk: Buffer,
    current: () => TakeoverId | undefined,
    write: (message: Buffer, kind: MessageKind) => Promise<boolean>,
  ): Promise<boolean> {
    let refused = false
    const receivedUnder = current()
    let bytes = Buffer.concat([this.pending, chunk])
    let authority = this.pending.length === 0 ? receivedUnder : this.authority
    while (bytes.length > 0) {
      const size = this.size(bytes)
      if (size > this.maxBytes) throw this.invalid()
      if (size === 0 || bytes.length < size) break
      const message = bytes.subarray(0, size)
      const kind = this.classify(message)
      const privileged = kind === 'pointer' || kind === 'input' || kind === 'automatic'
      const delivered = (!privileged || (authority !== undefined && authority === current())) && await write(message, kind)
      if (!delivered && kind !== 'automatic') refused = true
      bytes = bytes.subarray(size)
      authority = receivedUnder
    }
    this.pending = Buffer.from(bytes)
    this.authority = authority
    return refused
  }

  private size(bytes: Buffer): number {
    if (this.phase === 'version') return 12
    if (this.phase !== 'messages') return 1
    switch (bytes[0]) {
      case 0: return 20 // SetPixelFormat
      case 2: return bytes.length < 4 ? 0 : 4 + 4 * bytes.readUInt16BE(2) // SetEncodings
      case 3: return 10 // FramebufferUpdateRequest
      case 4: return 8 // KeyEvent
      case 5: return 6 // PointerEvent
      case 6: return bytes.length < 8 ? 0 : 8 + Math.abs(bytes.readInt32BE(4)) // ClientCutText
      case 150: return 10 // EnableContinuousUpdates
      case 248: return bytes.length < 9 ? 0 : 9 + bytes.readUInt8(8) // ClientFence
      case 251: return bytes.length < 8 ? 0 : 8 + 16 * bytes.readUInt8(6) // SetDesktopSize
      case 255: return 12 // QEMU Extended Key Event
      default: throw this.invalid()
    }
  }

  private classify(message: Buffer): MessageKind {
    switch (this.phase) {
      case 'version': {
        this.version = VERSIONS.indexOf(message.toString('latin1'))
        const advertised = VERSIONS.indexOf(this.server.toString('latin1', 0, 12))
        if (this.version < 0 || this.version > advertised) throw this.invalid()
        this.phase = this.version === 0 ? 'shared' : 'security'
        this.server = Buffer.alloc(0)
        return 'protocol'
      }
      case 'security': {
        const count = this.server[0]
        if (message[0] !== 1 || count === undefined || this.server.length !== count + 1 || !this.server.includes(1, 1)) {
          throw this.invalid()
        }
        this.phase = 'shared'
        this.server = Buffer.alloc(0)
        return 'protocol'
      }
      case 'shared':
        if (message[0] !== 1) throw this.invalid()
        if (this.version !== 1 && (this.server.length !== 4 || this.server.readUInt32BE(0) !== (this.version === 0 ? 1 : 0))) {
          throw this.invalid()
        }
        this.phase = 'messages'
        this.server = Buffer.alloc(0)
        return 'protocol'
      case 'messages':
        if (message[0] === 255 && message[1] !== 0) throw this.invalid()
        if (message[0] === 5 && (message.readUInt8(1) & 0x80) !== 0) throw this.invalid()
        if (message[0] === 3) return 'framebuffer'
        if (message[0] === 5) return 'pointer'
        // The viewer offers its clipboard formats (a negative length) and asks for a screen size without the person.
        if (message[0] === 251 || (message[0] === 6 && message.readInt32BE(4) < 0)) return 'automatic'
        return message[0] === 4 || message[0] === 6 || message[0] === 255 ? 'input' : 'protocol'
    }
  }

  private invalid(): EnvironmentViewError {
    return new EnvironmentViewError('The desktop sent or received an unsupported VNC protocol message.', 'VIEW_INVALID_INPUT')
  }
}
