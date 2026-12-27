/** One harness per transport, each wiring the fake helper to the real transport implementation. */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, createConnection, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import { onTestFinished } from 'vitest'
import { SshTransport } from '@moonweaveai/orsus-ssh'
import {
  ExecStdioTransport, VsockTransport, resolveExecStdioTransportConfig, resolveVsockTransportConfig,
  type ExecSession, type HelperTransport, type VsockDialer,
} from '../../src/index.ts'
import { fileRecorder, serveFakeHelper } from './fake-helper.ts'

/** A real transport connected to a fake helper, with hooks the conformance suite needs. */
export interface TransportHarness {
  /** The transport under test. */
  readonly transport: HelperTransport
  /** Observations recorded by the fake helper, oldest first. */
  events(): Promise<string[]>
  /** True when the carrier owns no live process or socket after teardown. */
  quiescent(): boolean
  /** Remove the harness's files and servers. */
  dispose(): Promise<void>
}

/** Deadline for every harness; the SSH variant starts a child interpreter. */
export const HARNESS_TIMEOUT_MS = 20_000

async function privateDirectory(): Promise<string> {
  // Unix socket paths are limited to about 100 bytes, so avoid the long macOS temp root.
  return mkdtemp('/tmp/orsus-conf-')
}

async function readEvents(path: string): Promise<string[]> {
  try { return (await readFile(path, 'utf8')).split('\n').filter(line => line.length > 0) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
}

/** Exec-stdio carrier over in-memory stdio and a real socket directory mapped from a guest path. */
export async function createExecStdioHarness(): Promise<TransportHarness> {
  const directory = await privateDirectory()
  const log = join(directory, 'events.log')
  const guest = '/run/orsus-helper'
  const toHelper = new PassThrough()
  const fromHelper = new PassThrough()
  let terminated = false
  let stopHelper: (() => Promise<void>) | undefined
  const ended = Promise.withResolvers<undefined>()
  const end = (): Promise<void> => {
    terminated = true
    const stopped = stopHelper?.() ?? Promise.resolve()
    toHelper.destroy()
    fromHelper.destroy()
    ended.resolve(undefined)
    return stopped
  }
  let next = 0
  const session: ExecSession = {
    input: fromHelper, output: toHelper, exited: ended.promise,
    terminate: async () => { await end() },
  }
  const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
    openExec: async () => {
      stopHelper = serveFakeHelper(toHelper, fromHelper, {
        root: guest,
        allocate: () => { const name = `s${next++}`; return { published: `${guest}/${name}`, host: join(directory, name) } },
        record: fileRecorder(log),
        crash: () => { void end() },
      })
      return session
    },
    socketDirectory: directory, requestTimeoutMs: HARNESS_TIMEOUT_MS,
  }))
  return {
    transport, events: () => readEvents(log), quiescent: () => terminated,
    dispose: async () => { await end(); await rm(directory, { recursive: true, force: true }) },
  }
}

/** Vsock carrier whose dialer maps guest ports to Unix sockets in a private directory. */
export async function createVsockHarness(): Promise<TransportHarness> {
  const directory = await privateDirectory()
  const log = join(directory, 'events.log')
  const adminPort = 1024
  const guest = '/run/vsock-helper'
  const accepted = new Set<Socket>()
  const dialed = new Set<Socket>()
  const servers: Server[] = []
  let stopHelper: (() => Promise<void>) | undefined
  let nextPort = 2000
  const admin = createServer((socket) => {
    accepted.add(socket)
    socket.once('close', () => { accepted.delete(socket) })
    stopHelper = serveFakeHelper(socket, socket, {
      root: guest,
      allocate: () => { const port = nextPort++; return { published: `${guest}/vsock-${port}`, host: join(directory, `p${port}`) } },
      record: fileRecorder(log),
      crash: () => { for (const open of accepted) open.destroy() },
    })
  })
  servers.push(admin)
  await new Promise<void>((resolve) => { admin.listen(join(directory, `p${adminPort}`), resolve) })
  const dialer: VsockDialer = {
    dial: async (port, signal) => {
      const socket = createConnection({ path: join(directory, `p${port}`), allowHalfOpen: true })
      dialed.add(socket)
      const abort = (): void => { socket.destroy() }
      signal.addEventListener('abort', abort, { once: true })
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('error', reject)
        })
      } finally { signal.removeEventListener('abort', abort) }
      return socket
    },
  }
  const transport = new VsockTransport(resolveVsockTransportConfig({ dialer, adminPort, requestTimeoutMs: HARNESS_TIMEOUT_MS }))
  return {
    transport, events: () => readEvents(log), quiescent: () => [...dialed].every(socket => socket.closed),
    dispose: async () => {
      await stopHelper?.()
      for (const socket of accepted) socket.destroy()
      await Promise.all(servers.map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
      await rm(directory, { recursive: true, force: true })
    },
  }
}

const repositoryRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
const helperMain = fileURLToPath(new URL('./fake-helper-main.ts', import.meta.url))

/**
 * SSH carrier: the real {@link SshTransport} spawning a fake `ssh` executable that runs the fake helper in a
 * child interpreter and satisfies `-O forward` by linking the forwarded Unix socket.
 */
export async function createSshHarness(): Promise<TransportHarness & { restore(): void }> {
  const directory = await privateDirectory()
  const log = join(directory, 'events.log')
  const bin = join(directory, 'bin')
  const helperRoot = join(directory, 'root')
  await Promise.all([mkdir(bin), mkdir(helperRoot)])
  const script = `#!${process.execPath}
const { spawn } = require('node:child_process')
const { symlinkSync } = require('node:fs')
const args = process.argv.slice(2)
const control = args.indexOf('-O')
if (control >= 0) {
  if (args[control + 1] === 'forward') {
    const spec = args[args.indexOf('-L') + 1]
    const split = spec.indexOf(':')
    symlinkSync(spec.slice(split + 1), spec.slice(0, split))
  }
  process.exit(0)
}
// The server's shell prints the start marker before it starts the helper.
const marker = /^echo (orsus-start-[0-9a-f]+); /.exec(args.at(-1))
if (marker !== null) process.stdout.write(marker[1] + '\\n')
const child = spawn(process.execPath, ['--import', 'tsx/esm', ${JSON.stringify(helperMain)}], { stdio: 'inherit', cwd: ${JSON.stringify(repositoryRoot)} })
process.on('SIGTERM', () => { child.kill('SIGTERM') })
child.on('exit', (code) => { process.exit(code === null ? 1 : code) })
`
  await writeFile(join(bin, 'ssh'), script)
  await chmod(join(bin, 'ssh'), 0o755)
  const saved = {
    PATH: process.env.PATH, FAKE_HELPER_ROOT: process.env.FAKE_HELPER_ROOT, FAKE_HELPER_EVENTS: process.env.FAKE_HELPER_EVENTS,
  }
  let restored = false
  const restore = (): void => {
    if (restored) return
    restored = true
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
  }
  onTestFinished(restore)
  process.env.PATH = `${bin}:${saved.PATH ?? ''}`
  process.env.FAKE_HELPER_ROOT = helperRoot
  process.env.FAKE_HELPER_EVENTS = log
  const transport = new SshTransport({
    host: 'fake-host', launch: { kind: 'executable' }, helper: '/opt/orsus/helper', requestTimeoutMs: HARNESS_TIMEOUT_MS,
  })
  return {
    transport, events: () => readEvents(log),
    quiescent: () => {
      const child = transport.child
      return child === undefined || child.exitCode !== null || child.signalCode !== null
    },
    restore,
    dispose: async () => { restore(); await rm(directory, { recursive: true, force: true }) },
  }
}
