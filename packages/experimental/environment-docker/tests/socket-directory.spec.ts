import { chmod, lstat, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ExecStdioTransport, resolveExecStdioTransportConfig, type ExecSession } from '@moonweaveai/dsh-remote-helper'
import { assertSocketRootUsable, DockerStreamsUnavailableError, prepareSocketDirectory, withoutDataStreams } from '../src/index.ts'
import { ENV_ID } from './support/fixtures.ts'

const CAPABILITY = '0'.repeat(64)

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sockdir-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return join(root, 'sockets')
}

function idleSession(): ExecSession {
  const exited = Promise.withResolvers<undefined>()
  return {
    input: new PassThrough(),
    output: new PassThrough(),
    exited: exited.promise,
    terminate: async () => { exited.resolve(undefined) },
  }
}

function listen(path: string): Promise<Server> {
  const server = createServer((socket) => { socket.end('x') })
  onTestFinished(async () => { await new Promise<void>((resolve) => { server.close(() => { resolve() }) }) })
  return new Promise((resolve) => { server.listen(path, () => { resolve(server) }) })
}

describe.skipIf(process.platform === 'win32')('owner-only socket directory', () => {
  it('creates 0700 directories that the exec-stdio transport accepts for a data stream', async () => {
    const root = await temporaryRoot()
    const directory = await prepareSocketDirectory(root, ENV_ID)
    expect((await lstat(root)).mode & 0o777).toBe(0o700)
    expect((await lstat(directory)).mode & 0o777).toBe(0o700)

    await mkdir(join(directory, 'h-1'), { mode: 0o700 })
    await listen(join(directory, 'h-1', 's'))
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => idleSession(),
      socketDirectory: directory,
      requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    const socket = await channel.openStream({ path: '/run/cantilune-helper/h-1/s', capability: CAPABILITY })
    expect(socket.destroyed).toBe(false)
    socket.destroy()
  })

  it('refuses a group-writable environment directory and a symlinked root', async () => {
    const root = await temporaryRoot()
    await prepareSocketDirectory(root, ENV_ID)
    await chmod(join(root, ENV_ID), 0o770)
    await expect(prepareSocketDirectory(root, ENV_ID)).rejects.toThrow('socketRoot')

    const link = `${root}-link`
    await symlink(root, link)
    onTestFinished(async () => { await rm(link, { force: true }) })
    await expect(prepareSocketDirectory(link, ENV_ID)).rejects.toThrow('socketRoot')
  })
})

describe.skipIf(process.platform === 'win32')('load-time socketRoot check', () => {
  it('accepts an absent root with an existing parent and an owner-only root', async () => {
    const root = await temporaryRoot()
    await mkdir(join(root, '..'), { recursive: true })
    expect(() => { assertSocketRootUsable(root) }).not.toThrow()
    await prepareSocketDirectory(root, ENV_ID)
    expect(() => { assertSocketRootUsable(root) }).not.toThrow()
  })

  it.each([
    ['a group-readable root', async (root: string) => { await mkdir(root, { mode: 0o755 }); await chmod(root, 0o755) }],
    ['a symlink root', async (root: string) => { await mkdir(`${root}-t`, { mode: 0o700 }); await symlink(`${root}-t`, root) }],
    ['a root whose parent is a symlink', async (root: string) => { await rm(join(root, '..'), { recursive: true }); await symlink(tmpdir(), join(root, '..')) }],
    ['a root with a missing parent', async (root: string) => { await rm(join(root, '..'), { recursive: true, force: true }) }],
  ])('rejects %s', async (_label, arrange) => {
    const root = await temporaryRoot()
    await mkdir(join(root, '..'), { recursive: true })
    await arrange(root)
    expect(() => { assertSocketRootUsable(root) }).toThrow('`socketRoot` is not usable')
  })

  it('rejects a root owned by another user', async () => {
    const root = await temporaryRoot()
    await prepareSocketDirectory(root, ENV_ID)
    expect(() => { assertSocketRootUsable(root, (process.geteuid?.() ?? 0) + 1) }).toThrow('not owned by the Host user')
  })
})

describe('admin-only transport', () => {
  it('keeps the administrative channel and rejects every data stream with a typed error', async () => {
    const session = idleSession()
    const closed: string[] = []
    const inner = {
      kind: 'exec-stdio',
      open: async () => ({
        input: session.input,
        output: session.output,
        socketRoot: '/run/cantilune-helper',
        openStream: () => Promise.reject(new Error('must not be dialed')),
        onClose: () => () => { closed.push('listener') },
        close: async () => { closed.push('channel') },
      }),
      close: async () => { closed.push('transport') },
    }
    const transport = withoutDataStreams(inner)
    const channel = await transport.open()
    expect(transport.kind).toBe('exec-stdio')
    expect(channel.socketRoot).toBe('/run/cantilune-helper')
    expect(channel.input).toBe(session.input)
    const error = await channel.openStream({ path: '/run/cantilune-helper/h/s', capability: CAPABILITY }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(DockerStreamsUnavailableError)
    expect((error as DockerStreamsUnavailableError).code).toBe('TRANSPORT_STREAM_FAILED')
    expect((error as Error).message).toContain('administrative helper requests')
    channel.onClose(() => {})()
    await channel.close()
    await transport.close()
    expect(closed).toEqual(['listener', 'channel', 'transport'])
  })

  it('omits the guest socket root when the channel has none', async () => {
    const session = idleSession()
    const transport = withoutDataStreams({
      kind: 'exec-stdio',
      open: async () => ({ input: session.input, output: session.output, openStream: () => Promise.reject(new Error('no')), onClose: () => () => {}, close: async () => {} }),
      close: async () => {},
    })
    expect('socketRoot' in await transport.open()).toBe(false)
  })
})
