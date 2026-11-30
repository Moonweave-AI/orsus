import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

describe('session and checkpoint kinds', () => {
  it('creates, renames, closes and reopens a session with inverses', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', project: 'p1', task: 't1', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    expect(host.domain.get('session', id as never, actor)).toMatchObject({ title: 'Research', agent: 'scout', status: 'idle', project: 'p1', task: 't1', sessionId: 'sess-1' })
    expect(host.domain.get('session', id as never, host.human(host.stranger, host.other.id))).toBeUndefined()
    const renamed = await host.act(actor, 'renameSession', { id, title: 'Deep research' })
    await host.domain.undo((renamed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('session', id as never, actor)?.['title']).toBe('Research')
    const closed = await host.act(actor, 'closeSession', { id })
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('closed')
    expect(await host.act(actor, 'closeSession', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'session.already-closed' } })
    await host.domain.undo((closed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('idle')
    expect(await host.act(actor, 'reopenSession', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'session.not-closed' } })
    await host.act(actor, 'closeSession', { id })
    expect((await host.act(actor, 'reopenSession', { id })).ok).toBe(true)
    expect(await host.act(actor, 'renameSession', { id: 'missing', title: 'x' })).toMatchObject({ ok: false, reason: { key: 'session.not-found' } })
    expect(await host.act(actor, 'createSession', { agent: host.member, title: 'x' })).toMatchObject({ ok: false, reason: { key: 'session.needs-agent' } })
  })

  it('derives waiting from an open request of the session and lists by agent', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    await host.act(actor, 'createSession', { agent: 'maker', title: 'Build' })
    await host.inbox.post({ kind: 'approval', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Run', body: '', toolCall: { sessionId: 'sess-1' as never, toolName: 'bash' } })
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('waiting')
    expect(host.domain.get('session', id as never, host.agent('scout'))?.['status']).toBe('idle')
    expect(host.domain.query('session', { where: { agent: 'scout' } }, actor).items).toHaveLength(1)
    expect(host.domain.query('session', {}, actor).items).toHaveLength(2)
  })

  it('closing a session revokes its session-scoped allowances', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'session' })
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })
    await host.act(actor, 'closeSession', { id })
    expect(host.allowances.records.map(record => record.revokedBy)).toEqual([host.owner, undefined])
  })

  it('creates, branches, deletes, reverts and reopens checkpoints', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'Research' }) as { value: string }).value
    const first = await host.act(actor, 'createCheckpoint', { session, title: 'Before' })
    const cp = (first as { value: string }).value
    expect(host.domain.get('checkpoint', cp as never, actor)).toMatchObject({ session, title: 'Before', kind: 'checkpoint', status: 'open', by: host.owner })
    const branch = await host.act(actor, 'createCheckpoint', { session, branch: true, from: cp })
    const branchId = (branch as { value: string }).value
    expect(host.domain.get('checkpoint', branchId as never, actor)).toMatchObject({ kind: 'branch', from: cp, title: '' })
    expect(host.domain.query('checkpoint', { where: { session } }, actor).items).toHaveLength(2)
    expect(host.domain.query('checkpoint', {}, actor).items).toHaveLength(2)
    expect(host.domain.get('checkpoint', cp as never, host.human(host.stranger, host.other.id))).toBeUndefined()
    await host.domain.undo((branch as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('checkpoint', branchId as never, actor)).toBeUndefined()

    const revert = await host.act(actor, 'requestRevert', { checkpoint: cp })
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('reverted')
    expect(await host.act(actor, 'requestRevert', { checkpoint: cp })).toMatchObject({ ok: false, reason: { key: 'checkpoint.not-revertible' } })
    await host.domain.undo((revert as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('open')
    expect(await host.act(actor, 'createCheckpoint', { session, from: 'missing' })).toMatchObject({ ok: false, reason: { key: 'checkpoint.not-found' } })
    expect(await host.act(actor, 'createCheckpoint', { session: 'missing' })).toMatchObject({ ok: false, reason: { key: 'session.not-found' } })
  })

  it('asks before an agent reverts a session', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'Research' }) as { value: string }).value
    const cp = (await host.act(actor, 'createCheckpoint', { session }) as { value: string }).value
    const asked = await host.act(host.agent('scout'), 'requestRevert', { checkpoint: cp })
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('open')
  })
})
