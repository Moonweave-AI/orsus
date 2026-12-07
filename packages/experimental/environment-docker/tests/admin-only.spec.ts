/** Data streams through Engine execs: hijack wiring, close, abort, exec failure, invalid endpoints, and teardown. */
import { once } from 'node:events'
import { readdir } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteHelperTransportError, type ExecSession, type HelperChannel, type HelperTransport } from '@moonweaveai/cantilune-remote-helper'
import { EngineError, bridgeAddress, withEngineStreams } from '../src/index.ts'
import { STREAM_BRIDGE_SCRIPT } from '../src/bridge-script.ts'

const connection = vi.hoisted(() => ({ afterConnect: undefined as (() => void) | undefined }))

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>()
  return {
    ...actual,
    createConnection: (options: import('node:net').NetConnectOpts): Socket => {
      const socket = actual.createConnection(options)
      connection.afterConnect?.()
      return socket
    },
  }
})

const CAPABILITY = '0'.repeat(64)
const ROOT = '/run/cantilune-helper/h-1'
const PATH = `${ROOT}/abc/stdout`

interface FakeExec {
  readonly session: ExecSession
  readonly terminated: () => boolean
  /** Stdin of the fake bridge process: what the Host wrote to the stream. */
  readonly stdin: PassThrough
  /** Stdout of the fake bridge process: what reaches the Host stream. */
  readonly stdout: PassThrough
}

/** A bridge process that echoes stdin to stdout, as `stream-bridge` does against an echoing helper. */
function echoExec(options: { readonly hang?: boolean; readonly echo?: boolean } = {}): FakeExec {
  const input = new PassThrough()
  const output = new PassThrough()
  const exited = Promise.withResolvers<undefined>()
  let ended = false
  if (options.echo !== false) output.pipe(input)
  input.once('close', () => { exited.resolve(undefined) })
  return {
    stdin: output,
    stdout: input,
    terminated: () => ended,
    session: {
      input,
      output,
      exited: exited.promise,
      terminate: async () => {
        ended = true
        if (options.hang !== true) { output.end(); input.destroy(); exited.resolve(undefined) }
        else { await once(output, 'close'); input.destroy(); exited.resolve(undefined) }
      },
    },
  }
}

function transportWith(
  commands: string[][],
  exec: () => Promise<ExecSession>,
  extra: { closed?: string[]; bridgeRuntime?: string; stop?: (session: ExecSession, command: readonly string[]) => Promise<boolean> } = {},
): HelperTransport {
  const closed = extra.closed ?? []
  const inner: HelperChannel = {
    input: new PassThrough(),
    output: new PassThrough(),
    socketRoot: '/run/cantilune-helper',
    openStream: () => Promise.reject(new Error('the inner carrier must not be dialed')),
    onClose: () => () => { closed.push('listener') },
    close: async () => { closed.push('channel') },
  }
  const wrapped = withEngineStreams(
    { kind: 'exec-stdio', open: async () => inner, close: async () => { closed.push('transport') } },
    {
      openExec: async (command) => { commands.push([...command]); return exec() },
      helperPath: '/opt/cantilune/helper',
      bridgeRuntime: extra.bridgeRuntime ?? '',
      lingerMs: 250,
      stop: extra.stop ?? (async () => true),
      requestTimeoutMs: 100,
      platform: process.platform,
    },
  )
  onTestFinished(async () => { await wrapped.close() })
  return wrapped
}

async function bridgeDirectories(): Promise<string[]> {
  return (await readdir(tmpdir())).filter(name => name.startsWith('dsh-bridge-'))
}

describe.skipIf(process.platform === 'win32')('Engine exec data streams', () => {
  it('runs the helper bridge for the endpoint and moves bytes both ways', async () => {
    const commands: string[][] = []
    const fake = echoExec()
    const transport = transportWith(commands, async () => fake.session)
    const channel = await transport.open()
    expect(transport.kind).toBe('exec-stdio')
    expect(channel.socketRoot).toBe('/run/cantilune-helper')
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    expect(commands).toEqual([['/opt/cantilune/helper', 'stream-bridge', PATH, '250']])
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => { received.push(chunk) })
    socket.write(Buffer.from([0, 10, 255, 97]))
    await expect.poll(() => Buffer.concat(received).toString('hex')).toBe('000aff61')
    socket.destroy()
    await expect.poll(() => fake.terminated()).toBe(true)
  })

  it('runs the built-in Node bridge script when a bridge runtime is configured', async () => {
    const commands: string[][] = []
    const fake = echoExec()
    const channel = await transportWith(commands, async () => fake.session, { bridgeRuntime: 'node' }).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    expect(commands).toEqual([['node', '-e', STREAM_BRIDGE_SCRIPT, PATH, '250']])
    socket.destroy()
  })

  it('fails a stream whose bridge ends before it sends a byte with the bridge diagnostic, not a bare disconnect', async () => {
    const fake = echoExec()
    const session: ExecSession = { ...fake.session, diagnostic: () => 'stream bridge path "/x" is not a socket owned by the current user\n' }
    const channel = await transportWith([], async () => session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    const failed = once(socket, 'error')
    fake.stdout.end()
    const [error] = await failed as [RemoteHelperTransportError]
    expect(error).toMatchObject({ code: 'TRANSPORT_STREAM_FAILED' })
    expect(error.message).toBe('Docker helper stream bridge ended before the helper answered: stream bridge path "/x" is not a socket owned by the current user')
    await expect.poll(() => fake.terminated()).toBe(true)
  })

  it('fails an unanswered stream without a reason when the provider captures no diagnostic', async () => {
    const fake = echoExec()
    const channel = await transportWith([], async () => fake.session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    const failed = once(socket, 'error')
    fake.stdout.end()
    const [error] = await failed as [Error]
    expect(error.message).toBe('Docker helper stream bridge ended before the helper answered')
  })

  it('ends the stream when the exec ends and releases the exec when the stream closes', async () => {
    const fake = echoExec()
    const channel = await transportWith([], async () => fake.session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.resume()
    const answered = once(socket, 'data')
    fake.stdout.write('hello')
    await answered
    const ended = once(socket, 'end')
    fake.stdout.end()
    await ended
    socket.end()
    await once(socket, 'close')
    await expect.poll(() => fake.terminated()).toBe(true)
  })

  it('ends the local socket when the exec output ends, and ends the exec input when the local socket ends', async () => {
    const fake = echoExec({ echo: false })
    const channel = await transportWith([], async () => fake.session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.resume()
    const peerEnded = once(socket, 'end')
    fake.stdout.write('last')
    fake.stdout.end()
    await peerEnded
    // The local socket stays writable after the exec ended: the end of the exec output is only a half-close.
    expect(socket.writable).toBe(true)
    const stdinEnded = once(fake.stdin, 'end')
    const closed = once(socket, 'close')
    fake.stdin.resume()
    socket.end()
    await stdinEnded
    await closed
    await expect.poll(() => fake.terminated()).toBe(true)
  })

  it('keeps the bridge until exec output ends after a Host half-close', async () => {
    const fake = echoExec({ echo: false })
    const stop = vi.fn(async () => true)
    const channel = await transportWith([], async () => fake.session, { stop }).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.resume()
    const stdinEnded = once(fake.stdin, 'end')
    fake.stdin.resume()
    socket.end()
    await stdinEnded
    const lateOutput = once(socket, 'data')
    fake.stdout.write('late output')
    expect(await lateOutput).toEqual([Buffer.from('late output')])
    expect(fake.terminated()).toBe(false)
    expect(stop).not.toHaveBeenCalled()
    const closed = once(socket, 'close')
    fake.stdout.end()
    await closed
    await expect.poll(() => stop.mock.calls.length).toBe(1)
  })

  it('confirms the exec process is gone after the stream closes, with the exec and its command line', async () => {
    const fake = echoExec()
    const stopped: Array<[ExecSession, readonly string[]]> = []
    const stop = async (session: ExecSession, command: readonly string[]): Promise<boolean> => {
      stopped.push([session, command])
      return true
    }
    const channel = await transportWith([], async () => fake.session, { stop }).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.destroy()
    await expect.poll(() => stopped.length).toBe(1)
    expect(stopped[0]).toEqual([fake.session, ['/opt/cantilune/helper', 'stream-bridge', PATH, '250']])
    await channel.close()
  })

  it.each([
    ['could not end the process', async () => false],
    ['failed to ask the Engine', async () => { throw new EngineError('inspect exec', 'unreachable') }],
  ])('reports at close, after teardown, a bridge process the Host %s', async (_name, stop) => {
    const closed: string[] = []
    const fake = echoExec()
    const transport = transportWith([], async () => fake.session, { stop, closed })
    const channel = await transport.open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.destroy()
    await expect.poll(() => fake.terminated()).toBe(true)
    const error = await channel.close().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RemoteHelperTransportError)
    expect((error as RemoteHelperTransportError).code).toBe('TRANSPORT_STREAM_FAILED')
    expect((error as Error).message).toBe('Docker helper stream bridge processes could not be ended: 1 remain until the container stops')
    // The report does not skip the rest of the teardown, and it is made once.
    expect(closed).toContain('channel')
    await transport.close()
    expect(closed).toContain('transport')
  })

  it('still closes the transport when the stream teardown reports a bridge that could not be ended', async () => {
    const closed: string[] = []
    const fake = echoExec()
    const transport = transportWith([], async () => fake.session, { stop: async () => false, closed })
    const channel = await transport.open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.destroy()
    await expect.poll(() => fake.terminated()).toBe(true)
    await expect(transport.close()).rejects.toThrow('could not be ended')
    expect(closed).toContain('transport')
  })

  it('destroys the exec when it fails while the stream is open', async () => {
    const fake = echoExec()
    const channel = await transportWith([], async () => fake.session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.resume()
    const closed = once(socket, 'close')
    fake.stdout.destroy(new Error('hijacked connection broke'))
    socket.destroy()
    await closed
    await expect.poll(() => fake.terminated()).toBe(true)
  })

  it('forces a hung exec to end after the deadline', async () => {
    const fake = echoExec({ hang: true })
    const channel = await transportWith([], async () => fake.session).open()
    const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
    socket.destroy()
    await expect.poll(() => fake.terminated()).toBe(true)
    await expect.poll(() => fake.session.output.destroyed).toBe(true)
  })

  it('reports an Engine failure as a stream failure without the Engine detail', async () => {
    const engineFailure = new EngineError('start exec', 'api', { status: 500, detail: '/Users/someone/.colima/secret' })
    const channel = await transportWith([], async () => { throw engineFailure }).open()
    const error = await channel.openStream({ path: PATH, capability: CAPABILITY }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RemoteHelperTransportError)
    expect((error as RemoteHelperTransportError).code).toBe('TRANSPORT_STREAM_FAILED')
    expect((error as Error).message).toBe('Docker helper stream exec failed: Container engine rejected start exec with status 500.')
    expect((error as Error).message).not.toContain('colima')
    const other = await transportWith([], async () => { throw new Error('/Users/someone/path') }).open()
    const generic = await other.openStream({ path: PATH, capability: CAPABILITY }).catch((caught: unknown) => caught)
    expect((generic as Error).message).toBe('Docker helper stream exec failed')
  })

  it('rethrows the abort reason when the signal fires while the exec opens', async () => {
    const controller = new AbortController()
    const channel = await transportWith([], async () => {
      controller.abort(new Error('caller gave up'))
      throw new Error('exec cancelled')
    }).open()
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY }, controller.signal)).rejects.toThrow('exec cancelled')
    const aborted = new AbortController()
    aborted.abort(new Error('already aborted'))
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY }, aborted.signal)).rejects.toThrow('already aborted')
  })

  it('ends an exec that opened after the signal aborted', async () => {
    const fake = echoExec()
    const controller = new AbortController()
    const channel = await transportWith([], async () => {
      controller.abort(new Error('cancelled during open'))
      return fake.session
    }).open()
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY }, controller.signal)).rejects.toThrow('cancelled during open')
    expect(fake.terminated()).toBe(true)
  })

  it.each([
    ['a relative path', 'run/h-1/abc/stdout'],
    ['a colon', `${ROOT}/a:b/stdout`],
    ['a line feed', `${ROOT}/a\nb/stdout`],
    ['a carriage return', `${ROOT}/a\rb/stdout`],
    ['a NUL', `${ROOT}/a\0b/stdout`],
    ['a parent segment', `${ROOT}/../stdout`],
    ['an empty segment', `${ROOT}//stdout`],
    ['a path outside the helper root', '/run/other/abc/stdout'],
  ])('refuses %s before starting any exec', async (_name, path) => {
    const commands: string[][] = []
    const channel = await transportWith(commands, async () => echoExec().session).open()
    const error = await channel.openStream({ path, capability: CAPABILITY }, undefined).catch((caught: unknown) => caught)
    expect((error as RemoteHelperTransportError).code).toBe('TRANSPORT_INVALID_PATH')
    expect(commands).toEqual([])
  })

  it('accepts any absolute path when the channel names no socket root', async () => {
    const commands: string[][] = []
    const wrapped = withEngineStreams(
      {
        kind: 'exec-stdio',
        open: async () => ({ input: new PassThrough(), output: new PassThrough(), openStream: () => Promise.reject(new Error('no')), onClose: () => () => {}, close: async () => {} }),
        close: async () => {},
      },
      { openExec: async (command) => { commands.push([...command]); return echoExec().session }, helperPath: '/h', bridgeRuntime: '', lingerMs: 250, stop: async () => true, requestTimeoutMs: 100, platform: process.platform },
    )
    onTestFinished(async () => { await wrapped.close() })
    const channel = await wrapped.open()
    expect('socketRoot' in channel).toBe(false)
    const socket = await channel.openStream({ path: '/any/where/stdout', capability: CAPABILITY })
    socket.destroy()
    expect(commands).toEqual([['/h', 'stream-bridge', '/any/where/stdout', '250']])
  })

  it('destroys every stream on channel close and removes the local directory on transport close', async () => {
    const before = await bridgeDirectories()
    const closed: string[] = []
    const fakes = [echoExec(), echoExec()]
    let next = 0
    const transport = transportWith([], async () => fakes[next++]!.session, { closed })
    const channel = await transport.open()
    const sockets: Socket[] = []
    for (let index = 0; index < 2; index++) {
      const socket = await channel.openStream({ path: PATH, capability: CAPABILITY })
      socket.on('error', () => {})
      sockets.push(socket)
    }
    expect((await bridgeDirectories()).length).toBe(before.length + 1)
    channel.onClose(() => {})()
    await channel.close()
    expect(sockets.every(socket => socket.destroyed)).toBe(true)
    expect(fakes.every(fake => fake.terminated())).toBe(true)
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY })).rejects.toThrow()
    await transport.close()
    expect(closed).toEqual(['listener', 'channel', 'transport'])
    expect(await bridgeDirectories()).toEqual(before)
  })

  it('reports a stream failure and still closes when the local directory cannot be created', async () => {
    const previous = process.env.TMPDIR
    process.env.TMPDIR = '/nonexistent-dsh-tmp'
    onTestFinished(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous })
    const fake = echoExec()
    const transport = transportWith([], async () => fake.session)
    const channel = await transport.open()
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY })).rejects.toThrow()
    expect(fake.terminated()).toBe(true)
    await transport.close()
  })

  it('ends the exec when the signal aborts while the local pair is connecting', async () => {
    const fake = echoExec()
    const controller = new AbortController()
    const channel = await transportWith([], async () => fake.session).open()
    connection.afterConnect = () => { controller.abort(new Error('cancelled while pairing')) }
    onTestFinished(() => { connection.afterConnect = undefined })
    await expect(channel.openStream({ path: PATH, capability: CAPABILITY }, controller.signal)).rejects.toThrow('cancelled while pairing')
    expect(fake.terminated()).toBe(true)
  })

  it('closes without a directory when no stream was opened', async () => {
    const transport = transportWith([], async () => echoExec().session)
    await transport.close()
  })
})

describe('bridge address', () => {
  it('uses a path in the private directory on POSIX and an unguessable named pipe on Windows', () => {
    expect(bridgeAddress('linux', '/tmp/dsh-bridge-x', 3)).toBe('/tmp/dsh-bridge-x/b3')
    const pipe = bridgeAddress('win32', '', 3)
    expect(pipe).toMatch(/^\\\\\.\\pipe\\dsh-docker-[0-9a-f-]{36}$/u)
    expect(bridgeAddress('win32', '', 3)).not.toBe(pipe)
  })
})
