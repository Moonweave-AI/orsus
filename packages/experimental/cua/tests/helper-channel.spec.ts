/** The persistent helper channel the Linux and Windows drivers open, over a scripted subprocess. */
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import { boundResidentOfAgent } from '../src/action-fields.ts'
import { createLinuxNativeChannelFactory } from '../src/drivers/linux-driver.ts'
import { createWindowsNativeChannelFactory } from '../src/drivers/windows-driver.ts'
import { NativeClient, type NativeClientConfig } from '../src/native-client.ts'

const CONFIG: NativeClientConfig = {
  helperPath: 'unused',
  cwd: '/work',
  timeoutMs: 1000,
  connectTimeoutMs: 1000,
  screenshotTimeoutMs: 1000,
  axTimeoutMs: 1000,
  maxRequestBytes: 1024,
  maxResponseBytes: 1024,
  graceMs: 25,
  textEventIntervalMs: 0,
}

function scripted(piped: boolean) {
  const exit = Promise.withResolvers<boolean>()
  const specs: SubprocessSpawnSpec[] = []
  const stderr = new PassThrough()
  const terminate = vi.fn()
  const child: SubprocessHandle = {
    stdin: piped ? new PassThrough() : undefined,
    stdout: piped ? new PassThrough() : undefined,
    stderr: piped ? stderr : undefined,
    control: undefined,
    collected: {},
    done: Promise.resolve({ exitCode: 0, signal: null, timedOut: false, stderrTail: '' }),
    terminate,
    waitForExit: () => exit.promise,
  }
  const subprocess: Pick<SubprocessRuntime, 'spawn'> = {
    spawn: (spec) => {
      specs.push(spec)
      return child
    },
  }
  return { subprocess, child, specs, exit, stderr, terminate }
}

describe('helper channel', () => {
  it('runs the Linux helper on piped stdio, drains stderr, and ends the child on close', async () => {
    const f = scripted(true)
    const channel = createLinuxNativeChannelFactory({ env: { DISPLAY: ':9' } })({ subprocess: f.subprocess }, CONFIG)
    expect(f.specs[0]).toMatchObject({
      cwd: '/work', env: { DISPLAY: ':9' }, graceMs: 25, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    expect(f.specs[0]?.argv.slice(0, 3)).toEqual(['/usr/bin/python3', '-u', '-c'])
    expect(channel.stdin).toBe(f.child.stdin)
    const answers: string[] = []
    channel.stdout.on('data', (chunk: Buffer) => { answers.push(chunk.toString('utf8')) })
    ;(f.child.stdout as PassThrough).write('{"id":"1","result":null}\n')
    expect(answers.join('')).toBe('{"id":"1","result":null}\n')
    expect(f.stderr.readableFlowing).toBe(true)
    await expect(channel.done).resolves.toBeUndefined()

    channel.close()
    expect(f.child.stdin?.writableEnded).toBe(true)
    expect(f.terminate).toHaveBeenCalledOnce()

    let closed = false
    const waiting = channel.waitForClose().then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)
    f.exit.resolve(true)
    await waiting
    expect(closed).toBe(true)
  })

  it('still gives a writable channel when the Windows helper failed to open its pipes', () => {
    const f = scripted(false)
    const channel = createWindowsNativeChannelFactory()({ subprocess: f.subprocess }, CONFIG)
    expect(f.specs[0]?.argv[0]).toBe('powershell.exe')
    channel.close()
    expect(channel.stdin.writableEnded).toBe(true)
    expect(f.terminate).toHaveBeenCalledOnce()
  })
})

it('treats an empty or non-text resident binding as unbound', () => {
  const ctx = new Context()
  const bound: unknown[] = ['resident-1', '', 7]
  ctx.provide('residentBindings' as never, { boundResidentId: () => bound.shift() } as never)
  const agent = { id: 'session-1' } as Agent
  expect(boundResidentOfAgent(ctx, agent)).toBe('resident-1')
  expect(boundResidentOfAgent(ctx, agent)).toBeUndefined()
  expect(boundResidentOfAgent(ctx, agent)).toBeUndefined()
})

describe('a helper that cannot serve requests', () => {
  const signal = new AbortController().signal

  function client(end: (f: ReturnType<typeof scripted>, finish: (exitCode: number) => void) => void) {
    const done = Promise.withResolvers<Awaited<SubprocessHandle['done']>>()
    const f = scripted(true)
    Object.defineProperty(f.child, 'done', { value: done.promise })
    f.exit.resolve(true)
    const native = new NativeClient({ subprocess: f.subprocess }, CONFIG, createWindowsNativeChannelFactory())
    const reply = native.request('getCapabilities', {}, signal)
    end(f, (exitCode) => {
      ;(f.child.stdout as PassThrough).end()
      done.resolve({ exitCode, signal: null })
    })
    return reply
  }

  it('reports the reason PowerShell prints in Constrained Language Mode', async () => {
    const line = '{"type":"fatal","error":{"code":"HELPER_CONSTRAINED","message":"Windows runs PowerShell in ConstrainedLanguage mode."}}\r\n'
    await expect(client((f) => { ;(f.child.stdout as PassThrough).write(line) })).rejects.toThrow('HELPER_CONSTRAINED: Windows runs PowerShell in ConstrainedLanguage')
  })

  it('quotes the error output when the helper is blocked before it answers', async () => {
    await expect(client((f, finish) => {
      f.stderr.write('This script contains malicious content and has been blocked by your antivirus software.')
      finish(1)
    })).rejects.toThrow(
      /HELPER_BLOCKED: .*powershell\.exe ended with exit code 1 before answering: This script contains.*No permission is missing/u)
  })

  it('stays a closed connection when a helper ends without an error', async () => {
    await expect(client((_f, finish) => { finish(0) })).rejects.toThrow(/NATIVE_(?:EXITED|EOF)/u)
  })
})
