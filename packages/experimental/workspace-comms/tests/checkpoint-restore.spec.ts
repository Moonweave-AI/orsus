/** Checkpoint, revert, and undo over a real temporary Git repository: records and files agree, or nothing changes. */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionSnapshots } from '@moonweaveai/orsus-experimental-client-ui-session-workbench'
import SubprocessLocal from '@moonweaveai/orsus-subprocess-local'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workspaceCommsSpec } from '../src/schema.ts'
import { setup } from './harness.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-comms-cp-')))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function repo(): string {
  const root = makeTempDir()
  execFileSync('git', ['init', '-q'], { cwd: root })
  writeFileSync(join(root, 'f'), 'one')
  return root
}

const file = (root: string): string => readFileSync(join(root, 'f'), 'utf8')

/** A live Agent stand-in that records how its turn was stopped. */
function fakeAgent(status: 'idle' | 'running', id = 'prod', owner?: unknown) {
  const calls: string[] = []
  const agent = {
    id,
    owner,
    status,
    inject(message: { source: { summary: string } }) { calls.push(`inject:${message.source.summary}`) },
    cancel(cause: { kind: string }, options: { keepInbox?: boolean }) {
      calls.push(`cancel:${cause.kind}:${String(options.keepInbox)}`)
      agent.status = 'idle'
    },
    whenIdle: () => { calls.push('idle'); return Promise.resolve() },
    runMaintenance: async <T>(task: () => Promise<T>): Promise<T> => {
      calls.push('maintenance')
      return task()
    },
  }
  return { agent, calls }
}

async function world(options: { cwd?: string; snapshots?: boolean } = {}) {
  const host = await setup()
  const cwd = options.cwd ?? repo()
  await host.ctx.plugin(SubprocessLocal)
  const folders = new Map([['prod', cwd]])
  host.ctx.provide('sessions', { get: (id: string) => folders.has(id) ? { header: { cwd: folders.get(id) } } : undefined } as never)
  // Without a live Agent of its own, the Session counts as not loaded.
  host.questionsOpen.value = false
  if (options.snapshots !== false) host.ctx.provide('sessionSnapshots', createSessionSnapshots(host.ctx))
  const actor = host.human(host.owner)
  const created = await host.act(actor, 'createSession', { agent: 'scout', title: 'Work', sessionId: 'prod' })
  const session = (created as { value: string }).value
  const get = (id: string) => host.domain.get('checkpoint', id as never, actor)
  const all = () => host.domain.query('checkpoint', {}, actor).items
  const checkpoint = async (title: string): Promise<string> => {
    const result = await host.act(actor, 'createCheckpoint', { session, title })
    if (!result.ok) throw new Error(result.reason.key)
    return result.value as string
  }
  const revert = async (id: string) => {
    const result = await host.act(actor, 'requestRevert', { checkpoint: id })
    if (!result.ok) throw new Error(`${result.reason.key} ${JSON.stringify(result.reason.params)}`)
    const value = result.value as { backup: string }
    return { backup: value.backup, undo: (result as { undo: { id: string } }).undo.id }
  }
  return { host, cwd, folders, live: host.liveAgents, initiator: host.initiator, actor, session, get, all, checkpoint, revert }
}

describe('checkpoints of a real workspace', () => {
  it('reverts the files with the records, and undo brings both back', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    expect(w.get(first)).toMatchObject({ snapshot: expect.any(String) as string, status: 'open' })
    writeFileSync(join(w.cwd, 'f'), 'two')
    writeFileSync(join(w.cwd, 'g'), 'new')

    const { backup, undo } = await w.revert(first)
    expect(file(w.cwd)).toBe('one')
    expect(existsSync(join(w.cwd, 'g'))).toBe(false)
    expect(w.get(first)?.['status']).toBe('reverted')
    expect(w.get(backup)).toMatchObject({ snapshot: expect.any(String) as string, from: first, title: 'One', replacedBy: 'revert' })

    expect(await w.host.domain.undo(undo, w.actor)).toMatchObject({ ok: true })
    expect(file(w.cwd)).toBe('two')
    expect(readFileSync(join(w.cwd, 'g'), 'utf8')).toBe('new')
    expect(w.get(first)?.['status']).toBe('open')
    expect(w.get(backup)).toBeUndefined()
    expect(w.all()).toHaveLength(1)
  })

  it('keeps a checkpoint of edits made after the revert when the revert is undone', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const { backup } = await w.revert(first)
    writeFileSync(join(w.cwd, 'f'), 'three')
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup })).toMatchObject({ ok: true })
    expect(file(w.cwd)).toBe('two')
    const saved = w.all().find(item => item['replacedBy'] === 'undo')
    expect(saved).toMatchObject({ snapshot: expect.any(String) as string, from: first, status: 'open' })
    await w.revert(saved!.id)
    expect(file(w.cwd)).toBe('three')
  })

  it('refuses without the workbench, outside a repository, and without a product Session', async () => {
    const absent = await world({ snapshots: false })
    expect(await absent.host.act(absent.actor, 'createCheckpoint', { session: absent.session }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.snapshots-unavailable' } })
    expect(absent.all()).toEqual([])

    const plain = await world({ cwd: makeTempDir() })
    expect(await plain.host.act(plain.actor, 'createCheckpoint', { session: plain.session }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.not-a-git-repository' } })
    expect(plain.all()).toEqual([])

    const unbound = await plain.host.act(plain.actor, 'createSession', { agent: 'scout', title: 'Unbound' })
    expect(await plain.host.act(plain.actor, 'createCheckpoint', { session: (unbound as { value: string }).value }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.no-workspace' } })
  })

  it('carries the message of git when a capture fails', async () => {
    const w = await world()
    chmodSync(join(w.cwd, 'f'), 0o000)
    const result = await w.host.act(w.actor, 'createCheckpoint', { session: w.session })
    chmodSync(join(w.cwd, 'f'), 0o644)
    expect(result).toMatchObject({ ok: false, reason: { key: 'checkpoint.git-failed', params: { detail: expect.stringContaining('"f"') as string } } })
    expect(w.all()).toEqual([])
  })

  it('refuses to revert to a branch or a record without a snapshot', async () => {
    const w = await world()
    const branch = await w.host.act(w.actor, 'createCheckpoint', { session: w.session, branch: true })
    const id = (branch as { value: string }).value
    expect(w.get(id)?.['snapshot']).toBeUndefined()
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: id }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.no-snapshot' } })
  })

  it('reopens a revert recorded without snapshots, and refuses an undo without its backup', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const { backup } = await w.revert(first)
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.no-backup' } })
    await w.host.act(w.actor, 'deleteCheckpoint', { id: backup })
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.no-backup' } })
    expect(file(w.cwd)).toBe('one')
    expect(w.get(first)?.['status']).toBe('reverted')

    const domain = w.host.ctx.storageDomain.get(workspaceCommsSpec.name)!
    const stored = domain.table('checkpoint').get(first) as Record<string, unknown>
    const { snapshot: _snapshot, ...older } = stored
    await domain.table('checkpoint').put(first, older)
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first })).toMatchObject({ ok: true })
    expect(file(w.cwd)).toBe('one')
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.not-reverted' } })
  })

  it('writes no record when the restore is refused or fails', async () => {
    const w = await world()
    writeFileSync(join(w.cwd, 'secret'), 'v1')
    mkdirSync(join(w.cwd, 'locked'))
    writeFileSync(join(w.cwd, 'locked', 'x'), 'x1')
    const first = await w.checkpoint('One')
    const later = await w.checkpoint('Two')
    const before = JSON.stringify(w.all())

    writeFileSync(join(w.cwd, 'locked', 'x'), 'x2')
    chmodSync(join(w.cwd, 'locked'), 0o500)
    const failed = await w.host.act(w.actor, 'requestRevert', { checkpoint: first })
    chmodSync(join(w.cwd, 'locked'), 0o755)
    expect(failed).toMatchObject({ ok: false, reason: { key: 'checkpoint.git-failed' } })

    writeFileSync(join(w.cwd, '.gitignore'), 'secret\n')
    writeFileSync(join(w.cwd, 'secret'), 'only copy')
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.would-overwrite', params: { path: 'secret' } } })
    expect(JSON.stringify(w.all())).toBe(before)
    expect(w.get(later)?.['status']).toBe('open')
    expect(readFileSync(join(w.cwd, 'locked', 'x'), 'utf8')).toBe('x2')
  })

  it('writes no record and logs where the earlier files are when a restore leaves them mixed', async () => {
    const w = await world()
    writeFileSync(join(w.cwd, '.gitattributes'), '*.bin filter=broken\n')
    writeFileSync(join(w.cwd, 'data.bin'), 'one')
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'data.bin'), 'two')
    for (const [key, value] of [['clean', 'cat'], ['smudge', 'false'], ['required', 'true']] as const) {
      execFileSync('git', ['config', `filter.broken.${key}`, value], { cwd: w.cwd })
    }
    const warn = vi.spyOn(w.host.ctx.logger, 'warn')
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.restore-incomplete' } })
    expect(w.all()).toHaveLength(1)
    expect(warn.mock.calls.flat().join(' ')).toMatch(/refs\/orsus\/checkpoints\/[0-9a-f-]{36}/u)
  })

  it('asks before an agent undoes a revert', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const { backup } = await w.revert(first)
    expect(await w.host.act(w.host.agent('scout'), 'reopenCheckpoint', { id: first, backup }))
      .toMatchObject({ ok: false, status: 'pending' })
    expect(file(w.cwd)).toBe('one')
  })

  it('tells the agent about a restore and its undo, and keeps the restore when the agent cannot be reached', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const notices: { source: { kind: string; summary: string } }[] = []
    let failing = false
    w.host.ctx.provide('sessionController', {
      resolveAgent: () => failing ? Promise.resolve({ error: new Error('gone') }) : Promise.resolve({ agent: { inject: (message: never) => { notices.push(message) } } }),
    } as never)
    const { backup } = await w.revert(first)
    await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup })
    expect(notices.map(notice => notice.source)).toEqual([
      { kind: 'checkpoint-restored', form: 'notice', summary: 'The workspace files were restored to the checkpoint "One".' },
      { kind: 'checkpoint-restored', form: 'notice', summary: 'The restore of the workspace files to the checkpoint "One" was undone.' },
    ])
    failing = true
    const warn = vi.spyOn(w.host.ctx.logger, 'warn')
    await w.revert(first)
    expect(file(w.cwd)).toBe('one')
    expect(warn.mock.calls.flat().join(' ')).toContain('could not tell the agent of prod')
  })

  it('stops the running turn of the Session before an owner reverts, and keeps its queued input', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const { agent, calls } = fakeAgent('running')
    w.live.set('prod', agent)
    await w.revert(first)
    expect(calls).toEqual(['cancel:user:true', 'idle', 'maintenance'])
    expect(file(w.cwd)).toBe('one')
  })

  it('loads a Session without a live Agent and holds it while its files are restored', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const { agent, calls } = fakeAgent('idle')
    let during = ''
    agent.runMaintenance = async (task) => {
      calls.push('hold')
      const value = await task()
      during = file(w.cwd)
      calls.push('release')
      return value
    }
    w.host.ctx.provide('sessionController', {
      resolveAgent: (id: string) => { w.live.set(id, agent); return Promise.resolve({ agent }) },
    } as never)
    await w.revert(first)
    expect(calls).toEqual(['hold', 'inject:The workspace files were restored to the checkpoint "One".', 'release'])
    expect(during).toBe('one')
  })

  it('refuses while the turn cannot be stopped: an agent asks, the call runs inside a turn, or other work owns the agent', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const running = fakeAgent('running')
    w.live.set('prod', running.agent)
    w.initiator.current = running.agent
    const refused = { ok: false, reason: { key: 'checkpoint.session-running' } }
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(running.calls).toEqual([])

    w.initiator.current = undefined
    const busy = fakeAgent('idle')
    busy.agent.runMaintenance = () => { throw new Error('already has active work') }
    w.live.set('prod', busy.agent)
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(file(w.cwd)).toBe('two')
    expect(w.get(first)?.['status']).toBe('open')
  })

  it('refuses while another Session runs in the same files, before it stops anything', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    mkdirSync(join(w.cwd, 'sub'))
    const own = fakeAgent('running')
    const other = fakeAgent('running', 'other')
    w.folders.set('other', join(w.cwd, 'sub'))
    w.live.set('prod', own.agent)
    w.live.set('other', other.agent)
    const refused = { ok: false, reason: { key: 'checkpoint.folder-busy' } }
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect([own.calls, other.calls]).toEqual([[], []])

    other.agent.status = 'idle'
    other.agent.runMaintenance = () => { throw new Error('already has active work') }
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(file(w.cwd)).toBe('two')
    expect(w.get(first)?.['status']).toBe('open')
  })

  it('stops the subagents of the Session with its turn, and refuses when one keeps running', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const own = fakeAgent('running')
    const child = fakeAgent('running', 'child', own.agent)
    w.folders.set('child', w.cwd)
    w.live.set('prod', own.agent)
    w.live.set('child', child.agent)
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.folder-busy' } })
    expect(own.calls).toEqual(['cancel:user:true', 'idle'])

    own.agent.status = 'running'
    own.agent.whenIdle = () => { child.agent.status = 'idle'; return Promise.resolve() }
    await w.revert(first)
    expect(file(w.cwd)).toBe('one')
  })

  it('holds and tells the idle Sessions that share the files, and leaves the others alone', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const near = fakeAgent('idle', 'near')
    const far = fakeAgent('running', 'far')
    w.folders.set('near', w.cwd)
    w.folders.set('far', repo())
    w.live.set('near', near.agent)
    w.live.set('far', far.agent)
    await w.revert(first)
    expect(near.calls).toEqual(['maintenance', 'inject:The workspace files were restored to the checkpoint "One".'])
    expect(far.calls).toEqual([])
    expect(file(w.cwd)).toBe('one')
  })

  it('answers for a Session of another Space as for an unknown one', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    await w.host.ctx.spaceRoot.bindSession(w.host.other.id, 'prod')
    const refused = { ok: false, reason: { key: 'session.not-found' } }
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(await w.host.act(w.actor, 'createCheckpoint', { session: w.session })).toMatchObject(refused)
    expect(await w.host.act(w.actor, 'bindSessionAgent', { sessionId: 'prod', agent: 'scout' })).toMatchObject(refused)
    expect(await w.host.act(w.actor, 'createSession', { agent: 'scout', title: 'Again', sessionId: 'prod' })).toMatchObject(refused)
    expect(file(w.cwd)).toBe('two')
  })

  it('opens the files of a Session without a Space only to owners and admins', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const member = w.host.human(w.host.member)
    const refused = { ok: false, reason: { key: 'checkpoint.managers-only' } }
    expect(await w.host.act(member, 'createCheckpoint', { session: w.session })).toMatchObject(refused)
    expect(await w.host.act(member, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(file(w.cwd)).toBe('two')

    await w.host.ctx.spaceRoot.bindSession(w.host.space.id, 'prod')
    // Another member's Session is restored by a manager only; this member's own is theirs to restore.
    expect(await w.host.act(member, 'requestRevert', { checkpoint: first })).toMatchObject(refused)
    expect(file(w.cwd)).toBe('two')
    await w.host.ctx.spaceRoot.noteSessionStarter(w.host.space.id, 'prod', w.host.member)
    expect(await w.host.act(member, 'requestRevert', { checkpoint: first })).toMatchObject({ ok: true })
    expect(file(w.cwd)).toBe('one')
  })

  it('names an untitled checkpoint in the notice to the agent', async () => {
    const w = await world()
    const first = await w.checkpoint('')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const notices: { source: { summary: string } }[] = []
    w.host.ctx.provide('sessionController', {
      resolveAgent: () => Promise.resolve({ agent: { inject: (message: never) => { notices.push(message) } } }),
    } as never)
    await w.revert(first)
    expect(notices.map(notice => notice.source.summary)).toEqual(['The workspace files were restored to an unnamed checkpoint.'])
  })

  it('keeps the revert when undoing it would destroy a file that no snapshot holds', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'g'), 'two')
    const { backup } = await w.revert(first)
    writeFileSync(join(w.cwd, '.gitignore'), 'g\n')
    writeFileSync(join(w.cwd, 'g'), 'only copy')
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.would-overwrite', params: { path: 'g' } } })
    expect(w.get(first)?.['status']).toBe('reverted')
    expect(readFileSync(join(w.cwd, 'g'), 'utf8')).toBe('only copy')
  })

  it('leaves the checkpoints of other work alone when an undo names them', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    w.folders.set('second', repo())
    const made = await w.host.act(w.actor, 'createSession', { agent: 'scout', title: 'Second', sessionId: 'second' })
    const second = (made as { value: string }).value
    const foreign = (await w.host.act(w.actor, 'createCheckpoint', { session: second }) as { value: string }).value
    await w.revert(foreign)
    const unrelated = await w.checkpoint('Unrelated')
    const { backup } = await w.revert(first)
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup, discarded: [foreign, 'missing'] }))
      .toMatchObject({ ok: true })
    expect(w.get(foreign)?.['status']).toBe('reverted')
    expect(w.get(unrelated)?.['status']).toBe('discarded')

    // A revert recorded without a snapshot names no backup of its own, so the named record stays.
    await w.revert(first)
    const table = w.host.ctx.storageDomain.get(workspaceCommsSpec.name)!.table('checkpoint')
    const { snapshot: _snapshot, ...older } = table.get(first) as Record<string, unknown>
    await table.put(first, older)
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: first, backup: foreign })).toMatchObject({ ok: true })
    expect(w.get(foreign)?.['status']).toBe('reverted')
  })

  it('restores and undoes the start checkpoint of a Session that has no work session', async () => {
    const w = await world()
    const loose = repo()
    w.folders.set('loose', loose)
    const bus = w.host.ctx as object as { waterfall(name: string, payload: unknown, next: () => Promise<unknown>): Promise<unknown> }
    const agent = { id: 'loose', session: { id: 'loose', header: {}, surface: { nodes: [] }, snapshotEvents: () => [] } }
    await bus.waterfall('agent/pre-step', { agent, turn: 1 }, () => Promise.resolve(undefined))
    await bus.waterfall('tools/execute', { agent }, () => Promise.resolve(undefined))
    const start = w.all().find(item => item['by'] === 'system')!
    writeFileSync(join(loose, 'f'), 'two')
    const { backup } = await w.revert(start.id)
    expect(file(loose)).toBe('one')
    writeFileSync(join(loose, 'f'), 'three')
    expect(await w.host.act(w.actor, 'reopenCheckpoint', { id: start.id, backup })).toMatchObject({ ok: true })
    expect(file(loose)).toBe('two')
    expect(w.all().find(item => item['replacedBy'] === 'undo')).toMatchObject({ session: 'loose' })
  })

  it('shows a product Session record only to its Space, or to managers while it has none', async () => {
    const w = await world()
    const table = w.host.ctx.storageDomain.get(workspaceCommsSpec.name)!.table('checkpoint')
    const record = (id: string) => ({
      id, spaceId: '$unassigned', session: id, productSession: id, title: '', at: 1, kind: 'checkpoint', status: 'open', by: 'system',
    })
    await table.put('cp-loose', record('cp-loose'))
    await table.put('cp-foreign', record('cp-foreign'))
    await w.host.ctx.spaceRoot.bindSession(w.host.other.id, 'cp-foreign')
    expect(w.all().map(item => item.id)).toEqual(['cp-loose'])
    expect(w.host.domain.query('checkpoint', {}, w.host.human(w.host.member)).items).toEqual([])
    await table.put('cp-own', record('cp-own'))
    await w.host.ctx.spaceRoot.bindSession(w.host.space.id, 'cp-own')
    expect(w.host.domain.query('checkpoint', {}, w.host.human(w.host.member)).items.map(item => item.id)).toEqual(['cp-own'])
  })

  it('deletes a checkpoint and logs the Git ref it could not delete', async () => {
    const w = await world({ snapshots: false })
    w.host.ctx.provide('sessionSnapshots', {
      ...createSessionSnapshots(w.host.ctx),
      release: () => Promise.resolve({ ok: false as const, code: 'git-failed', detail: 'ref locked' }),
    })
    const id = await w.checkpoint('One')
    const warn = vi.spyOn(w.host.ctx.logger, 'warn')
    expect(await w.host.act(w.actor, 'deleteCheckpoint', { id })).toMatchObject({ ok: true })
    expect(w.all()).toEqual([])
    await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain('git-failed ref locked') })
  })

  it('records the member who started a Session that was opened in a folder', async () => {
    const w = await world()
    Object.assign(w.host.ctx.get('agents') as object, { create: () => Promise.resolve() })
    const noted = vi.spyOn(w.host.ctx.spaceRoot, 'noteSessionStarter')
    expect(await w.host.act(w.actor, 'createSession', { agent: 'scout', title: 'In folder', cwd: w.cwd })).toMatchObject({ ok: true })
    expect(noted).toHaveBeenCalledWith(w.host.space.id, expect.stringMatching(/^ses-/u), w.host.owner)
  })

  it('runs one of two simultaneous reverts', async () => {
    const w = await world()
    const first = await w.checkpoint('One')
    writeFileSync(join(w.cwd, 'f'), 'two')
    const results = await Promise.all([
      w.host.act(w.actor, 'requestRevert', { checkpoint: first }),
      w.host.act(w.actor, 'requestRevert', { checkpoint: first }),
    ])
    expect(results.filter(result => result.ok)).toHaveLength(1)
    expect(w.all()).toHaveLength(2)
    expect(file(w.cwd)).toBe('one')
  })
})

describe('deleting a checkpoint that holds files', () => {
  const refused = { ok: false, reason: { key: 'checkpoint.managers-only' } }
  const make = async () => {
    const w = await world()
    await w.host.ctx.spaceRoot.bindSession(w.host.space.id, 'prod')
    const member = w.host.human(w.host.member)
    return { w, member }
  }

  it('refuses another member and an agent of another Session, and keeps the snapshot', async () => {
    const { w, member } = await make()
    const id = await w.checkpoint('One')
    const release = vi.spyOn(w.host.ctx.get('sessionSnapshots')!, 'release')
    expect(await w.host.act(member, 'deleteCheckpoint', { id })).toMatchObject(refused)
    expect(await w.host.act(w.host.agent('scout'), 'deleteCheckpoint', { id })).toMatchObject(refused)
    w.initiator.current = fakeAgent('idle', 'elsewhere').agent
    expect(await w.host.act(w.host.agent('scout'), 'deleteCheckpoint', { id })).toMatchObject(refused)
    w.initiator.current = undefined
    expect(release).not.toHaveBeenCalled()
    expect(w.get(id)?.['snapshot']).toBeDefined()
  })

  it('lets the starter, an owner, and the agent of the Session delete', async () => {
    const { w, member } = await make()
    await w.host.ctx.spaceRoot.noteSessionStarter(w.host.space.id, 'prod', w.host.member)
    expect(await w.host.act(member, 'deleteCheckpoint', { id: await w.checkpoint('One') })).toMatchObject({ ok: true })
    expect(await w.host.act(w.actor, 'deleteCheckpoint', { id: await w.checkpoint('Two') })).toMatchObject({ ok: true })
    const id = await w.checkpoint('Three')
    w.initiator.current = fakeAgent('idle').agent
    expect(await w.host.act(w.host.agent('scout'), 'deleteCheckpoint', { id })).toMatchObject({ ok: true })
    w.initiator.current = undefined
    expect(w.all()).toEqual([])
  })

  it('lets a member who may not delete it otherwise undo their own creation', async () => {
    const { w, member } = await make()
    const created = await w.host.act(member, 'createCheckpoint', { session: w.session, title: 'Mine' })
    const { undo, value } = { undo: (created as { undo: { id: string } }).undo.id, value: (created as { value: string }).value }
    expect(await w.host.act(member, 'deleteCheckpoint', { id: value })).toMatchObject(refused)
    expect(await w.host.domain.undo(undo, member)).toMatchObject({ ok: true })
    expect(w.all()).toEqual([])
  })
})
