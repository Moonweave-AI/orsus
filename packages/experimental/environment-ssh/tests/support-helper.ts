/** A real SSH helper served in this process over in-memory streams, standing in for a reachable POSIX host. */
import { createConnection, type Socket } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { authenticateStream, helloSchema, SshRpcPeer, type RemoteHelperConnection, type SshStreamEndpoint } from '@moonweaveai/cantilune-remote-helper'
import { runSshHelper } from '@moonweaveai/cantilune-ssh/src/helper.ts'
import type { z } from 'zod'
import type { SshHelperLinkFactory } from '../src/index.ts'

/** Workspace directory the helper serves; removed by {@link LocalHelperHost.close}. */
export interface LocalHelperHost {
  /** Absolute real path of the workspace directory. */
  readonly workspace: string
  /** Link factory that serves one new helper per `open()`. */
  readonly links: SshHelperLinkFactory
  /** Number of helpers opened and not yet disposed. */
  readonly live: () => number
  /** Remove the workspace directory. */
  close(): Promise<void>
}

/**
 * Create a temporary workspace and a link factory serving the real helper over it.
 * @returns the host; callers must `close()` it after their links are released.
 */
export async function createLocalHelperHost(): Promise<LocalHelperHost> {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-env-ssh-')))
  let live = 0
  const entryPath = fileURLToPath(import.meta.resolve('@moonweaveai/cantilune-ssh/src/helper-entry.ts'))
  const links: SshHelperLinkFactory = {
    async open() {
      const input = new PassThrough()
      const output = new PassThrough()
      const controller = new AbortController()
      const serving = runSshHelper({ input, output, kind: 'node-script', entryPath, signal: controller.signal })
      // A helper that fails reports it through the handshake below or through the requests that follow.
      void serving.catch(() => undefined)
      const peer = new SshRpcPeer(output, input, 64 * 1024 * 1024, 128)
      const sockets = new Set<Socket>()
      const hello = await peer.request('hello', { protocol: 2, workspace, leaseMs: 30_000 }, helloSchema)
      live++
      let closing: Promise<void> | undefined
      const dispose = (): Promise<void> => {
        closing ??= (async () => {
          for (const socket of [...sockets].reverse()) socket.destroy()
          peer.close()
          controller.abort()
          try {
            await serving
          } finally {
            live--
          }
        })()
        return closing
      }
      const connection: RemoteHelperConnection = {
        ready: Promise.resolve(hello),
        ptcLaunch: { kind: 'embedded', executable: entryPath },
        request: <T>(method: string, params: unknown, schema: z.ZodType<T>, signal?: AbortSignal) => (
          peer.request(method, params, schema, signal)
        ),
        connectStream: async (endpoint: SshStreamEndpoint, signal?: AbortSignal) => {
          const raw = createConnection({ path: endpoint.path, allowHalfOpen: true, ...(signal === undefined ? {} : { signal }) })
          sockets.add(raw)
          raw.once('close', () => { sockets.delete(raw) })
          await once(raw, 'connect')
          const secured = await authenticateStream(raw, endpoint.capability, 5000)
          sockets.add(secured)
          secured.on('error', () => undefined)
          secured.once('close', () => { sockets.delete(secured) })
          return secured
        },
        dispose,
      }
      return { connection, dispose }
    },
  }
  return { workspace, links, live: () => live, close: () => rm(workspace, { recursive: true, force: true }) }
}
