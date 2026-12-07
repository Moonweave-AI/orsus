/** Resident thread controls: persistent freezes, kept input, stale bindings, and editor-only release. */

import { describe, expect, it, vi } from 'vitest'
import type { ToolDefinition, ToolExecution, ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import { createUserMessage, ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId, SessionUseDenied } from '@moonweaveai/cantilune-session'
import {
  CharterApprovalRejected, CharterVerificationFailed, ResidentArchived, ResidentControlsClosed, ResidentId, ResidentNotFound,
  ResidentThreadFrozen, ThreadFreezeStale, ThreadNotFrozen, TopicKey,
} from '../src/index.ts'
import type { ApprovalRef, CharterResolver } from '../src/index.ts'
import { ResidentToolPolicySeat } from '../src/tool-policy.ts'
import { THREAD_FREEZE_CANCEL_REASON } from '../src/controls.ts'
import { directoryResolver } from './charter-fixtures.ts'
import { approval, charterDraft, provisionRequest, boot as bootRegistry, makeRoot } from './harness.ts'
import { bootHost, makeDisk, stopHost } from './threads-fixtures.ts'
import type { Host } from './threads-fixtures.ts'

const EDITOR: ApprovalRef = { ...approval, principal: 'principal-editor', requestId: 'release-1' }
const OUTSIDER: ApprovalRef = { ...approval, principal: 'principal-outsider', requestId: 'release-2' }
const directory = directoryResolver({
  presets: ['default'], skills: [], pages: ['page-research'], humans: ['principal-owner', 'principal-editor'],
  approvers: { 'principal-owner': 'accepted', 'principal-editor': 'accepted', 'principal-outsider': 'not-an-editor' },
})

function message(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

async function provisioned(host: Host): Promise<ResidentId> {
  return (await host.ctx.residents.provision(provisionRequest('Ada', { charter: charterDraft() }), approval)).id
}

async function running(host: Host, work: () => void): Promise<void> {
  const started = new Promise<void>((resolve) => {
    host.ctx.on('agent/status', ({ status }) => { if (status === 'running') resolve() })
  })
  work()
  await started
}

describe('freezeThread', () => {
  it('stores the freeze, cancels the running turn, and keeps pending input', async () => {
    const host = await bootHost(await makeDisk(), { script: ['hang'], charterResolver: directory })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await running(host, () => { agent.followup(message('first')) })
    agent.followup(message('second'))
    expect(agent.inbox.nextTurn).toHaveLength(1)

    const receipt = await host.ctx.residentControls.freezeThread({
      sessionId: agent.id, residentId: id, reason: 'loop', incidentId: 'incident-1',
    })
    await agent.whenIdle()

    expect(receipt).toMatchObject({ alreadyFrozen: false, turnCancelled: true, freeze: { reason: 'loop', incidentId: 'incident-1' } })
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(true)
    expect(host.ctx.residentControls.frozenThreads(id)).toEqual([receipt.freeze])
    expect(agent.inbox.nextTurn).toHaveLength(1)
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'turn/end', data: expect.objectContaining({ reason: { kind: 'aborted', reason: { kind: 'hook', reason: THREAD_FREEZE_CANCEL_REASON } } }) as object,
    }))
  })

  it('is idempotent and reports a frozen thread without rewriting its record', async () => {
    const host = await bootHost(await makeDisk(), { charterResolver: directory })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    const first = await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'one' })
    await host.clock.advance(60_000)
    const second = await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'two' })
    expect(first).toMatchObject({ alreadyFrozen: false, turnCancelled: false })
    expect(second).toMatchObject({ alreadyFrozen: true, turnCancelled: false })
    expect(second.freeze).toEqual(first.freeze)
  })

  it('cancels a turn that starts on a live frozen Agent and keeps its input', async () => {
    const host = await bootHost(await makeDisk(), { script: ['hang'] })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'loop' })
    await running(host, () => {
      agent.followup(message('late'))
      agent.followup(message('later'))
    })
    await agent.whenIdle()
    expect(agent.status).toBe('idle')
    expect(agent.session.snapshotEvents().filter(event => event.type === 'step/start')).toEqual([])
    expect(agent.inbox.nextTurn.map(item => item.content)).toEqual([
      [{ type: 'text', text: 'late' }], [{ type: 'text', text: 'later' }],
    ])
  })

  it.each([
    ['another resident', async (host: Host, id: ResidentId, session: SessionId) => ({ session, resident: await other(host, id) })],
    ['an unbound Session', async (_host: Host, id: ResidentId) => ({ session: SessionId('resident-unbound'), resident: id })],
  ])('rejects a stale binding for %s and writes nothing', async (_name, pick) => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    const { session, resident } = await pick(host, id, agent.id)
    await expect(host.ctx.residentControls.freezeThread({ sessionId: session, residentId: resident, reason: 'x' }))
      .rejects.toBeInstanceOf(ThreadFreezeStale)
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(false)
    expect(host.ctx.residentControls.frozenThreads(id)).toEqual([])
  })

  it('rejects a missing and an archived resident', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await expect(host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: ResidentId('ghost'), reason: 'x' }))
      .rejects.toMatchObject({ code: 'freeze-stale' })
    await host.ctx.residents.archive(id, approval)
    await expect(host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'x' }))
      .rejects.toMatchObject({ code: 'freeze-stale' })
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(false)
  })
})

async function other(host: Host, id: ResidentId): Promise<ResidentId> {
  const second = (await host.ctx.residents.provision(provisionRequest('Bob'), approval)).id
  expect(second).not.toBe(id)
  return second
}

describe('enforcement on a frozen thread', () => {
  it('refuses to open the thread and denies every Session use', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    const { freeze } = await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'loop' })

    await expect(host.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentThreadFrozen)
    expect(() => { host.ctx.sessions.assertToolUse(agent.id, agent.session) }).toThrow(SessionUseDenied)
    expect(() => { host.ctx.sessions.assertUse(agent.id, 'open') }).toThrow(SessionUseDenied)
    expect(() => { host.ctx.sessions.assertUse(agent.id, 'fork') }).toThrow(/frozen/)
    expect(host.ctx.residents.threads(id)).toHaveLength(1)
    expect(freeze.topicKey).toBe('feature/a')
  })

  it('refuses a daily triage thread that is frozen', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const request = { model: {}, signal: new AbortController().signal, setup: () => undefined }
    const handle = await host.ctx.residentTriage.openThread(id, '2026-11-08', request)
    await host.ctx.residentControls.freezeThread({ sessionId: handle.agent.id, residentId: id, reason: 'loop' })
    await handle.dispose()
    await expect(host.ctx.residentTriage.openThread(id, '2026-11-08', request)).rejects.toBeInstanceOf(ResidentThreadFrozen)
  })

  it('disposes an Agent that was created while the freeze landed', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { charterResolver: directory })
    const id = await provisioned(first)
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await stopHost(first.ctx)

    const second = await bootHost(disk, { charterResolver: directory })
    const controls = second.ctx.residentControls
    const dispose = second.ctx.on('agent/created', async ({ agent: created }) => {
      if (created.id === agent.id) await controls.freezeThread({ sessionId: created.id, residentId: id, reason: 'race' })
    })
    await expect(second.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentThreadFrozen)
    dispose()
    expect(second.ctx.agents.get(agent.id)).toBeUndefined()
  })

  it('keeps the freeze and the pending input across a restart', async () => {
    const disk = await makeDisk()
    const first = await bootHost(disk, { script: ['hang'], charterResolver: directory })
    const id = await provisioned(first)
    const agent = await first.ctx.residents.openThread(id, TopicKey('feature/a'))
    await running(first, () => { agent.followup(message('first')) })
    agent.followup(message('keep me'))
    await first.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'loop' })
    await agent.whenIdle()
    await agent.runMaintenance(async () => {})
    await first.ctx.sessionPersistence.flush()
    await stopHost(first.ctx)

    const second = await bootHost(disk, { charterResolver: directory })
    expect(second.ctx.residentControls.isFrozen(agent.id)).toBe(true)
    await expect(second.ctx.residents.openThread(id, TopicKey('feature/a'))).rejects.toBeInstanceOf(ResidentThreadFrozen)
    await expect(second.ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: { provider: 'mock', model: 'mock' } }))
      .rejects.toBeInstanceOf(SessionUseDenied)

    await second.ctx.residentControls.releaseThread(agent.id, EDITOR)
    const resumed = await second.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(resumed.id).toBe(agent.id)
    expect(resumed.inbox.nextTurn.map(item => item.content)).toEqual([[{ type: 'text', text: 'keep me' }]])
  })

  it('stops work after the plugin unloads', async () => {
    const host = await bootHost(await makeDisk())
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    const controls = host.ctx.residentControls
    await host.unloadResident()
    await expect(controls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'x' })).rejects.toBeInstanceOf(ResidentControlsClosed)
    await expect(controls.releaseThread(agent.id, EDITOR)).rejects.toBeInstanceOf(ResidentControlsClosed)
  })
})

describe('releaseThread', () => {
  async function frozen(resolver: CharterResolver = directory) {
    const host = await bootHost(await makeDisk(), { charterResolver: resolver })
    const id = await provisioned(host)
    const agent = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'loop' })
    return { host, id, agent }
  }

  it('lets only a verified editor release the freeze', async () => {
    const { host, id, agent } = await frozen()
    await expect(host.ctx.residentControls.releaseThread(agent.id, OUTSIDER)).rejects.toBeInstanceOf(CharterApprovalRejected)
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(true)
    await expect(host.ctx.residentControls.releaseThread(agent.id, { ...EDITOR, principal: 'agent-principal' }))
      .rejects.toMatchObject({ verdict: 'not-a-member' })

    const released = await host.ctx.residentControls.releaseThread(agent.id, EDITOR)
    expect(released).toMatchObject({ residentId: id, sessionId: agent.id })
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(false)
    const reopened = await host.ctx.residents.openThread(id, TopicKey('feature/a'))
    expect(reopened.id).toBe(agent.id)
    await running(host, () => { reopened.followup(message('after release')) })
    await reopened.whenIdle()
    expect(reopened.session.snapshotEvents().filter(event => event.type === 'user/message'))
      .toContainEqual(expect.objectContaining({ data: expect.objectContaining({
        content: [{ type: 'text', text: 'after release' }],
      }) as object }))
  })

  it('keeps the freeze when the approval cannot be verified', async () => {
    const { host, agent } = await frozen()
    host.ctx.residents.registerCharterResolver({ verifyApproval: () => { throw new Error('directory down') } })
    await expect(host.ctx.residentControls.releaseThread(agent.id, EDITOR)).rejects.toBeInstanceOf(CharterVerificationFailed)
    expect(host.ctx.residentControls.isFrozen(agent.id)).toBe(true)
  })

  it('rejects a Session without a freeze', async () => {
    const { host, agent } = await frozen()
    await host.ctx.residentControls.releaseThread(agent.id, EDITOR)
    await expect(host.ctx.residentControls.releaseThread(agent.id, EDITOR)).rejects.toBeInstanceOf(ThreadNotFrozen)
  })
})

describe('verification primitives', () => {
  it('judges editors of an existing resident, archived or not', async () => {
    const host = await bootHost(await makeDisk(), { charterResolver: directory })
    const id = await provisioned(host)
    const { controls } = { controls: host.ctx.residentControls }
    await expect(controls.verifyEditor(id, EDITOR)).resolves.toBeUndefined()
    await expect(controls.verifyEditor(id, OUTSIDER)).rejects.toBeInstanceOf(CharterApprovalRejected)
    await expect(controls.verifyEditor(ResidentId('ghost'), EDITOR)).rejects.toBeInstanceOf(ResidentNotFound)
    await host.ctx.residents.archive(id, approval)
    await expect(controls.verifyEditor(id, EDITOR)).resolves.toBeUndefined()
  })

  it('keeps only humans the resolvers confirm and reads current escalation', async () => {
    const host = await bootHost(await makeDisk(), { charterResolver: directory })
    const draft = charterDraft({ escalation: [
      { kind: 'human', principal: 'principal-owner' }, { kind: 'agent', resident: ResidentId('peer') },
    ] })
    const peer = (await host.ctx.residents.provision(provisionRequest('Peer'), approval)).id
    const id = (await host.ctx.residents.provision(provisionRequest('Ada', {
      charter: { ...draft, escalation: [{ kind: 'human', principal: 'principal-owner' }, { kind: 'agent', resident: peer }] },
    }), approval)).id
    const controls = host.ctx.residentControls
    await expect(controls.authorizedHumans(['principal-editor', 'someone-else', 'principal-owner']))
      .resolves.toEqual(['principal-editor', 'principal-owner'])
    await expect(controls.escalationRecipients(id)).resolves.toEqual(['principal-owner'])
    await expect(controls.escalationRecipients(ResidentId('ghost'))).rejects.toBeInstanceOf(ResidentNotFound)
    await host.ctx.residents.archive(id, approval)
    await expect(controls.escalationRecipients(id)).rejects.toBeInstanceOf(ResidentArchived)
  })

  it('fails loudly when no resolver can confirm a human', async () => {
    const host = await bootHost(await makeDisk(), { charterResolver: directory })
    host.ctx.residents.registerCharterResolver({ hasHuman: () => { throw new Error('down') } })
    await expect(host.ctx.residentControls.authorizedHumans(['someone-else'])).rejects.toBeInstanceOf(CharterVerificationFailed)
  })
})

it('orders freezes by time and Session id and drains concurrent calls for one Session', async () => {
  const host = await bootHost(await makeDisk())
  const id = await provisioned(host)
  const first = await host.ctx.residents.openThread(id, TopicKey('feature/first'))
  const second = await host.ctx.residents.openThread(id, TopicKey('feature/second'))
  const freeze = (sessionId: SessionId) => host.ctx.residentControls.freezeThread({ sessionId, residentId: id, reason: 'loop' })
  const results = await Promise.all([freeze(first.id), freeze(first.id), freeze(second.id)])
  expect(results.map(result => result.alreadyFrozen)).toEqual([false, true, false])
  expect(host.ctx.residentControls.frozenThreads(id).map(item => item.sessionId))
    .toEqual([first.id, second.id].sort((a, b) => a.localeCompare(b)))
  const third = await host.ctx.residents.openThread(id, TopicKey('feature/third'))
  await host.clock.advance(1)
  await freeze(third.id)
  expect(host.ctx.residentControls.frozenThreads(id).at(-1)?.sessionId).toBe(third.id)
})

it('refuses tools on an owned Session when its required policy seat becomes unavailable', async () => {
  const host = await bootHost(await makeDisk(), { config: { requireToolPolicy: true } })
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
  const policy = vi.spyOn(ResidentToolPolicySeat.prototype, 'active', 'get').mockReturnValue(false)
  try {
    expect(() => { host.ctx.sessions.assertToolUse(agent.id, agent.session) }).toThrow('Resident tool policy is unavailable.')
  } finally {
    policy.mockRestore()
  }
})

it.each([true, false])('retains an idle frozen inbox at disposal only while its freeze remains (%s)', async (keepFreeze) => {
  const host = await bootHost(await makeDisk(), { charterResolver: directory })
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('feature/idle'))
  agent.inject(message('pending'))
  await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'idle' })
  await agent.runMaintenance(async () => {})
  if (!keepFreeze) await host.ctx.residentControls.releaseThread(agent.id, EDITOR)
  await stopHost(host.ctx)
  const restarted = await bootHost(host.disk, { charterResolver: directory })
  if (keepFreeze) await restarted.ctx.residentControls.releaseThread(agent.id, EDITOR)
  const reopened = await restarted.ctx.residents.openThread(id, TopicKey('feature/idle'))
  expect(reopened.inbox.nextStep).toHaveLength(keepFreeze ? 1 : 0)
})

it('refuses every resident tool body while required read isolation cannot be installed', async () => {
  // This Host mounts no sandbox policy, so the isolation never installs.
  const host = await bootHost(await makeDisk(), { config: { requireToolPolicy: true, requireReadIsolation: true } })
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('feature/isolation'))
  const ran = vi.fn(async () => 'ran')
  const definition: ToolDefinition = {
    name: 'isolated_action', description: 'Test action', parameters: {}, execute: ran,
    output: { schema: { type: 'string' }, render: () => [{ type: 'text' as const, text: 'ran' }] },
  }
  host.ctx.tools.register(definition)
  host.ctx.residentToolPolicy.register(() => undefined)
  const result = await host.ctx.tools.execute({
    name: definition.name, arguments: {}, agent, callId: ToolCallId('isolation'), signal: new AbortController().signal,
  })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('Resident read isolation is unavailable.')
  expect(ran).not.toHaveBeenCalled()
})

it('applies the resident body policy to a child of a bound thread', async () => {
  const host = await bootHost(await makeDisk(), { config: { requireToolPolicy: true } })
  const id = await provisioned(host)
  const parent = await host.ctx.residents.openThread(id, TopicKey('feature/policy'))
  const session = host.ctx.sessions.fork(parent.session)
  const child = { ...parent, id: session.id, session }
  const ran = vi.fn(async () => 'ran')
  const definition: ToolDefinition = {
    name: 'child_action', description: 'Test action', parameters: {}, execute: ran,
    output: { schema: { type: 'string' }, render: () => [{ type: 'text' as const, text: 'ran' }] },
  }
  host.ctx.tools.register(definition)
  const result = await host.ctx.tools.execute({
    name: definition.name, arguments: {}, agent: child,
    callId: ToolCallId('child'), signal: new AbortController().signal,
  })
  expect(result.isError).toBe(true)
  expect(ran).not.toHaveBeenCalled()
})


it('stores a freeze when the bound Agent has already left the live registry', async () => {
  const host = await bootHost(await makeDisk())
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('feature/detached'))
  vi.spyOn(host.ctx.agents, 'get').mockReturnValueOnce(undefined)
  expect(await host.ctx.residentControls.freezeThread({ sessionId: agent.id, residentId: id, reason: 'closed' }))
    .toMatchObject({ turnCancelled: false, freeze: { residentId: id, sessionId: agent.id } })
})

it('freezes new topics and existing Sessions across restart until fresh editor approval', async () => {
  const disk = await makeDisk()
  const host = await bootHost(disk, { script: ['hang'], charterResolver: directory })
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('before-freeze'))
  await running(host, () => { agent.followup(message('work')) })
  await host.ctx.residentControls.freezeResident(id, 'offboarding')
  expect(agent.status).toBe('idle')
  expect(host.ctx.residentControls.isResidentFrozen(id)).toBe(true)
  await expect(host.ctx.residents.openThread(id, TopicKey('new-topic'))).rejects.toThrow()
  await expect(host.ctx.residentControls.freezeResident(id, '')).rejects.toThrow()
  await expect(host.ctx.residentControls.freezeResident(ResidentId('missing'), 'reason')).rejects.toThrow()
  await host.ctx.residentControls.freezeResident(id, 'offboarding retry')
  await stopHost(host.ctx)
  const restarted = await bootHost(disk, { script: [], charterResolver: directory })
  expect(restarted.ctx.residentControls.isResidentFrozen(id)).toBe(true)
  await expect(restarted.ctx.residents.openThread(id, TopicKey('new-topic'))).rejects.toThrow()
  await expect(restarted.ctx.residentControls.releaseResident(id, OUTSIDER)).rejects.toThrow()
  expect(restarted.ctx.residentControls.isResidentFrozen(id)).toBe(true)
  await restarted.ctx.residentControls.releaseResident(id, EDITOR)
  expect(restarted.ctx.residentControls.isResidentFrozen(id)).toBe(false)
  expect(await restarted.ctx.residents.openThread(id, TopicKey('new-topic'))).toBeDefined()
})


it('excludes and drains descendant work while unrelated Agents remain available', async () => {
  const host = await bootHost(await makeDisk(), { script: ['hang', 'hang'], charterResolver: directory })
  const id = await provisioned(host)
  const parent = await host.ctx.residents.openThread(id, TopicKey('main'))
  const child = await host.ctx.agents.create({ sessionId: SessionId('resident-child'),
    meta: { parentSession: parent.id }, agentOptions: { provider: 'mock', model: 'mock' } })
  const other = await host.ctx.agents.create({ sessionId: SessionId('unrelated'), agentOptions: { provider: 'mock', model: 'mock' } })
  await running(host, () => { parent.followup(message('parent work')) })
  await running(host, () => { child.agent.followup(message('child work')) })
  await host.ctx.residentControls.freezeResident(id, 'offboarding')
  expect(parent.status).toBe('idle')
  expect(child.agent.status).toBe('idle')
  expect(() => { host.ctx.sessions.assertUse(parent.id, 'fork') }).toThrow(/frozen/)
  expect(() => { host.ctx.sessions.assertToolUse(child.agent.id, child.agent.session) }).toThrow(/frozen/)
  expect(() => { host.ctx.sessions.assertToolUse(other.agent.id, other.agent.session) }).not.toThrow()
  await host.ctx.residentControls.releaseResident(id, EDITOR)
  await host.ctx.residents.archive(id, approval)
  expect(() => { host.ctx.sessions.assertUse(parent.id, 'fork') }).toThrow(/frozen/)
  expect(() => { host.ctx.sessions.assertToolUse(child.agent.id, child.agent.session) }).toThrow(/frozen/)
  const requests = host.adapter.requests.length
  await running(host, () => { child.agent.followup(message('archived work')) })
  await child.agent.whenIdle()
  expect(host.adapter.requests).toHaveLength(requests)
  await child.dispose()
  await other.dispose()
})

it('persists admission exclusion when the Host has no Agent runtime', async () => {
  const host = await bootRegistry(await makeRoot())
  const id = (await host.ctx.residents.provision(provisionRequest('Offline'), approval)).id
  await host.ctx.residentControls.freezeResident(id, 'offboarding')
  expect(host.ctx.residentControls.isResidentFrozen(id)).toBe(true)
})

it('applies body admission exclusion even when a caller invokes the policy seat directly', async () => {
  const host = await bootHost(await makeDisk())
  const id = await provisioned(host)
  const agent = await host.ctx.residents.openThread(id, TopicKey('main'))
  const definition: ToolDefinition = { name: 'action', description: 'Action', parameters: {}, execute: async () => 'ok',
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ok' }] } }
  const execution: ToolExecution = { callId: ToolCallId('call'), rootCallId: ToolCallId('call'), name: 'action', arguments: {},
    token: Symbol() as ToolExecutionToken, signal: new AbortController().signal, agent }
  const bindings = { boundResidentId: () => id }
  const regular = new ResidentToolPolicySeat(bindings)
  regular.activate()
  regular.register(() => undefined)
  expect(regular.guard(execution, definition)).toBeUndefined()
  const bare: ToolExecution = { callId: execution.callId, rootCallId: execution.rootCallId, name: execution.name,
    arguments: execution.arguments, token: execution.token, signal: execution.signal }
  expect(regular.guard(bare, definition)).toBeUndefined()
  const ordinary = new ResidentToolPolicySeat({ boundResidentId: () => undefined })
  expect(ordinary.guard(execution, definition)).toBeUndefined()
  const denied = new ResidentToolPolicySeat(bindings, () => undefined, () => true)
  expect(denied.guard(execution, definition)).toContain('frozen')
})
