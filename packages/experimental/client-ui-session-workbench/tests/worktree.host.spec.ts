/** The worktree route of the workbench over a real repository and worktree service. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SubprocessLocal from '@moonweaveai/orsus-subprocess-local'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleWorkbenchWorktree, resolveRecordedSessionCwd } from '../src/index.ts'

if (process.platform === 'win32') vi.setConfig({ testTimeout: 30_000 })

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-wt-route-')))
  tempDirs.push(root)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: root })
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(root, 'a'), '1')
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  return root
}

/** The service as the route sees it, with its calls recorded. */
function fakeWorktrees(checkout: string) {
  const calls: string[] = []
  return {
    calls,
    service: {
      sessionDirectory: async () => calls.includes('open') ? checkout : undefined,
      sessionState: async () => ({ branches: [{ name: 'main' }] }),
      openForSession: async (_project: string, _session: string, request: { branch: string }) => {
        if (request.branch === 'taken') throw Object.assign(new Error('refused'), { name: 'WorktreeRefused', code: 'branch-exists', detail: 'taken' })
        calls.push('open')
        return { path: checkout, directory: checkout }
      },
      leaveSession: async () => { calls.push('leave') },
      removeForSession: async (_project: string, _session: string, removal: {
        confirm: boolean
        usedByAnother(path: string): boolean
        sessionExists(id: string): Promise<boolean>
      }) => {
        calls.push(`remove:${String(removal.confirm)}:${String(removal.usedByAnother(checkout))}:${String(await removal.sessionExists('s'))}`)
        return removal.confirm ? { ok: true as const } : { ok: false as const, code: 'needs-confirmation' as const, detail: checkout, unpushed: 1 }
      },
    },
  }
}

async function world(options: { service?: boolean; busy?: boolean; cwd?: boolean } = {}) {
  const project = repo()
  const checkout = join(project, '.agents/worktrees/x')
  const ctx = new Context()
  await ctx.plugin(SubprocessLocal)
  const moves: string[] = []
  const workingDirectory = { set: async (_agent: unknown, path: string) => { moves.push(path); return path }, get: () => checkout }
  const agent = {
    id: 's', session: {}, ctx: { get: () => workingDirectory },
    runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => {
      if (options.busy === true) throw new Error('busy')
      return task(new AbortController().signal)
    },
  }
  ctx.provide('sessions', { get: (id: string) => id === 's' ? { header: options.cwd === false ? {} : { cwd: project } } : undefined } as never)
  ctx.provide('agents', { get: (id: string) => id === 's' ? agent : undefined, list: () => [agent, { ...agent, id: 'other' }] } as never)
  const worktrees = fakeWorktrees(checkout)
  if (options.service !== false) ctx.provide('worktrees', worktrees.service as never)
  const get = async (): Promise<unknown> => (await handleWorkbenchWorktree(new Request('http://h/api/workbench.worktree?sessionId=s'), ctx)).json()
  const post = async (body: unknown): Promise<unknown> => (await handleWorkbenchWorktree(new Request('http://h/api/workbench.worktree', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  }), ctx)).json()
  return { ctx, project, checkout, moves, worktrees, get, post }
}

describe('workbench worktree route', () => {
  it('moves the Session into a worktree, back, and removes it, with file routes following', async () => {
    const w = await world()
    expect(await w.get()).toEqual({ ok: true, branches: [{ name: 'main' }] })
    expect(await resolveRecordedSessionCwd(w.ctx, 's')).toBe(w.project)
    expect(await w.post({ sessionId: 's', action: 'open', branch: 'x', create: true })).toEqual({ ok: true })
    expect(await resolveRecordedSessionCwd(w.ctx, 's')).toBe(w.checkout)
    expect(await w.post({ sessionId: 's', action: 'leave' })).toEqual({ ok: true })
    expect(await w.post({ sessionId: 's', action: 'remove' })).toMatchObject({ code: 'needs-confirmation' })
    expect(await w.post({ sessionId: 's', action: 'remove', confirm: true })).toEqual({ ok: true })
    expect(w.moves).toEqual([w.checkout, w.project, w.project])
    expect(w.worktrees.calls).toContain('remove:true:true:true')
  })

  it('refuses a running turn, a refused branch, a malformed request and a Session without a folder or service', async () => {
    const w = await world()
    expect(await w.post({ sessionId: 's', action: 'open', branch: 'taken', create: true }))
      .toEqual({ ok: false, code: 'branch-exists', detail: 'taken' })
    expect(await w.post('{')).toMatchObject({ code: 'bad-request' })
    expect(await w.post({ sessionId: 's', action: 'delete' })).toMatchObject({ code: 'bad-request' })
    expect(await w.post({ sessionId: 'gone', action: 'leave' })).toMatchObject({ code: 'no-workspace' })
    const busy = await world({ busy: true })
    expect(await busy.post({ sessionId: 's', action: 'leave' })).toMatchObject({ code: 'session-running' })
    expect(busy.moves).toEqual([])
    expect(await (await world({ service: false })).get()).toMatchObject({ code: 'unavailable' })
    expect(await (await world({ cwd: false })).get()).toMatchObject({ code: 'no-workspace' })
  })

  it('refuses a Session with no Agent and reports an unexpected Git failure', async () => {
    const w = await world()
    expect(await w.post({ sessionId: '', action: 'leave' })).toMatchObject({ code: 'bad-request' })
    expect(await w.post(null)).toMatchObject({ code: 'bad-request' })
    w.worktrees.service.leaveSession = () => Promise.reject(new Error('disk full'))
    expect(await w.post({ sessionId: 's', action: 'leave' })).toEqual({ ok: false, code: 'git-failed', detail: 'disk full' })
  })

  it('refuses a request without a Session, one for another environment, and a failure that is not an Error', async () => {
    const w = await world()
    const bare = await handleWorkbenchWorktree(new Request('http://h/api/workbench.worktree'), w.ctx)
    expect(await bare.json()).toMatchObject({ code: 'no-workspace' })
    w.worktrees.service.leaveSession = async () => { throw 'disk gone' }
    expect(await w.post({ sessionId: 's', action: 'leave' })).toEqual({ ok: false, code: 'git-failed', detail: 'disk gone' })
    w.ctx.provide('residentBindings', { boundResidentId: () => 'r' } as never)
    w.ctx.provide('residents', { get: () => ({ charter: { environment: { mode: 'own' } } }) } as never)
    expect(await w.post({ sessionId: 'elsewhere', action: 'leave' })).toMatchObject({ code: 'environment' })
  })

  it('resumes a stored Session before it acts, and counts a stored Session as existing', async () => {
    const project = repo()
    const ctx = new Context()
    await ctx.plugin(SubprocessLocal)
    const moves: string[] = []
    let directory: unknown = { set: async (_agent: unknown, path: string) => { moves.push(path); return path }, get: () => undefined }
    const agent = {
      id: 's', session: {}, ctx: { get: () => directory },
      runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
    }
    ctx.provide('sessionPersistence', { stat: async () => ({ header: { cwd: project } }) } as never)
    ctx.provide('sessionController', { resolveAgent: async (id: string) => id === 's' ? { agent } : { refused: 'gone' } } as never)
    const worktrees = fakeWorktrees(join(project, '.agents/worktrees/x'))
    ctx.provide('worktrees', worktrees.service as never)
    const post = async (body: unknown): Promise<unknown> => (await handleWorkbenchWorktree(new Request('http://h/api/workbench.worktree', {
      method: 'POST', body: JSON.stringify(body),
    }), ctx)).json()
    expect(await post({ sessionId: 's', action: 'remove', confirm: true })).toEqual({ ok: true })
    expect(worktrees.calls).toEqual(['remove:true:false:true'])
    expect(moves).toEqual([project])
    expect(await post({ sessionId: 'other', action: 'leave' })).toMatchObject({ code: 'session-unavailable' })
    directory = undefined
    expect(await post({ sessionId: 's', action: 'leave' })).toMatchObject({ code: 'unavailable' })
  })
})

describe('workbench worktree route carrying files', () => {
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' })

  /** A source Session in a repository with uncommitted work, and a branch Session of the same project. */
  async function carryWorld(options: { lockedIndex?: boolean; unbound?: boolean } = {}) {
    const project = repo()
    writeFileSync(join(project, 'gone'), 'g')
    writeFileSync(join(project, '.gitignore'), 'secret\n.agents/\n')
    git(project, 'add', '-A')
    git(project, 'commit', '-q', '-m', 'more')
    writeFileSync(join(project, 'a'), 'edited')
    unlinkSync(join(project, 'gone'))
    mkdirSync(join(project, 'new'))
    writeFileSync(join(project, 'new/file'), 'n')
    writeFileSync(join(project, 'secret'), 's')
    const checkout = join(project, '.agents/worktrees/x')
    const ctx = new Context()
    await ctx.plugin(SubprocessLocal)
    const moves: string[] = []
    const workingDirectory = { set: async (_agent: unknown, path: string) => { moves.push(path); return path }, get: () => undefined }
    const agent = {
      id: 'child', session: {}, ctx: { get: () => workingDirectory },
      runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => task(new AbortController().signal),
    }
    const headers: Record<string, string> = { source: project, child: project, stranger: repo() }
    ctx.provide('sessions', { get: (id: string) => id in headers ? { header: { cwd: headers[id] } } : undefined } as never)
    ctx.provide('agents', { get: () => agent, list: () => [agent] } as never)
    const calls: string[] = []
    ctx.provide('worktrees', {
      sessionDirectory: async (_project: string, id: string) => id === 'child' && calls.includes('open') && options.unbound !== true ? checkout : undefined,
      openForSession: async (_project: string, _session: string, request: { branch: string }) => {
        calls.push('open')
        git(project, 'worktree', 'add', '-q', '-b', request.branch, checkout, 'HEAD')
        // A held lock makes Git refuse to write the new worktree's index.
        if (options.lockedIndex === true) writeFileSync(join(project, '.git/worktrees/x/index.lock'), '')
        return { path: checkout, directory: checkout }
      },
      leaveSession: async () => { calls.push('leave') },
    } as never)
    const post = async (body: object): Promise<unknown> => (await handleWorkbenchWorktree(new Request('http://h/api/workbench.worktree', {
      method: 'POST', body: JSON.stringify({ sessionId: 'child', action: 'open', branch: 'copy', create: true, ...body }),
    }), ctx)).json()
    const sourceState = () => [
      git(project, 'status', '--porcelain', '--untracked-files=all'),
      git(project, 'ls-files', '--stage'), git(project, 'stash', 'list'), git(project, 'rev-parse', 'HEAD'),
    ]
    return { project, checkout, moves, calls, post, sourceState }
  }

  it('starts the new worktree with the source files as uncommitted changes and leaves the source as it was', async () => {
    const w = await carryWorld()
    const before = w.sourceState()
    expect(await w.post({ carryFrom: 'source' })).toEqual({ ok: true })
    expect(w.sourceState()).toEqual(before)
    expect(readFileSync(join(w.checkout, 'a'), 'utf8')).toBe('edited')
    expect(readFileSync(join(w.checkout, 'new/file'), 'utf8')).toBe('n')
    expect(existsSync(join(w.checkout, 'gone'))).toBe(false)
    expect(existsSync(join(w.checkout, 'secret'))).toBe(false)
    expect(git(w.checkout, 'status', '--porcelain', '--untracked-files=all')).toBe(' M a\n D gone\n?? new/file\n')
    expect(git(w.checkout, 'rev-parse', 'HEAD')).toBe(before[3])
    expect(w.moves).toEqual([w.checkout])
  })

  it('moves the Session to the opened directory when no checkout is recorded for it', async () => {
    const w = await carryWorld({ unbound: true })
    expect(await w.post({ carryFrom: 'source' })).toEqual({ ok: true })
    expect(w.moves).toEqual([w.checkout])
  })

  it('removes the new worktree and branch when the files cannot be written', async () => {
    const w = await carryWorld({ lockedIndex: true })
    const before = w.sourceState()
    const result = await w.post({ carryFrom: 'source' })
    expect(result).toMatchObject({ code: 'carry-failed' })
    expect(JSON.stringify(result)).toContain('index.lock')
    expect(existsSync(w.checkout)).toBe(false)
    expect(git(w.project, 'branch', '--list', 'copy')).toBe('')
    expect(w.sourceState()).toEqual(before)
    expect(w.calls).toEqual(['open', 'leave'])
    expect(w.moves).toEqual([])
  })

  it('refuses a source without files, one of another project, and a carry that creates no branch', async () => {
    const w = await carryWorld()
    expect(await w.post({ carryFrom: 'stranger' })).toMatchObject({ code: 'carry-failed' })
    expect(await w.post({ carryFrom: 'gone' })).toMatchObject({ code: 'carry-failed' })
    for (const body of [{ carryFrom: '' }, { carryFrom: 1 }, { carryFrom: 'source', create: false }]) {
      expect(await w.post(body)).toMatchObject({ code: 'bad-request' })
    }
    git(w.project, 'config', 'core.sparseCheckout', 'true')
    expect(await w.post({ carryFrom: 'source' })).toMatchObject({ code: 'carry-failed', detail: expect.stringContaining('sparse checkout') as string })
    git(w.project, 'config', 'core.sparseCheckout', 'false')
    rmSync(join(w.project, '.git/HEAD'))
    expect(await w.post({ carryFrom: 'source' })).toMatchObject({ code: 'carry-failed' })
    expect(w.calls).toEqual([])
  })
})
