/** The gate consults allowances before asking, creates them from a decision scope, and applies `always` to the charter. */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { SessionSeq } from '@moonweaveai/dsh-session'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/dsh-user-approval'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { Charter, PluginPermission, ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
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
}

function granted(permission: PluginPermission): Charter {
  return {
    ...charter({ 'external-send': 4, 'merge-deploy': 4, 'workforce': 4 }),
    capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: permission } },
  }
}

async function scenario(policy: 'ask' | 'never' = 'ask', saveClass: ActionClass | undefined = 'write-domain'): Promise<Scenario> {
  const asked = vi.fn()
  const ran = vi.fn()
  const amend = vi.fn()
  const views = new Map<string, ResidentView>()
  const human: Scenario['human'] = { approved: true }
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
    describeApproval: () => ({
      approved: () => human.approved,
      release: () => {},
      decision: (): AutonomyApprovalDecision => ({ scope: human.scope, by: 'alice', itemId: 'item-7', at: host.clock.now().getTime() }),
    }),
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
  return { host, asked, ran, amend, views, human }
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

  it('binds the allowance to the approved arguments, so a call with other arguments asks again', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'session'
    await s.host.run(agent, 'save', { path: 'a.txt' })
    const [record] = s.host.ctx.autonomyAllowances.list()
    expect(record?.matcher).toMatchObject({ kind: 'arguments' })
    await s.host.run(agent, 'save', { path: 'a.txt' })
    expect(s.asked).toHaveBeenCalledTimes(1)
    s.human.scope = undefined
    await s.host.run(agent, 'save', { path: 'b.txt' })
    expect(s.asked).toHaveBeenCalledTimes(2)
  })

  it('binds the allowance to the approved operation of a tool that has several', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'hour'
    await s.host.run(agent, 'save', { action: 'create', title: 'a' })
    expect(s.host.ctx.autonomyAllowances.list()[0]?.matcher).toEqual({ kind: 'operation', field: 'action', value: 'create' })
    await s.host.run(agent, 'save', { action: 'create', title: 'b' })
    expect(s.asked).toHaveBeenCalledTimes(1)
    s.human.scope = undefined
    await s.host.run(agent, 'save', { action: 'delete', title: 'a' })
    expect(s.asked).toHaveBeenCalledTimes(2)
  })

  it.each(['external-send', 'message-human', 'merge-deploy', 'workforce'] as const)(
    'approves a %s call this time only, whatever lifetime the human chose', async (actionClass) => {
      const s = await scenario('ask', actionClass)
      const agent = resident(s, 'ask')
      const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
      for (const scope of ['session', 'hour'] as const) {
        s.human.scope = scope
        expect((await s.host.run(agent, 'save')).isError).toBe(false)
      }
      expect(s.asked).toHaveBeenCalledTimes(2)
      expect(s.ran).toHaveBeenCalledTimes(2)
      expect(s.host.ctx.autonomyAllowances.list({ includeEnded: true })).toEqual([])
      expect(warn.mock.calls.flat().join('\n')).toContain('approve it one call at a time')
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
    expect(warn.mock.calls.flat().join('\n')).toContain("scope chosen for 'save' was not applied")
  })
})

describe('always', () => {
  it('turns ask into write through the charter, with the decision as approval, and runs the call', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'always'

    expect((await s.host.run(agent, 'save')).isError).toBe(false)

    expect(s.amend).toHaveBeenCalledTimes(1)
    type AmendCall = [string, { capabilities: { pluginPermissions: Record<string, string> } }, number, Record<string, unknown>]
    const [id, patch, expected, approval] = s.amend.mock.calls[0] as AmendCall
    expect(id).toBe('ada')
    expect(patch.capabilities.pluginPermissions).toEqual({ [FS]: 'write' })
    expect(expected).toBe(1)
    expect(approval).toMatchObject({ kind: 'human', principal: 'alice', requestId: 'item-7' })
    expect(approval['at']).toEqual(new Date(s.host.clock.now().getTime()))

    // The next call needs no approval because the permission is now write.
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.asked).toHaveBeenCalledTimes(1)
    expect(s.host.ctx.autonomyAllowances.list({ includeEnded: true })).toEqual([])
  })

  it('changes nothing when the plugin permission is not ask', async () => {
    const s = await scenario()
    const agent = resident(s, 'write')
    s.human.scope = 'always'
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    await s.host.run(agent, 'save')
    expect(s.amend).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('runs the approved call and warns when the live resident is gone or has no capabilities', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'always'
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    s.views.delete('ada')
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    const live = s.host.charters.get(agent.session.id) as Charter
    s.views.set('ada', { id: live.residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1, charter: charter() })
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(s.amend).not.toHaveBeenCalled()
    expect(warn.mock.calls.flat().filter(line => String(line).includes("'always' for 'save' applies only"))).toHaveLength(2)
  })

  it('runs the approved call but leaves the permission when the charter change fails', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    s.human.scope = 'always'
    s.amend.mockImplementation(() => { throw new Error('revision conflict') })
    const warn = vi.spyOn(s.host.ctx.logger, 'warn').mockImplementation(() => {})
    expect((await s.host.run(agent, 'save')).isError).toBe(false)
    expect(warn.mock.calls.flat().join('\n')).toContain("scope chosen for 'save' was not applied")
  })
})

describe('boundaries of an allowance', () => {
  it('never replaces the never approval policy', async () => {
    const s = await scenario('never')
    const agent = resident(s, 'ask')
    await s.host.ctx.autonomyAllowances.grant({
      scope: 'session', residentId: 'ada' as never, sessionId: agent.session.id, toolName: 'save', grantedBy: 'alice', approvalRef: 'x',
    })
    const result = await s.host.run(agent, 'save')
    expect(result.isError).toBe(true)
    expect(s.ran).not.toHaveBeenCalled()
  })

  it('does not lift a lower level: an L1 resident still drafts', async () => {
    const s = await scenario()
    const agent = resident(s, 'ask')
    const low = granted('ask')
    s.host.charters.set(agent.id, { ...low, autonomy: Object.fromEntries(Object.keys(low.autonomy).map(name => [name, 1])) as Charter['autonomy'] })
    await s.host.ctx.autonomyAllowances.grant({
      scope: 'session', residentId: 'ada' as never, sessionId: agent.session.id, toolName: 'save', grantedBy: 'alice', approvalRef: 'x',
    })
    const result = await s.host.run(agent, 'save')
    expect(result.error?.info?.code).toBe('AUTONOMY_DRAFT_FAILED')
    expect(s.ran).not.toHaveBeenCalled()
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

export type { Context }
