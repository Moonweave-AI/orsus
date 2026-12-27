/** Which turns run git: the first one at its start, a later one only when something in it may change files. */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import LocalFileSystem from '@moonweaveai/orsus-fs-local'
import SessionStore, { SessionId, type Session, type ToolEffectKind } from '@moonweaveai/orsus-session'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as workspaceChanges from '../src/index.ts'
import { GitRunner } from '../src/git.ts'
import { changes, endTurn, git, scratchDir, settle, startTurn, toolCall } from './support.ts'

const cleanups: Array<() => Promise<unknown>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A repository, the plugin, and a tools service that attests `read` and `grep` as not changing files. */
async function composed() {
  const cwd = await scratchDir('orsus-lazy-baseline-', cleanups)
  git(cwd, 'init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'a.txt'), 'one\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'init')
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(LocalSubprocessRuntime)
  const kinds: Record<string, ToolEffectKind> = { read: 'read', grep: 'search' }
  ctx.provide('tools', { effectKind: ({ name }: { name: string }) => kinds[name] } as never)
  await ctx.plugin(workspaceChanges, {
    timeoutMs: 30_000, outputMaxBytes: 8 * 1024 * 1024, maxFiles: 500, maxFileBytes: 2 * 1024 * 1024,
    diffTimeoutMs: 100, maxConcurrentCommands: 4,
  })
  const commands = vi.spyOn(GitRunner.prototype, 'run')
  const session = ctx.sessions.create(SessionId('lazy'), { meta: { cwd } })
  return { ctx, cwd, session, commands }
}

/** One turn making one call of the named tool, whose body runs `body`. */
async function turn(ctx: Context, session: Session, number: number, name: string, body: () => Promise<void> = async () => {}) {
  startTurn(session, number)
  const actor = { agent: { session }, name, arguments: {} }
  await ctx.waterfall('tools/pre-execute', actor as never, () => Promise.resolve(undefined as never))
  await body()
  toolCall(session, number, name, {})
  endTurn(session, number)
  await settle(ctx, session)
}

const points = (session: Session): number[] => session.snapshotEvents()
  .flatMap(event => event.type === 'workspace/restore-point' ? [event.data.turn] : [])

describe('workspace snapshots', () => {
  it('runs no git program in a later turn that only reads and searches', async () => {
    const { ctx, session, commands } = await composed()
    await turn(ctx, session, 1, 'read')
    expect(commands).toHaveBeenCalled()
    commands.mockClear()
    await turn(ctx, session, 2, 'read')
    await turn(ctx, session, 3, 'grep')
    expect(commands).not.toHaveBeenCalled()
    expect(points(session)).toEqual([1])
  })

  it('takes the baseline before the first call of a later turn that may change files', async () => {
    const { ctx, cwd, session } = await composed()
    await turn(ctx, session, 1, 'read')
    await writeFile(join(cwd, 'mine.txt'), 'written between turns\n')
    await turn(ctx, session, 2, 'bash', () => writeFile(join(cwd, 'a.txt'), 'two\n'))
    expect(changes(ctx, session).map(summary => summary.files.map(file => file.path))).toEqual([['a.txt']])
    expect(points(session)).toEqual([1, 2])
  })
})

describe('git programs at the same time', () => {
  it('holds further commands until a running one finishes', async () => {
    const running: Array<() => void> = []
    let spawned = 0
    const subprocess = { spawn: () => {
      spawned++
      return {
        done: new Promise((resolve) => { running.push(() => { resolve({ exitCode: 0 }) }) }),
        collected: {},
      }
    } }
    const runner = new GitRunner(subprocess as never, 'git', { timeoutMs: 30_000, outputMaxBytes: 1024, maxConcurrent: 2 })
    const cancel = new AbortController()
    const signal = new AbortController().signal
    const first = runner.run(['a'], { cwd: '/', signal })
    const second = runner.run(['b'], { cwd: '/', signal })
    const cancelled = runner.run(['c'], { cwd: '/', signal: cancel.signal })
    const fourth = runner.run(['d'], { cwd: '/', signal })
    await vi.waitFor(() => { expect(spawned).toBe(2) })
    cancel.abort()
    await expect(cancelled).rejects.toThrow('git c was aborted')
    running.shift()?.()
    await first
    await vi.waitFor(() => { expect(spawned).toBe(3) })
    running.splice(0).forEach((finish) => { finish() })
    await Promise.all([second, fourth])
  })
})
