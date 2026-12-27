/** A command-line agent whose process the operating system refuses to create. */
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { HarnessRegistry, HarnessScheduler } from '@moonweaveai/orsus-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn }))

it('reports the operating system error when the process has no streams', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const home = mkdtempSync(join(tmpdir(), 'orsus-cli-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  await ctx.plugin(HarnessRegistry, {
    persistencePath: join(home, 'harnesses.json'),
    probeDeps: { resolveBinary: () => Promise.resolve('/bin/cli'), execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.0.0', stderr: '' }) },
  })
  await ctx.harnessRegistry.registerCustomHarness({ id: 'cli', displayName: 'CLI', command: '/bin/cli', protocol: 'cli' })
  await ctx.harnessRegistry.updateSettings('cli', { enabled: true })
  await ctx.harnessRegistry.probeAll()
  await ctx.plugin(HarnessScheduler, { defaultCwd: tmpdir() })
  // Node returns such a child when the process has no free file descriptor.
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, kill: () => false })
    process.nextTick(() => { child.emit('error', new Error('spawn EMFILE')) })
    return child
  })
  const run = ctx.harnessScheduler.dispatch({ prompt: 'Fix tests', label: 'cli-run', preferredHarness: 'cli', allowFailover: false })
  await expect(ctx.harnessScheduler.waitForRun(run.runId)).resolves.toMatchObject({
    status: 'failed', diagnostic: 'Subagent failure (program: CLI; stage: start; category: process-start)\nError output:\nspawn EMFILE',
  })
})
