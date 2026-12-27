/** How long the installed and sign-in checks of command-line agents are kept, and who waits for a new one. */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { HarnessFleetController, HarnessRegistry, HarnessScheduler, type HarnessFleetStreamEvent } from '@moonweaveai/orsus-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'

const TTL = 60_000

async function fleet() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const clock = { now: 1_000_000, version: '1.0.0', signedIn: true }
  // Stands for the programs the checks start.
  let held: Promise<void> = Promise.resolve()
  let release = (): void => {}
  const hold = (): void => { held = new Promise((resolve) => { release = resolve }) }
  const execCommand = vi.fn(async (_program: string, args: readonly string[]) => {
    await held
    const version = args.includes('--version')
    return { exitCode: version || clock.signedIn ? 0 : 1, stdout: version ? clock.version : clock.signedIn ? 'Logged in' : 'Not logged in', stderr: '' }
  })
  await ctx.plugin(HarnessRegistry, {
    probeCacheTtlMs: TTL,
    persistencePath: join(tmpdir(), `orsus-probe-cache-${String(process.pid)}`, 'harnesses.json'),
    probeDeps: { now: () => clock.now, resolveBinary: () => Promise.resolve('/bin/cli'), execCommand },
  })
  await ctx.plugin(HarnessScheduler, { defaultCwd: tmpdir() })
  await ctx.plugin(HarnessFleetController)
  const signal = new AbortController().signal
  const ask = (force?: boolean) => ctx.harnessFleet.probeHarnesses(force === undefined ? {} : { force }, signal)
  const codex = (descriptors: readonly { id: string; version?: string | undefined; health: string }[]) =>
    descriptors.find(item => item.id === 'codex')
  return { ctx, clock, execCommand, ask, codex, hold, release: () => { release() } }
}

it('starts no program while the kept answers are current', async () => {
  const { ask, execCommand, clock } = await fleet()
  await ask()
  const first = execCommand.mock.calls.length
  expect(first).toBeGreaterThan(0)
  clock.now += TTL - 1
  await ask()
  expect(execCommand.mock.calls.length).toBe(first)
  await ask(true)
  expect(execCommand.mock.calls.length).toBe(first * 2)
})

it('answers from outdated results at once and sends the new ones on the live stream', async () => {
  const { ctx, ask, codex, clock, hold, release } = await fleet()
  await ask()
  const abort = new AbortController()
  onTestFinished(() => { abort.abort() })
  const stream = ctx.harnessFleet.watchFleet(abort.signal)[Symbol.asyncIterator]()
  await stream.next()
  clock.now += TTL
  clock.version = '2.0.0'
  hold()
  expect(codex(await ask())?.version).toBe('1.0.0')
  release()
  const frame = (await stream.next()).value as HarnessFleetStreamEvent
  expect(frame.kind === 'snapshot' ? codex(frame.snapshot.harnesses)?.version : frame.kind).toBe('2.0.0')
})

it('checks an agent again before giving it work unless the kept answer says it is ready', async () => {
  const { ctx, ask, codex, clock, execCommand } = await fleet()
  clock.signedIn = false
  expect(codex(await ask())?.health).toBe('unauthenticated')
  clock.signedIn = true
  await expect(ctx.harnessRegistry.probeHarness('codex')).resolves.toMatchObject({ health: 'ready' })
  const checked = execCommand.mock.calls.length
  await ctx.harnessRegistry.probeHarness('codex')
  expect(execCommand.mock.calls.length).toBe(checked)
})
