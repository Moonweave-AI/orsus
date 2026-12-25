import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

describe('allowance kind', () => {
  it('grants an allowance to a member and revokes it, with undo of the grant', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const granted = await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'session' })
    const id = (granted as { value: string }).value
    expect(host.domain.get('allowance', id as never, actor)).toMatchObject({ agent: 'scout', capability: 'run-code', scope: 'session', by: host.owner, status: 'active', uses: 0, session: 'sess-1' })
    expect(host.domain.get('allowance', id as never, host.human(host.stranger, host.other.id))).toBeUndefined()
    await host.domain.undo((granted as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('allowance', id as never, actor)?.['status']).toBe('revoked')
    expect(await host.act(actor, 'revokeAllowance', { id })).toMatchObject({ ok: false, reason: { key: 'allowance.not-active' } })
    const hour = await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour', session: 'unknown-session' })
    const hourId = (hour as { value: string }).value
    expect(host.domain.get('allowance', hourId as never, actor)).toMatchObject({ scope: 'hour', expiresAt: host.allowances.now + 3_600_000 })
    expect((await host.act(actor, 'revokeAllowance', { id: hourId })).ok).toBe(true)
    expect(await host.act(actor, 'revokeAllowance', { id: 'missing' })).toMatchObject({ ok: false, reason: { key: 'allowance.not-found' } })
  })

  it('lists by agent and status and refuses the invalid grants', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    expect(await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'session' })).toMatchObject({ ok: false, reason: { key: 'allowance.needs-session' } })
    expect(await host.act(actor, 'grantAllowance', { agent: host.member, capability: 'run-code', scope: 'hour' })).toMatchObject({ ok: false, reason: { key: 'allowance.needs-agent' } })
    expect(await host.act(host.agent('scout'), 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })).toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'allowance.grant-by-agent' } })
    host.allowances.failGrant = true
    expect(await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'autonomy.allowance-invalid' } })
    host.allowances.failGrant = false
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })
    await host.act(actor, 'grantAllowance', { agent: 'maker', capability: 'run-code', scope: 'hour' })
    expect(host.domain.query('allowance', {}, actor).items).toHaveLength(2)
    expect(host.domain.query('allowance', { where: { agent: 'maker' } }, actor).items).toHaveLength(1)
    expect(host.domain.query('allowance', { where: { status: 'revoked' } }, actor).items).toHaveLength(0)
    host.allowances.now += 3_600_001
    expect(host.domain.query('allowance', { where: { status: 'expired' } }, actor).items).toHaveLength(2)
  })

  it('shows a used one-time allowance as ended', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const record = await host.allowances.grant({ scope: 'once', residentId: 'scout' as never, toolName: 'bash', grantedBy: host.owner, approvalRef: 'item-1' })
    await host.allowances.use({ residentId: 'scout', sessionId: 's', toolName: 'bash' })
    expect(host.domain.get('allowance', record.id as never, actor)).toMatchObject({ status: 'ended', uses: 1 })
  })

  it('runs a capability at once under an allowance, otherwise asks, and stores the allowance chosen on approval', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const asked = await host.act(host.agent('scout'), 'useCapability', { capability: 'run-code', label: 'Run a script' })
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    const human = await host.act(actor, 'useCapability', { capability: 'run-code', label: 'Run a script' })
    expect(human.ok).toBe(true)
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'session' })
    const covered = await host.act(host.agent('scout'), 'useCapability', { capability: 'run-code', label: 'Run a script' })
    expect(covered.ok).toBe(true)
    expect(host.allowances.records[0]?.uses).toBe(1)
    const noSession = await host.act(host.agent('maker'), 'useCapability', { capability: 'run-code', label: 'Run' })
    expect(noSession).toMatchObject({ ok: false, status: 'pending' })
    const named = await host.act(host.agent('scout'), 'useCapability', { capability: 'run-code', label: 'Run', session: 'sess-1' })
    expect(named.ok).toBe(true)
  })

  it('grants the session or hour allowance an approval chose and nothing for once', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const first = await host.act(host.agent('scout'), 'useCapability', { capability: 'plugin-write', label: 'Write plugin' })
    const itemId = (first as { itemId: string }).itemId
    const index = host.inbox.items.findIndex(item => item.id === itemId)
    await host.inbox.decide(itemId, 'approved', host.ref(host.owner), undefined, undefined, 'session')
    await host.settle()
    expect(index).toBeGreaterThanOrEqual(0)
    expect(host.allowances.records).toHaveLength(1)
    expect(host.allowances.records[0]).toMatchObject({ scope: 'session', toolName: 'plugin-write', sessionId: 'sess-1', grantedBy: host.owner })

    const second = await host.act(host.agent('scout'), 'useCapability', { capability: 'widen-run', label: 'Widen' })
    await host.inbox.decide((second as { itemId: string }).itemId, 'approved', host.ref(host.owner), undefined, undefined, 'hour')
    await host.settle()
    expect(host.allowances.records[1]).toMatchObject({ scope: 'hour', toolName: 'widen-run' })

    const third = await host.act(host.agent('scout'), 'useCapability', { capability: 'terminal-input', label: 'Type' })
    await host.inbox.decide((third as { itemId: string }).itemId, 'approved', host.ref(host.owner), undefined, undefined, 'once')
    await host.settle()
    expect(host.allowances.records).toHaveLength(2)

    const fourth = await host.act(host.agent('scout'), 'useCapability', { capability: 'terminal-input', label: 'Type' })
    await host.inbox.decide((fourth as { itemId: string }).itemId, 'rejected', host.ref(host.owner))
    await host.settle()
    expect(host.allowances.records).toHaveLength(2)
  })

  it('stores no session-scoped allowance for an agent without a work session', async () => {
    const host = await setup()
    const asked = await host.act(host.agent('maker'), 'useCapability', { capability: 'run-code', label: 'Run' })
    await host.inbox.decide((asked as { itemId: string }).itemId, 'approved', host.ref(host.owner), undefined, undefined, 'session')
    await host.settle()
    expect(host.allowances.records).toHaveLength(0)
    const itemId = (asked as { itemId: string }).itemId
    const unstored = host.domain.get('inbox', itemId as never, host.human(host.owner))
    expect(unstored).toMatchObject({ allowanceNotStored: true, scope: 'session', status: 'allowed' })
    const announced = (id: string) =>
      host.changes.flatMap(change => change.patches).filter(patch => patch.kind === 'inbox' && patch.id === id)
    expect(announced(itemId).at(-1)?.rev).toBe(unstored?.rev)
    const hour = await host.act(host.agent('maker'), 'useCapability', { capability: 'run-code', label: 'Run' })
    await host.inbox.decide((hour as { itemId: string }).itemId, 'approved', host.ref(host.owner), undefined, undefined, 'hour')
    await host.settle()
    expect(host.allowances.records).toHaveLength(1)
    expect(host.domain.get('inbox', (hour as { itemId: string }).itemId as never, host.human(host.owner)))
      .not.toHaveProperty('allowanceNotStored')
    // The note is written after the decision was announced, so the item is announced once more than one without it.
    expect(announced(itemId)).toHaveLength(announced((hour as { itemId: string }).itemId).length + 1)
  })

  it('grants an hour allowance without a session even when the agent has an open one', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const created = await host.act(actor, 'createSession', { agent: 'scout', title: 'Work', sessionId: 'product-1' })
    expect(created.ok).toBe(true)
    const hour = await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })
    expect(hour.ok).toBe(true)
    expect(host.allowances.records[0]).toMatchObject({ scope: 'hour', sessionId: undefined })
  })

  it('refuses granting an allowance to an agent in another Space', async () => {
    const host = await setup()
    const foreign = await host.ctx.spaceRegistry.createSpace('Foreign')
    const foreignOwner = (await host.ctx.spaceRegistry.inviteMember(foreign.id, null, 'Foreign Owner', 'owner', 'pw-foreign-1')).principalId
    const res = await host.act({ kind: 'human', id: foreignOwner, spaceId: foreign.id }, 'grantAllowance', {
      agent: 'scout', capability: 'run-code', scope: 'hour',
    })
    expect(res).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'allowance.needs-agent' } })
  })

  it('stores label, supports undo on revokeAllowance, matches hour without a session, and derives deterministic sessionId from workSession.id', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const granted = await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', label: 'Run scripts', scope: 'hour' })
    expect(granted.ok).toBe(true)
    const id = (granted as { value: string }).value
    expect(host.domain.get('allowance', id as never, actor)).toMatchObject({ label: 'Run scripts', scope: 'hour' })

    // Hour allowance matches useCapability even when the agent has no work session.
    expect((await host.act(host.agent('scout'), 'useCapability', { capability: 'run-code', label: 'Run a script' })).ok).toBe(true)

    // Revoking an hour allowance offers an undo that re-grants it with its label.
    const revoked = await host.act(actor, 'revokeAllowance', { id })
    expect(revoked.ok).toBe(true)
    const undone = await host.domain.undo((revoked as { undo: { id: string } }).undo.id, actor)
    expect(undone.ok).toBe(true)
    const active = host.domain.query('allowance', { where: { agent: 'scout', status: 'active' } }, actor).items
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ label: 'Run scripts', scope: 'hour' })

    // Work session without a product sessionId derives deterministic SessionId from workSession.id.
    const workSession = await host.act(actor, 'createSession', { agent: 'maker', title: 'No product id' })
    const wsId = (workSession as { value: string }).value
    const sessGrant = await host.act(actor, 'grantAllowance', { agent: 'maker', capability: 'plugin-write', scope: 'session' })
    expect(sessGrant.ok).toBe(true)
    const sessAlId = (sessGrant as { value: string }).value
    expect(host.domain.get('allowance', sessAlId as never, actor)).toMatchObject({ session: wsId })
    expect((await host.act(host.agent('maker'), 'useCapability', { capability: 'plugin-write', label: 'Write' })).ok).toBe(true)
    const revSess = await host.act(actor, 'revokeAllowance', { id: sessAlId })
    expect((await host.domain.undo((revSess as { undo: { id: string } }).undo.id, actor)).ok).toBe(true)

    // Once-scoped allowance revoke has no inverse.
    const onceRec = await host.allowances.grant({ scope: 'once', residentId: 'maker' as never, toolName: 'bash', grantedBy: host.owner, approvalRef: 'once-1' })
    const revOnce = await host.act(actor, 'revokeAllowance', { id: onceRec.id })
    expect(revOnce.ok && (revOnce as { undo?: unknown }).undo === undefined).toBe(true)
  })
})
