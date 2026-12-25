/** The checkpoint a Session saves before its first turn, over a real temporary Git repository. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionSnapshots, type SessionSnapshots } from '@moonweaveai/orsus-experimental-client-ui-session-workbench'
import SubprocessLocal from '@moonweaveai/orsus-subprocess-local'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { workspaceCommsSpec } from '../src/schema.ts'
import { registerStartCheckpoints, startCheckpointId } from '../src/start-checkpoint.ts'
import { setup } from './harness.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function folder(git = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-comms-start-')))
  tempDirs.push(root)
  if (git) execFileSync('git', ['init', '-q'], { cwd: root })
  writeFileSync(join(root, 'f'), 'one')
  return root
}

const refs = (root: string): string[] =>
  execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/orsus'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)

/** A host with real snapshots, driven through the Agent and tool events the plugin observes. */
async function world(cwds: Record<string, string | undefined>, options: {
  config?: NonNullable<Parameters<typeof setup>[0]>['config']
  snapshots?: ((real: SessionSnapshots) => SessionSnapshots) | 'absent'
} = {}) {
  const host = await setup(options.config === undefined ? {} : { config: options.config })
  await host.ctx.plugin(SubprocessLocal)
  host.ctx.provide('sessions', {
    get: (id: string) => id in cwds ? { header: cwds[id] === undefined ? {} : { cwd: cwds[id] } } : undefined,
  } as never)
  if (options.snapshots !== 'absent') {
    const real = createSessionSnapshots(host.ctx)
    host.ctx.provide('sessionSnapshots', options.snapshots?.(real) ?? real)
  }
  const bus = host.ctx as object as {
    serial(name: string, payload: unknown): Promise<unknown>
    waterfall(name: string, payload: unknown, next: () => Promise<unknown>): Promise<unknown>
  }
  const agent = (id: string, origin?: string) =>
    ({ id, session: { id, header: origin === undefined ? {} : { origin }, snapshotEvents: () => [] } })
  const created = (id: string, source: string) => bus.serial('agent/created', { agent: agent(id), source })
  /** Run the first step of a Session and then one tool call, which waits for the capture. */
  const start = async (id: string, turn = 1, origin?: string) => {
    const subject = agent(id, origin)
    await bus.waterfall('agent/pre-step', { agent: subject, turn }, () => Promise.resolve(undefined))
    await bus.waterfall('tools/execute', { agent: subject }, () => Promise.resolve(undefined))
  }
  const actor = host.human(host.owner)
  const get = (id: string) => host.domain.get('checkpoint', startCheckpointId(id) as never, actor)
  return { host, actor, created, start, get }
}

describe('start checkpoint', () => {
  it('saves the files before the first tool runs, once, and restores them', async () => {
    const root = folder()
    const w = await world({ prod: root })
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
    await w.start('prod')
    expect(w.get('prod')).toMatchObject({ auto: true, title: '', status: 'open', snapshot: expect.any(String) as string })
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe(status)
    writeFileSync(join(root, 'f'), 'two')
    await w.start('prod')
    await w.start('prod', 2)
    expect(refs(root)).toHaveLength(1)
    expect(await w.host.act(w.actor, 'requestRevert', { checkpoint: startCheckpointId('prod') })).toMatchObject({ ok: true })
    expect(readFileSync(join(root, 'f'), 'utf8')).toBe('one')
    // The files the restore replaced stay reachable, named after the start and outside the automatic clean-up.
    const [backup] = w.host.domain.query('checkpoint', {}, w.actor).items.filter(item => item['replacedBy'] === 'revert')
    expect(backup).toMatchObject({ title: '', ofStart: true, from: startCheckpointId('prod') })
    expect(backup?.['auto']).toBeUndefined()
  })

  it('saves for a fork at its first turn and leaves resumed Sessions and subagents alone', async () => {
    const root = folder()
    const w = await world({ fork: root, old: root, child: root })
    await w.created('fork', 'startup')
    await w.created('old', 'resume')
    await w.start('fork', 4)
    await w.start('old', 4)
    await w.start('child', 1, 'subagent')
    expect(w.get('fork')).toMatchObject({ snapshot: expect.any(String) as string })
    expect(w.get('old')).toBeUndefined()
    expect(w.get('child')).toBeUndefined()
  })

  it('records why nothing was saved', async () => {
    const big = folder()
    writeFileSync(join(big, 'g'), 'two')
    const w = await world(
      { plain: folder(false), none: undefined, big }, { config: { startCheckpointMaxFiles: 1 } })
    for (const id of ['plain', 'none', 'big']) await w.start(id)
    expect(w.get('plain')).toMatchObject({ failure: { code: 'not-a-git-repository' } })
    expect(w.get('none')).toMatchObject({ failure: { code: 'no-workspace' } })
    expect(w.get('big')).toMatchObject({ failure: { code: 'too-large' } })
    expect(w.get('big')?.['snapshot']).toBeUndefined()

    const bytes = await world({ big }, { config: { startCheckpointMaxBytes: 4 } })
    await bytes.start('big')
    expect(bytes.get('big')).toMatchObject({ failure: { code: 'too-large' } })

    const absent = await world({ plain: big }, { snapshots: 'absent' })
    await absent.start('plain')
    expect(absent.get('plain')).toMatchObject({ failure: { code: 'snapshots-unavailable' } })
  })

  it('cancels a capture at its time limit, lets the tool run, and writes no ref', async () => {
    const root = folder()
    const w = await world({ prod: root }, {
      config: { startCheckpointTimeoutMs: 1 },
      snapshots: real => ({ ...real, capture: (id, limits) => new Promise((resolve) => {
        setTimeout(() => { void real.capture(id, limits).then(resolve) }, 20)
      }) }),
    })
    await w.start('prod')
    expect(w.get('prod')).toMatchObject({ failure: { code: 'timed-out' } })
    await vi.waitFor(() => { expect(refs(root)).toHaveLength(0) })
  })

  it('removes only automatic checkpoints beyond the limit, with their refs', async () => {
    const root = folder()
    const w = await world({ a: root, b: root }, { config: { startCheckpointKeep: 1 } })
    await w.host.act(w.actor, 'createSession', { agent: 'scout', title: 'Work', sessionId: 'a' })
    const session = w.host.domain.query('session', {}, w.actor).items[0]!.id
    await w.host.act(w.actor, 'createCheckpoint', { session })
    await w.start('a')
    await w.host.clock.advance(1000)
    await w.start('b')
    await vi.waitFor(() => { expect(w.get('a')).toBeUndefined() })
    expect(w.get('b')).toBeDefined()
    // The member's own checkpoint and the newest automatic one remain.
    await vi.waitFor(() => { expect(refs(root)).toHaveLength(2) })
  })

  it('logs a capture that breaks and a Git ref that clean-up could not delete, and lets tools run', async () => {
    const root = folder()
    let broken = true
    const w = await world({ a: root, b: root, c: root }, {
      config: { startCheckpointKeep: 1 },
      snapshots: real => ({
        ...real,
        capture: (id, limits) => broken ? Promise.reject(new Error('disk gone')) : real.capture(id, limits),
        release: () => Promise.resolve({ ok: false, code: 'git-failed', detail: 'ref locked' }),
      }),
    })
    const warn = vi.spyOn(w.host.ctx.logger, 'warn')
    await w.start('a')
    expect(warn.mock.calls.flat().join(' ')).toContain('start checkpoint of a failed: Error: disk gone')
    broken = false
    await w.host.clock.advance(1000)
    await w.start('b')
    await w.host.clock.advance(1000)
    await w.start('c')
    await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain('start checkpoint of b left its Git ref: git-failed ref locked') })
    expect(w.get('b')).toBeUndefined()
  })

  it('removes an old automatic record that names only its work session and holds no files', async () => {
    const root = folder()
    const w = await world({ a: root })
    const table = w.host.ctx.storageDomain.get(workspaceCommsSpec.name)!.table('checkpoint')
    await table.put('old', {
      id: 'old', spaceId: w.host.space.id, session: 'ws', title: '', at: 0, kind: 'checkpoint', status: 'open', by: 'system', auto: true,
    })
    await w.start('a')
    await vi.waitFor(() => { expect(table.get('old')).toBeUndefined() })
  })

  it('ends a capture in progress when the Host stops, and lets a tool call without an Agent through', async () => {
    const root = folder()
    let started = false
    const w = await world({ a: root }, {
      config: { startCheckpointTimeoutMs: 60_000 },
      snapshots: real => ({ ...real, capture: () => { started = true; return new Promise(() => {}) } }),
    })
    const bus = w.host.ctx as object as { waterfall(name: string, payload: unknown, next: () => Promise<string>): Promise<string> }
    await expect(bus.waterfall('tools/execute', {}, () => Promise.resolve('ran'))).resolves.toBe('ran')
    const running = w.start('a')
    await vi.waitFor(() => { expect(started).toBe(true) })
    await w.host.ctx.fiber.dispose()
    await running
  })

  it('logs an interrupted record that could not be closed', async () => {
    const rows = new Map([['cp', { id: 'cp', failure: { code: 'saving', detail: '' } }], ['done', { id: 'done' }]])
    const warnings: string[] = []
    const comms = { domain: { table: () => ({ entries: () => rows.entries(), put: () => Promise.reject(new Error('read-only')) }) } }
    const host = { get: () => undefined, logger: { warn: (text: string) => { warnings.push(text) } }, on: () => () => {} }
    const dispose = registerStartCheckpoints(host as never, comms as never, {
      startCheckpointTimeoutMs: 1000, startCheckpointMaxFiles: 10, startCheckpointMaxBytes: 1000,
      startCheckpointKeep: 10, startCheckpointKeepDays: 1,
    })
    await vi.waitFor(() => { expect(warnings).toEqual([expect.stringContaining('could not close an interrupted start checkpoint')]) })
    await dispose()
  })

  it('closes a save that a Host restart interrupted', async () => {
    const rows = new Map([['cp', { id: 'cp', failure: { code: 'saving', detail: '' } }]])
    const comms = { domain: { table: () => ({
      entries: () => rows.entries(),
      put: (id: string, row: never) => { rows.set(id, row); return Promise.resolve() },
    }) } }
    const host = { get: () => undefined, logger: { warn: () => {} }, on: () => () => {} }
    const dispose = registerStartCheckpoints(host as never, comms as never, {
      startCheckpointTimeoutMs: 1000, startCheckpointMaxFiles: 10, startCheckpointMaxBytes: 1000,
      startCheckpointKeep: 10, startCheckpointKeepDays: 1,
    })
    await vi.waitFor(() => { expect(rows.get('cp')?.failure.code).toBe('interrupted') })
    await dispose()
  })
})
