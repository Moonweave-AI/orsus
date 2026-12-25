/** The private helper process entry: which role it serves, how it stops, and how it reports a failure. */
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  helper: vi.fn<(io: { entryPath: string; kind: string; signal: AbortSignal }) => Promise<void>>(),
  bridge: vi.fn<(path: string, io: { lingerMs?: number; signal: AbortSignal }) => Promise<void>>(),
  parse: vi.fn<(args: readonly string[]) => { path: string; lingerMs?: number } | undefined>(),
  packaged: vi.fn<() => boolean>(),
}))
vi.mock('../src/helper.ts', () => ({ runSshHelper: calls.helper }))
vi.mock('@moonweaveai/orsus-remote-helper', () => ({ parseBridgeArguments: calls.parse, runStreamBridge: calls.bridge }))
vi.mock('node:sea', async original => ({ ...await original<typeof import('node:sea')>(), isSea: calls.packaged }))

const signals = ['SIGTERM', 'SIGHUP', 'SIGINT'] as const
const listeners = (): number[] => signals.map(signal => process.listenerCount(signal))

describe('SSH helper process entry', () => {
  let before: number[]
  let exitCode: typeof process.exitCode
  beforeEach(() => {
    vi.resetModules()
    before = listeners()
    exitCode = process.exitCode
    calls.parse.mockReturnValue(undefined)
    calls.packaged.mockReturnValue(false)
    calls.helper.mockResolvedValue(undefined)
    calls.bridge.mockResolvedValue(undefined)
  })
  afterEach(() => {
    process.exitCode = exitCode
    vi.restoreAllMocks()
    for (const call of Object.values(calls)) call.mockReset()
  })
  const start = async (): Promise<void> => {
    await import('../src/helper-entry.ts')
    await vi.waitFor(() => { expect(listeners()).toEqual(before) })
  }

  it('serves the helper from its own script, or from the executable once packaged', async () => {
    await start()
    expect(calls.helper).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'node-script', entryPath: fileURLToPath(new URL('../src/helper-entry.ts', import.meta.url)),
    }))
    calls.packaged.mockReturnValue(true)
    vi.resetModules()
    await start()
    expect(calls.helper).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'executable', entryPath: process.execPath }))
    expect(calls.bridge).not.toHaveBeenCalled()
  })

  it.each([
    ['without a linger time', { path: '/run/s.sock' }, false],
    ['with a linger time', { path: '/run/s.sock', lingerMs: 250 }, true],
  ])('bridges standard input and output to a socket %s', async (_name, request, lingers) => {
    const destroy = vi.spyOn(process.stdin, 'destroy').mockReturnValue(process.stdin)
    calls.parse.mockReturnValue(request)
    await start()
    const [path, io] = calls.bridge.mock.lastCall!
    expect(path).toBe('/run/s.sock')
    expect('lingerMs' in io).toBe(lingers)
    expect(destroy).toHaveBeenCalledOnce()
    expect(calls.helper).not.toHaveBeenCalled()
  })

  it('cancels the running helper when the process is asked to stop', async () => {
    const once = vi.spyOn(process, 'once')
    const running = Promise.withResolvers<undefined>()
    calls.helper.mockReturnValue(running.promise)
    await import('../src/helper-entry.ts')
    await vi.waitFor(() => { expect(calls.helper).toHaveBeenCalledOnce() })
    const { signal } = calls.helper.mock.lastCall![0]
    expect(signal.aborted).toBe(false)
    const stop = once.mock.calls.find(([name]) => name === 'SIGTERM')![1]
    stop()
    expect(signal.reason).toEqual(new Error('SSH helper process terminated'))
    running.resolve(undefined)
    await vi.waitFor(() => { expect(listeners()).toEqual(before) })
  })

  it.each([
    ['an error', new Error('no socket'), 'orsus-ssh-sandbox: no socket\n'],
    ['another value', 'gone', 'orsus-ssh-sandbox: gone\n'],
  ])('reports %s on standard error with exit code 127', async (_name, failure, text) => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    calls.helper.mockRejectedValue(failure)
    await start()
    expect(write).toHaveBeenCalledWith(text)
    expect(process.exitCode).toBe(127)
  })
})
