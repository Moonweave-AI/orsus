/** Running the system decoders: their output, their failures, and a time limit that holds even for a stuck process. */
import * as childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeAppleNewsStore, runAppleNewsTool } from '../src/apple-news-native-tool.ts'

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process')
  return { ...actual, execFile: vi.fn(actual.execFile) }
})
afterEach(() => { vi.useRealTimers(); vi.mocked(childProcess.execFile).mockClear() })

const open = () => new AbortController().signal
const limits = { maxBytes: 1_000, maxItems: 1, timeoutMs: 200 }

/** A process that macOS keeps in its exiting state: it was killed, but its end is never reported. */
function neverEnds(): void {
  vi.mocked(childProcess.execFile).mockImplementationOnce((() => Object.assign(new EventEmitter(), { stdin: null })) as never)
}

describe.skipIf(process.platform === 'win32')('system decoders', () => {
  it('passes the bytes to the program and returns its output', async () => {
    expect(await runAppleNewsTool('/bin/cat', [], Buffer.from('rows'), 100, open())).toBe('rows')
  })

  it('reports a program that fails, prints too much, or cannot start', async () => {
    await expect(runAppleNewsTool('/bin/sh', ['-c', 'exit 3'], '', 100, open())).rejects.toMatchObject({ code: 3 })
    await expect(runAppleNewsTool('/bin/cat', [], 'x'.repeat(200), 100, open())).rejects.toThrow('maxBuffer')
    await expect(runAppleNewsTool('/nonexistent/program', [], '', 100, open())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('kills a running program and rejects with the reason of the stop', async () => {
    const stop = new AbortController()
    const running = runAppleNewsTool('/bin/sleep', ['30'], '', 100, stop.signal)
    stop.abort(new Error('closed'))
    await expect(running).rejects.toThrow('closed')
    await expect(runAppleNewsTool('/bin/sleep', ['30'], '', 100, stop.signal)).rejects.toThrow('closed')
  })

  it('returns after a stop even when the killed process never ends', async () => {
    neverEnds()
    const started = Date.now()
    await expect(runAppleNewsTool('/bin/cat', [], '', 100, AbortSignal.timeout(50))).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('calls a store invalid only when a decoder answered about it', async () => {
    neverEnds()
    await expect(decodeAppleNewsStore('1', '', limits, open(), value => value)).rejects.toMatchObject({ code: 'failed' })
    vi.mocked(childProcess.execFile).mockImplementationOnce(((
      _program: string, _args: string[], _options: object, done: (error: null, output: string) => void,
    ) => {
      const child = Object.assign(new EventEmitter(), { stdin: null })
      queueMicrotask(() => { done(null, 'not JSON'); child.emit('close') })
      return child
    }) as never)
    await expect(decodeAppleNewsStore('1', '', limits, open(), value => value)).rejects.toMatchObject({ code: 'invalid-store' })
  })
})
