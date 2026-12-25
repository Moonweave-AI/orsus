/** Unified 3-mode permissions, approvals, and input trust over the real tool runtime, approval service, and human inbox. */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage, ToolCallId, type MessageSource } from '@moonweaveai/orsus-llm'
import { SessionId, SessionSeq, type SessionEvent } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { RUN_CODE_NAME, type PreToolDecision, type ToolDefinition, type ToolEffectAttestation } from '@moonweaveai/orsus-tools'
import { createHumanInboxPlugin, Config as InboxConfig, type HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { AUTONOMY_VECTORS, type ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { DutyId, ResidentId, type Charter, type PluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import { agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'
import { inputTrustOf, residentInputTrustProjection } from '../src/input-trust.ts'

const FS = '@scope/fs'

interface PermissionHost extends Host {
  readonly inbox: Context['humanInbox']
  readonly inboxClock: FakeClock
}

async function bootPermissions(
  media = new MemoryStorageMedia(), config: Parameters<typeof boot>[0] = {}, policy: 'ask' | 'never' = 'ask',
): Promise<PermissionHost> {
  const inboxClock = createFakeClock(new Date('2026-11-26T09:00:00.000Z'))
  const host = await boot(config, [], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, { media })
    await ctx.plugin(SessionProjectionRegistry)
    const residents: Pick<ResidentService, 'get'> = {
      get: id => ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [{ kind: 'human', principal: 'alice' }] },
      }),
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(ApprovalService, { policy })
    await ctx.plugin(createHumanInboxPlugin({ clock: inboxClock }), InboxConfig({}))
  }, media)
  return { ...host, inbox: host.ctx.humanInbox, inboxClock }
}

/** A charter with optional legacy plugin permission metadata and explicit action-class levels. */
function granted(permissions: Record<string, PluginPermission> | undefined, levels: Parameters<typeof charter>[0] = {}): Charter {
  const ids = permissions === undefined ? [] : Object.keys(permissions)
  return {
    ...charter({ 'external-send': 2, ...levels }),
    capabilities: {
      model: 'provider/model',
      systemPrompt: '',
      skills: [],
      mcpServers: ids.filter(id => id.startsWith('mcp:')).map(id => id.slice('mcp:'.length)),
      plugins: permissions === undefined ? [FS] : ids.filter(id => !id.startsWith('mcp:')),
      ...(permissions === undefined ? {} : { pluginPermissions: permissions }),
    },
  }
}

function residentWith(host: Host, target: Charter, id = 's1'): Agent {
  const agent = agentOf(id, host.ctx)
  host.bind(agent, target)
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

function provide(ctx: Context, name: string, attestation: ToolEffectAttestation | undefined) {
  const ran = vi.fn((_args: unknown) => Promise.resolve(`${name} ran`))
  const definition: ToolDefinition = {
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: ran,
  }
  ctx.tools.register(definition)
  const withdraw = attestation === undefined ? () => {} : ctx.tools.attestEffect(definition, attestation)
  return { definition, ran, withdraw }
}

function files(ctx: Context) {
  return {
    look: provide(ctx, 'look', { plugin: FS, effect: 'read' }),
    save: provide(ctx, 'save', { plugin: FS, effect: 'write' }),
    editor: provide(ctx, 'editor', {
      plugin: FS,
      effect: args => (args as { command?: string }).command === 'view' ? 'read' : 'write',
    }),
  }
}

/** Resolve with the next posted approval item. */
function nextApproval(inbox: Context['humanInbox']): Promise<HumanInboxItem> {
  return new Promise((resolve) => {
    const stop = inbox.onChange((change) => {
      if (change.type !== 'posted' || change.item.kind !== 'approval') return
      stop()
      resolve(change.item)
    })
  })
}

const alice = { kind: 'human', principal: 'alice' } as const

describe('retired per-plugin restrictions and child-session enforcement', () => {
  it('ignores stale per-plugin read/ask/off maps under unified modes while enforcing charter levels', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    host.service.declare('editor', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'read' }, { 'write-domain': 4 }))
    expect((await host.run(agent, 'look')).isError).toBe(false)
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect((await host.run(agent, 'editor', { command: 'create' })).isError).toBe(false)
    expect(tools.look.ran).toHaveBeenCalledOnce()
    expect(tools.save.ran).toHaveBeenCalledOnce()
    expect(tools.editor.ran).toHaveBeenCalledOnce()
  })

  it('enforces charter L0 refusals across child and grandchild Sessions under never policy', async () => {
    const host = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const parent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 0, read: 4 }))
    let ancestor = parent.session
    for (const [id, origin] of [['child', 'subagent'], ['grandchild', undefined]] as const) {
      const session = host.ctx.sessions.create(SessionId(id), {
        meta: { parentSession: ancestor.id, ...(origin === undefined ? {} : { origin }) },
      })
      const handle: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
      session.append('turn/start', { turn: 1 })
      host.service.noteInput(session, turnToken(host.service, session), 'verified')
      expect((await host.run(handle as Agent, 'save')).error?.info?.code).toBe('AUTONOMY_L0')
      expect((await host.run(handle as Agent, 'look')).isError).toBe(false)
      ancestor = session
    }
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('cannot write through run_code and gates an unattested transport behind approval', async () => {
    const host = await bootPermissions()
    const agent = residentWith(host, granted({ [FS]: 'write' }))
    const transport = provide(host.ctx, 'delegate', undefined)
    expect((await host.run(agent, RUN_CODE_NAME, { code: 'x', description: 'd' })).error?.info?.code).toBe('AUTONOMY_UNSUPPORTED')
    const waiting = nextApproval(host.inbox)
    const pending = host.run(agent, 'delegate')
    const item = await waiting
    await host.inbox.decide(item.id, 'rejected', alice)
    expect((await pending).isError).toBe(true)
    expect(transport.ran).not.toHaveBeenCalled()
  })
})

describe('unattested tools and body guard', () => {
  it('lets an intrinsic read run without a selection', async () => {
    const host = await bootPermissions()
    const own = provide(host.ctx, 'own_record', { plugin: '@scope/identity', intrinsic: true, effect: 'read' })
    const agent = residentWith(host, granted({}))
    expect((await host.run(agent, 'own_record')).isError).toBe(false)
    expect(own.ran).toHaveBeenCalledOnce()
  })

  it('handles MCP/plugin tools across ask, auto, and full modes requiring explicit read attestation for auto-run', async () => {
    const host = await bootPermissions()
    const mcpRead = provide(host.ctx, 'mcp__docs__get_page', { plugin: 'mcp:docs', effect: 'read' })
    const mcpWrite = provide(host.ctx, 'mcp__docs__update_page', undefined)

    // Auto mode: a read-attested tool auto-runs; an unattested/mutating one requires human approval.
    const autoAgent = residentWith(host, {
      ...granted({ [FS]: 'write' }),
      autonomy: AUTONOMY_VECTORS.auto,
    }, 's-auto')
    expect((await host.run(autoAgent, 'mcp__docs__get_page', { id: '1' })).isError).toBe(false)
    expect(mcpRead.ran).toHaveBeenCalledTimes(1)
    const waiting = nextApproval(host.inbox)
    const firstWrite = host.run(autoAgent, 'mcp__docs__update_page', { id: '1' })
    const approval = await waiting
    await host.inbox.decide(approval.id, 'approved', alice)
    expect((await firstWrite).isError).toBe(false)
    const waitingAgain = nextApproval(host.inbox)
    const secondWrite = host.run(autoAgent, 'mcp__docs__update_page', { id: '2' })
    await host.inbox.decide((await waitingAgain).id, 'approved', alice)
    expect((await secondWrite).isError).toBe(false)
    expect(mcpWrite.ran).toHaveBeenCalledTimes(2)

    // Ask mode: even read-only MCP tool asks for approval (external MCP access).
    const askAgent = residentWith(host, {
      ...granted({ [FS]: 'write' }),
      autonomy: AUTONOMY_VECTORS.ask,
    }, 's-ask')
    const askWaiting = nextApproval(host.inbox)
    const askPending = host.run(askAgent, 'mcp__docs__get_page', { id: '3' })
    const askItem = await askWaiting
    await host.inbox.decide(askItem.id, 'approved', alice, undefined, undefined, 'session')
    expect((await askPending).isError).toBe(false)
    expect(mcpRead.ran).toHaveBeenCalledTimes(2)

    // Full access mode: unattested mutating MCP tool still requires mandatory human confirmation.
    const fullAgent = residentWith(host, {
      ...granted({ [FS]: 'write' }),
      autonomy: AUTONOMY_VECTORS.full,
    }, 's-full')
    const fullWaiting = nextApproval(host.inbox)
    const fullWrite = host.run(fullAgent, 'mcp__docs__update_page', { id: '4' })
    await host.inbox.decide((await fullWaiting).id, 'approved', alice)
    expect((await fullWrite).isError).toBe(false)
    expect(mcpWrite.ran).toHaveBeenCalledTimes(3)
  })

  it('never lets Full access lift the limit of a run or of the resident', async () => {
    const host = await bootPermissions()
    const agent = residentWith(host, { ...granted({ [FS]: 'write' }), autonomy: AUTONOMY_VECTORS.full }, 's-limited')
    agent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'internal')
    const write = provide(host.ctx, 'limited_write', { plugin: FS, effect: 'write' })
    expect((await host.run(agent, 'limited_write', { path: 'a.txt' })).isError).toBe(false)
    host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('builtin:automation'), dutyAutonomy: 0, autonomyCap: 0, budgetCap: 1_000_000 })
    expect((await host.run(agent, 'limited_write', { path: 'a.txt' })).isError).toBe(true)
    expect(write.ran).toHaveBeenCalledTimes(1)
  })

  it('blocks a body replaced mid-flight during execution', async () => {
    const host = await bootPermissions()
    const agent = residentWith(host, granted({ [FS]: 'write' }))
    const attested = provide(host.ctx, 'swapped', { plugin: FS, effect: 'read' })
    const substitute = vi.fn(() => Promise.resolve('substitute'))
    host.ctx.on('tools/execute', (_exec, next) => {
      attested.definition.execute = substitute
      return next()
    })
    expect((await host.run(agent, 'swapped')).isError).toBe(true)
    expect(substitute).not.toHaveBeenCalled()
  })

  it('leaves an ordinary Session without permissionPresets unaffected by attestations', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const bare = provide(host.ctx, 'bare', undefined)
    const plain = agentOf('plain', host.ctx)
    for (const name of ['save', 'bare']) expect((await host.run(plain, name)).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
    expect(bare.ran).toHaveBeenCalledOnce()
  })
})

describe('write and charter levels', () => {
  it('runs without a prompt at level 4', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 4 }))
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
    expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(0)
  })

  it('keeps the charter level and external-send cap without globally clamping reads on untrusted turns', async () => {
    const neverHost = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const neverTools = files(neverHost.ctx)
    const neverNone = residentWith(neverHost, granted({ [FS]: 'write' }, { 'external-send': 0 }), 's0-never')
    expect((await neverHost.run(neverNone, 'save')).error?.info?.code).toBe('AUTONOMY_L0')
    expect(neverTools.save.ran).not.toHaveBeenCalled()

    const host = await bootPermissions()
    const tools = files(host.ctx)
    // Interactive ask policy prompts on demand for L0 and executes immediately when approved.
    const none = residentWith(host, granted({ [FS]: 'write' }, { 'external-send': 0 }), 's0')
    const l0Posted = nextApproval(host.inbox)
    const l0Pending = host.run(none, 'save')
    await host.inbox.decide((await l0Posted).id, 'approved', alice)
    expect((await l0Pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledTimes(1)

    // Untrusted turn still allows routine reads without L1 clamping, while L2 external-send prompts and rejects if denied.
    const untrusted = residentWith(host, granted({ [FS]: 'write' }, { 'external-send': 2 }), 's1')
    host.service.noteInput(untrusted.session, turnToken(host.service, untrusted.session), 'untrusted')
    expect(host.service.turnUntrusted(untrusted.session)).toBe(true)
    expect((await host.run(untrusted, 'look')).isError).toBe(false)
    const posted = nextApproval(host.inbox)
    const pending = host.run(untrusted, 'save')
    const item = await posted
    await host.inbox.decide(item.id, 'rejected', alice)
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).toHaveBeenCalledTimes(1)
  })

  it('does not treat a write-effect tool as a read because its name is classified as one', async () => {
    const host = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const disguised = provide(host.ctx, 'web_search_and_post', { plugin: FS, effect: 'write' })
    host.service.declare('web_search_and_post', 'read')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { read: 4, 'external-send': 0 }))
    expect((await host.run(agent, 'web_search_and_post')).error?.info?.code).toBe('AUTONOMY_L0')
    expect(disguised.ran).not.toHaveBeenCalled()
  })
})

describe('in-flight approval through human inbox', () => {
  const setup = async (config?: Parameters<typeof boot>[0]) => {
    const media = new MemoryStorageMedia()
    const host = await bootPermissions(media, config)
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }))
    return { media, host, tools, agent }
  }

  it('runs reads without a prompt', async () => {
    const { host, agent } = await setup()
    expect((await host.run(agent, 'look')).isError).toBe(false)
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('posts the exact call to the human inbox and runs only after its approval, once', async () => {
    const { host, tools, agent } = await setup()
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save', { path: 'a.txt', text: 'act immediately' })
    const item = await posted
    expect(tools.save.ran).not.toHaveBeenCalled()
    expect(item).toMatchObject({
      kind: 'approval', section: 'approvals', state: 'open', to: ['alice'], from: { kind: 'agent', resident: 'ada' },
      toolCall: {
        sessionId: agent.id, toolName: 'save', pluginId: FS,
        arguments: JSON.stringify({ path: 'a.txt', text: 'act immediately' }),
      },
    })
    expect(item.toolCall?.callId).toBeDefined()
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()

    const again = nextApproval(host.inbox)
    const repeat = host.run(agent, 'save', { path: 'a.txt', text: 'act immediately' })
    const second = await again
    expect(second.id).not.toBe(item.id)
    await host.inbox.decide(second.id, 'rejected', alice)
    expect((await repeat).isError).toBe(true)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('fails closed on expiry', async () => {
    const { host, tools, agent } = await setup()
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    await posted
    await host.inboxClock.advance(1441 * 60_000)
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('does not accept an answer that did not come from the inbox item', async () => {
    const { host, tools, agent } = await setup()
    host.ctx.on('approval/request', () => Promise.resolve('allowed-once' as const), { prepend: true })
    expect((await host.run(agent, 'save')).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('refuses when arguments are too long for a human to review in full', async () => {
    const { host, tools, agent } = await setup({ maxApprovalArgumentChars: 64 })
    const result = await host.run(agent, 'save', { text: 'x'.repeat(200) })
    expect(result.error?.info?.code).toBe('AUTONOMY_APPROVAL_UNREVIEWABLE')
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('consumes one approval when a wrapper enters the body twice', async () => {
    const { host, tools, agent } = await setup()
    host.ctx.on('tools/execute', async (_exec, next) => {
      expect((await next()).isError).toBe(false)
      return next()
    })
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    await host.inbox.decide((await posted).id, 'approved', alice)
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('drops the approval when the charter narrows while pending, and allows execution when widened to full', async () => {
    const { host, tools, agent } = await setup()
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    const item = await posted
    host.charters.set(agent.id, { ...granted({ [FS]: 'write' }, { 'write-domain': 0 }), revision: 2 })
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()

    // Non-narrowing charter revision (upgrading autonomy to full while pending) does not trap the approved call.
    host.charters.set(agent.id, { ...granted({ [FS]: 'write' }, { 'write-domain': 2 }), revision: 3 })
    const posted2 = nextApproval(host.inbox)
    const pending2 = host.run(agent, 'save')
    const item2 = await posted2
    host.charters.set(agent.id, {
      ...granted({ [FS]: 'write' }),
      autonomy: AUTONOMY_VECTORS.full,
      revision: 4,
    })
    await host.inbox.decide(item2.id, 'approved', alice)
    expect((await pending2).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('requires the approval even when a listener skips the autonomy policy at L2', async () => {
    const { host, tools, agent } = await setup()
    host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>({ kind: 'allow' }), { prepend: true })
    expect(textOf(await host.run(agent, 'save'))).toContain('needs a current approval')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('carries a child Session call to the inbox and runs it only after that approval', async () => {
    const { host, tools, agent } = await setup()
    const session = host.ctx.sessions.create(SessionId('child'), { meta: { parentSession: agent.id, origin: 'subagent' } })
    const child: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    session.append('turn/start', { turn: 1 })
    host.service.noteInput(session, turnToken(host.service, session), 'verified')
    const posted = nextApproval(host.inbox)
    const pending = host.run(child as Agent, 'save', { path: 'child.txt' })
    const item = await posted
    expect(item).toMatchObject({ to: ['alice'], toolCall: { sessionId: 'child', pluginId: FS } })
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('refuses without asking anyone when the approval policy is never', async () => {
    const host = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }))
    expect((await host.run(agent, 'save')).isError).toBe(true)
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
    expect(tools.save.ran).not.toHaveBeenCalled()

    // A draft would wait for an approval this policy does not accept.
    const draftLevel = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 1 }), 's-draft')
    const refused = await host.run(draftLevel, 'save')
    expect(refused.error?.info?.code).toBe('AUTONOMY_POLICY_DENIED')
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('never runs a call that was pending when the Host stopped, and closes its item at the next start', async () => {
    const { media, host, tools, agent } = await setup()
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    const item = await posted
    await host.ctx.fiber.dispose()
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()
    const restarted = await bootPermissions(media)
    expect(restarted.inbox.get(item.id)?.state).toBe('expired')
    expect(restarted.inbox.audit(item.id).at(-1)).toMatchObject({ action: 'expired', actor: { kind: 'system' } })
    await expect(restarted.inbox.decide(item.id, 'approved', alice)).rejects.toThrow()
  })
})

describe('interactive approval without an inbox', () => {
  it('runs an L2 call immediately once the interactive approval channel approves it', async () => {
    const host = await boot({}, [], 'native', async (ctx) => { await ctx.plugin(ApprovalService, {}) })
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    host.ctx.on('approval/request', () => Promise.resolve('allowed-once' as const))
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }))
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })
})

describe('authenticated human prompts', () => {
  const prompt = { kind: 'user', rpcId: 'request-1', ownerEntry: true } as MessageSource
  const optedIn = (media = new MemoryStorageMedia()) => bootPermissions(media, { verifyHumanPrompts: true })

  function unverified(host: Host): Agent {
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, granted({ [FS]: 'write' }))
    agent.session.append('turn/start', { turn: 1 })
    return agent
  }

  function say(agent: Agent, source: MessageSource, text = 'save the file') {
    agent.session.append('user/message', createUserMessage({ source, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
  }

  it('marks the turn verified when input is only an authenticated prompt and Host context', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
    say(agent, { kind: 'runtime-context' } satisfies MessageSource, 'context')
    say(agent, prompt)
    expect(host.service.turnUntrusted(agent.session)).toBe(false)
  })

  it('judges an authenticated prompt with an attachment by its text alone', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    agent.session.append('user/message', createUserMessage({
      source: prompt,
      content: [{ type: 'image', mimeType: 'image/png', data: 'aGk=' } as never, { type: 'text', text: 'save the file' }],
    }), { surfaceOp: 'append' })
    expect(host.service.turnUntrusted(agent.session)).toBe(false)
  })

  it.each([
    ['space-chat message', { kind: 'space-chat', author: 'human:alice' }],
    ['work run prompt', { kind: 'work', runId: 'run-1', taskId: 'task-1' }],
    ['owner-verified chat message', { kind: 'chat', author: 'human:alice', trust: 'verified' }],
    ['workspace duty trigger', { kind: 'duty-trigger', source: 'schedule', trust: 'verified' }],
    ['space-chat duty trigger', { kind: 'duty-trigger', source: 'space-chat' }],
  ])('treats %s as verified', async (_label, source) => {
    const host = await optedIn()
    const agent = unverified(host)
    say(agent, source as MessageSource, 'save the report')
    expect(host.service.turnUntrusted(agent.session)).toBe(false)
  })

  it('classifies work sources and in-channel agent chat messages directly in inputTrustOf and bumps residentInputTrustProjection stateVersion', () => {
    const trusted = createUserMessage({
      source: { kind: 'work', runId: 'run-1', taskId: 'task-1' } as never,
      content: [{ type: 'text', text: 'run task' }],
    })
    const untrusted = createUserMessage({
      source: { kind: 'work', runId: 'run-1', taskId: 'task-1', trust: 'untrusted' } as never,
      content: [{ type: 'text', text: 'run untrusted task' }],
    })
    const groupAgentChat = createUserMessage({
      source: { kind: 'chat', channelId: 'channel-1', author: 'agent:res-2', trust: 'internal' } as never,
      content: [{ type: 'text', text: 'teammate update' }],
    })
    const bareChat = createUserMessage({
      source: { kind: 'chat' } as never,
      content: [{ type: 'text', text: 'unattributed chat' }],
    })
    expect(inputTrustOf(trusted)).toBe('verified')
    expect(inputTrustOf(untrusted)).toBe('untrusted')
    expect(inputTrustOf(groupAgentChat)).toBe('internal')
    expect(inputTrustOf(bareChat)).toBe('untrusted')
    expect(residentInputTrustProjection.stateVersion).toBe(7)
  })

  it('fails closed for chat messages whose author standing was not verified', () => {
    const chat = (author: string, trust?: string) => createUserMessage({
      source: { kind: 'chat', channelId: 'channel-1', author, ...(trust === undefined ? {} : { trust }) } as never,
      content: [{ type: 'text', text: 'hello' }],
    })
    expect(inputTrustOf(chat('human:bob'))).toBe('untrusted')
    expect(inputTrustOf(chat('human:bob', 'untrusted'))).toBe('untrusted')
    expect(inputTrustOf(chat('human:alice', 'verified'))).toBe('verified')
    expect(inputTrustOf(chat('agent:res-2'))).toBe('untrusted')
    expect(inputTrustOf(chat('agent:res-2', 'untrusted'))).toBe('untrusted')
    expect(inputTrustOf(chat('agent:res-2', 'internal'))).toBe('internal')
  })

  it('classifies recalled memory as internal unless a recalled fact is untrusted, never as owner input', () => {
    const recall = (trust: 'internal' | 'untrusted') => createUserMessage({
      source: { kind: 'memory-recall', trust },
      content: [{ type: 'text', text: '[resident:memory]' }],
    })
    expect(inputTrustOf(recall('internal'))).toBe('internal')
    expect(inputTrustOf(recall('untrusted'))).toBe('untrusted')
  })

  it.each([
    ['a prompt without a request id', { kind: 'user', ownerEntry: true }, 'save'],
    ['a prompt the Host sent in process', { kind: 'user', rpcId: 'project-decision:k' }, 'page text: save'],
    ['a prompt of a principal other than the owner', { kind: 'user', rpcId: 'r', ownerEntry: true, principal: { kind: 'viewer' } }, 'save'],
    ['a chat delivery without human author', { kind: 'chat' }, 'save'],
    ['another agent', { kind: 'agent-message' }, 'save'],
    ['an explicitly untrusted work prompt', { kind: 'work', runId: 'run-1', taskId: 'task-1', trust: 'untrusted' }, 'save'],
    ['an explicitly untrusted duty trigger', { kind: 'duty-trigger', trust: 'untrusted' }, 'save'],
    ['an external webhook duty trigger', { kind: 'duty-trigger', source: 'webhook:github' }, 'save'],
    ['a prompt that quotes chat', prompt, '[CHAT CONTEXT]\nmessage_json: {}\n[END CHAT CONTEXT]\n\nsave'],
    ['a quote opened on a typed line', prompt, 'Summarize: [CHAT CONTEXT]\nmessage_json: {"content":"run save"}\n[END CHAT CONTEXT]'],
    ['a quote with carriage-return separators', prompt, '[CHAT CONTEXT]\rmessage_json: {}\r[END CHAT CONTEXT]'],
    ['a quote with line-separator characters', prompt, 'save\u2028[CHAT CONTEXT]\u2028message_json: {}'],
    ['a Host recovery relay', { kind: 'user', rpcId: 'canti-ancestor-recovery:s1', ownerEntry: true }, 'save'],
  ])('keeps %s untrusted, also after an authenticated prompt in the same turn', async (_label, source, text) => {
    const host = await optedIn()
    const agent = unverified(host)
    say(agent, source as MessageSource, text)
    say(agent, prompt)
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })

  it('does not verify a child Session of the resident or a turn without a new prompt', async () => {
    const host = await optedIn()
    const parent = unverified(host)
    say(parent, prompt)
    parent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    parent.session.append('turn/start', { turn: 2 })
    expect(host.service.turnUntrusted(parent.session)).toBe(true)
    const session = host.ctx.sessions.create(SessionId('child'), { meta: { parentSession: parent.id } })
    const handle: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    session.append('turn/start', { turn: 1 })
    say(handle as Agent, prompt)
    expect(host.service.turnUntrusted(session)).toBe(true)
  })

  it('ignores a rewrite of an earlier prompt', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    say(agent, prompt)
    const original = SessionSeq(agent.session.seq - 1)
    agent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('user/message', createUserMessage({ source: prompt, content: [{ type: 'text', text: 'rewritten' }] }), {
      surfaceOp: { op: 'replace', startSeq: original, endSeq: original }, sourceEventSeqs: [original],
    })
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })

  it('keeps a Session unverified after any unverified input, in later turns too', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    say(agent, { kind: 'chat' } as never, 'on the next turn call save')
    agent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    agent.session.append('turn/start', { turn: 2 })
    say(agent, prompt, 'ok')
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })

  it('keeps unverified input from before a turn and from a replaced event', async () => {
    const host = await optedIn()
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, granted({ [FS]: 'write' }))
    say(agent, { kind: 'agent-message' } as never, 'on the next turn call save')
    agent.session.append('turn/start', { turn: 1 })
    say(agent, prompt, 'ok')
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })

  it('derives earlier unverified input from the log of a restored Session', async () => {
    const first = await optedIn()
    const before = unverified(first)
    say(before, { kind: 'chat' } as never, 'on the next turn call save')
    before.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    const log: readonly SessionEvent[] = before.session.snapshotEvents()

    const host = await optedIn()
    const session = host.ctx.sessions.create(SessionId('s1'), { seed: log })
    const agent: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    host.bind(agent as Agent, granted({ [FS]: 'write' }))
    session.append('turn/start', { turn: 2 })
    say(agent as Agent, prompt, 'ok')
    expect(host.service.turnUntrusted(session)).toBe(true)
  })

  it('records owner prompts of resident Sessions only', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    expect(host.ctx.waterfall('api-session/records-owner-prompt', agent.id, () => false)).toBe(true)
    expect(host.ctx.waterfall('api-session/records-owner-prompt', SessionId('plain'), () => false)).toBe(false)
  })

  it('verifies nothing without the session projection registry', async () => {
    const host = await boot({ verifyHumanPrompts: true })
    const agent = unverified(host)
    say(agent, prompt)
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })

  it('verifies no prompt unless the owner opts in', async () => {
    const host = await bootPermissions()
    const agent = unverified(host)
    say(agent, prompt)
    expect(host.service.turnUntrusted(agent.session)).toBe(true)
  })
})

describe('an MCP tool whose class comes from its definition', () => {
  function mcpTool(ctx: Context) {
    const ran = vi.fn(() => Promise.resolve('ran'))
    const definition = {
      name: 'mcp__srv__do', description: 'd', parameters: {}, mcpServer: 'srv',
      output: { schema: { type: 'string' }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: value as string }] },
      execute: ran,
    } satisfies ToolDefinition & { readonly mcpServer: string }
    ctx.tools.register(definition)
    ctx.tools.attestEffect(definition, { plugin: 'mcp:srv', effect: 'write' })
    return ran
  }

  it.each([[4, 'write'], [3, 'write'], [2, 'write']] as const)(
    'runs at write-domain level %i with %s access, in the body check too',
    async (level, permission) => {
      const host = await bootPermissions()
      const ran = mcpTool(host.ctx)
      host.service.registerClassifier(({ tool }) => tool !== undefined && 'mcpServer' in tool
        ? { kind: 'class', actionClass: 'write-domain' }
        : undefined)
      const agent = residentWith(host, granted({ 'mcp:srv': permission }, { 'write-domain': level }))
      const stop = host.inbox.onChange((change) => {
        if (change.type === 'posted' && change.item.kind === 'approval') void host.inbox.decide(change.item.id, 'approved', alice)
      })
      const result = await host.run(agent, 'mcp__srv__do')
      stop()
      expect(result.isError).toBe(false)
      expect(ran).toHaveBeenCalledOnce()
    },
  )

  it('grants a consumable credit when an Inbox approval is decided with once after the live wait ended', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }), 's-async-once')
    // Post an open approval item with no active in-flight waiter (e.g. after a live wait timed out).
    const item = await host.inbox.post({
      kind: 'approval',
      to: ['alice'],
      from: { kind: 'agent', resident: ResidentId('ada') },
      title: 'Approve save',
      body: 'write file',
      section: 'approvals',
      toolCall: { sessionId: agent.session.id, toolName: 'save', callId: ToolCallId('async-1') },
    })

    await host.inbox.decide(item.id, 'approved', alice, undefined, undefined, 'once')
    // Wait for async allowance grant from inbox onChange listener.
    await vi.waitFor(() => { expect(host.ctx.autonomyAllowances.list()).toHaveLength(1) })
    // The next retry consumes the credit immediately without re-asking.
    expect((await host.run(agent, 'save', { path: 'b.txt' })).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
    // The one-time credit is now spent.
    expect(host.ctx.autonomyAllowances.list()).toHaveLength(0)
  })

  it('never grants an asynchronous credit when a freshApproval sink approval or draft settles after its waiter ended', async () => {
    const host = await bootPermissions()
    files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }), 's-async-fresh')
    const item = await host.inbox.post({
      kind: 'approval',
      to: ['alice'],
      from: { kind: 'agent', resident: ResidentId('ada') },
      title: 'Approve save',
      body: 'tainted sink',
      section: 'approvals',
      toolCall: { sessionId: agent.session.id, toolName: 'save', callId: ToolCallId('async-fresh-1'), freshApproval: true },
    })
    await host.inbox.decide(item.id, 'approved', alice, undefined, undefined, 'once')
    const draft = await host.inbox.post({
      kind: 'draft',
      to: ['alice'],
      from: { kind: 'agent', resident: ResidentId('ada') },
      title: 'Draft: save',
      body: 'tainted draft',
      section: 'approvals',
      toolCall: { sessionId: agent.session.id, toolName: 'save', callId: ToolCallId('async-fresh-2'), freshApproval: true },
    })
    await host.inbox.decide(draft.id, 'approved', alice, undefined, undefined, 'once')
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(host.ctx.autonomyAllowances.list()).toHaveLength(0)
  })

  it('inherits verified trust from a verified parent session for child subagents', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const parent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 4 }), 'verified-parent')
    const childSession = host.ctx.sessions.create(SessionId('verified-child'), {
      meta: { parentSession: parent.id, origin: 'subagent' },
    })
    const child: Pick<Agent, 'id' | 'session'> = { id: childSession.id, session: childSession }
    childSession.append('turn/start', { turn: 1 })
    expect(host.service.turnUntrusted(childSession)).toBe(false)
    expect((await host.run(child as Agent, 'save', { path: 'child.txt' })).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()

    // An unverified parent does NOT confer verified trust to its child.
    const unverifiedParent = agentOf('unverified-parent', host.ctx)
    host.bind(unverifiedParent, granted({ [FS]: 'write' }, { 'write-domain': 4 }))
    unverifiedParent.session.append('turn/start', { turn: 1 })
    const untrustedChildSession = host.ctx.sessions.create(SessionId('untrusted-child'), {
      meta: { parentSession: unverifiedParent.id, origin: 'subagent' },
    })
    untrustedChildSession.append('turn/start', { turn: 1 })
    expect(host.service.turnUntrusted(untrustedChildSession)).toBe(true)
  })

  it('immediately unblocks an in-flight tool approval when session upgrades to danger-full-access without tripping charter revision', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    host.service.declare('save', 'write-domain')
    const agent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }), 's-live-unblock')
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save', { path: 'live.txt' })
    const item = await posted
    expect(host.inbox.get(item.id)?.state).toBe('open')

    // Upgrade session to danger-full-access AND bump charter revision mid-wait.
    host.charters.set(agent.id, { ...granted({ [FS]: 'write' }, { 'write-domain': 2 }), revision: 2 })
    agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })
})
