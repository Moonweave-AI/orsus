import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ExecStdioTransport, resolveExecStdioTransportConfig, type ExecSession } from '@moonweaveai/orsus-remote-helper'
import { assertSocketRootUsable, createDefaultSocketRoot, longestSocketPathBytes, prepareSocketDirectory, socketDirectoryOf, socketRootLengthProblem } from '../src/index.ts'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { ENV_ID } from './support/fixtures.ts'

const CAPABILITY = '0'.repeat(64)

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orsus-sockdir-'))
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
  const server = createServer((socket) => {
    // The test closes its stream without reading, which Linux reports to this side as a reset connection.
    socket.on('error', () => undefined)
    socket.end('x')
  })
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
    const socket = await channel.openStream({ path: '/run/orsus-helper/h-1/s', capability: CAPABILITY })
    expect(socket.destroyed).toBe(false)
    socket.destroy()
  })

  it('refuses a group-writable environment directory and a symlinked root', async () => {
    const root = await temporaryRoot()
    await prepareSocketDirectory(root, ENV_ID)
    await chmod(socketDirectoryOf(root, ENV_ID), 0o770)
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

describe('socket directory naming and length', () => {
  it('names the environment directory by a fixed-length hash of the id', () => {
    const name = socketDirectoryOf('/r', ENV_ID)
    expect(name).toMatch(/^\/r\/[0-9a-f]{12}$/u)
    expect(socketDirectoryOf('/r', ENV_ID)).toBe(name)
    expect(socketDirectoryOf('/r', EnvironmentId('env_other'))).not.toBe(name)
  })

  it('counts the longest helper socket path and names the limit when a root is too long', () => {
    expect(longestSocketPathBytes('/r')).toBe(2 + 1 + 12 + 1 + 8 + 1 + 12 + 1 + 8)
    expect(socketRootLengthProblem('/r', 'linux')).toBeUndefined()
    const fitsLinux = `/${'a'.repeat(107 - 44 - 1)}`
    expect(socketRootLengthProblem(fitsLinux, 'linux')).toBeUndefined()
    expect(socketRootLengthProblem(`${fitsLinux}a`, 'linux')).toContain('over the 107-byte Unix socket path limit')
    expect(socketRootLengthProblem(fitsLinux, 'darwin')).toContain('at most 59 bytes')
  })
})

describe.skipIf(process.platform === 'win32')('default socket root', () => {
  it('creates the root and its missing parents as owner-only directories', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orsus-home-'))
    onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
    const root = join(home, '.orsus', 'environment-sockets')
    createDefaultSocketRoot(root)
    expect((await lstat(join(home, '.orsus'))).mode & 0o777).toBe(0o700)
    expect((await lstat(root)).mode & 0o777).toBe(0o700)
    assertSocketRootUsable(root)
    createDefaultSocketRoot(root)
  })

  it('names `socketRoot` when a directory cannot be created', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orsus-home-'))
    onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
    await writeFile(join(home, 'file'), '')
    expect(() => { createDefaultSocketRoot(join(home, 'file', 'sockets')) }).toThrow('`socketRoot` is not usable')
  })
})
