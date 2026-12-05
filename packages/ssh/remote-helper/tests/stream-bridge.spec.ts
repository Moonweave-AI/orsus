/** `stream-bridge` mode: argument validation, byte copying in both directions, half-close, and failures. */
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import { STREAM_BRIDGE_COMMAND, StreamBridgeError, parseBridgeArguments, runStreamBridge } from '../src/index.ts'

describe('parseBridgeArguments', () => {
  it('selects administrative mode without arguments', () => {
    expect(parseBridgeArguments([])).toBeUndefined()
  })

  it('returns the socket path of a bridge invocation, with the linger when given', () => {
    expect(parseBridgeArguments([STREAM_BRIDGE_COMMAND, '/run/h-1/s1'])).toEqual({ path: '/run/h-1/s1', lingerMs: undefined })
    expect(parseBridgeArguments([STREAM_BRIDGE_COMMAND, '/run/h-1/s1', '2500'])).toEqual({ path: '/run/h-1/s1', lingerMs: 2500 })
  })

  it.each([
    [['other']],
    [[STREAM_BRIDGE_COMMAND]],
    [[STREAM_BRIDGE_COMMAND, '/a/b', '5', 'extra']],
    [[STREAM_BRIDGE_COMMAND, '/a/b', '0']],
    [[STREAM_BRIDGE_COMMAND, '/a/b', '-1']],
    [[STREAM_BRIDGE_COMMAND, '/a/b', '1.5']],
    [[STREAM_BRIDGE_COMMAND, '/a/b', 'soon']],
    [[STREAM_BRIDGE_COMMAND, '/a/b', '2147483648']],
    [[STREAM_BRIDGE_COMMAND, 'relative/s1']],
    [[STREAM_BRIDGE_COMMAND, '/a/../s1']],
    [[STREAM_BRIDGE_COMMAND, '/a/./s1']],
    [[STREAM_BRIDGE_COMMAND, '/a//s1']],
    [[STREAM_BRIDGE_COMMAND, '/a/s1/']],
    [[STREAM_BRIDGE_COMMAND, '/a:b/s1']],
    [[STREAM_BRIDGE_COMMAND, '/a\nb/s1']],
    [[STREAM_BRIDGE_COMMAND, '/a\rb/s1']],
    [[STREAM_BRIDGE_COMMAND, '/a\0b/s1']],
  ])('rejects %j', (args) => {
    expect(() => parseBridgeArguments(args)).toThrow(StreamBridgeError)
  })
})

describe.skipIf(process.platform === 'win32')('runStreamBridge', () => {
  async function directory(): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), 'dsh-bridge-'))
    onTestFinished(async () => { await rm(path, { recursive: true, force: true }) })
    return path
  }

  function listen(path: string, onConnection: (socket: Socket) => void): Promise<Server> {
    const sockets = new Set<Socket>()
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket) })
      onConnection(socket)
    })
    onTestFinished(async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })
    return new Promise((resolve) => { server.listen(path, () => { resolve(server) }) })
  }

  function collect(stream: PassThrough): () => string {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    return () => Buffer.concat(chunks).toString('latin1')
  }

  it('copies bytes both ways and finishes when the socket closes after the input ends', async () => {
    const path = join(await directory(), 's')
    await listen(path, (socket) => {
      socket.on('data', (chunk: Buffer) => { socket.write(chunk) })
      socket.once('end', () => { socket.end('!') })
    })
    const input = new PassThrough()
    const output = new PassThrough()
    const received = collect(output)
    const done = runStreamBridge(path, { input, output, signal: new AbortController().signal })
    input.write(Buffer.from([0x00, 0x0a, 0xff, 0x61]))
    await expect.poll(() => received()).toBe('\u0000\nÿa')
    input.end()
    await done
    expect(received()).toBe('\u0000\nÿa!')
    expect(output.writableEnded).toBe(false)
  })

  it('finishes when the socket peer ends it, without waiting for the input to end', async () => {
    const path = join(await directory(), 's')
    await listen(path, (socket) => { socket.end('last words') })
    const input = new PassThrough()
    const output = new PassThrough()
    const received = collect(output)
    await runStreamBridge(path, { input, output, signal: new AbortController().signal })
    expect(received()).toBe('last words')
    expect(input.readableEnded).toBe(false)
  })

  it('destroys a socket whose peer ignores the end after the linger', async () => {
    const path = join(await directory(), 's')
    const closed = Promise.withResolvers<undefined>()
    const ended: string[] = []
    await listen(path, (socket) => {
      socket.resume()
      socket.once('end', () => { ended.push('end') })
      socket.once('close', () => { closed.resolve(undefined) })
    })
    const input = new PassThrough()
    const done = runStreamBridge(path, { input, output: new PassThrough(), signal: new AbortController().signal, lingerMs: 30 })
    await new Promise(resolve => setTimeout(resolve, 20))
    input.end()
    // The peer saw the end but never answered it; the linger gives up on it.
    await expect.poll(() => ended).toEqual(['end'])
    await done
  })

  it('ends the socket when the input closes without ending', async () => {
    const path = join(await directory(), 's')
    const ended = Promise.withResolvers<undefined>()
    await listen(path, (socket) => { socket.once('end', () => { ended.resolve(undefined); socket.end() }) })
    const input = new PassThrough()
    const done = runStreamBridge(path, { input, output: new PassThrough(), signal: new AbortController().signal })
    await new Promise(resolve => setTimeout(resolve, 20))
    input.destroy()
    await ended.promise
    await done
  })

  it('destroys the socket when aborted', async () => {
    const path = join(await directory(), 's')
    const closed = Promise.withResolvers<undefined>()
    await listen(path, (socket) => {
      socket.once('end', () => { socket.end() })
      socket.once('close', () => { closed.resolve(undefined) })
    })
    const controller = new AbortController()
    const done = runStreamBridge(path, { input: new PassThrough(), output: new PassThrough(), signal: controller.signal })
    await new Promise(resolve => setTimeout(resolve, 20))
    controller.abort()
    await done
    await closed.promise
  })

  it('reports a connection that is refused', async () => {
    const path = join(await directory(), 's')
    // A listener killed without cleanup leaves a socket file that refuses connections.
    const script = 'require("node:net").createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"))'
    spawnSync(process.execPath, ['-e', script, path])
    const io = { input: new PassThrough(), output: new PassThrough(), signal: new AbortController().signal }
    const error = await runStreamBridge(path, io).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StreamBridgeError)
    expect((error as Error).message).toContain('could not use')
  })

  it('refuses a missing path and a path that is not a socket', async () => {
    const root = await directory()
    const io = { input: new PassThrough(), output: new PassThrough(), signal: new AbortController().signal }
    await expect(runStreamBridge(join(root, 'missing'), io)).rejects.toThrow(StreamBridgeError)
    await symlink(root, join(root, 'link'))
    await expect(runStreamBridge(join(root, 'link'), io)).rejects.toThrow('not a socket owned by the helper user')
  })
})
