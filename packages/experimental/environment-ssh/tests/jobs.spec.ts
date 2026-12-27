/**
 * Background jobs in a remote environment: a job started in one turn keeps running while the Agent's
 * environment lease is held, and a later turn collects its output through `ctx.jobs`. The helper is real
 * and runs in this process, so the commands execute on the machine that runs the test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentLease,
  type EnvironmentRecord,
} from '@moonweaveai/orsus-experimental-environment'
import type { JobHandle, JobHooks, JobId, JobView } from '@moonweaveai/orsus-jobs'
import LocalJobRegistry from '@moonweaveai/orsus-jobs-local'
import { RemoteHelperService } from '@moonweaveai/orsus-remote-helper'
import { RemoteHelperSubprocessRuntime } from '@moonweaveai/orsus-subprocess-remote-helper'
import { Config, createEnvironmentSshPlugin, sshImageRef } from '../src/index.ts'
import { createLocalHelperHost, type LocalHelperHost } from './support-helper.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

const ALIAS = 'compute-node'
const IDLE_MINUTES = 5
const CONNECTION = 'environment'

describe.skipIf(process.platform === 'win32')('background jobs in an SSH environment across turns', () => {
  let ctx: Context
  let clock: FakeClock
  let host: LocalHelperHost
  let record: EnvironmentRecord
  let lease: EnvironmentLease | undefined
  let spawned: ReturnType<Context['subprocess']['spawn']> | undefined

  /** Mount the subprocess provider over a lease the way an Agent binding does. */
  async function mountOver(held: EnvironmentLease): Promise<void> {
    if (held.connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${held.connection.kind}`)
    ctx.remoteHelper.registerConnection(CONNECTION, held.connection.connection)
    await ctx.plugin(RemoteHelperSubprocessRuntime, { connection: CONNECTION })
  }

  /** Register a shell command as a job whose output the registry pumps, as the bash tool does. */
  function startJob(command: string): JobId {
    return ctx.jobs.start({
      kind: 'bash',
      label: command,
      output: [{ channel: 'stdout', read: from => stdoutOf(from) }],
      run: (_job: JobHandle): JobHooks => {
        const process = ctx.subprocess.spawn({
          argv: ['/bin/sh', '-c', command],
          cwd: host.workspace,
          graceMs: 1000,
          stdio: { stdin: 'ignore', stdout: { maxBytes: 65_536 }, stderr: { maxBytes: 65_536 } },
        })
        spawned = process
        return {
          cancel: () => { process.terminate() },
          done: process.done.then(outcome => ({ status: 'completed' as const, detail: `exit code: ${outcome.exitCode ?? 'none'}` }), (error: unknown) => ({
            status: 'failed' as const,
            detail: error instanceof Error ? error.message : String(error),
          })),
        }
      },
    })
  }
  function stdoutOf(from: number): { text: string; nextOffset: number; lossy: boolean } {
    return spawned?.collected.stdout?.readFrom(from) ?? { text: '', nextOffset: from, lossy: false }
  }

  function text(read: { readonly chunks: readonly { readonly text: string }[] }): string {
    return read.chunks.map(chunk => chunk.text).join('')
  }

  beforeEach(async () => {
    spawned = undefined
    host = await createLocalHelperHost()
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['ssh'], idleSuspendMinutes: IDLE_MINUTES }))
    await ctx.plugin(createEnvironmentSshPlugin({ links: host.links }), Config({
      aliases: {
        [ALIAS]: {
          launch: { kind: 'executable' },
          helper: '/opt/orsus/helper',
          helperHash: 'a'.repeat(64),
          workspace: host.workspace,
        },
      },
    }))
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(LocalJobRegistry)
    ctx.jobs.attachController('test-controller')
    const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef(ALIAS) })
    record = await ctx.environments.provision(spec, { kind: 'resident', id: 'res-1' }, { kind: 'human', id: 'alice' })
    lease = await ctx.environments.lease(record.id, { id: 'binding', kind: 'session', priority: 'work' })
    await mountOver(lease)
  })

  afterEach(async () => {
    if (lease?.active === true) await lease.release()
    await ctx.fiber.dispose()
    expect(host.live()).toBe(0)
    await host.close()
  })

  it('collects the output of a job started in an earlier turn, after the idle timer would have fired', async () => {
    // Turn 1: the model starts the job and the turn ends while it runs.
    const id = startJob('echo started; sleep 1; echo finished')
    await expect.poll(() => ctx.jobs.get(id).status).toBe('running')

    // Between turns the idle clock passes the suspend limit, but the Agent's binding lease keeps the environment running.
    await clock.advance(IDLE_MINUTES * 60_000 * 2)
    expect(ctx.environments.get(record.id)?.state).toBe('running')
    expect(ctx.jobs.get(id).status).toBe('running')

    // Turn 2: the model waits for the job and reads what it printed.
    const settled: JobView = await ctx.jobs.wait(id, 20_000)
    expect(settled).toMatchObject({ status: 'completed', detail: 'exit code: 0' })
    expect(text(ctx.jobs.read(id))).toBe('started\nfinished\n')
  }, 30_000)

  it('keeps a job readable in pieces: the first turn sees the early output, a later turn the rest', async () => {
    const id = startJob('echo early; sleep 1; echo late')
    await expect.poll(() => text(ctx.jobs.readAt(id, 0)), { timeout: 10_000 }).toContain('early')
    const early = ctx.jobs.read(id)
    expect(text(early)).toBe('early\n')
    await ctx.jobs.wait(id, 20_000)
    expect(text(ctx.jobs.read(id))).toBe('late\n')
  }, 30_000)

  it('does not outlive its lease: releasing the only lease suspends the environment and ends the job', async () => {
    const id = startJob('echo started; sleep 30; echo never')
    await expect.poll(() => text(ctx.jobs.read(id)), { timeout: 10_000 }).toContain('started')
    await lease?.release()
    await clock.advance(IDLE_MINUTES * 60_000)
    await expect.poll(() => ctx.environments.get(record.id)?.state, { timeout: 20_000 }).toBe('suspended')
    const view = await ctx.jobs.wait(id, 20_000)
    expect(view.status).not.toBe('running')
    expect(text(ctx.jobs.read(id))).not.toContain('never')
  }, 60_000)
})
