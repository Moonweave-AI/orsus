/** Adapts the model's VNC byte pipe to the raw channel interface noVNC accepts in place of a WebSocket. @module */

import type { RfbChannel } from '@novnc/novnc/lib/rfb.js'
import type { VncPipe } from './model.ts'

/** A raw channel that is open from the start and ends when the pipe's owner closes it. */
export class PipeChannel implements RfbChannel {
  binaryType = 'arraybuffer'
  protocol = ''
  readyState = 'open'
  onopen: (() => void) | null = null
  onclose: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessage: ((event: { readonly data: ArrayBuffer }) => void) | null = null
  private readonly stop: () => void

  /** @param pipe - byte channel to the desktop's VNC server. */
  constructor(private readonly pipe: VncPipe) {
    this.stop = pipe.onBytes((bytes) => {
      const copy = new Uint8Array(bytes.length)
      copy.set(bytes)
      this.onmessage?.({ data: copy.buffer })
    })
  }

  /**
   * Forward bytes from the viewer to the server.
   * @param data - RFB bytes.
   */
  send(data: ArrayBufferLike | ArrayBufferView): void {
    this.pipe.send(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data))
  }

  /** Stop listening to the pipe and report the channel closed. Idempotent. */
  close(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.stop()
    this.onclose?.({})
  }
}
