/** The gate consults allowances before asking, creates them from a decision scope, and applies `always` to the charter. */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SessionSeq } from '@moonweaveai/orsus-session'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/orsus-user-approval'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { AUTONOMY_VECTORS, type ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { Charter, PluginPermission, ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import type { ActionClass, AutonomyApprovalDecision, ApprovalScope } from '../src/index.ts'
import type { AutonomyAllowances } from '../src/allowances.ts'
import { agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'

const FS = '@scope/fs'

interface Scenario {
  readonly host: Host
  readonly asked: ReturnType<typeof vi.fn>
  readonly ran: ReturnType<typeof vi.fn>
  readonly amend: ReturnType<typeof vi.fn>
  /** Live resident views the fake registry serves, keyed by resident id. */
  readonly views: Map<string, ResidentView>
  /** What the next human approval carries, and whether the stub inbox reports the item approved. */
  readonly human: { scope?: ApprovalScope | undefined; approved: boolean }
  /** The call descriptions the autonomy gate gave the stub inbox. */
  readonly described: unknown[]
}

function granted(permission: PluginPermission): Charter {
  return {
    ...charter({ 'write-domain': 2, 'message-human': 2, 'external-send': 2, 'merge-deploy': 2, 'workforce': 2 }),
    capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: permission } },
  }
}

async function scenario(policy: 'ask' | 'never' = 'ask', saveClass: ActionClass | undefined = 'write-domain'): Promise<Scenario> {
  const asked = vi.fn()
  const ran = vi.fn()
  const amend = vi.fn()
  const views = new Map<string, ResidentView>()
  const human: Scenario['human'] = { approved: true }
  const described: unknown[] = []
  const live: { host?: Host } = {}
  const host = await boot({}, [], 'native', async (ctx) => {
    const residents: Pick<ResidentService, 'get' | 'amendCharter'> = {
      get: id => views.get(id),
      amendCharter: (id, patch, expected, approval) => {
        amend(id, patch, expected, approval)
        const view = views.get(id)
        if (view === undefined) return Promise.reject(new Error('no resident'))
        const charterNext = { ...view.charter, ...patch, revision: view.charter.revision + 1 }
        const next: ResidentView = { ...view, charterRevision: view.charterRevision + 1, charter: charterNext }
        views.set(id, next)
        for (const session of live.host?.bindings.keys() ?? []) live.host?.charters.set(session, charterNext)
        return Promise.resolve(next)
      },
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(ApprovalService, { policy })
  })
  live.host = host
  host.ctx.on('approval/request', () => { asked(); return Promise.resolve<ApprovalOutcome>('allowed-once') }, { prepend: true })
  host.service.registerInbox({
    postDraft: () => Promise.reject(new Error('no drafts here')),
    postReport: () => Promise.resolve(),
    describeApproval: (detail) => {
      described.push(detail)
      return {
        approved: () => human.approved,
        release: () => {},
        decision: (): AutonomyApprovalDecision => ({ scope: human.scope, by: 'alice', itemId: 'item-7', at: host.clock.now().getTime() }),
      }
    },
  })
  const definition: ToolDefinition = {
    name: 'save', description: 'save', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: (...args) => { ran(...args); return Promise.resolve('saved') },
  }
  host.ctx.tools.register(definition)
  host.ctx.tools.attestEffect(definition, { plugin: FS, effect: 'write' })
  // An undeclared tool is an outside send, which is sensitive and never takes a session or hour allowance.
  if (saveClass !== undefined) host.service.declare('save', saveClass)
  return { host, asked, ran, amend, views, human, described }
}

function resident(s: Scenario, permission: PluginPermission, id = 's1'): Agent {
  const agent = agentOf(id, s.host.ctx)
  const target = granted(permission)
  s.host.bind(agent, target)
  s.views.set('ada', { id: target.residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1, charter: target })
  agent.session.append('turn/start', { turn: 1 })
  s.host.service.noteInput(agent.session, turnToken(s.host.service, agent.session), 'verified')
  return agent
}

function decidedEvents(agent: Agent): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = []
  for (let seq = 0; seq < agent.session.seq; seq += 1) {
    const event = agent.session.eventAt(SessionSeq(seq))
    if (event?.type === 'approval/decided') events.push(event.data)
  }
  return events
}

describe('allowance from a decision scope', () => {
  it('asks once, then lets a session allowance cover later calls and logs each use with its source', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'session'

    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect((await s.host.run(agent, 'save')).isError).toBe(false)

    expect(s.asked).toHaveBeenCalledTimes(1)
    expect(s.ran).toHaveBeenCalledTimes(3)
    const allowances = s.host.ctx.autonomyAllowances.list()
    expect(allowances).toHaveLength(1)
    expect(allowances[0]).toMatchObject({ scope: 'session', toolName: 'save', grantedBy: 'alice', approvalRef: 'item-7', uses: 2 })
    expect(decidedEvents(agent).filter(event => event['source'] === 'allowance')).toHaveLength(2)
    expect(decidedEvents(agent).at(-1)).toMatchObject({ outcome: 'allowed-once', by: 'alice', source: 'allowance' })
  })

  it('scopes a session allowance to the tool so subsequent calls with different arguments do not re-ask', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'session'
    await s.host.run(agent, 'save', { path: 'a.txt' })
    const [record] = s.host.ctx.autonomyAllowances.list()
    expect(record?.matcher).toEqual({ kind: 'similar', keys: ['tool:save'] })
    s.human.scope = undefined
    await s.host.run(agent, 'save', { path: 'a.txt' })
    await s.host.run(agent, 'save', { path: 'b.txt' })
    expect(s.asked).toHaveBeenCalledTimes(1)
    expect(s.ran).toHaveBeenCalledTimes(3)
  })

  it('scopes an hour allowance to the tool across different operations and arguments', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'hour'
    await s.host.run(agent, 'save', { action: 'create', title: 'a' })
    expect(s.host.ctx.autonomyAllowances.list()[0]?.matcher).toEqual({ kind: 'similar', keys: ['tool:save'] })
    s.human.scope = undefined
    await s.host.run(agent, 'save', { action: 'create', title: 'b' })
    await s.host.run(agent, 'save', { action: 'delete', title: 'a' })
    expect(s.asked).toHaveBeenCalledTimes(1)
  })

  it.each(['merge-deploy', 'workforce'] as const)(
    'asks again for every high-risk %s call and stores no allowance, whatever scope the human chose', async (actionClass) => {
      const s = await scenario('ask', actionClass)
      const agent = resident(s, 'ask')
      s.human.scope = 'session'
      expect((await s.host.run(agent, 'save', { target: 'first' })).isError).toBe(false)
      s.human.scope = undefined
      expect((await s.host.run(agent, 'save', { target: 'second' })).isError).toBe(false)
      expect(s.asked).toHaveBeenCalledTimes(2)
      expect(s.host.ctx.autonomyAllowances.list()).toEqual([])
    })

  it.each(['message-human'] as const)(
    'records a session allowance for a %s call so subsequent calls do not re-ask', async (actionClass) => {
      const s = await scenario('ask', actionClass)
      const agent = resident(s, 'ask')
      s.human.scope = 'session'
      expect((await s.host.run(agent, 'save', { target: 'first' })).isError).toBe(false)
      s.human.scope = undefined
      expect((await s.host.run(agent, 'save', { target: 'second' })).isError).toBe(false)
      expect(s.asked).toHaveBeenCalledTimes(1)
      expect(s.ran).toHaveBeenCalledTimes(2)
      expect(s.host.ctx.autonomyAllowances.list()).toHaveLength(1)
    })

  it('asks again for every external send and stores no allowance, whatever scope the human chose', async () => {
    const s = await scenario('ask', 'external-send')
    const agent = resident(s, 'ask')
    s.human.scope = 'always'
    expect((await s.host.run(agent, 'save', { target: 'first' })).isError).toBe(false)
    s.human.scope = undefined
    expect((await s.host.run(agent, 'save', { target: 'second' })).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(2)
    expect(s.host.ctx.autonomyAllowances.list()).toEqual([])
  })

  it('does not extend a session allowance to another Session of the resident', async () => {
    const s = await scenario()
    const first = resident(s, 'ask')
    s.human.scope = 'session'
    await s.host.run(first, 'save')
    const other = resident(s, 'ask', 's2')
    await s.host.run(other, 'save')
    expect(s.asked).toHaveBeenCalledTimes(2)
  })

  it('lets an hour allowance cover every Session of the resident until it expires', async () => {
    const s = await scenario()
    const first = resident(s, 'ask')
    s.human.scope = 'hour'
    await s.host.run(first, 'save')
    const other = resident(s, 'ask', 's2')
    await s.host.run(other, 'save')
    expect(s.asked).toHaveBeenCalledTimes(1)

    await s.host.clock.advance(3_600_000)
    s.human.scope = undefined
    await s.host.run(first, 'save')
    expect(s.asked).toHaveBeenCalledTimes(2)
  })

  it('asks every time for a one-call approval or a decision without a scope', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    for (const scope of [undefined, 'once' as const]) {
      s.human.scope = scope
      await s.host.run(agent, 'save')
    }
    expect(s.asked).toHaveBeenCalledTimes(2)
    expect(s.host.ctx.autonomyAllowances.list({ includeEnded: true })).toEqual([])
  })

  it('stores nothing and keeps the answerer in charge when the item is not approved', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.approved = false
    s.human.scope = 'session'
    expect((await s.host.run(agent, 'save')).isError).toBe(true)
    expect(s.host.ctx.autonomyAllowances.list({ includeEnded: true })).toEqual([])
  })

  it('stops covering calls once the allowance is revoked', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'session'
    await s.host.run(agent, 'save')
    const [record] = s.host.ctx.autonomyAllowances.list()
    await s.host.ctx.autonomyAllowances.revoke(record!.id, 'bob')
    s.human.scope = undefined
    await s.host.run(agent, 'save')
    expect(s.asked).toHaveBeenCalledTimes(2)
  })

  it('still runs the approved call when the allowance cannot be stored', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'session'
    await s.host.ctx.autonomyAllowances.revokeResident(agent.session.id as never)
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    await (s.host.ctx.autonomyAllowances as AutonomyAllowances).dispose()
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(warn.mock.calls.flat().join('\n')).toMatch(/storing the '(?:session|always)' answer for 'save' failed/u)
    // The answer still covers this Session.
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
  })
})

describe('always', () => {
  it('persists an always allowance on L2 prompts and covers subsequent calls without re-asking', async () => {
    const s = await scenario()
    const agent = resident(s, 'write')
    s.human.scope = 'always'

    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.amend).not.toHaveBeenCalled()

    // The next call needs no approval because the persisted 'always' allowance covers it.
    s.human.scope = undefined
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
    expect(s.host.ctx.autonomyAllowances.list()).toMatchObject([{ scope: 'always', toolName: 'save', matcher: { kind: 'similar', keys: ['tool:save'] } }])
  })

  it('persists an always allowance on L2 class prompts even when plugin permission is already write', async () => {
    const s = await scenario('ask', 'message-human')
    const agent = resident(s, 'write', 's-l2')
    s.host.charters.set(agent.id, { ...s.host.charters.get(agent.id)!, autonomy: { ...charter().autonomy, 'message-human': 2 } })
    s.human.scope = 'always'
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    expect((await s.host.run(agent, 'save', { target: 'a' })).isError).toBe(false)
    expect(s.amend).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    // Next call with different arguments bypasses the L2 prompt via the persisted 'always' allowance.
    s.human.scope = undefined
    expect((await s.host.run(agent, 'save', { target: 'b' })).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
  })

  it('still persists an always allowance and runs the call when the live resident has no capabilities', async () => {
    const s = await scenario()
    const agent = resident(s, 'write')
    s.human.scope = 'always'
    const live = s.host.charters.get(agent.session.id) as Charter
    s.views.set('ada', { id: live.residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1, charter: charter() })
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.amend).not.toHaveBeenCalled()
    expect(s.host.ctx.autonomyAllowances.list()).toMatchObject([{ scope: 'always', toolName: 'save' }])
  })

  it('runs the approved call and warns gracefully when persisting the always allowance fails', async () => {
    const s = await scenario()
    const agent = resident(s, 'write')
    s.human.scope = 'always'
    vi.spyOn(s.host.ctx.autonomyAllowances, 'grant').mockRejectedValue(new Error('storage offline'))
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(warn.mock.calls.flat().join('\n')).toMatch(/storing the '(?:session|always)' answer for 'save' failed/u)
    // The answer still covers this Session.
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
  })
})

describe('boundaries of an allowance', () => {
  it('never replaces the never approval policy', async () => {
    const s = await scenario('never')
    const agent = resident(s, 'write')
    await s.host.ctx.autonomyAllowances.grant({
      scope: 'session', residentId: 'ada' as never, sessionId: agent.session.id, toolName: 'save', grantedBy: 'alice', approvalRef: 'x',
    })
    const result = await s.host.run(agent, 'save')
    expect(result.isError).toBe(true)
    expect(s.ran).not.toHaveBeenCalled()
  })

  it('covers a verified L1 call via matching allowance, while an untrusted L1 call prompts in-flight instead of reusing a non-draft allowance', async () => {
    const s = await scenario()
    const agent = resident(s, 'write')
    const low = granted('write')
    s.host.charters.set(agent.id, { ...low, autonomy: Object.fromEntries(Object.keys(low.autonomy).map(name => [name, 1])) as Charter['autonomy'] })
    await s.host.ctx.autonomyAllowances.grant({
      scope: 'session', residentId: 'ada' as never, sessionId: agent.session.id, toolName: 'save', grantedBy: 'alice', approvalRef: 'x',
    })
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.ran).toHaveBeenCalledOnce()
    expect(s.asked).not.toHaveBeenCalled()

    // An untrusted L1 turn ignores a non-draft allowance and prompts in-flight (or runs once human approves).
    s.host.service.noteInput(agent.session, turnToken(s.host.service, agent.session), 'untrusted')
    const untrustedResult = await s.host.run(agent, 'save')
    expect(untrustedResult.isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
    expect(s.ran).toHaveBeenCalledTimes(2)
  })

  it('denies the call when the use cannot be logged, and falls back to asking when the store fails', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    await s.host.ctx.autonomyAllowances.grant({
      scope: 'hour', residentId: 'ada' as never, toolName: 'save', grantedBy: 'alice', approvalRef: 'x',
    })
    vi.spyOn(s.host.ctx.approval, 'record').mockImplementation(() => { throw new Error('log full') })
    const refused = await s.host.run(agent, 'save')
    expect(refused.error?.info?.code).toBe('AUTONOMY_ALLOWANCE_UNLOGGED')
    expect(textOf(refused)).toContain('could not be logged')
    expect(s.ran).not.toHaveBeenCalled()

    vi.spyOn(s.host.ctx.autonomyAllowances, 'use').mockRejectedValue(new Error('disk gone'))
    s.human.scope = undefined
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
  })
})

describe('a sink decision from another provider (taint)', () => {
  const approve = { policy: 'approve' as const, reason: 'tainted sink', displayReason: { en: 'tainted sink' } }

  it('registers, merges, and withdraws sink gates; a refusal wins over an approval', async () => {
    const s = await scenario()
    const service = s.host.service
    const exec = { callId: 'c', name: 'save' } as never
    expect(service.sinkAskOf(exec)).toBeUndefined()
    const stopApprove = service.registerSinkGate(() => approve)
    const stopQuiet = service.registerSinkGate(() => undefined)
    expect(service.sinkAskOf(exec)).toEqual(approve)
    const stopRefuse = service.registerSinkGate(() => ({ policy: 'refuse' }))
    expect(service.sinkAskOf(exec)).toEqual({ policy: 'refuse' })
    stopRefuse()
    stopRefuse()
    expect(service.sinkAskOf(exec)).toEqual(approve)
    stopApprove()
    stopQuiet()
    expect(service.sinkAskOf(exec)).toBeUndefined()
    expect(service.sinkApproved(exec)).toBe(false)
    service.noteSinkApproved(exec)
    expect(service.sinkApproved(exec)).toBe(true)
  })

  it('leaves a refused call to the sink provider: no prompt, no allowance, no charter change', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'always'
    s.host.service.registerSinkGate(() => ({ policy: 'refuse' }))
    s.host.ctx.on('tools/pre-execute', () => Promise.resolve({ kind: 'deny' as const, reason: 'taint refused' }))
    const refused = await s.host.run(agent, 'save')
    expect(textOf(refused)).toContain('taint refused')
    expect(s.asked).not.toHaveBeenCalled()
    expect(s.amend).not.toHaveBeenCalled()
    expect(s.host.ctx.autonomyAllowances.list()).toEqual([])
  })

  it('asks once with the provider reason, never uses or stores an allowance, and reports the approval', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    // An earlier session allowance would cover the call if the sink decision did not need its own answer.
    s.human.scope = 'session'
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
    s.host.service.registerSinkGate(() => approve)
    s.human.scope = 'always'
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(2)
    expect(s.amend).not.toHaveBeenCalled()
    expect(s.host.ctx.autonomyAllowances.list().map(allowance => allowance.scope)).toEqual(['session'])
  })

  it('does not accept an approval no human decided', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.approved = false
    s.host.service.registerSinkGate(() => approve)
    const result = await s.host.run(agent, 'save')
    expect(result.isError).toBe(true)
    expect(s.ran).not.toHaveBeenCalled()
  })

  it('does not take a policy that widened the sandbox while the call waited as the human decision', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.approved = false
    s.host.ctx.on('approval/request', () => {
      agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    }, { prepend: true })
    s.host.service.registerSinkGate(() => approve)
    const result = await s.host.run(agent, 'save')
    expect(result.isError).toBe(true)
    expect(s.ran).not.toHaveBeenCalled()
    expect(s.host.service.sinkApproved({ callId: 'c', name: 'save' } as never)).toBe(false)
  })

  it('describes a sink call to the inbox as needing a decision of its own, omits pluginId, and marks the approval freshApproval', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    const requests: { capability?: string; pluginId?: string; freshApproval?: boolean }[] = []
    s.host.ctx.on('approval/request', (request) => {
      requests.push({
        ...request.capability === undefined ? {} : { capability: request.capability },
        ...request.pluginId === undefined ? {} : { pluginId: request.pluginId },
        ...request.freshApproval === undefined ? {} : { freshApproval: request.freshApproval },
      })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    }, { prepend: true })
    s.host.service.registerSinkGate(() => approve)
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.described).toEqual([expect.objectContaining({ toolName: 'save', freshApproval: true })])
    expect(s.described[0]).not.toHaveProperty('pluginId')
    expect(requests).toEqual([{ freshApproval: true }])
  })

  it('asks for a sink-gated outside action in auto mode and not under full access, which a person chose', async () => {
    const s = await scenario('ask', 'write-domain')
    s.host.service.registerSinkGate(() => ({ ...approve, sink: 'external-write' }))
    for (const [mode, asksSoFar] of [['auto', 1], ['full', 1]] as const) {
      const agent = resident(s, 'write', `s-sink-${mode}`)
      const current = s.host.charters.get(agent.id)!
      const nextCharter: Charter = { ...current, autonomy: { ...AUTONOMY_VECTORS[mode] } }
      s.host.charters.set(agent.id, nextCharter)
      s.views.set('ada', {
        id: nextCharter.residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1, charter: nextCharter,
      })
      expect((await s.host.run(agent, 'save')).isError, mode).toBe(false)
      expect(s.asked, mode).toHaveBeenCalledTimes(asksSoFar)
    }
  })
})

export type { Context }
