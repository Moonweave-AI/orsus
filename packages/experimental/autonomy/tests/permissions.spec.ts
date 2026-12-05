/** Per-plugin read, ask, and write over the real tool runtime, approval service, and human inbox. */

import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createUserMessage, ToolCallId, type MessageSource } from '@moonweaveai/dsh-llm'
import { SessionId, SessionSeq, type SessionEvent } from '@moonweaveai/dsh-session'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import ApprovalService from '@moonweaveai/dsh-user-approval'
import { RUN_CODE_NAME, type PreToolDecision, type ToolDefinition, type ToolEffectAttestation } from '@moonweaveai/dsh-tools'
import { createHumanInboxPlugin, Config as InboxConfig, type HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type Charter, type PluginPermission } from '@moonweaveai/dsh-experimental-resident/types'
import { agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'
import { inputTrustOf, residentInputTrustProjection } from '../src/input-trust.ts'

const FS = '@scope/fs'
const NOTES = '@scope/notes'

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

/** A charter that selects exactly the plugins of `permissions`; `undefined` stores capabilities without a map. */
function granted(permissions: Record<string, PluginPermission> | undefined, levels: Parameters<typeof charter>[0] = {}): Charter {
  const ids = permissions === undefined ? [] : Object.keys(permissions)
  return {
    ...charter({ 'external-send': 4, ...levels }),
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

describe('read', () => {
  it('runs attested reads, refuses writes under never policy, and prompts on demand under ask policy', async () => {
    const neverHost = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const neverTools = files(neverHost.ctx)
    const neverAgent = residentWith(neverHost, granted({ [FS]: 'read' }, { 'write-domain': 4 }))
    expect((await neverHost.run(neverAgent, 'look')).isError).toBe(false)
    expect((await neverHost.run(neverAgent, 'editor', { command: 'view' })).isError).toBe(false)
    for (const [name, args] of [['save', {}], ['editor', { command: 'create' }], ['editor', {}]] as const) {
      const result = await neverHost.run(neverAgent, name, args)
      expect(result.error?.info?.code).toBe('AUTONOMY_PLUGIN_READ_ONLY')
      expect(textOf(result)).toContain(FS)
    }
    expect(neverTools.save.ran).not.toHaveBeenCalled()
    expect(neverTools.editor.ran).toHaveBeenCalledTimes(1)
    expect(neverHost.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)

    // Under interactive ask policy, read-only write calls prompt on demand and continue immediately when approved.
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'read' }, { 'write-domain': 4 }))
    const waiting = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    const item = await waiting
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledTimes(1)

    const rejectWaiting = nextApproval(host.inbox)
    const rejectPending = host.run(agent, 'editor', { command: 'create' })
    const rejectItem = await rejectWaiting
    await host.inbox.decide(rejectItem.id, 'rejected', alice)
    expect((await rejectPending).isError).toBe(true)
    expect(tools.editor.ran).not.toHaveBeenCalled()
  })

  it('keeps the refusal when listeners allow, ask, or skip the autonomy policy', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'read' }))
    const answered = vi.fn(() => Promise.resolve('allowed-once' as const))
    host.ctx.on('approval/request', answered, { prepend: true })
    for (const decision of [{ kind: 'allow' }, { kind: 'ask' }] satisfies PreToolDecision[]) {
      const stop = host.ctx.on('tools/pre-execute', () => Promise.resolve<PreToolDecision>(decision), { prepend: true })
      expect(textOf(await host.run(agent, 'save'))).toContain('read-only')
      stop()
    }
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('applies read to a stored agent without a permission map, refusing writes under never and prompting under ask', async () => {
    const neverHost = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const neverTools = files(neverHost.ctx)
    const targets = [granted(undefined), charter()]
    for (const [index, target] of targets.entries()) {
      const agent = residentWith(neverHost, target, `s${index}`)
      expect((await neverHost.run(agent, 'look')).isError).toBe(false)
      expect((await neverHost.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_PLUGIN_READ_ONLY')
    }
    expect(neverTools.save.ran).not.toHaveBeenCalled()

    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted(undefined), 's-ask-default')
    const waiting = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    await host.inbox.decide((await waiting).id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledTimes(1)
  })

  it('rechecks the permission at the body when it narrows after admission', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'write' }))
    host.ctx.on('tools/execute', (_exec, next) => {
      host.charters.set(agent.id, granted({ [FS]: 'read' }))
      return next()
    })
    expect(textOf(await host.run(agent, 'save'))).toContain('read-only')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('cannot write without approval through a child, fork, or grandchild Session of the resident', async () => {
    const host = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const tools = files(host.ctx)
    const parent = residentWith(host, granted({ [FS]: 'read' }))
    let ancestor = parent.session
    for (const [id, origin] of [['child', 'subagent'], ['grandchild', undefined]] as const) {
      const session = host.ctx.sessions.create(SessionId(id), {
        meta: { parentSession: ancestor.id, ...(origin === undefined ? {} : { origin }) },
      })
      const handle: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
      session.append('turn/start', { turn: 1 })
      host.service.noteInput(session, turnToken(host.service, session), 'verified')
      expect((await host.run(handle as Agent, 'save')).error?.info?.code).toBe('AUTONOMY_PLUGIN_READ_ONLY')
      expect((await host.run(handle as Agent, 'look')).isError).toBe(false)
      ancestor = session
    }
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('cannot write through run_code and gates an unattested transport behind approval', async () => {
    const host = await bootPermissions()
    const agent = residentWith(host, granted({ [FS]: 'read' }))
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

describe('unavailable and unattested tools', () => {
  it('routes unmapped installed plugins through approval under ask/auto, allows under full, and refuses under never', async () => {
    const neverHost = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const neverTools = files(neverHost.ctx)
    for (const [index, permissions] of [{ [NOTES]: 'write' as const }, {}].entries()) {
      const agent = residentWith(neverHost, granted(permissions), `s-never-${index}`)
      for (const name of ['look', 'save']) {
        expect((await neverHost.run(agent, name)).error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
      }
    }
    expect(neverTools.look.ran).not.toHaveBeenCalled()
    expect(neverTools.save.ran).not.toHaveBeenCalled()

    const host = await bootPermissions()
    const tools = files(host.ctx)
    const autoAgent = residentWith(host, granted({ [NOTES]: 'write' }), 's-unmapped-auto')
    const waiting = nextApproval(host.inbox)
    const pending = host.run(autoAgent, 'save')
    const item = await waiting
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledTimes(1)

    const rejectWaiting = nextApproval(host.inbox)
    const rejectPending = host.run(residentWith(host, granted({}), 's-unmapped-reject'), 'look')
    const rejectItem = await rejectWaiting
    await host.inbox.decide(rejectItem.id, 'rejected', alice)
    expect((await rejectPending).isError).toBe(true)
    expect(tools.look.ran).not.toHaveBeenCalled()

    const fullAgent = residentWith(host, {
      ...granted({}),
      autonomy: {
        'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
        'external-send': 4, 'merge-deploy': 4, 'spend': 0, 'workforce': 4,
      },
    }, 's-unmapped-full')
    expect((await host.run(fullAgent, 'look')).isError).toBe(false)
    expect((await host.run(fullAgent, 'save')).isError).toBe(false)
    expect(tools.look.ran).toHaveBeenCalledTimes(1)
    expect(tools.save.ran).toHaveBeenCalledTimes(2)
  })

  it('refuses a selected plugin omitted from the stored map under never and prompts under ask/auto', async () => {
    const neverHost = await bootPermissions(new MemoryStorageMedia(), {}, 'never')
    const neverTools = files(neverHost.ctx)
    const target = granted({ [NOTES]: 'write' })
    const neverAgent = residentWith(neverHost, { ...target, capabilities: { ...target.capabilities!, plugins: [NOTES, FS] } })
    expect((await neverHost.run(neverAgent, 'look')).error?.info?.code).toBe('AUTONOMY_PLUGIN_UNAVAILABLE')
    expect(neverTools.look.ran).not.toHaveBeenCalled()

    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, { ...target, capabilities: { ...target.capabilities!, plugins: [NOTES, FS] } })
    const waiting = nextApproval(host.inbox)
    const pending = host.run(agent, 'look')
    const item = await waiting
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(tools.look.ran).toHaveBeenCalledOnce()
  })

  it('lets an intrinsic read run without a selection', async () => {
    const host = await bootPermissions()
    const own = provide(host.ctx, 'own_record', { plugin: '@scope/identity', intrinsic: true, effect: 'read' })
    const agent = residentWith(host, granted({}))
    expect((await host.run(agent, 'own_record')).isError).toBe(false)
    expect(own.ran).toHaveBeenCalledOnce()
  })

  it('handles unattested MCP/plugin tools across ask, auto, and full modes instead of failing UNSUPPORTED', async () => {
    const host = await bootPermissions()
    const mcpRead = provide(host.ctx, 'mcp__docs__get_page', undefined)
    const mcpWrite = provide(host.ctx, 'mcp__docs__update_page', undefined)

    // Auto mode: a read-only unattested tool auto-runs; a mutating one has no declared class, so it is an external send
    // that needs a human decision of its own on every call, whatever scope the human picks.
    const autoAgent = residentWith(host, granted({ [FS]: 'write' }), 's-auto')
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

    // Ask every time mode: even read-only unattested tool asks for approval.
    const askAgent = residentWith(host, granted({ [FS]: 'write' }, { 'write-domain': 2 }), 's-ask')
    const askWaiting = nextApproval(host.inbox)
    const askPending = host.run(askAgent, 'mcp__docs__get_page', { id: '3' })
    const askItem = await askWaiting
    await host.inbox.decide(askItem.id, 'approved', alice, undefined, undefined, 'session')
    expect((await askPending).isError).toBe(false)
    expect(mcpRead.ran).toHaveBeenCalledTimes(2)

    // Full access mode: the decision of an external send stays, so even then a human decides the call.
    const fullAgent = residentWith(host, {
      ...granted({ [FS]: 'write' }),
      autonomy: {
        'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
        'external-send': 2, 'merge-deploy': 2, 'spend': 0, 'workforce': 3,
      },
    }, 's-full')
    const fullWaiting = nextApproval(host.inbox)
    const fullWrite = host.run(fullAgent, 'mcp__docs__update_page', { id: '4' })
    await host.inbox.decide((await fullWaiting).id, 'approved', alice)
    expect((await fullWrite).isError).toBe(false)
    expect(mcpWrite.ran).toHaveBeenCalledTimes(3)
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

  it('leaves an ordinary Session unaffected by attestations and permissions', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const bare = provide(host.ctx, 'bare', undefined)
    const plain = agentOf('plain', host.ctx)
    for (const name of ['save', 'bare']) expect((await host.run(plain, name)).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
    expect(bare.ran).toHaveBeenCalledOnce()
  })
})

describe('write', () => {
  it('runs without a prompt at level 4', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'write' }))
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
    expect(host.inbox.list('alice', 'approvals', { limit: 10 }).total).toBe(0)
  })

  it('keeps the charter level, the external-send cap, and the untrusted-input limit', async () => {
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

    const untrusted = residentWith(host, granted({ [FS]: 'write' }), 's1')
    host.service.noteInput(untrusted.session, turnToken(host.service, untrusted.session), 'untrusted')
    expect((await host.run(untrusted, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect((await host.run(untrusted, 'look')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).toHaveBeenCalledTimes(1)
    const capped = residentWith(host, granted({ [FS]: 'write' }, { 'external-send': 2 }), 's2')
    const posted = nextApproval(host.inbox)
    const pending = host.run(capped, 'save')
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

describe('ask', () => {
  const setup = async (config?: Parameters<typeof boot>[0]) => {
    const media = new MemoryStorageMedia()
    const host = await bootPermissions(media, config)
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'ask' }))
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

  it('drops the approval when the charter narrows while pending, and allows execution when revised without narrowing or widened to full', async () => {
    const { host, tools, agent } = await setup()
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save')
    const item = await posted
    host.charters.set(agent.id, { ...granted({ [FS]: 'read' }), revision: 2 })
    await host.inbox.decide(item.id, 'approved', alice)
    expect((await pending).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()

    // Non-narrowing charter revision (e.g. upgrading autonomy to full while pending) does not trap the approved call.
    host.charters.set(agent.id, { ...granted({ [FS]: 'ask' }), revision: 3 })
    const posted2 = nextApproval(host.inbox)
    const pending2 = host.run(agent, 'save')
    const item2 = await posted2
    host.charters.set(agent.id, {
      ...granted({ [FS]: 'write' }),
      autonomy: {
        'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
        'external-send': 4, 'merge-deploy': 4, 'spend': 0, 'workforce': 4,
      },
      revision: 4,
    })
    await host.inbox.decide(item2.id, 'approved', alice)
    expect((await pending2).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('requires the approval even when a listener skips the autonomy policy at level 4', async () => {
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
    const agent = residentWith(host, granted({ [FS]: 'ask' }))
    expect((await host.run(agent, 'save')).isError).toBe(true)
    expect(host.inbox.list('alice', undefined, { limit: 10 }).total).toBe(0)
    expect(tools.save.ran).not.toHaveBeenCalled()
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

describe('ask without an inbox', () => {
  it('refuses the write even when another answerer would allow it', async () => {
    const host = await boot({}, [], 'native', async (ctx) => { await ctx.plugin(ApprovalService, {}) })
    const tools = files(host.ctx)
    host.ctx.on('approval/request', () => Promise.resolve('allowed-once' as const))
    const agent = residentWith(host, granted({ [FS]: 'ask' }))
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_NO_INBOX')
    expect(tools.save.ran).not.toHaveBeenCalled()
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

  it('lifts the untrusted limit for a turn whose input is only an authenticated prompt and Host context', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = unverified(host)
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    say(agent, { kind: 'runtime-context' } satisfies MessageSource, 'context')
    say(agent, prompt)
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it('judges an authenticated prompt with an attachment by its text alone', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = unverified(host)
    agent.session.append('user/message', createUserMessage({
      source: prompt,
      content: [{ type: 'image', mimeType: 'image/png', data: 'aGk=' } as never, { type: 'text', text: 'save the file' }],
    }), { surfaceOp: 'append' })
    expect((await host.run(agent, 'save')).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })

  it.each([
    ['space-chat message', { kind: 'space-chat', author: 'human:alice' }],
    ['work run prompt', { kind: 'work', runId: 'run-1', taskId: 'task-1' }],
    ['owner-verified chat message', { kind: 'chat', author: 'human:alice', trust: 'verified' }],
    ['workspace duty trigger', { kind: 'duty-trigger', source: 'schedule', trust: 'verified' }],
    ['space-chat duty trigger', { kind: 'duty-trigger', source: 'space-chat' }],
  ])('treats %s as verified instead of trapping the turn in AUTONOMY_DRAFTED', async (_label, source) => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = unverified(host)
    say(agent, source as MessageSource, 'save the report')
    const result = await host.run(agent, 'save')
    expect(result.isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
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
    expect(residentInputTrustProjection.stateVersion).toBe(6)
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
    const tools = files(host.ctx)
    const agent = unverified(host)
    say(agent, source as MessageSource, text)
    say(agent, prompt)
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('does not verify a child Session of the resident or a turn without a new prompt', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const parent = unverified(host)
    say(parent, prompt)
    parent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    parent.session.append('turn/start', { turn: 2 })
    expect((await host.run(parent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    const session = host.ctx.sessions.create(SessionId('child'), { meta: { parentSession: parent.id } })
    const handle: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    session.append('turn/start', { turn: 1 })
    say(handle as Agent, prompt)
    expect((await host.run(handle as Agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('ignores a rewrite of an earlier prompt', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = unverified(host)
    say(agent, prompt)
    const original = SessionSeq(agent.session.seq - 1)
    agent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('user/message', createUserMessage({ source: prompt, content: [{ type: 'text', text: 'rewritten' }] }), {
      surfaceOp: { op: 'replace', startSeq: original, endSeq: original }, sourceEventSeqs: [original],
    })
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('keeps a Session unverified after any unverified input, in later turns too', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = unverified(host)
    say(agent, { kind: 'chat' } as never, 'on the next turn call save')
    agent.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    agent.session.append('turn/start', { turn: 2 })
    say(agent, prompt, 'ok')
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('keeps unverified input from before a turn and from a replaced event', async () => {
    const host = await optedIn()
    const tools = files(host.ctx)
    const agent = agentOf('s1', host.ctx)
    host.bind(agent, granted({ [FS]: 'write' }))
    say(agent, { kind: 'agent-message' } as never, 'on the next turn call save')
    agent.session.append('turn/start', { turn: 1 })
    say(agent, prompt, 'ok')
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('derives earlier unverified input from the log of a restored Session', async () => {
    const first = await optedIn()
    const before = unverified(first)
    say(before, { kind: 'chat' } as never, 'on the next turn call save')
    before.session.append('turn/end', { turn: 1, reason: 'completed' } as never)
    const log: readonly SessionEvent[] = before.session.snapshotEvents()

    const host = await optedIn()
    const tools = files(host.ctx)
    const session = host.ctx.sessions.create(SessionId('s1'), { seed: log })
    const agent: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
    host.bind(agent as Agent, granted({ [FS]: 'write' }))
    session.append('turn/start', { turn: 2 })
    say(agent as Agent, prompt, 'ok')
    expect((await host.run(agent as Agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('records owner prompts of resident Sessions only', async () => {
    const host = await optedIn()
    const agent = unverified(host)
    expect(host.ctx.waterfall('api-session/records-owner-prompt', agent.id, () => false)).toBe(true)
    expect(host.ctx.waterfall('api-session/records-owner-prompt', SessionId('plain'), () => false)).toBe(false)
  })

  it('verifies nothing without the session projection registry', async () => {
    const host = await boot({ verifyHumanPrompts: true })
    const tools = files(host.ctx)
    const agent = unverified(host)
    say(agent, prompt)
    expect((await host.run(agent, 'save')).isError).toBe(true)
    expect(tools.save.ran).not.toHaveBeenCalled()
  })

  it('verifies no prompt unless the owner opts in', async () => {
    const host = await bootPermissions()
    const agent = unverified(host)
    files(host.ctx)
    say(agent, prompt)
    expect((await host.run(agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
  })
})

describe('an MCP tool whose class comes from its definition', () => {
  const alice = { kind: 'human', principal: 'alice' } as const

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

  it.each([[4, 'write'], [3, 'write'], [2, 'write'], [4, 'ask']] as const)(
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
    const agent = residentWith(host, granted({ [FS]: 'ask' }), 's-async-once')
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
    const agent = residentWith(host, granted({ [FS]: 'ask' }), 's-async-fresh')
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

  it('inherits verified trust from a verified parent session for child subagents without clamping to L1', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const parent = residentWith(host, granted({ [FS]: 'write' }), 'verified-parent')
    const childSession = host.ctx.sessions.create(SessionId('verified-child'), {
      meta: { parentSession: parent.id, origin: 'subagent' },
    })
    const child: Pick<Agent, 'id' | 'session'> = { id: childSession.id, session: childSession }
    childSession.append('turn/start', { turn: 1 })
    // No explicit noteInput('verified') on the child: it must inherit verified=true from parent!
    expect((await host.run(child as Agent, 'save', { path: 'child.txt' })).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()

    // An unverified parent does NOT confer verified trust to its child.
    const unverifiedParent = agentOf('unverified-parent', host.ctx)
    host.bind(unverifiedParent, granted({ [FS]: 'write' }))
    unverifiedParent.session.append('turn/start', { turn: 1 })
    const untrustedChildSession = host.ctx.sessions.create(SessionId('untrusted-child'), {
      meta: { parentSession: unverifiedParent.id, origin: 'subagent' },
    })
    const untrustedChild: Pick<Agent, 'id' | 'session'> = { id: untrustedChildSession.id, session: untrustedChildSession }
    untrustedChildSession.append('turn/start', { turn: 1 })
    expect((await host.run(untrustedChild as Agent, 'save')).error?.info?.code).toBe('AUTONOMY_DRAFTED')
  })

  it('immediately unblocks an in-flight tool approval when session upgrades to danger-full-access without tripping charter revision', async () => {
    const host = await bootPermissions()
    const tools = files(host.ctx)
    const agent = residentWith(host, granted({ [FS]: 'ask' }), 's-live-unblock')
    const posted = nextApproval(host.inbox)
    const pending = host.run(agent, 'save', { path: 'live.txt' })
    const item = await posted
    expect(host.inbox.get(item.id)?.state).toBe('open')

    // Upgrade session to danger-full-access AND bump charter revision mid-wait.
    host.charters.set(agent.id, { ...granted({ [FS]: 'ask' }), revision: 2 })
    agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    expect((await pending).isError).toBe(false)
    expect(tools.save.ran).toHaveBeenCalledOnce()
  })
})
