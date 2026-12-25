/** The built-in bridge script, run under real Node against a Unix socket server. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { assert, describe, expect, it, onTestFinished } from 'vitest'
import { bridgeCommandOf, bridgeReapCommandOf, STREAM_BRIDGE_REAP_SCRIPT, STREAM_BRIDGE_SCRIPT } from '../src/bridge-script.ts'

interface Outcome { readonly code: number | null; readonly stdout: string; readonly stderr: string }

const LINGER_MS = 400

function startBridge(path: string, lingerMs = LINGER_MS): ChildProcessWithoutNullStreams {
  const [program, ...args] = bridgeCommandOf(process.execPath, path, lingerMs)
  return spawn(program as string, args, { stdio: ['pipe', 'pipe', 'pipe'] })
}

async function runBridge(path: string, input: string): Promise<Outcome> {
  const child = startBridge(path)
  const out: Buffer[] = []
  const err: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => { out.push(chunk) })
  child.stderr.on('data', (chunk: Buffer) => { err.push(chunk) })
  child.stdin.end(input)
  const [code] = await once(child, 'close') as [number | null]
  return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }
}

describe.skipIf(process.platform === 'win32')('stream bridge script', () => {
  it('names the script and path as one command line run without a shell', () => {
    expect(bridgeCommandOf('node', '/run/x/s', 3000)).toEqual(['node', '-e', STREAM_BRIDGE_SCRIPT, '/run/x/s', '3000'])
    expect(bridgeReapCommandOf('node', ['a', 'b'])).toEqual(['node', '-e', STREAM_BRIDGE_REAP_SCRIPT, '["a","b"]'])
  })

  it('copies bytes both ways and exits 0 once the socket closes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.setEncoding('utf8')
      let received = ''
      socket.on('data', (chunk: string) => { received += chunk })
      socket.on('end', () => { socket.end(`echo:${received}`) })
    })
    try {
      const path = join(directory, 's')
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      expect(await runBridge(path, 'ping')).toEqual({ code: 0, stdout: 'echo:ping', stderr: '' })
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it.each(['stdout', 'stderr', 'terminal'])('exits 0 once the helper ends the %s socket, while stdin stays open', async (name) => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const server = createServer({ allowHalfOpen: true }, (socket) => { socket.end('goodbye') })
    try {
      const path = join(directory, name)
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      const child = startBridge(path, 60_000)
      const out: Buffer[] = []
      child.stdout.on('data', (chunk: Buffer) => { out.push(chunk) })
      const [code] = await once(child, 'close') as [number | null]
      expect(code).toBe(0)
      expect(Buffer.concat(out).toString('utf8')).toBe('goodbye')
      expect(child.stdin.writableEnded).toBe(false)
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)

  it.each(['stdout', 'stderr', 'terminal'])('delivers late %s output after the Host half-closes', async (name) => {
    // An inherited socket pair supplies real half-close events without depending on a filesystem listener.
    const script = `
      const acquire = (name) => {
        if (name === 'node:fs') return { lstatSync: () => ({ isSocket: () => true, uid: process.getuid() }) }
        if (name === 'node:net') return { createConnection: () => new (require('node:net').Socket)({ fd: 3, allowHalfOpen: true }) }
        return require(name)
      }
      const runBridge = (require) => { ${STREAM_BRIDGE_SCRIPT} }
      runBridge(acquire)
    `
    const lingerMs = 50
    const child = spawn(process.execPath, ['-e', script, `/bridge/${name}`, String(lingerMs)], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    })
    const peer = child.stdio[3]
    const closed = once(child, 'close')
    onTestFinished(async () => {
      peer?.destroy()
      child.kill()
      await closed
    })
    assert(peer instanceof Socket && child.stdin !== null && child.stdout !== null)
    peer.allowHalfOpen = true
    const hostEnded = once(peer, 'end')
    peer.resume()
    child.stdout.setEncoding('utf8')
    let received = ''
    child.stdout.on('data', (chunk: string) => { received += chunk })
    child.stdin.end()

    await hostEnded
    await sleep(2 * lingerMs)
    expect(child.exitCode).toBeNull()
    peer.write('late output')
    await expect.poll(() => received).toBe('late output')
    expect(child.exitCode).toBeNull()

    peer.end(' and EOF')
    expect(await closed).toEqual([0, null])
    expect(received).toBe('late output and EOF')
  })

  it.each(['stdin', 'control'])('keeps the %s stream open for the Host after the helper ended its side', async (name) => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const received: Buffer[] = []
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.on('data', (chunk: Buffer) => { received.push(chunk) })
      socket.once('end', () => { socket.end() })
      socket.end()
    })
    try {
      const path = join(directory, name)
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      const child = startBridge(path, 60_000)
      const closed = once(child, 'close')
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(child.exitCode).toBeNull()
      child.stdin.write('late bytes')
      await expect.poll(() => Buffer.concat(received).toString('utf8')).toBe('late bytes')
      child.stdin.end()
      const [code] = await closed as [number | null]
      expect(code).toBe(0)
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)

  it('ends the socket when stdin ends and exits once the helper closes it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const ended = Promise.withResolvers<undefined>()
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.resume()
      socket.once('end', () => { ended.resolve(undefined); socket.end() })
    })
    try {
      const path = join(directory, 's')
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      const child = startBridge(path, 60_000)
      child.stdin.end()
      await ended.promise
      const [code] = await once(child, 'close') as [number | null]
      expect(code).toBe(0)
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)

  it('exits after the linger when stdin ended and the helper never closes the socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const sockets: Socket[] = []
    const server = createServer({ allowHalfOpen: true }, (socket) => { socket.resume(); sockets.push(socket) })
    try {
      const path = join(directory, 's')
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      const child = startBridge(path, 150)
      const began = Date.now()
      child.stdin.end()
      const [code] = await once(child, 'close') as [number | null]
      expect(code).toBe(0)
      expect(Date.now() - began).toBeGreaterThanOrEqual(140)
    } finally {
      for (const socket of sockets) socket.destroy()
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  }, 30_000)

  // The reaper reads the container's /proc, which only a Linux Host has.
  it.skipIf(process.platform !== 'linux')('ends only the process whose command line equals the one given', async () => {
    const target = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'marker-a'], { stdio: 'ignore' })
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', 'marker-b'], { stdio: 'ignore' })
    try {
      const [program, ...args] = bridgeReapCommandOf(process.execPath, [process.execPath, '-e', 'setTimeout(() => {}, 60000)', 'marker-a'])
      // The target can end before the reaper does, so both waits start before either is awaited.
      const targetClosed = once(target, 'close')
      const reaper = spawn(program as string, args, { stdio: 'ignore' })
      await Promise.all([once(reaper, 'close'), targetClosed])
      expect(target.signalCode).toBe('SIGKILL')
      expect(other.signalCode).toBeNull()
    } finally {
      target.kill()
      other.kill()
    }
  }, 30_000)

  it('exits 127 with the reason when the path is missing, or is not a socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    try {
      const missing = await runBridge(join(directory, 'none'), '')
      expect(missing.code).toBe(127)
      expect(missing.stderr).toContain('is not a socket owned by the current user')
      await writeFile(join(directory, 'file'), '')
      expect((await runBridge(join(directory, 'file'), '')).code).toBe(127)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)
})
