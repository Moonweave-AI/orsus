import { SubprocessExecutableNotFoundError, type SubprocessHandle, type SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { describe, expect, it } from 'vitest'
import { createProcessPort, type ProcessPortErrors } from '../src/index.ts'

class OwnerError extends Error {
  readonly kind: string
  constructor(kind: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.kind = kind
  }
}

const ERRORS: ProcessPortErrors = {
  unavailable: (program, options) => new OwnerError('unavailable', program, options),
  aborted: options => new OwnerError('aborted', 'aborted', options),
}

function runtime(resolve: (command: string) => Promise<string>): Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> {
  return {
    resolveExecutable: resolve,
    spawn: (): SubprocessHandle => ({
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: { stdout: { readFrom: () => ({ text: 'ok', nextOffset: 2, lossy: false }) } },
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate: () => undefined,
      waitForExit: () => Promise.resolve(true),
    }),
  }
}

const REQUEST = { argv: ['/opt/bin/tool'] as const, cwd: '/work', timeoutMs: 5000 }

describe('createProcessPort', () => {
  it('runs the resolved program and returns its output', async () => {
    const port = createProcessPort(runtime(command => Promise.resolve(command)), { graceMs: 10, maxOutputBytes: 64 }, ERRORS)
    expect(await port.run({ ...REQUEST, signal: new AbortController().signal }))
      .toEqual({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, truncated: false })
  })

  it('raises the owner errors for a missing program and for cancellation', async () => {
    const notFound = new SubprocessExecutableNotFoundError('missing')
    const missing = createProcessPort(runtime(() => Promise.reject(notFound)), { graceMs: 10, maxOutputBytes: 64 }, ERRORS)
    await expect(missing.run({ ...REQUEST, signal: new AbortController().signal }))
      .rejects.toMatchObject({ kind: 'unavailable', message: 'tool', cause: notFound })

    const controller = new AbortController()
    controller.abort()
    const lookupFailure = new Error('lookup failed')
    const aborted = createProcessPort(runtime(() => Promise.reject(lookupFailure)), { graceMs: 10, maxOutputBytes: 64 }, ERRORS)
    await expect(aborted.run({ ...REQUEST, signal: controller.signal })).rejects.toMatchObject({ kind: 'aborted', cause: lookupFailure })

    const late = createProcessPort(runtime(command => Promise.resolve(command)), { graceMs: 10, maxOutputBytes: 64 }, ERRORS)
    const failure = await late.run({ ...REQUEST, signal: controller.signal }).then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(OwnerError)
    expect(failure).toMatchObject({ kind: 'aborted' })
    expect(failure instanceof Error && 'cause' in failure).toBe(false)
  })
})
