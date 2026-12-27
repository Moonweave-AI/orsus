/** Stored allowances: grant, use, revoke, expiry, and the plugin's sweep. */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { createHumanInboxPlugin, Config as InboxConfig } from '@moonweaveai/orsus-experimental-human-inbox'
import { SessionId } from '@moonweaveai/orsus-session'
import { AutonomyAllowances } from '../src/allowances.ts'
import * as Autonomy from '../src/index.ts'
import { agentOf, boot, charter, ResidentId, residentView, type Host } from './harness.ts'

const ADA = ResidentId('ada')
const HOUR = 3_600_000

async function setup(config: Autonomy.ConfigInput = {}, media = new MemoryStorageMedia()): Promise<{ host: Host; session: SessionId }> {
  const host = await boot(config, [], 'native', undefined, media)
  const agent = agentOf('s1', host.ctx)
  host.bind(agent, charter())
  return { host, session: agent.session.id }
}

function request(session: SessionId, overrides: Partial<Autonomy.GrantAllowanceRequest> = {}): Autonomy.GrantAllowanceRequest {
  return { scope: 'session', residentId: ADA, sessionId: session, toolName: 'bash', grantedBy: 'alice', approvalRef: 'item-1', ...overrides }
}

function call(session: SessionId, args: unknown = {}, toolName = 'bash'): Autonomy.AllowanceCall {
  return { residentId: ADA, sessionId: session, toolName, arguments: args }
}

describe('grant', () => {
  it('stores a session allowance bound to its Session and announces it', async () => {
    const { host, session } = await setup()
    const changes: Autonomy.AllowanceChange[] = []
    host.ctx.on('autonomy/allowance-changed', (change) => { changes.push(change) })

    const record = await host.ctx.autonomyAllowances.grant(request(session))

    expect(record).toMatchObject({
      scope: 'session', residentId: ADA, sessionId: session, toolName: 'bash', matcher: { kind: 'any' },
      grantedBy: 'alice', approvalRef: 'item-1', uses: 0, expiresAt: host.clock.now().getTime() + 480 * 60_000,
    })
    expect(record.usesLeft).toBeUndefined()
    expect(host.ctx.autonomyAllowances.get(record.id)).toEqual(record)
    expect(changes).toEqual([{ kind: 'granted', allowance: record }])
  })

  it('stores an hour allowance for the whole resident and a once allowance with one use', async () => {
    const { host, session } = await setup()
    const hour = await host.ctx.autonomyAllowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    const once = await host.ctx.autonomyAllowances.grant(request(session, { scope: 'once' }))
    expect(hour.expiresAt - hour.createdAt).toBe(HOUR)
    expect(hour.sessionId).toBeUndefined()
    expect(once.usesLeft).toBe(1)
  })

  it('spends a once allowance without a Session on exactly one call of any Session', async () => {
    const { host } = await setup()
    const allowances = host.ctx.autonomyAllowances
    const once = await allowances.grant(request(SessionId('x'), { scope: 'once', sessionId: undefined }))
    expect(once.sessionId).toBeUndefined()
    expect(await allowances.use(call(SessionId('later')))).toMatchObject({ id: once.id, usesLeft: 0 })
    expect(await allowances.use(call(SessionId('later')))).toBeUndefined()
  })

  it('stores an allowance without a grantor when no member can be named', async () => {
    const { host, session } = await setup()
    const record = await host.ctx.autonomyAllowances.grant(request(session, { grantedBy: undefined }))
    expect(record).not.toHaveProperty('grantedBy')
    expect(host.ctx.autonomyAllowances.get(record.id)).toEqual(record)
  })

  it('stores an always allowance for the whole resident across sessions and allows bash/sensitive classes', async () => {
    const { host, session } = await setup()
    const always = await host.ctx.autonomyAllowances.grant(request(session, {
      scope: 'always', sessionId: undefined, toolName: 'bash', actionClass: 'merge-deploy',
    }))
    expect(always.scope).toBe('always')
    expect(always.sessionId).toBeUndefined()
    expect(await host.ctx.autonomyAllowances.use(call(SessionId('other-session'), { command: 'ls' }, 'bash'))).toBeDefined()

    const sensitive = await host.ctx.autonomyAllowances.grant(request(session, {
      scope: 'session', toolName: 'mail', actionClass: 'external-send',
    }))
    expect(sensitive.scope).toBe('session')
    expect(await host.ctx.autonomyAllowances.use(call(session, { to: 'a@b.c' }, 'mail'))).toBeDefined()
  })

  it.each([
    ['an hour allowance with a Session', (session: SessionId) => request(session, { scope: 'hour' }), /covers every Session/u],
    ['an always allowance with a Session', (session: SessionId) => request(session, { scope: 'always' }), /covers every Session/u],
    ['a session allowance without a Session', () => request(SessionId('x'), { sessionId: undefined }), /needs the Session/u],
    ['a Session of another resident', () => request(SessionId('other')), /not bound/u],
    ['an unknown resident', (session: SessionId) => request(session, { residentId: ResidentId('nobody') }), /missing or archived/u],
    ['an empty tool name', (session: SessionId) => request(session, { toolName: '' }), /tool name is empty/u],
  ])('refuses %s', async (_name, build, message) => {
    const { host, session } = await setup()
    const failure = await host.ctx.autonomyAllowances.grant(build(session)).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Autonomy.AllowanceInvalid)
    expect(String(failure)).toMatch(message)
    expect(host.ctx.autonomyAllowances.list({ includeEnded: true })).toEqual([])
  })

  it('refuses an archived resident', async () => {
    const { host, session } = await setup()
    host.owners.residents.set(ADA, residentView('ada', 'archived'))
    await expect(host.ctx.autonomyAllowances.grant(request(session))).rejects.toBeInstanceOf(Autonomy.AllowanceInvalid)
  })
})

describe('endSession', () => {
  it('expires the Session allowances of one Session and keeps standing ones', async () => {
    const { host, session } = await setup()
    const allowances = host.ctx.autonomyAllowances as AutonomyAllowances
    const held = await allowances.grant(request(session))
    const hour = await allowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    await allowances.endSession(session)
    expect(allowances.get(held.id)?.expiredAt).toBeDefined()
    expect(allowances.get(hour.id)?.expiredAt).toBeUndefined()
  })

  it('downgrades a late draft approval from an earlier job to once instead of granting a session allowance to the new job', async () => {
    const inboxClock = createFakeClock(new Date('2026-11-10T09:00:00.000Z'))
    const host = await boot({ fallbackApprovers: ['alice'] }, [], 'native', async (ctx) => {
      await mountMemoryStorageDomain(ctx, {})
      await ctx.plugin(createHumanInboxPlugin({ clock: inboxClock }), InboxConfig({}))
    })
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, charter())
    const session = agent.session.id
    const item = await host.ctx.humanInbox.post({
      kind: 'draft',
      to: ['alice'],
      from: { kind: 'agent', resident: ADA },
      title: 'Draft: mail',
      body: 'send digest',
      basis: { trigger: `session ${session}` },
      toolCall: { sessionId: session, toolName: 'mail', arguments: '{"to":"a"}' },
    })
    await inboxClock.advance(1000)
    host.ctx.sessions.get(session)!.append('session/grants-ended', {}, { ignorable: true })
    await host.ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: 'alice' }, undefined, undefined, 'session')
    await vi.waitFor(() => {
      expect(host.ctx.autonomyAllowances.list()).toHaveLength(1)
    })
    expect(host.ctx.autonomyAllowances.list()[0]?.scope).toBe('once')
  })
})

describe('use', () => {
  it('covers repeated calls of a session allowance in its own Session only', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const granted = await allowances.grant(request(session))
    const changes: Autonomy.AllowanceChange[] = []
    host.ctx.on('autonomy/allowance-changed', (change) => { changes.push(change) })

    expect((await allowances.use(call(session)))?.uses).toBe(1)
    expect((await allowances.use(call(session)))?.uses).toBe(2)
    expect(await allowances.use(call(SessionId('s2')))).toBeUndefined()
    expect(await allowances.use(call(session, {}, 'write'))).toBeUndefined()
    expect(await allowances.use({ ...call(session), residentId: ResidentId('bob') })).toBeUndefined()
    expect(allowances.get(granted.id)).toMatchObject({ uses: 2, lastUsedAt: host.clock.now().getTime() })
    expect(changes.map(change => change.kind)).toEqual(['used', 'used'])
  })

  it('spends a once allowance exactly once, even for concurrent calls', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const once = await allowances.grant(request(session, { scope: 'once' }))
    const results = await Promise.all([allowances.use(call(session)), allowances.use(call(session))])
    expect(results.filter(result => result !== undefined)).toHaveLength(1)
    expect(allowances.statusOf(allowances.get(once.id)!)).toBe('used')
    expect(allowances.list()).toEqual([])
    expect(allowances.list({ includeEnded: true })).toHaveLength(1)
  })

  it('applies the argument and operation matchers', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const sha256 = createHash('sha256').update(JSON.stringify({ command: 'ls' })).digest('hex')
    await allowances.grant(request(session, { matcher: { kind: 'arguments', sha256 } }))
    await allowances.grant(request(session, { toolName: 'canti_team_apply', matcher: { kind: 'operation', field: 'operation', value: 'create' } }))

    expect(await allowances.use(call(session, { command: 'rm' }))).toBeUndefined()
    expect(await allowances.use(call(session, { command: 'ls' }))).toBeDefined()
    expect(await allowances.use(call(session, undefined))).toBeUndefined()
    expect(await allowances.use(call(session, { operation: 'archive' }, 'canti_team_apply'))).toBeUndefined()
    expect(await allowances.use(call(session, 'create', 'canti_team_apply'))).toBeUndefined()
    expect(await allowances.use(call(session, { operation: 'create' }, 'canti_team_apply'))).toBeDefined()
  })

  it('prefers the earliest matching allowance', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const first = await allowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    await host.clock.advance(1000)
    await allowances.grant(request(session))
    expect((await allowances.use(call(session)))?.id).toBe(first.id)
  })

  it('stops covering calls when the lifetime passes', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    await allowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    await host.clock.advance(HOUR - 1)
    expect(await allowances.use(call(session))).toBeDefined()
    await host.clock.advance(1)
    expect(await allowances.use(call(session))).toBeUndefined()
  })
})

describe('revoke', () => {
  it('ends one allowance, records who revoked it, and repeats harmlessly', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const granted = await allowances.grant(request(session))
    const changes: Autonomy.AllowanceChange[] = []
    host.ctx.on('autonomy/allowance-changed', (change) => { changes.push(change) })

    const revoked = await allowances.revoke(granted.id, 'bob')
    expect(revoked).toMatchObject({ revokedBy: 'bob', revokedAt: host.clock.now().getTime() })
    expect(await allowances.revoke(granted.id, 'carol')).toEqual(revoked)
    expect(allowances.statusOf(revoked)).toBe('revoked')
    expect(await allowances.use(call(session))).toBeUndefined()
    expect(changes.map(change => change.kind)).toEqual(['revoked'])
  })

  it('refuses an unknown id', async () => {
    const { host } = await setup()
    await expect(host.ctx.autonomyAllowances.revoke(Autonomy.AllowanceId('nope'), 'bob')).rejects.toBeInstanceOf(Autonomy.AllowanceNotFound)
  })

  it('revokes every active allowance of a retiring resident and leaves others alone', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const other = agentOf('s2', host.ctx)
    host.bind(other, charter({}, 'bob'))
    await allowances.grant(request(session))
    await allowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    const keep = await allowances.grant({ ...request(other.session.id), residentId: ResidentId('bob') })
    const ended = await allowances.grant(request(session, { scope: 'once' }))
    await allowances.revoke(ended.id, 'bob')

    const revoked = await allowances.revokeResident(ADA)

    expect(revoked).toHaveLength(2)
    expect(revoked.every(record => record.revokedBy === 'system')).toBe(true)
    expect(allowances.list().map(record => record.id)).toEqual([keep.id])
    expect(await allowances.revokeResident(ADA)).toEqual([])
  })
})

describe('list and sweep', () => {
  it('lists active allowances newest first, per resident, and ended ones on request', async () => {
    const { host, session } = await setup()
    const { autonomyAllowances: allowances } = host.ctx
    const old = await allowances.grant(request(session, { toolName: 'a' }))
    await host.clock.advance(5)
    const recent = await allowances.grant(request(session, { toolName: 'b' }))
    expect(allowances.list().map(record => record.id)).toEqual([recent.id, old.id])
    expect(allowances.list({ residentId: ResidentId('bob') })).toEqual([])
    await allowances.revoke(old.id, 'bob')
    expect(allowances.list().map(record => record.id)).toEqual([recent.id])
    expect(allowances.list({ includeEnded: true, residentId: ADA })).toHaveLength(2)
  })

  it('marks expiry on the plugin sweep, announces it once, and deletes ended records after the retention period', async () => {
    const { host, session } = await setup({ allowanceSweepSeconds: 10, allowanceRetentionDays: 1 })
    const { autonomyAllowances: allowances } = host.ctx
    const hour = await allowances.grant(request(session, { scope: 'hour', sessionId: undefined }))
    const revoked = await allowances.grant(request(session))
    await allowances.revoke(revoked.id, 'bob')
    const changes: Autonomy.AllowanceChange[] = []
    host.ctx.on('autonomy/allowance-changed', (change) => { changes.push(change) })

    await host.clock.advance(HOUR + 10_000)
    expect(allowances.get(hour.id)).toMatchObject({ expiredAt: expect.any(Number) as number })
    expect(allowances.statusOf(allowances.get(hour.id)!)).toBe('expired')
    expect(changes.filter(change => change.kind === 'expired')).toHaveLength(1)
    await host.clock.advance(60_000)
    expect(changes.filter(change => change.kind === 'expired')).toHaveLength(1)

    await host.clock.advance(86_400_000)
    expect(allowances.list({ includeEnded: true })).toEqual([])
  })

  it('keeps a spent once allowance until the retention period passes', async () => {
    const { host, session } = await setup({ allowanceRetentionDays: 1 })
    const { autonomyAllowances: allowances } = host.ctx
    await allowances.grant(request(session, { scope: 'once' }))
    await allowances.use(call(session))
    expect(await allowances.sweep()).toEqual([])
    expect(allowances.list({ includeEnded: true })).toHaveLength(1)
    await host.clock.advance(86_400_001)
    await allowances.sweep()
    expect(allowances.list({ includeEnded: true })).toEqual([])
  })

  it('logs a failed sweep and keeps sweeping', async () => {
    const { host } = await setup({ allowanceSweepSeconds: 10 })
    const warnings: string[] = []
    host.ctx.logger.warn = (message: unknown) => { warnings.push(String(message)) }
    await host.ctx.autonomyAllowances.sweep()
    // Dispose the store so the next timer tick fails, as it would during unload.
    await (host.ctx.autonomyAllowances as Autonomy.AutonomyAllowances).dispose()
    await host.clock.advance(10_000)
    expect(warnings.join('\n')).toContain('allowance sweep failed')
  })
})

describe('durability and closing', () => {
  it('keeps allowances across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await setup({}, media)
    const granted = await first.host.ctx.autonomyAllowances.grant(request(first.session))
    await first.host.ctx.fiber.dispose()

    const second = await setup({}, media)
    expect(second.host.ctx.autonomyAllowances.get(granted.id)).toEqual(granted)
  })

  it('refuses writes after the plugin unloads', async () => {
    const { host, session } = await setup()
    const store = host.ctx.autonomyAllowances
    await (store as Autonomy.AutonomyAllowances).dispose()
    await expect(store.grant(request(session))).rejects.toBeInstanceOf(Autonomy.AllowanceClosed)
    await expect(store.use(call(session))).rejects.toBeInstanceOf(Autonomy.AllowanceClosed)
  })

  it('rejects a stored record that fails validation at open', () => {
    expect(Autonomy.allowanceSchema.safeParse({ id: 'a' }).success).toBe(false)
  })
})

describe('matcherCovers', () => {
  it('hashes absent arguments as null and refuses an unknown matcher kind', () => {
    const sha256 = createHash('sha256').update('null').digest('hex')
    expect(Autonomy.matcherCovers({ kind: 'arguments', sha256 }, undefined)).toBe(true)
    expect(() => Autonomy.matcherCovers({ kind: 'bogus' } as never, {})).toThrow(TypeError)
  })
})

describe('dispose', () => {
  it('rejects a change that was queued before the store closed', async () => {
    const { host, session } = await setup()
    const store = host.ctx.autonomyAllowances as Autonomy.AutonomyAllowances
    const pending = store.grant(request(session))
    const closing = store.dispose()
    await expect(pending).rejects.toBeInstanceOf(Autonomy.AllowanceClosed)
    await closing
  })
})
