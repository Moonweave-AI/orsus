/** Test harness for `environment-apple-container`: fake `container` CLI runner, fake helper, and hybrid-vsock server. */

import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls'
import { ImageRef } from '@moonweaveai/cantilune-experimental-environment'
import {
  EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
  RemoteOperationError,
  SSH_PROTOCOL_VERSION,
  SSH_STREAM_TLS_OPTIONS,
  SshRpcPeer,
  type ExecSession,
} from '@moonweaveai/cantilune-remote-helper'
import type {
  AppleContainerCliRunner,
  AppleContainerHostInfo,
  CliRunOptions,
  CliRunResult,
} from '../src/index.ts'

export const FAKE_HELPER_HASH = 'a'.repeat(64)
export const TEST_IMAGE = ImageRef(`cantilune/env-core@sha256:${'b'.repeat(64)}`)

export const MACOS26_HOST: AppleContainerHostInfo = {
  platform: 'darwin',
  arch: 'arm64',
  release: '25.0.0',
  homeDir: '/Users/owner',
  uid: 501,
}

export interface FakeGuestFs {
  readonly files: Readonly<Record<string, string>>
  readonly directories?: readonly string[] | undefined
}

export interface FakeHelperConfig {
  readonly root: string
  readonly hash?: string | undefined
  readonly launchKind?: 'executable' | 'node-script' | undefined
  readonly bootstrapHash?: string | undefined
  readonly guestFs?: FakeGuestFs | undefined
  readonly allocateStream?: (() => { published: string; host: string }) | undefined
}

/**
 * Serve the real remote-helper framed RPC protocol over arbitrary streams, supporting
 * `hello`, `heartbeat`, `close`, `echo`, `stream.open` (TLS-PSK), and virtual `fs.*` probes.
 */
export function serveFakeHelper(input: Readable, output: Writable, config: FakeHelperConfig): () => void {
  const tlsServers = new Set<TlsServer>()
  const guestFiles = config.guestFs?.files ?? {}
  const guestDirs = new Set(config.guestFs?.directories ?? ['/workspace'])
  const peer = new SshRpcPeer(input, output, 64 * 1024, 32, async (method, rawParams) => {
    const params = rawParams as Record<string, unknown>
    switch (method) {
      case 'hello':
        return {
          protocol: SSH_PROTOCOL_VERSION,
          hash: config.hash ?? FAKE_HELPER_HASH,
          kind: config.launchKind ?? 'executable',
          platform: 'linux',
          nodeVersion: 'v22.0.0',
          executable: '/opt/cantilune/helper',
          root: config.root,
          workspace: '/workspace',
          ...(config.bootstrapHash === undefined ? {} : { bootstrapHash: config.bootstrapHash }),
        }
      case 'heartbeat':
      case 'close':
        return null
      case 'echo':
        return rawParams
      case 'fs.lstat': {
        const targetPath = String(params.path)
        if (Object.hasOwn(guestFiles, targetPath)) return { type: 'file' }
        if (guestDirs.has(targetPath)) return { type: 'directory' }
        return null
      }
      case 'fs.resolve': {
        const targetPath = String(params.path)
        return {
          targetKey: targetPath,
          displayPath: targetPath,
        }
      }
      case 'fs.readText': {
        const target = params.target as { targetKey: string }
        if (!Object.hasOwn(guestFiles, target.targetKey)) {
          throw new RemoteOperationError(`File not found: ${target.targetKey}`, 'FS_NOT_FOUND')
        }
        return guestFiles[target.targetKey]
      }
      case 'stream.open': {
        if (config.allocateStream === undefined) throw new Error('fake helper has no stream allocator')
        const location = config.allocateStream()
        const capability = randomBytes(32)
        const server = createTlsServer({
          ...SSH_STREAM_TLS_OPTIONS,
          allowHalfOpen: true,
          pskCallback: (_socket, identity) => (identity === 'dsh-stream' ? capability : null),
        })
        tlsServers.add(server)
        server.on('secureConnection', (socket) => {
          server.close()
          socket.on('error', () => {})
          socket.pipe(socket)
        })
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(location.host, () => {
            server.off('error', reject)
            resolve()
          })
        })
        return { path: location.published, capability: capability.toString('hex') }
      }
      default:
        throw new Error(`unexpected method ${method}`)
    }
  })

  return () => {
    peer.close()
    for (const server of tlsServers) server.close()
  }
}

export interface FakeHybridVsockHandle {
  readonly socketPath: string
  readonly adminPort: number
  close(): Promise<void>
}

/**
 * Start a real host Unix socket server speaking the hybrid-vsock `CONNECT <port>\n` / `OK <host>\n`
 * handshake, routing `adminPort` to a fake helper and higher ports to TLS-PSK stream servers.
 */
export async function startFakeHybridVsock(
  directory: string,
  adminPort: number,
  helperConfig: Omit<FakeHelperConfig, 'root' | 'allocateStream'> = {},
): Promise<FakeHybridVsockHandle> {
  const socketPath = join(directory, 'vsock.sock')
  const openSockets = new Set<Socket>()
  const stoppers: (() => void)[] = []
  let nextPort = adminPort + 100
  const streamSockets = new Map<number, string>()

  const server: NetServer = createNetServer((socket) => {
    openSockets.add(socket)
    socket.once('close', () => { openSockets.delete(socket) })
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(0x0a)
      if (newline < 0) return
      socket.off('data', onData)
      const line = buffer.subarray(0, newline).toString('utf8').trim()
      const rest = buffer.subarray(newline + 1)
      const match = /^CONNECT ([0-9]+)$/u.exec(line)
      if (match === null) {
        socket.end('ERR invalid\n')
        return
      }
      const port = Number(match[1])
      if (port === adminPort) {
        socket.write('OK 10000\n')
        if (rest.length > 0) socket.unshift(rest)
        const stop = serveFakeHelper(socket, socket, {
          ...helperConfig,
          root: '/run/vsock-helper',
          allocateStream: () => {
            const streamPort = nextPort++
            const host = join(directory, `vs-${streamPort}.sock`)
            streamSockets.set(streamPort, host)
            return { published: `/run/vsock-helper/vsock-${streamPort}`, host }
          },
        })
        stoppers.push(stop)
        return
      }
      const targetSocket = streamSockets.get(port)
      if (targetSocket === undefined) {
        socket.end('ERR refused\n')
        return
      }
      socket.write('OK 10001\n')
      import('node:net').then(({ createConnection }) => {
        const upstream = createConnection({ path: targetSocket, allowHalfOpen: true })
        openSockets.add(upstream)
        upstream.once('close', () => { openSockets.delete(upstream) })
        if (rest.length > 0) upstream.write(rest)
        socket.pipe(upstream)
        upstream.pipe(socket)
      }).catch(() => { socket.destroy() })
    }
    socket.on('data', onData)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    socketPath,
    adminPort,
    async close(): Promise<void> {
      for (const stop of stoppers) stop()
      for (const socket of openSockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

export interface FakeContainerState {
  readonly name: string
  readonly createArgs: readonly string[]
  running: boolean
  vsockSocketPath?: string | undefined
  socketDir?: string | undefined
}

export interface FakeCliController {
  readonly runner: AppleContainerCliRunner
  readonly calls: string[][]
  readonly execCalls: { containerName: string; argv: readonly string[]; env: Readonly<Record<string, string>> }[]
  readonly containers: Map<string, FakeContainerState>
  versionResult: Partial<CliRunResult> | undefined
  statusResult: Partial<CliRunResult> | undefined
  createResult: Partial<CliRunResult> | undefined
  startResult: Partial<CliRunResult> | undefined
  stopResult: Partial<CliRunResult> | undefined
  deleteResult: Partial<CliRunResult> | undefined
  inspectResult: Partial<CliRunResult> | undefined
  statsResult: Partial<CliRunResult> | undefined
  integrityResult: Partial<CliRunResult> | undefined
  helperHash: string
  helperLaunchKind: 'executable' | 'node-script'
  helperBootstrapHash: string | undefined
  guestFs: FakeGuestFs | undefined
  vsockSocketPath: string | undefined
  disposeFails: boolean
  disposed: boolean
  /** Holds every `openExec` until the returned release callback is invoked. */
  holdOpenExec(): () => void
  /** Force the next `openExec` to reject. */
  openExecError: Error | undefined
}

function ok(stdout = ''): CliRunResult {
  return { exitCode: 0, signal: null, timedOut: false, aborted: false, stdout, stderr: '' }
}

function mergeResult(base: CliRunResult, override: Partial<CliRunResult> | undefined): CliRunResult {
  if (override === undefined) return base
  return { ...base, ...override }
}

function extractSocketDirFromCreateArgs(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] !== '--mount') continue
    const spec = args[i + 1] ?? ''
    if (!spec.includes(`target=${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}`)) continue
    const match = /source=([^,]+)/u.exec(spec)
    if (match !== null) return match[1]
  }
  return undefined
}

/**
 * Create an in-process fake `AppleContainerCliRunner` that never spawns `container` or `osascript`.
 */
export function createFakeCliRunner(): FakeCliController {
  let execGate: Promise<void> | undefined
  let nextStreamIndex = 0
  const activeSessions = new Set<() => void>()

  const controller: FakeCliController = {
    calls: [],
    execCalls: [],
    containers: new Map(),
    versionResult: undefined,
    statusResult: undefined,
    createResult: undefined,
    startResult: undefined,
    stopResult: undefined,
    deleteResult: undefined,
    inspectResult: undefined,
    statsResult: undefined,
    integrityResult: undefined,
    helperHash: FAKE_HELPER_HASH,
    helperLaunchKind: 'executable',
    helperBootstrapHash: undefined,
    guestFs: undefined,
    vsockSocketPath: undefined,
    disposeFails: false,
    disposed: false,
    openExecError: undefined,
    holdOpenExec() {
      const gate = Promise.withResolvers<undefined>()
      execGate = gate.promise
      return () => {
        gate.resolve(undefined)
        execGate = undefined
      }
    },
    runner: {
      async run(args: readonly string[], options: CliRunOptions): Promise<CliRunResult> {
        controller.calls.push([...args])
        if (options.signal?.aborted) {
          return { exitCode: null, signal: null, timedOut: false, aborted: true, stdout: '', stderr: '' }
        }
        const [command, sub] = args
        if (command === '--version') {
          return mergeResult(ok('container CLI version 0.2.0 (build 42)\n'), controller.versionResult)
        }
        if (command === 'system' && sub === 'status') {
          return mergeResult(ok('apiserver is running\n'), controller.statusResult)
        }
        if (command === 'create') {
          if (controller.createResult !== undefined) {
            return mergeResult(ok(''), controller.createResult)
          }
          const nameIndex = args.indexOf('--name')
          const name = nameIndex >= 0 ? args[nameIndex + 1] ?? 'unnamed' : 'unnamed'
          controller.containers.set(name, {
            name,
            createArgs: [...args],
            running: false,
            socketDir: extractSocketDirFromCreateArgs(args),
            ...(controller.vsockSocketPath === undefined ? {} : { vsockSocketPath: controller.vsockSocketPath }),
          })
          return ok(`${name}\n`)
        }
        if (command === 'start') {
          if (controller.startResult !== undefined) {
            return mergeResult(ok(''), controller.startResult)
          }
          const name = args[1] ?? ''
          const state = controller.containers.get(name)
          if (state === undefined) {
            return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `container ${name} not found` }
          }
          state.running = true
          return ok(`${name}\n`)
        }
        if (command === 'stop') {
          if (controller.stopResult !== undefined) {
            return mergeResult(ok(''), controller.stopResult)
          }
          const name = args[args.length - 1] ?? ''
          const state = controller.containers.get(name)
          if (state === undefined || !state.running) {
            return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `container ${name} is not running` }
          }
          state.running = false
          return ok('')
        }
        if (command === 'delete') {
          if (controller.deleteResult !== undefined) {
            return mergeResult(ok(''), controller.deleteResult)
          }
          const name = args[args.length - 1] ?? ''
          if (!controller.containers.delete(name)) {
            return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `container ${name} not found` }
          }
          return ok('')
        }
        if (command === 'inspect') {
          if (controller.inspectResult !== undefined) {
            return mergeResult(ok(''), controller.inspectResult)
          }
          const name = args[1] ?? ''
          const state = controller.containers.get(name)
          if (state === undefined) {
            return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `container ${name} not found` }
          }
          const vsock = state.vsockSocketPath ?? controller.vsockSocketPath
          return ok(JSON.stringify([{
            id: state.name,
            status: state.running ? 'running' : 'stopped',
            ...(vsock === undefined ? {} : { vsock: { socketPath: vsock } }),
          }]))
        }
        if (command === 'stats') {
          if (controller.statsResult !== undefined) {
            return mergeResult(ok(''), controller.statsResult)
          }
          const name = args[args.length - 1] ?? ''
          const state = controller.containers.get(name)
          if (state === undefined) {
            return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `container ${name} not found` }
          }
          return ok(JSON.stringify([{
            memoryUsageBytes: state.running ? 256 * 1024 * 1024 : 0,
            cpuUsageUsec: state.running ? 1_500_000 : 0,
            diskUsageBytes: 128 * 1024 * 1024,
            running: state.running,
          }]))
        }
        if (command === 'exec' && args[2] === 'cat') {
          if (controller.integrityResult !== undefined) {
            return mergeResult(ok(''), controller.integrityResult)
          }
          return ok(`${controller.helperHash}\n`)
        }
        return { exitCode: 1, signal: null, timedOut: false, aborted: false, stdout: '', stderr: `unknown fake command: ${args.join(' ')}` }
      },

      async openExec(
        containerName: string,
        argv: readonly string[],
        env: Readonly<Record<string, string>>,
        signal: AbortSignal,
      ): Promise<ExecSession> {
        controller.execCalls.push({ containerName, argv: [...argv], env: { ...env } })
        if (execGate !== undefined) {
          await Promise.race([
            execGate,
            new Promise<never>((_resolve, reject) => {
              const toError = (): Error => (signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
              if (signal.aborted) { reject(toError()); return }
              signal.addEventListener('abort', () => { reject(toError()) }, { once: true })
            }),
          ])
        }
        signal.throwIfAborted()
        if (controller.openExecError !== undefined) throw controller.openExecError

        const container = controller.containers.get(containerName)
        const toHelper = new PassThrough()
        const fromHelper = new PassThrough()
        const exited = Promise.withResolvers<undefined>()
        const stopHelper = serveFakeHelper(toHelper, fromHelper, {
          root: EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
          hash: controller.helperHash,
          launchKind: controller.helperLaunchKind,
          ...(controller.helperBootstrapHash === undefined ? {} : { bootstrapHash: controller.helperBootstrapHash }),
          ...(controller.guestFs === undefined ? {} : { guestFs: controller.guestFs }),
          ...(container?.socketDir === undefined
            ? {}
            : {
              allocateStream: () => {
                const name = `s${nextStreamIndex++}`
                return {
                  published: `${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}/${name}`,
                  host: join(container.socketDir!, name),
                }
              },
            }),
        })

        let ended = false
        const terminate = (): void => {
          if (ended) return
          ended = true
          activeSessions.delete(terminate)
          stopHelper()
          toHelper.destroy()
          fromHelper.destroy()
          exited.resolve(undefined)
        }
        activeSessions.add(terminate)

        return {
          input: fromHelper,
          output: toHelper,
          exited: exited.promise,
          terminate: async () => { terminate() },
        }
      },

      async dispose(): Promise<void> {
        controller.disposed = true
        for (const end of [...activeSessions]) end()
        if (controller.disposeFails) throw new Error('fake cli dispose failure')
      },
    },
  }

  return controller
}

/** Create a short temporary directory under `/tmp` so Unix sockets never exceed macOS's sun_path limit. */
export async function createShortTempDir(prefix = 'dsh-ac-t-'): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join('/tmp', prefix))
  return {
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  }
}
