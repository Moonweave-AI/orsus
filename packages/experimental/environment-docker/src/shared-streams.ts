/**
 * Data streams of Engines that cannot deliver Unix sockets to the Host, carried with the helper's administrative
 * frames over one Engine exec. A command then needs no exec of its own for each stream.
 * @module @moonweaveai/orsus-experimental-environment-docker/shared-streams
 */

import { mkdtemp, rm } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream'
import { STREAM_MUX_COMMAND, StreamMux, type ExecSession, type HelperChannel, type HelperTransport } from '@moonweaveai/orsus-remote-helper'
import { bridgeAddress, checkStreamPath, localPair } from './admin-only.ts'

/** Words of a helper that does not know {@link STREAM_MUX_COMMAND}; images before 0.2.0-beta.8 carry one. */
const UNKNOWN_COMMAND = /Helper arguments must be empty/u

/** One helper exec whose standard streams carry every stream of the connection. */
export class SharedExec {
  private mux: StreamMux | undefined
  private session: ExecSession | undefined
  private directory: Promise<string> | undefined
  private next = 0
  private readonly sockets = new Set<Socket>()

  /**
   * @param openExec - starts the given command in the container with stdin and stdout attached.
   * @param helperPath - in-image helper path.
   * @param platform - Host platform; Windows connects streams through named pipes.
   */
  constructor(
    private readonly openExec: (command: readonly string[], signal: AbortSignal) => Promise<ExecSession>,
    private readonly helperPath: string,
    private readonly platform: NodeJS.Platform,
  ) {}

  /**
   * Start the helper; the returned session's standard streams carry its administrative frames only.
   * @param signal - cancels opening only.
   * @returns the session for an exec-stdio transport.
   */
  readonly open = async (signal: AbortSignal): Promise<ExecSession> => {
    const session = await this.openExec([this.helperPath, STREAM_MUX_COMMAND], signal)
    const mux = new StreamMux(session.input, session.output)
    this.session = session
    this.mux = mux
    return {
      input: mux.control,
      output: mux.control,
      exited: session.exited,
      ...(session.diagnostic === undefined ? {} : { diagnostic: session.diagnostic }),
      terminate: async () => {
        mux.close()
        await session.terminate()
      },
    }
  }

  /**
   * Tell a helper of an older image from one that failed for another reason.
   * @returns whether the helper refused to share its connection, so each stream needs an exec of its own.
   */
  unsupported(): boolean {
    return UNKNOWN_COMMAND.test(this.session?.diagnostic?.() ?? '')
  }

  /**
   * Carry the data streams of a transport over this exec.
   * @param transport - exec-stdio transport that opened its session through {@link open}.
   * @returns a transport whose channels open their streams here; closing one ends every stream.
   */
  carry(transport: HelperTransport): HelperTransport {
    return {
      kind: transport.kind,
      open: async (signal) => {
        const channel = await transport.open(signal)
        const shared: HelperChannel = {
          input: channel.input,
          output: channel.output,
          ...(channel.socketRoot === undefined ? {} : { socketRoot: channel.socketRoot }),
          openStream: (endpoint, streamSignal) => this.openStream(endpoint.path, channel.socketRoot, streamSignal),
          onClose: listener => channel.onClose(listener),
          close: async () => {
            try {
              await this.release()
            } finally {
              await channel.close()
            }
          },
        }
        return shared
      },
      close: async () => {
        try {
          await this.release()
        } finally {
          await transport.close()
        }
      },
    }
  }

  /** One stream behind a private local socket pair, which the stream's TLS needs. */
  private async openStream(path: string, socketRoot: string | undefined, signal: AbortSignal | undefined): Promise<Socket> {
    checkStreamPath(path, socketRoot)
    signal?.throwIfAborted()
    this.directory ??= mkdtemp(join(tmpdir(), 'orsus-stream-'))
    const address = bridgeAddress(this.platform, await this.directory, this.next++)
    const { near, far } = await localPair(address, signal ?? new AbortController().signal)
    const stream = (this.mux as StreamMux).open(path)
    this.sockets.add(near)
    stream.pipe(far)
    far.pipe(stream)
    stream.once('close', () => {
      // Unread input would keep the socket open after its stream is gone; buffered bytes are delivered first.
      far.unpipe(stream)
      far.resume()
      finished(stream, () => { far.end() })
    })
    far.once('error', () => { stream.destroy() })
    far.once('close', () => { stream.destroy() })
    near.once('close', () => {
      this.sockets.delete(near)
      stream.destroy()
    })
    return near
  }

  private async release(): Promise<void> {
    this.mux?.close()
    for (const socket of this.sockets) socket.destroy()
    const directory = this.directory
    this.directory = undefined
    if (directory !== undefined) await rm(await directory, { recursive: true, force: true })
  }
}
