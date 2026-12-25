/** Restore points return a live Session's workspace to a turn's start, gated by authority, and every restore can itself be reverted. */
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import SessionStore, { SessionId, type Session } from '@moonweaveai/orsus-session'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import LocalFileSystem from '@moonweaveai/orsus-fs-local'
import { ApprovalRequestId } from '@moonweaveai/orsus-user-approval/types'
import * as WorkspaceChanges from '../src/index.ts'
import { snapshotTree } from '../src/git.ts'
import type * as Git from '../src/git.ts'
import { endTurn, git, mutate, scratchDir, settle, startTurn, toolCall } from './support.ts'

vi.mock('../src/git.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof Git>()
  return { ...actual, snapshotTree: vi.fn(actual.snapshotTree) }
})

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
  vi.restoreAllMocks()
})

const signal = new AbortController().signal

async function boot(config: Partial<WorkspaceChanges.Config> = {}) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem)
  await ctx.plugin(WorkspaceChanges, config as WorkspaceChanges.Config)
  return ctx
}

async function repository(): Promise<string> {
  const cwd = await scratchDir('orsus-workspace-restore-', cleanups)
  git(cwd, 'init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'a.txt'), 'l1\nl2\n')
  await writeFile(join(cwd, 'gone.txt'), 'gone\n')
  await writeFile(join(cwd, 'run.sh'), '#!/bin/sh\n')
  await chmod(join(cwd, 'run.sh'), 0o755)
  await writeFile(join(cwd, '.gitignore'), '.env*\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'init')
  return cwd
}

/** The Session's restore points as events announced them. */
function pointEvents(session: Session) {
  return session.snapshotEvents().filter(event => event.type === 'workspace/restore-point')
}

/** Run one turn that edits, creates, and deletes files through the file tools and the shell. */
async function editingTurn(ctx: Context, session: Session, cwd: string, turn: number): Promise<void> {
  startTurn(session, turn)
  await settle(ctx, session)
  await mutate(ctx, session, turn, 'write', { file_path: 'a.txt' }, 'a.txt', () => writeFile(join(cwd, 'a.txt'), `l1\nturn ${turn}\n`))
  await mutate(ctx, session, turn, 'write', { file_path: '.env' }, '.env', () => writeFile(join(cwd, '.env'), `A=${turn}\n`))
  await writeFile(join(cwd, `new-${turn}.txt`), 'new\n')
  await rm(join(cwd, 'gone.txt'), { force: true })
  await chmod(join(cwd, 'run.sh'), 0o644)
  toolCall(session, turn, 'bash', { command: 'touch' })
  endTurn(session, turn)
  await settle(ctx, session)
}

describe('restore points', () => {
  it('announces one point per turn start, with the event before it as the cut', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('points'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    await editingTurn(ctx, session, cwd, 2)
    const announced = pointEvents(session)
    expect(announced.map(event => [event.data.turn, event.data.kind, event.ignorable])).toEqual([[1, 'turn-start', true], [2, 'turn-start', true]])
    const points = ctx.workspaceChanges.restorePoints(session.id)!
    expect(points.map(point => point.seq)).toEqual(announced.map(event => event.seq))
    expect(ctx.workspaceChanges.restorePoints(SessionId('elsewhere'))).toBeUndefined()
    for (const point of points) expect(point.seq).toBeGreaterThan(point.cutSeq ?? -1)
  })

  it('omits the cut when the turn opens the log', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('first-event'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    // The point is announced when the turn stops, not while it runs.
    expect(pointEvents(session)).toEqual([])
    endTurn(session, 1)
    await settle(ctx, session)
    expect(pointEvents(session)[0]!.data).toEqual({ turn: 1, kind: 'turn-start' })
    expect(ctx.workspaceChanges.restorePoints(session.id)).toEqual([{ seq: pointEvents(session)[0]!.seq, turn: 1, kind: 'turn-start' }])
  })

  it('records no point without a repository snapshot', async () => {
    const cwd = await scratchDir('orsus-workspace-restore-plain-', cleanups)
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('plain'), { meta: { cwd } })
    startTurn(session, 1)
    endTurn(session, 1)
    await settle(ctx, session)
    expect(pointEvents(session)).toEqual([])
    expect(ctx.workspaceChanges.restorePoints(session.id)).toEqual([])
  })
})

describe('restore', () => {
  it('tells the live agent which state its files were returned to, and restores without one', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('told'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [first] = ctx.workspaceChanges.restorePoints(session.id)!
    const summaries: string[] = []
    let live = true
    const get: (name: string) => unknown = ctx.get.bind(ctx)
    vi.spyOn(ctx, 'get').mockImplementation(((name: string) => name !== 'agents'
      ? get(name)
      : {
        get: () => live
          ? { inject: (message: { source: { summary: string } }) => { summaries.push(message.source.summary) } }
          : { inject: () => { throw new Error('disposed') } },
      }) as never)
    const result = await ctx.workspaceChanges.restore(session.id, first!.seq, { kind: 'owner' }, signal)
    if (result.kind !== 'restored') throw new Error('expected a restore')
    await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal)
    expect(summaries).toEqual([
      'The workspace files were restored to their state before turn 1.',
      'An earlier restore of the workspace files was undone.',
    ])
    live = false
    expect(await ctx.workspaceChanges.restore(session.id, first!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored' })
  })

  it('returns every file the turns changed to the point, covered or ignored, and saves the current state first', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'A=0\n')
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('revert-all'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    await editingTurn(ctx, session, cwd, 2)
    const [first] = ctx.workspaceChanges.restorePoints(session.id)!
    const result = await ctx.workspaceChanges.restore(session.id, first!.seq, { kind: 'owner' }, signal)
    expect(result).toMatchObject({ kind: 'restored', unrestorable: 0 })
    expect(git(cwd, 'status', '--porcelain')).toBe('')
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('A=0\n')
    expect((await stat(join(cwd, 'run.sh'))).mode & 0o111).not.toBe(0)
    expect(await readFile(join(cwd, 'gone.txt'), 'utf8')).toBe('gone\n')
    const restored = session.snapshotEvents().filter(event => event.type === 'workspace/restored')
    expect(restored.map(event => event.data)).toEqual([expect.objectContaining({ point: first!.seq, files: 6, unrestorable: 0 })])
    if (result.kind !== 'restored') throw new Error('expected a restore')
    expect(result.seq).toBe(restored[0]!.seq)
    expect(restored[0]!.data).not.toHaveProperty('approval')
    const saved = ctx.workspaceChanges.restorePoints(session.id)!.find(point => point.seq === result.saved)!
    expect(saved).toMatchObject({ kind: 'before-restore', turn: 2 })

    // Restoring the saved point brings the edited state back, including the ignored file and the deletion.
    const back = await ctx.workspaceChanges.restore(session.id, saved.seq, { kind: 'owner' }, signal)
    expect(back).toMatchObject({ kind: 'restored' })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('A=2\n')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('l1\nturn 2\n')
    expect(await readFile(join(cwd, 'new-1.txt'), 'utf8')).toBe('new\n')
    await expect(stat(join(cwd, 'gone.txt'))).rejects.toThrow()
  })

  it('restores a later turn’s point without the earlier turns’ captures, and an unchanged workspace changes nothing', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('second-point'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    await editingTurn(ctx, session, cwd, 2)
    const second = ctx.workspaceChanges.restorePoints(session.id)![1]!
    expect(await ctx.workspaceChanges.restore(session.id, second.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored', files: 3 })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('A=1\n')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('l1\nturn 1\n')
    expect(await ctx.workspaceChanges.restore(session.id, second.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored', files: 0 })
  })

  it('leaves a directory the shell put where a captured file was, since the file did not exist at the point', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('directory'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: '.env.x' }, '.env.x', () => writeFile(join(cwd, '.env.x'), 'x\n'))
    await rm(join(cwd, '.env.x'))
    await mkdir(join(cwd, '.env.x'))
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const result = await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)
    expect(result).toMatchObject({ kind: 'restored', files: 0 })
    expect((await stat(join(cwd, '.env.x'))).isDirectory()).toBe(true)
    // The directory counts as no file on both sides, so it does not block undoing the restore.
    if (result.kind !== 'restored') throw new Error('expected a restore')
    expect(await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored' })
  })

  it('removes an ignored file the turn created and ignores paths whose content already matches', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('created-ignored'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: '.env.new' }, '.env.new', () => writeFile(join(cwd, '.env.new'), 'x\n'))
    await mutate(ctx, session, 1, 'write', { file_path: '.env.same' }, '.env.same', () => Promise.resolve())
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored', files: 1 })
    await expect(stat(join(cwd, '.env.new'))).rejects.toThrow()
  })

  it('leaves a captured file larger than the byte cap as it is and counts it', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'x'.repeat(200))
    const ctx = await boot({ maxFileBytes: 64 })
    const session = ctx.sessions.create(SessionId('oversized'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: '.env' }, '.env', () => writeFile(join(cwd, '.env'), 'small\n'))
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored', files: 0, unrestorable: 1 })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('small\n')
  })

  it('undoes a restore without comparing a file too large to capture', async () => {
    const cwd = await repository()
    await writeFile(join(cwd, '.env'), 'x'.repeat(200))
    const ctx = await boot({ maxFileBytes: 64 })
    const session = ctx.sessions.create(SessionId('oversized-undo'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: '.env' }, '.env', () => writeFile(join(cwd, '.env'), 'y'.repeat(200)))
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const result = await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)
    if (result.kind !== 'restored') throw new Error('expected a restore')
    await writeFile(join(cwd, '.env'), 'z'.repeat(200))
    expect(await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal))
      .toMatchObject({ kind: 'restored', files: 0, unrestorable: 1 })
    expect(await readFile(join(cwd, '.env'), 'utf8')).toBe('z'.repeat(200))
  })

  it('recreates directories and restores a symbolic link and a file the turn replaced with a directory', async () => {
    const cwd = await repository()
    await mkdir(join(cwd, 'dir'))
    await writeFile(join(cwd, 'dir', 'inner.txt'), 'inner\n')
    await symlink('a.txt', join(cwd, 'link'))
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', 'more')
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('shapes'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await rm(join(cwd, 'dir'), { recursive: true })
    await rm(join(cwd, 'link'))
    toolCall(session, 1, 'bash', { command: 'rm' })
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored', files: 2 })
    expect(await readFile(join(cwd, 'dir', 'inner.txt'), 'utf8')).toBe('inner\n')
    expect(await readFile(join(cwd, 'link'), 'utf8')).toBe('l1\nl2\n')
  })

  it('refuses an unknown point, an unknown Session, and a running turn', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('refusals'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    expect(await ctx.workspaceChanges.restore(session.id, 9999, { kind: 'owner' }, signal)).toEqual({ kind: 'refused', reason: 'unknown-point' })
    expect(await ctx.workspaceChanges.restore(SessionId('elsewhere'), point!.seq, { kind: 'owner' }, signal)).toEqual({ kind: 'refused', reason: 'unknown-point' })
    startTurn(session, 2)
    await settle(ctx, session)
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toEqual({ kind: 'refused', reason: 'busy' })
    // The end of an earlier turn does not end the running one.
    endTurn(session, 1)
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toEqual({ kind: 'refused', reason: 'busy' })
    endTurn(session, 2)
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored' })
  })

  it('announces a turn’s point when the agent stops inside the turn, once', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('stopping'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await ctx.serial('agent/turn-stopping', { agent: { session }, turn: 1, signal } as never)
    expect(pointEvents(session)).toHaveLength(1)
    endTurn(session, 1)
    await settle(ctx, session)
    expect(pointEvents(session)).toHaveLength(1)
  })

  it('rejects when the change listing exceeds the configured output cap', async () => {
    const cwd = await repository()
    const ctx = await boot({ outputMaxBytes: 400 })
    const session = ctx.sessions.create(SessionId('capped'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    for (let index = 0; index < 6; index++) await writeFile(join(cwd, `${'long-name-'.repeat(8)}${index}.txt`), 'x\n')
    toolCall(session, 1, 'bash', { command: 'touch' })
    endTurn(session, 1)
    await settle(ctx, session)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    await expect(ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).rejects.toThrow(/exceeded the configured cap/)
  })

  it('accepts one allowed approval for exactly this point and refuses unapproved, mismatched, rejected, and reused ones', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('approvals'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const id = ApprovalRequestId('approval-1')
    const ask = (requestId: typeof id, reason: string, outcome: 'allowed-once' | 'rejected' | undefined, toolName = 'workspace/restore') => {
      session.append('approval/asked', { id: requestId, toolName, reason })
      if (outcome !== undefined) session.append('approval/decided', { id: requestId, outcome })
    }
    const attempt = (requestId: string) => ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'approval', id: requestId }, signal)
    const refused = { kind: 'refused', reason: 'unapproved' }

    expect(await attempt('never-asked')).toEqual(refused)
    ask(ApprovalRequestId('wrong-point'), WorkspaceChanges.restoreApprovalReason(point!.seq + 1), 'allowed-once')
    expect(await attempt('wrong-point')).toEqual(refused)
    ask(ApprovalRequestId('wrong-tool'), WorkspaceChanges.restoreApprovalReason(point!.seq), 'allowed-once', 'bash')
    expect(await attempt('wrong-tool')).toEqual(refused)
    ask(ApprovalRequestId('rejected'), WorkspaceChanges.restoreApprovalReason(point!.seq), 'rejected')
    expect(await attempt('rejected')).toEqual(refused)
    ask(ApprovalRequestId('pending'), WorkspaceChanges.restoreApprovalReason(point!.seq), undefined)
    expect(await attempt('pending')).toEqual(refused)

    ask(id, WorkspaceChanges.restoreApprovalReason(point!.seq), 'allowed-once')
    expect(await attempt(id)).toMatchObject({ kind: 'restored' })
    expect(session.snapshotEvents().find(event => event.type === 'workspace/restored')!.data).toMatchObject({ approval: id })
    expect(await attempt(id)).toEqual(refused)
  })

  it.skipIf(process.getuid?.() === 0)('rejects when a file cannot be written, keeps the saved point, and lets later restores run', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('failing'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    // Git cannot recreate the deleted file in a directory that is not writable.
    await chmod(cwd, 0o555)
    cleanups.push(() => chmod(cwd, 0o755))
    await expect(ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).rejects.toThrow(/EACCES/)
    expect(session.snapshotEvents().some(event => event.type === 'workspace/restored')).toBe(false)
    const saved = ctx.workspaceChanges.restorePoints(session.id)!.find(candidate => candidate.kind === 'before-restore')
    expect(saved).toBeDefined()
    await chmod(cwd, 0o755)
    expect(await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored' })
  })

  it('stops between files when cancelled', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('cancelled'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const controller = new AbortController()
    controller.abort()
    await expect(ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, controller.signal)).rejects.toThrow()
    expect(session.snapshotEvents().some(event => event.type === 'workspace/restored')).toBe(false)
  })

  it('records a restore that is cancelled after its files were written', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('cancelled-late'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const controller = new AbortController()
    const real = (await vi.importActual<typeof Git>('../src/git.ts')).snapshotTree
    // The first snapshot saves the current state; the second records what the restore left.
    vi.mocked(snapshotTree).mockImplementationOnce(real).mockImplementationOnce((git, workspace, cancel) => {
      controller.abort()
      return real(git, workspace, cancel)
    })
    const result = await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, controller.signal)
    if (result.kind !== 'restored') throw new Error('expected a restore')
    expect(session.snapshotEvents().filter(event => event.type === 'workspace/restored')).toHaveLength(1)
    // The end state was recorded, so an edit made afterwards still refuses the Undo of this restore.
    await writeFile(join(cwd, 'a.txt'), 'edited outside\n')
    expect(await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal))
      .toEqual({ kind: 'refused', reason: 'changed' })
  })

  it('logs a restore whose end state cannot be recorded, warns, and lets it be undone', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const session = ctx.sessions.create(SessionId('unrecorded'), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [point] = ctx.workspaceChanges.restorePoints(session.id)!
    const real = (await vi.importActual<typeof Git>('../src/git.ts')).snapshotTree
    vi.mocked(snapshotTree).mockImplementationOnce(real).mockImplementationOnce(() => Promise.reject(new Error('index unwritable')))
    const result = await ctx.workspaceChanges.restore(session.id, point!.seq, { kind: 'owner' }, signal)
    if (result.kind !== 'restored') throw new Error('expected a restore')
    expect(session.snapshotEvents().filter(event => event.type === 'workspace/restored')).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith('workspace-changes: restore result was not recorded: Error: index unwritable')
    expect(await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal)).toMatchObject({ kind: 'restored' })
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('l1\nturn 1\n')
  })
})

describe('test runs', () => {
  const run = (meta: unknown) => ({ meta })

  it('carries the latest well-formed meta.testRun of the turn into its summary', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('tests'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: 'a.txt' }, 'a.txt', () => writeFile(join(cwd, 'a.txt'), 'changed\n'))
    toolCall(session, 1, 'bash', { command: 'a' }, run({ testRun: { passed: 3, failed: 1 } }))
    const published = toolCall(session, 1, 'bash', { command: 'b' }, run({ testRun: { passed: 18, failed: 0, skipped: 2, command: 'pnpm test' } }))
    for (const malformed of [
      undefined, [], { testRun: 1 }, { testRun: [] }, { testRun: { passed: 1 } }, { testRun: { passed: -1, failed: 0 } },
      { testRun: { passed: 1, failed: 0, skipped: 0.5 } }, { testRun: null },
    ]) toolCall(session, 1, 'bash', { command: 'c' }, run(malformed))
    toolCall(session, 1, 'bash', { command: 'd' }, run({ testRun: { passed: 1, failed: 0, command: '' } }))
    endTurn(session, 1)
    await settle(ctx, session)
    const announced = session.snapshotEvents().filter(event => event.type === 'workspace/changes').at(-1)!
    // The last well-formed run wins; a nameless command is left out.
    expect(ctx.workspaceChanges.summary(session.id, announced.seq)!.tests)
      .toEqual({ passed: 1, failed: 0, skipped: 0, seq: expect.any(Number) as number })
    expect(published.seq).toBeLessThan(ctx.workspaceChanges.summary(session.id, announced.seq)!.tests!.seq)
  })

  it('keeps the named command and omits tests when no result published a run', async () => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId('tests-named'), { meta: { cwd } })
    startTurn(session, 1)
    await settle(ctx, session)
    await mutate(ctx, session, 1, 'write', { file_path: 'a.txt' }, 'a.txt', () => writeFile(join(cwd, 'a.txt'), 'changed\n'))
    const result = toolCall(session, 1, 'bash', { command: 'a' }, run({ testRun: { passed: 2, failed: 0, command: 'pnpm test' } }))
    endTurn(session, 1)
    await settle(ctx, session)
    const announced = session.snapshotEvents().filter(event => event.type === 'workspace/changes').at(-1)!
    expect(ctx.workspaceChanges.summary(session.id, announced.seq)!.tests).toEqual({ passed: 2, failed: 0, skipped: 0, command: 'pnpm test', seq: result.seq })

    const quiet = ctx.sessions.create(SessionId('tests-none'), { meta: { cwd } })
    startTurn(quiet, 1)
    await settle(ctx, quiet)
    await mutate(ctx, quiet, 1, 'write', { file_path: 'a.txt' }, 'a.txt', () => writeFile(join(cwd, 'a.txt'), 'again\n'))
    endTurn(quiet, 1)
    await settle(ctx, quiet)
    const quietEvent = quiet.snapshotEvents().filter(event => event.type === 'workspace/changes').at(-1)!
    expect(ctx.workspaceChanges.summary(quiet.id, quietEvent.seq)).not.toHaveProperty('tests')
  })
})

describe('undoing a restore after further edits', () => {
  it.each(['a.txt', '.env'])('refuses once %s was edited, and overwrites nothing', async (edited) => {
    const cwd = await repository()
    const ctx = await boot()
    const session = ctx.sessions.create(SessionId(`edited-${edited}`), { meta: { cwd } })
    await editingTurn(ctx, session, cwd, 1)
    const [first] = ctx.workspaceChanges.restorePoints(session.id)!
    const result = await ctx.workspaceChanges.restore(session.id, first!.seq, { kind: 'owner' }, signal)
    if (result.kind !== 'restored') throw new Error('expected a restore')
    await writeFile(join(cwd, edited), 'edited outside\n')
    expect(await ctx.workspaceChanges.restore(session.id, result.saved, { kind: 'owner' }, signal))
      .toEqual({ kind: 'refused', reason: 'changed' })
    expect(await readFile(join(cwd, edited), 'utf8')).toBe('edited outside\n')
  })
})
