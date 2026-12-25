import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import SpaceRegistry from '@moonweaveai/orsus-space'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime, { type ToolDefinition } from '@moonweaveai/orsus-tools'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import type WorkingDirectoryService from '@moonweaveai/orsus-working-directory'
import type { Charter } from '@moonweaveai/orsus-experimental-resident/types'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { createHumanInboxPlugin, Config as InboxConfig, HumanInboxProvider } from '@moonweaveai/orsus-experimental-human-inbox'
import {
  createResidentPlugin, Config as ResidentConfig, type ResidentService,
} from '@moonweaveai/orsus-experimental-resident'
import * as Autonomy from '../src/index.ts'
import { ResidentId, WORKTREE, agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'

/** Mount the real human inbox below autonomy; `escalation` names the humans the fake resident registry reports. */
async function bootWithInbox(
  humans: readonly string[], approvals = false, threads?: ResidentService['threads'],
): Promise<Host & { readonly inbox: Context['humanInbox'] }> {
  const host = await boot({ fallbackApprovers: ['fallback'] }, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, {})
    if (approvals) await ctx.plugin(ApprovalService, { policy: 'ask' })
    const residents: Pick<ResidentService, 'get'> & Partial<Pick<ResidentService, 'threads'>> = {
      ...threads === undefined ? {} : { threads },
      get: id => id === 'ghost' ? undefined : ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [{ kind: 'agent' as const, resident: ResidentId('peer') }, ...humans.map(principal => ({ kind: 'human' as const, principal }))] },
      }),
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(createHumanInboxPlugin({ clock: createFakeClock(new Date('2026-11-10T09:00:00.000Z')) }), InboxConfig({}))
  })
  return { ...host, inbox: host.ctx.humanInbox }
}

function residentIn(host: Host, levels: Parameters<typeof charter>[0], id = 'ada') {
  const agent = agentOf('s1', host.ctx)
  host.bind(agent, charter(levels, id))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

describe('autonomy over the real human inbox', () => {
  it('turns an L1 action into a draft addressed to the charter human, with no side effect', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 })
    const result = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(result.error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(host.calls).toEqual([])
    const { items } = host.inbox.list('alice', 'drafts', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(textOf(result)).toContain(items[0]!.id)
    expect(items[0]).toMatchObject({ kind: 'draft', state: 'open', from: { kind: 'agent', resident: 'ada' } })
  })

  it('uses the configured fallback when the charter names no human', async () => {
    const host = await bootWithInbox([])
    const agent = residentIn(host, { 'external-send': 1 })
    await host.run(agent, 'mcp_send')
    expect(host.inbox.list('fallback', 'drafts', { limit: 10 }).total).toBe(1)
  })

  it('uses the fallback when the registry no longer knows the resident', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 }, 'ghost')
    await host.run(agent, 'mcp_send')
    expect(host.inbox.list('fallback', 'drafts', { limit: 10 }).total).toBe(1)
    expect(host.inbox.list('alice', 'drafts', { limit: 10 }).total).toBe(0)
  })

  it('posts an L3 report after the body ran', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { read: 3 })
    const local = { name: 'inspect' }
    const definition = {
      name: local.name, description: 'inspect', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => { host.calls.push('inspect'); return Promise.resolve('ok') },
    }
    host.ctx.tools.register(definition)
    host.ctx.tools.attestEffect(definition, { plugin: '@test/read', effect: 'read' })
    expect((await host.run(agent, 'inspect')).isError).toBe(false)
    const { items } = host.inbox.list('alice', 'reports', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'brief', title: 'Ran: inspect' })
    expect(host.calls).toEqual(['inspect'])
  })

  it('does not post to a Session id that is not a resident', async () => {
    const host = await bootWithInbox(['alice'])
    const ordinary = agentOf('plain', host.ctx)
    expect((await host.run(ordinary, 'mcp_send')).isError).toBe(false)
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('records an item a newly stored allowance covers as approved by it, and grants nothing further', async () => {
    const host = await bootWithInbox(['alice'])
    const item = await host.inbox.post({
      kind: 'approval', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Approve save',
      body: 'save', section: 'approvals', toolCall: { sessionId: SessionId('s1'), toolName: 'save', callId: ToolCallId('c1') },
    })
    await host.ctx.autonomyAllowances.grant({
      scope: 'always', residentId: ResidentId('ada'), toolName: 'save', grantedBy: 'bob', approvalRef: 'elsewhere',
    })
    await vi.waitFor(() => {
      expect(host.inbox.get(item.id)?.decision).toMatchObject({ by: { kind: 'human', principal: 'bob' }, storedAllowance: true })
    })
    expect(host.inbox.audit(item.id).at(-1)?.note).toBe("covered by the stored 'always' allowance granted by bob")
    expect(host.ctx.autonomyAllowances.list()).toHaveLength(1)
  })

  it('logs why when the Session behind a call a stored allowance covered cannot be woken', async () => {
    const host = await bootWithInbox(['alice'], false, () => { throw new Error('threads unavailable') })
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    await host.inbox.post({
      kind: 'approval', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Approve save',
      body: 'save', section: 'approvals', toolCall: { sessionId: SessionId('s1'), toolName: 'save', callId: ToolCallId('c1') },
    })
    await host.ctx.autonomyAllowances.grant({
      scope: 'always', residentId: ResidentId('ada'), toolName: 'save', grantedBy: 'bob', approvalRef: 'elsewhere',
    })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith("autonomy: waking idle session for 'save' failed: Error: threads unavailable")
    })
    expect(host.ctx.autonomyAllowances.list()).toHaveLength(1)
  })

  it('logs why when open items cannot be unblocked for a new allowance', async () => {
    const host = await bootWithInbox(['alice'])
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    if (!(host.inbox instanceof HumanInboxProvider)) throw new Error('the Host runs another inbox')
    vi.spyOn(host.inbox, 'approveOpenMatching').mockRejectedValue(new Error('inbox unavailable'))
    const record = await host.ctx.autonomyAllowances.grant({
      scope: 'always', residentId: ResidentId('ada'), toolName: 'save', grantedBy: 'bob', approvalRef: 'elsewhere',
    })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(`autonomy: unblocking approvals for allowance '${record.id}' failed: Error: inbox unavailable`)
    })
  })

  it('leaves an open item to a person when the new allowance names no grantor', async () => {
    const host = await bootWithInbox(['alice'])
    const item = await host.inbox.post({
      kind: 'approval', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Approve save',
      body: 'save', section: 'approvals', toolCall: { sessionId: SessionId('s1'), toolName: 'save', callId: ToolCallId('c1') },
    })
    await host.ctx.autonomyAllowances.grant({ scope: 'always', residentId: ResidentId('ada'), toolName: 'save', approvalRef: 'elsewhere' })
    await new Promise(resolve => setImmediate(resolve))
    expect(host.inbox.get(item.id)?.state).toBe('open')
  })

  it('credits one call to an approved draft that names no Session', async () => {
    const host = await bootWithInbox(['alice'])
    const draft = await host.inbox.post({
      kind: 'draft', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Draft: save', body: 'save',
    })
    await host.inbox.decide(draft.id, 'approved', { kind: 'human', principal: 'alice' }, undefined, undefined, 'once')
    await vi.waitFor(() => { expect(host.ctx.autonomyAllowances.list()).toHaveLength(1) })
    const call = { residentId: ResidentId('ada'), sessionId: SessionId('s1'), toolName: 'save', arguments: {} }
    expect(await host.ctx.autonomyAllowances.use(call)).toMatchObject({ scope: 'once', approvalRef: draft.id })
    expect(await host.ctx.autonomyAllowances.use(call)).toBeUndefined()
  })

  it('stores one open draft for a repeated identical call', async () => {
    const host = await bootWithInbox(['alice'])
    const agent = residentIn(host, { 'external-send': 1 })
    const first = await host.run(agent, 'mcp_send', { to: 'x', body: 'y'.repeat(5000) })
    const second = await host.run(agent, 'mcp_send', { to: 'x', body: 'y'.repeat(5000) })
    const { items } = host.inbox.list('alice', 'drafts', { limit: 10 })
    expect(items).toHaveLength(1)
    expect(textOf(first)).toContain(items[0]!.id)
    expect(textOf(second)).toContain(items[0]!.id)
    expect(items[0]!.body.length).toBeLessThan(2400)
  })

  it('executes an L1 tool immediately after the human approves its inbox draft instead of re-drafting', async () => {
    const host = await bootWithInbox(['alice'], false)
    // An external send always needs a decision of its own, so the reusable draft approval is shown with a routine class.
    host.service.declare('mcp_send', 'task')
    const agent = residentIn(host, { task: 1 })
    const alice = { kind: 'human' as const, principal: 'alice' }

    // Turn 1: non-interactive L1 call creates one inbox draft carrying toolCall metadata.
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'untrusted')
    const first = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(first.error?.info?.code).toBe('AUTONOMY_DRAFTED')
    const drafts = host.inbox.list('alice', 'drafts', { limit: 10 }).items
    expect(drafts).toHaveLength(1)
    expect(drafts[0]?.toolCall).toMatchObject({ sessionId: agent.id, toolName: 'mcp_send' })

    // Approving the draft grants a session allowance; the next call runs immediately without creating another draft.
    await host.inbox.decide(drafts[0]!.id, 'approved', alice)
    await vi.waitFor(() => {
      expect(host.ctx.autonomyAllowances.list().some(entry => entry.toolName === 'mcp_send' && entry.scope === 'session')).toBe(true)
    })
    const second = await host.run(agent, 'mcp_send', { to: 'x' })
    expect(second.isError).toBe(false)
    expect(host.calls).toEqual(['mcp_send'])
    expect(host.inbox.list('alice', 'drafts', { limit: 10 }).items).toHaveLength(1)
  })
})

describe('an approved draft that names no Session', () => {
  it('logs why when its single use cannot be stored', async () => {
    const host = await bootWithInbox(['alice'])
    vi.spyOn(host.ctx.autonomyAllowances, 'grant').mockRejectedValue(new Error('disk full'))
    const warn = vi.spyOn(host.ctx.logger, 'warn')
    const item = await host.inbox.post({
      kind: 'draft', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Draft: mail',
      body: 'Send it', basis: { trigger: 'duty' }, section: 'drafts',
    })
    await host.inbox.decide(item.id, 'approved', { kind: 'human', principal: 'alice' })
    await vi.waitFor(() => {
      expect(warn.mock.calls.flat().join(' ')).toContain("storing draft credit for 'mail' failed")
    })
    expect(host.ctx.autonomyAllowances.list()).toEqual([])
  })
})

describe('a drafted high-risk command', () => {
  it('runs exactly once after its approval, then needs a new decision', async () => {
    const host = await bootWithInbox(['alice'])
    host.service.declare('bash', 'task')
    const agent = residentIn(host, { task: 1 })
    const alice = { kind: 'human' as const, principal: 'alice' }
    const command = { command: 'rm -rf build' }

    expect((await host.run(agent, 'bash', command)).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    const [draft] = host.inbox.list('alice', 'drafts', { limit: 10 }).items
    await expect(host.inbox.decide(draft!.id, 'approved', alice, undefined, undefined, 'session')).rejects.toThrow()
    await host.inbox.decide(draft!.id, 'approved', alice)
    await vi.waitFor(() => {
      expect(host.ctx.autonomyAllowances.list()).toMatchObject([{ scope: 'once', toolName: 'bash', matcher: { kind: 'arguments' } }])
    })

    expect((await host.run(agent, 'bash', command)).isError).toBe(false)
    expect((await host.run(agent, 'bash', command)).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(host.calls).toEqual(['bash'])
  })

  it('shows a long command in full, runs exactly that one, and refuses one too long to read', async () => {
    const host = await bootWithInbox(['alice'])
    host.service.declare('bash', 'task')
    const agent = residentIn(host, { task: 1 })
    const command = { command: `rm -rf build # ${'x'.repeat(5000)}` }

    expect((await host.run(agent, 'bash', command)).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    const [draft] = host.inbox.list('alice', 'drafts', { limit: 10 }).items
    expect(draft?.toolCall?.arguments).toBe(JSON.stringify(command))
    expect(draft?.body).toContain(command.command)
    await host.inbox.decide(draft!.id, 'approved', { kind: 'human', principal: 'alice' })
    await vi.waitFor(() => { expect(host.ctx.autonomyAllowances.list()).toHaveLength(1) })
    expect((await host.run(agent, 'bash', { command: `${command.command}y` })).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect((await host.run(agent, 'bash', command)).isError).toBe(false)

    const endless = await host.run(agent, 'bash', { command: `rm -rf build # ${'x'.repeat(100_000)}` })
    expect(endless.error?.info?.code).toBe('AUTONOMY_APPROVAL_UNREVIEWABLE')
  })
})

describe('a decision scope chosen in the real inbox', () => {
  const FS = '@scope/fs'
  const alice = { kind: 'human' as const, principal: 'alice' }

  it('stores the allowance the human chose, so the next call does not reach the inbox', async () => {
    const host = await bootWithInbox(['alice'], true)
    const ran: string[] = []
    const save: ToolDefinition = {
      name: 'save', description: 'save', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => { ran.push('save'); return Promise.resolve('saved') },
    }
    host.ctx.tools.register(save)
    host.ctx.tools.attestEffect(save, { plugin: FS, effect: 'write' })
    host.service.declare('save', 'write-domain')
    const agent = agentOf('s1', host.ctx)
    const granted: Charter = {
      ...charter({ 'write-domain': 2, 'external-send': 2 }),
      capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: 'write' } },
    }
    host.bind(agent, granted)
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    const first = host.run(agent, 'save')
    await vi.waitFor(() => { expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1) })
    const [item] = host.inbox.list('alice', 'approvals', { limit: 10 }).items
    await host.inbox.decide(item!.id, 'approved', alice, undefined, undefined, 'session')
    expect((await first).isError).toBe(false)
    expect(host.ctx.autonomyAllowances.list()).toMatchObject([
      { scope: 'session', toolName: 'save', grantedBy: 'alice', approvalRef: item!.id, uses: 0 },
    ])

    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(ran).toEqual(['save', 'save'])
    expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(1)
    expect(host.ctx.autonomyAllowances.list()).toMatchObject([{ uses: 1 }])
  })

  it('stores nothing for a one-call approval, so the next call asks again', async () => {
    const host = await bootWithInbox(['alice'], true)
    const save: ToolDefinition = {
      name: 'save', description: 'save', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => Promise.resolve('saved'),
    }
    host.ctx.tools.register(save)
    host.ctx.tools.attestEffect(save, { plugin: FS, effect: 'write' })
    host.service.declare('save', 'write-domain')
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, {
      ...charter({ 'write-domain': 2, 'external-send': 2 }),
      capabilities: { model: 'm', systemPrompt: '', skills: [], mcpServers: [], plugins: [FS], pluginPermissions: { [FS]: 'write' } },
    })
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')

    for (const round of [1, 2]) {
      const call = host.run(agent, 'save')
      await vi.waitFor(() => { expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(round) })
      const open = host.inbox.list('alice', 'approvals', { limit: 10 }).items.find(candidate => candidate.state === 'open')
      await host.inbox.decide(open!.id, 'approved', alice)
      expect((await call).isError).toBe(false)
    }
    expect(host.ctx.autonomyAllowances.list()).toEqual([])
  })
})

describe('externally bound Work Session with real resident, autonomy, and human-inbox', () => {
  it('runs routine reads and writes directly, triggers instant inline approval for risky actions, and falls back to Space owners', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const clock = createFakeClock(new Date('2026-12-01T10:00:00.000Z'))
    const media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime, { mode: 'native' })
    const wd: Pick<WorkingDirectoryService, 'get'> = { get: () => WORKTREE }
    ctx.provide('workingDirectory', wd as WorkingDirectoryService)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    await ctx.plugin(createResidentPlugin({ clock }), ResidentConfig({ requireToolPolicy: true }))
    ctx.residents.registerCharterResolver({
      hasPreset: () => true,
      hasSkill: () => true,
      hasScope: () => true,
      hasHuman: () => true,
      verifyApproval: () => 'accepted',
    })
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({ fallbackApprovers: [] }))
    await ctx.plugin(Autonomy.createAutonomyPlugin({ clock }), Autonomy.Config({
      fallbackApprovers: [],
      verifyHumanPrompts: true,
    }))

    const space = await ctx.spaceRegistry.createSpace('Engineering')
    const owner = (await ctx.spaceRegistry.inviteMember(space.id, 'owner', 'Alice', 'member', 'password')).principalId
    await ctx.spaceRegistry.setMember(space.id, owner, 'owner')

    const ran: string[] = []
    const registerTool = (name: string, plugin: string, effect: 'read' | 'write'): void => {
      const def: ToolDefinition = {
        name, description: name, parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] },
        execute: () => { ran.push(name); return Promise.resolve(`${name}:ok`) },
      }
      ctx.tools.register(def)
      ctx.tools.attestEffect(def, { plugin, effect })
    }
    registerTool('canti_task_query', '@test/work', 'read')
    registerTool('canti_task_update', '@test/work', 'write')
    ctx.autonomy.declare('canti_task_update', 'write-domain')
    registerTool('canti_project_query', '@test/project', 'read')
    registerTool('send_external_email', '@test/mail', 'write')
    ctx.autonomy.declare('send_external_email', 'external-send')

    const provisionApproval = { kind: 'human' as const, principal: owner, at: clock.now(), requestId: 'prov-1' }
    const lead = await ctx.residents.provision({
      name: 'Lead',
      charter: {
        role: { title: 'Lead' }, purpose: 'lead', domains: [], accountabilities: [], duties: [],
        autonomy: { 'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4, 'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 4 },
        budget: {}, scopes: [], escalation: [{ kind: 'human', principal: owner }], quietHours: [],
        presetId: 'default', personaPage: { spaceId: space.id, pageId: 'lead-persona' }, kpis: [],
      },
    }, provisionApproval)

    // Specialist resident with NO human in escalation and empty fallbackApprovers; stale per-plugin `ask` is ignored under unified modes.
    const specialist = await ctx.residents.provision({
      name: 'test role 2',
      charter: {
        role: { title: 'Specialist' }, purpose: 'deliver tasks', domains: [], accountabilities: [], duties: [],
        autonomy: { 'read': 4, 'write-domain': 3, 'task': 4, 'message-agent': 4, 'message-human': 3, 'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 4 },
        budget: {}, scopes: [], escalation: [{ kind: 'agent', resident: lead.id }], quietHours: [],
        presetId: 'default', personaPage: { spaceId: space.id, pageId: 'specialist-persona' }, kpis: [],
        capabilities: {
          model: 'm', systemPrompt: '', skills: [], mcpServers: [],
          plugins: ['@test/work'],
          pluginPermissions: { '@test/work': 'ask' },
        },
      },
    }, { ...provisionApproval, requestId: 'prov-2' })

    const inlineApproval = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    ctx.on('approval/request', inlineApproval)

    // Bind a Work Session via external binding (exact path used by workspace-comms / workspace-work / agent-team).
    const workAgent = agentOf('work-session-can-1', ctx)
    const release = ctx.residentBindings.registerSessionBinding!(workAgent.id, specialist.id)
    try {
      workAgent.session.append('turn/start', { turn: 1 })
      workAgent.session.append('user/message', createUserMessage({
        source: { kind: 'work', runId: 'run-1', taskId: 'CAN-1' } as never,
        content: [{ type: 'text', text: 'Inspect and update the task.' }],
      }), { surfaceOp: 'append' })

      let callNum = 0
      const invoke = (name: string) => ctx.tools.execute({
        name, arguments: {}, callId: ToolCallId(`call-${++callNum}`), agent: workAgent,
        signal: new AbortController().signal,
      })

      // 1. Routine reads run immediately without prompting (stale per-plugin maps do not block).
      const readRes = await invoke('canti_task_query')
      expect(readRes.isError).toBe(false)
      expect(textOf(readRes)).toBe('canti_task_query:ok')
      const projectRes = await invoke('canti_project_query')
      expect(projectRes.isError).toBe(false)
      expect(textOf(projectRes)).toBe('canti_project_query:ok')
      expect(inlineApproval).not.toHaveBeenCalled()

      // 2. Routine L3 domain write runs without prompting and posts its report to the fallback Space owner.
      const writeRes = await invoke('canti_task_update')
      expect(writeRes.isError).toBe(false)
      expect(textOf(writeRes)).toBe('canti_task_update:ok')
      expect(inlineApproval).not.toHaveBeenCalled()
      expect(ctx.humanInbox.list(owner, 'reports', { limit: 10 }).total).toBe(1)

      // 3. Risky external send pauses in-flight via inline approval and runs immediately once approved.
      const sendRes = await invoke('send_external_email')
      expect(sendRes.isError).toBe(false)
      expect(textOf(sendRes)).toBe('send_external_email:ok')
      expect(inlineApproval).toHaveBeenCalledTimes(1)
      expect(ran).toEqual(['canti_task_query', 'canti_project_query', 'canti_task_update', 'send_external_email'])
    } finally {
      release()
    }
  })
})
