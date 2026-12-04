/** One-shot commands: output bounds, timeouts, and failure reporting. */
import { describe, expect, it } from 'vitest'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { runChecked, runCommand, sleep, type CommandLimits } from '../src/commands.ts'
import { fakeWorld } from './support/fake-world.ts'

const limits: CommandLimits = { timeoutMs: 100, maxOutputBytes: 8, graceMs: 10 }
const never = new AbortController().signal

describe('runCommand', () => {
  it('collects output and reports a nonzero exit as a result', async () => {
    const world = fakeWorld()
    world.respond = () => ({ exitCode: 2, stdout: 'abc', stderr: 'bad  ' })
    const output = await runCommand(world.world.subprocess, '/work', ['prog'], { A: '1' }, limits, createFakeClock(new Date(0)), never)
    expect(output).toEqual({ exitCode: 2, stdout: Buffer.from('abc'), stderr: 'bad' })
    expect(world.started[0]?.env).toEqual({ A: '1' })
  })

  it('fails when the output exceeds the bound', async () => {
    const world = fakeWorld()
    world.respond = () => ({ stdout: 'x'.repeat(9) })
    await expect(runCommand(world.world.subprocess, '/work', ['prog'], {}, limits, createFakeClock(new Date(0)), never))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_COMMAND', message: 'prog produced more than 8 bytes of output.' })
  })

  it('terminates a command that outlives its timeout', async () => {
    const world = fakeWorld('/work', ['hang'])
    const clock = createFakeClock(new Date(0))
    const pending = runCommand(world.world.subprocess, '/work', ['hang'], {}, limits, clock, never).catch((error: unknown) => error)
    await clock.advance(100)
    expect(await pending).toMatchObject({ code: 'COMPUTER_ENV_COMMAND', message: 'hang did not finish within 100 ms.' })
    expect(world.started[0]?.terminated).toBe(true)
  })

  it('reports a process whose outcome cannot be observed', async () => {
    const world = fakeWorld()
    world.respond = () => Promise.reject(new Error('connection lost'))
    await expect(runCommand(world.world.subprocess, '/work', ['prog'], {}, limits, createFakeClock(new Date(0)), never))
      .rejects.toMatchObject({ code: 'COMPUTER_ENV_COMMAND', message: 'prog could not be observed inside the environment.' })
  })

  it('reports a signal-terminated process as exit code -1', async () => {
    const world = fakeWorld()
    world.respond = () => ({ exitCode: null })
    expect((await runCommand(world.world.subprocess, '/work', ['prog'], {}, limits, createFakeClock(new Date(0)), never)).exitCode).toBe(-1)
  })

  it('rethrows cancellation instead of wrapping it', async () => {
    const world = fakeWorld()
    world.respond = () => Promise.reject(new Error('connection lost'))
    const abort = new AbortController()
    abort.abort(new Error('cancelled'))
    await expect(runCommand(world.world.subprocess, '/work', ['prog'], {}, limits, createFakeClock(new Date(0)), abort.signal)).rejects.toThrow('cancelled')
    const late = new AbortController()
    const pending = runCommand(world.world.subprocess, '/work', ['prog'], {}, limits, createFakeClock(new Date(0)), late.signal)
    late.abort(new Error('late'))
    await expect(pending).rejects.toThrow('late')
  })
})

describe('runChecked', () => {
  it('throws with the diagnostic on a nonzero exit and returns output otherwise', async () => {
    const world = fakeWorld()
    const clock = createFakeClock(new Date(0))
    world.respond = argv => argv[0] === 'bad' ? { exitCode: 1, stderr: 'nope' } : argv[0] === 'quiet' ? { exitCode: 4 } : { stdout: 'ok' }
    expect((await runChecked(world.world.subprocess, '/work', ['good'], {}, limits, clock, never)).stdout.toString()).toBe('ok')
    await expect(runChecked(world.world.subprocess, '/work', ['bad'], {}, limits, clock, never)).rejects.toThrow('bad failed with exit code 1: nope')
    await expect(runChecked(world.world.subprocess, '/work', ['quiet'], {}, limits, clock, never)).rejects.toThrow('quiet failed with exit code 4')
  })
})

describe('sleep', () => {
  it('resolves after the delay and rejects with the reason when cancelled first', async () => {
    const clock = createFakeClock(new Date(0))
    const done = sleep(clock, 100, never)
    await clock.advance(100)
    await done
    const abort = new AbortController()
    const waiting = sleep(clock, 100, abort.signal)
    abort.abort(new Error('stop waiting'))
    await expect(waiting).rejects.toThrow('stop waiting')
  })
})
