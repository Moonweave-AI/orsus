/** A command-line agent works in the folder of the conversation that started it. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session } from '@moonweaveai/orsus-session'
import { HarnessRegistry, type HarnessExecutionRequest } from '../src/harness-registry.ts'
import { HarnessScheduler, type HarnessWorktreePool } from '../src/harness-scheduler.ts'

async function fleet(pool?: HarnessWorktreePool) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-folder-')))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const folder = (name: string): string => {
    const path = join(home, name)
    mkdirSync(path, { recursive: true })
    return path
  }
  const project = folder('project')
  const chat = { folder: project, kind: 'host' }
  const parent = { id: 'chat', session: { deriveMessages: () => [] } } as never as Agent
  const live = new Map([['chat', parent]])
  const requests: HarnessExecutionRequest[] = []
  /** Projects of the workspace registry; a test may replace them. */
  const projects: { id: string; title: string; path: string; location?: { kind: string } }[] = [
    { id: 'other', title: 'Other', path: folder('other-project') },
  ]
  const start = async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('agents', { get: (id: string) => live.get(id) } as never)
    ctx.provide('workingDirectory', {
      get: (_session: Session) => chat.folder, location: () => ({ kind: chat.kind }), ensure: () => Promise.resolve(chat.folder),
    } as never)
    ctx.provide('workspaceRegistry', { list: () => projects } as never)
    if (pool !== undefined) ctx.provide('worktrees' as never, pool as never)
    await ctx.plugin(HarnessRegistry, {
      persistencePath: join(home, 'harnesses.json'),
      probeDeps: {
        env: { ORSUS_HOME: home }, homeDir: home,
        resolveBinary: (cmd: string) => Promise.resolve(cmd === 'codex' ? '/usr/local/bin/codex' : undefined),
        execCommand: () => Promise.resolve({ exitCode: 0, stdout: '0.180.0', stderr: '' }),
      },
    })
    await ctx.harnessRegistry.probeHarness('codex')
    await ctx.plugin(HarnessScheduler, { orsusHome: home, defaultCwd: home })
    for (const harnessId of ['codex', 'orsus']) {
      ctx.harnessRegistry.registerAdapter({
        harnessId,
        start: (request) => {
          requests.push(request)
          request.onEvent({ kind: 'session', runId: request.runId, harnessId, timestamp: 0, cliSessionId: `kept-in-${request.cwd}` } as never)
          return Promise.resolve({ result: Promise.resolve({ output: 'ok', stopReason: 'completed' }), interrupt: () => {}, dispose: () => Promise.resolve() })
        },
      })
    }
    return ctx
  }
  return { ctx: await start(), start, folder, project, chat, parent, live, requests, projects }
}

describe('the folder of a command-line agent', () => {
  it('is the conversation’s, whatever the request names', async () => {
    const { ctx, folder, project, parent, requests } = await fleet()
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex', cwd: folder('elsewhere') }, { parent })
    expect(run.cwd).toBe(project)
    await ctx.harnessScheduler.waitForRun(run.runId)
    const group = ctx.harnessScheduler.fanOut(
      { prompt: 'compare', harnessIds: ['codex', 'orsus'], isolateWorktree: false, cwd: folder('elsewhere') }, { parent })
    await Promise.all(group.runIds.map(id => ctx.harnessScheduler.waitForRun(id)))
    expect(requests.map(request => request.cwd)).toEqual([project, project, project])
  })

  it('follows the conversation to another folder with the next message', async () => {
    const { ctx, folder, project, chat, parent, requests } = await fleet()
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    await ctx.harnessScheduler.sendToRun(run.runId, 'and again')
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(requests[1]).toMatchObject({ cwd: project, cliSessionId: `kept-in-${project}` })
    chat.folder = folder('moved')
    await ctx.harnessScheduler.sendToRun(run.runId, 'now here')
    expect(await ctx.harnessScheduler.waitForRun(run.runId)).toMatchObject({ status: 'completed', cwd: chat.folder })
    // The CLI finds its own sessions only in the folder they were made in.
    expect(requests[2]?.cliSessionId).toBeUndefined()
    expect(requests[2]?.prompt).toContain('You were asked:\ncount')
  })

  it('stays the conversation’s after a restart', async () => {
    const { ctx, start, folder, chat, parent, live, requests } = await fleet()
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    await ctx.fiber.dispose()
    chat.folder = folder('moved')
    live.set('chat', { ...parent })
    const restarted = await start()
    await restarted.harnessScheduler.sendToRun(run.runId, 'go on')
    await restarted.harnessScheduler.waitForRun(run.runId)
    expect(requests.at(-1)?.cwd).toBe(chat.folder)
  })

  it('is refused when the conversation works on another computer, except for Orsus’s own agents', async () => {
    const { ctx, chat, parent, requests } = await fleet()
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    Object.assign(chat, { folder: '/home/build/project', kind: 'ssh' })
    expect(() => ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })).toThrow('it is on another computer')
    expect(() => ctx.harnessScheduler.fanOut({ prompt: 'count', harnessIds: ['orsus', 'codex'] }, { parent })).toThrow('it is on another computer')
    expect(ctx.harnessScheduler.listRuns()).toHaveLength(1)
    await ctx.harnessScheduler.sendToRun(run.runId, 'and again')
    const refused = await ctx.harnessScheduler.waitForRun(run.runId)
    expect(refused.status).toBe('failed')
    expect(refused.diagnostic).toContain('category: folder-remote)\nError output:\n/home/build/project: ')
    const own = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'orsus' }, { parent })
    await ctx.harnessScheduler.waitForRun(own.runId)
    expect(requests.at(-1)).toMatchObject({ cwd: '/home/build/project' })
  })

  it('keeps the chosen subfolder inside an isolated worktree and returns to the project after it is discarded', async () => {
    const created: string[] = []
    const pool: HarnessWorktreePool = {
      createDetached: (target) => {
        const root = target.cwd.slice(0, target.cwd.indexOf('/project') + '/project'.length)
        const path = `${root}-worktree`
        mkdirSync(join(path, 'packages/api'), { recursive: true })
        created.push(path)
        return Promise.resolve({ path, branch: 'work', baseCommit: 'abc1234', repositoryRoot: root })
      },
      merge: vi.fn(), remove: () => Promise.resolve(),
      diff: worktreePath => Promise.resolve({ filesChanged: 0, insertions: 0, deletions: 0, files: [], patch: '', worktreePath }),
    }
    const { ctx, folder, chat, parent, requests } = await fleet(pool)
    chat.folder = folder('project/packages/api')
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex', isolateWorktree: true }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(requests[0]?.cwd).toBe(join(created[0] as string, 'packages/api'))
    await ctx.harnessScheduler.discardRunWorktree(run.runId)
    expect(ctx.harnessScheduler.getRun(run.runId)?.cwd).toBe(chat.folder)
  })

  it('offers only the projects of this computer to a run without a conversation', async () => {
    const { ctx, folder, projects } = await fleet()
    projects.splice(0, projects.length,
      { id: 'ssh', title: 'Server', path: '/home/build/project', location: { kind: 'ssh' } },
      { id: 'mine', title: 'Mine', path: folder('mine'), location: { kind: 'host' } },
    )
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' })
    expect(run.cwd).toBe(folder('mine'))
    await ctx.harnessScheduler.waitForRun(run.runId)
  })
})
