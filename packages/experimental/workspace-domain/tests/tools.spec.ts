/** Model-facing v7 workspace domain tools: workspace_list, workspace_get, workspace_act, workspace_activity, and prompt guidance. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { WORKSPACE_DOMAIN_PLUGIN } from '../src/index.ts'
import { registerNotes, setup, type Host } from './harness.ts'

const hosts: Host[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  await host.ctx.plugin(SystemPrompt, {})
  await host.ctx.plugin(ToolRuntime)
  const notes = registerNotes(host)
  const residentSessions = new Map<string, ResidentId>()
  host.ctx.provide('residentBindings', {
    boundResidentId: (sessionId: SessionId) => residentSessions.get(sessionId),
  })
  const makeAgent = (id: string, residentId?: string): Agent => {
    const session = Session.create(SessionId(id))
    if (residentId !== undefined) residentSessions.set(session.id, ResidentId(residentId))
    return { id: session.id, session } as Agent
  }
  let calls = 0
  const run = async (agent: Agent, name: string, args: object) => {
    const result = await host.ctx.tools.execute({
      agent,
      callId: ToolCallId(`ws-call-${++calls}`),
      name,
      arguments: args,
      signal: new AbortController().signal,
    })
    const first = result.content[0]
    const text = first?.type === 'text' ? first.text : ''
    return { ...result, text, json: result.isError ? undefined : JSON.parse(text) as Record<string, unknown> }
  }
  return { host, notes, makeAgent, run }
}

describe('workspace-domain model tools', () => {
  it('registers all four tools with attestations and exposes system prompt guidance', async () => {
    const { host } = await fixture()
    const names = host.ctx.tools.schemas().map(schema => schema.name)
    expect(names).toEqual(expect.arrayContaining(['workspace_list', 'workspace_get', 'workspace_act', 'workspace_activity']))
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_list')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'read', intrinsic: true,
    })
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_get')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'read', intrinsic: true,
    })
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_activity')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'read', intrinsic: true,
    })
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_act')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'write', intrinsic: false,
    })
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_batch')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'write', intrinsic: false,
    })
    expect(host.ctx.tools.attestedEffect(host.ctx.tools.get('workspace_schema')!)).toEqual({
      plugin: WORKSPACE_DOMAIN_PLUGIN, effect: 'read', intrinsic: true,
    })
    expect(host.domain.listKinds()).toEqual(expect.arrayContaining(['label', 'note']))
    expect(host.domain.listActions()).toEqual(expect.arrayContaining(['note.write', 'note.drop']))

    const assembled = await host.ctx.systemPrompt.assemble({})
    const section = assembled.sections.find(entry => entry.name === 'workspace-domain.tools')
    expect(section).toBeDefined()
    expect(section?.text).toContain('workspace_list')
    expect(section?.text).toContain('workspace_act')
    expect(section?.text).toContain('workspace_batch')
    expect(section?.text).toContain('workspace_schema')
    expect(section?.text).toContain('orsus://<kind>/<id>')
    expect(section?.text).toContain('note')
  })

  it('runs workspace_act, workspace_list, workspace_get, and workspace_activity for a human Space session', async () => {
    const { host, makeAgent, run } = await fixture()
    const humanAgent = makeAgent('human-session-1')

    const wrote1 = await run(humanAgent, 'workspace_act', {
      action: 'note.write',
      input: { id: 'n1', text: 'Quarterly roadmap draft' },
    })
    expect(wrote1.isError).toBe(false)
    expect(wrote1.json).toMatchObject({
      ok: true,
      spaceId: host.space.id,
      action: 'note.write',
      value: { id: 'n1', rev: 1 },
    })

    await run(humanAgent, 'workspace_act', {
      action: 'note.write',
      input: { id: 'n2', text: 'Customer pricing table' },
    })

    const listed = await run(humanAgent, 'workspace_list', { kind: 'note' })
    expect(listed.isError).toBe(false)
    expect(listed.json).toMatchObject({ spaceId: host.space.id, kind: 'note', count: 2 })
    expect(listed.meta).toEqual({ summary: '2 note(s)' })

    const filtered = await run(humanAgent, 'workspace_list', { kind: 'note', query: 'roadmap' })
    expect(filtered.isError).toBe(false)
    expect(filtered.json).toMatchObject({ count: 1 })
    expect((filtered.json?.['items'] as Array<{ id: string }>)[0]?.id).toBe('n1')

    const fetched = await run(humanAgent, 'workspace_get', { kind: 'note', id: 'n1' })
    expect(fetched.isError).toBe(false)
    expect(fetched.json).toMatchObject({
      spaceId: host.space.id,
      kind: 'note',
      id: 'n1',
      entity: { id: 'n1', text: 'Quarterly roadmap draft', rev: 1 },
    })

    const missing = await run(humanAgent, 'workspace_get', { kind: 'note', id: 'missing' })
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('was not found')

    const activity = await run(humanAgent, 'workspace_activity', { limit: 5 })
    expect(activity.isError).toBe(false)
    expect(activity.json?.['count']).toBeGreaterThanOrEqual(2)
    const actor: unknown = expect.objectContaining({ kind: 'agent' })
    expect(activity.json?.['items']).toContainEqual(expect.objectContaining({ actor }))
    expect(activity.meta).toEqual({ summary: `${activity.json?.['count']} activity row(s)` })
  })

  it('resolves Resident actors and surfaces Human Inbox pending-approval and unknown action errors cleanly', async () => {
    const { host, makeAgent, run } = await fixture()
    const askAgent = makeAgent('resident-ask-session', 'ask')
    const fullAgent = makeAgent('resident-full-session', 'full')

    await run(fullAgent, 'workspace_act', { action: 'note.write', input: { id: 's1', text: 'To drop' } })
    await run(fullAgent, 'workspace_act', { action: 'note.write', input: { id: 's2', text: 'Autonomous drop' } })

    const pending = await run(askAgent, 'workspace_act', {
      action: 'note.drop',
      input: { id: 's1' },
    })
    expect(pending.isError).toBe(false)
    expect(pending.json).toMatchObject({
      ok: false,
      status: 'pending-approval',
      action: 'note.drop',
      spaceId: host.space.id,
    })
    expect(typeof pending.json?.['itemId']).toBe('string')
    expect(String(pending.json?.['message'])).toContain('Human Inbox')
    expect(host.inbox.items).toHaveLength(1)

    const full = await run(fullAgent, 'workspace_act', {
      action: 'note.drop',
      input: { id: 's2' },
    })
    expect(full.isError).toBe(false)
    expect(full.json).toMatchObject({ ok: true, value: null })

    const unknownAction = await run(fullAgent, 'workspace_act', {
      action: 'noSuchAction',
      input: {},
    })
    expect(unknownAction.isError).toBe(false)
    expect(unknownAction.json).toMatchObject({ ok: false, status: 'invalid' })
    expect(Array.isArray(unknownAction.json?.['availableActions'])).toBe(true)

    const unknownKind = await run(fullAgent, 'workspace_list', { kind: 'noSuchKind' })
    expect(unknownKind.isError).toBe(true)
    expect(unknownKind.text).toContain('Available kinds:')
  })

  it('ignores literal null, undefined, and blank spaceId values across workspace tools and where filters', async () => {
    const { host, makeAgent, run } = await fixture()
    const humanAgent = makeAgent('human-null-space')

    const wrote = await run(humanAgent, 'workspace_act', {
      action: 'note.write',
      spaceId: 'null',
      input: { id: 'n-null', text: 'Null space test', spaceId: 'null' },
    })
    expect(wrote.isError).toBe(false)
    expect(wrote.json).toMatchObject({ ok: true, spaceId: host.space.id })

    const listed = await run(humanAgent, 'workspace_list', {
      kind: 'note',
      spaceId: ' undefined ',
      where: { spaceId: 'null' },
    })
    expect(listed.isError).toBe(false)
    expect(listed.json).toMatchObject({ spaceId: host.space.id, kind: 'note', count: 1 })

    const fetched = await run(humanAgent, 'workspace_get', {
      kind: 'note',
      id: 'n-null',
      spaceId: '   ',
    })
    expect(fetched.isError).toBe(false)
    expect(fetched.json).toMatchObject({ spaceId: host.space.id, id: 'n-null' })

    const activity = await run(humanAgent, 'workspace_activity', {
      spaceId: 'NULL',
      limit: 5,
    })
    expect(activity.isError).toBe(false)
    expect(activity.json?.['spaceId']).toBe(host.space.id)
    expect(activity.json?.['count']).toBeGreaterThanOrEqual(1)
  })

  it('resolves the Space of a plain session from its latest usable space/context record', async () => {
    const { host, makeAgent, run } = await fixture()
    const agent = makeAgent('context-session')
    const context = (data: object): void => { agent.session.append('space/context' as never, data as never) }
    context({ spaceId: host.other.id })
    context({})
    context({ spaceId: 7 })
    context({ spaceId: ' null ' })
    agent.session.append('page/used' as never, { pageId: null } as never, { ignorable: true })
    const listed = await run(agent, 'workspace_list', { kind: 'note' })
    expect(listed.json).toMatchObject({ spaceId: host.other.id, kind: 'note' })
    context({ spaceId: `  ${host.space.id}  ` })
    const latest = await run(agent, 'workspace_list', { kind: 'note' })
    expect(latest.json).toMatchObject({ spaceId: host.space.id })
  })

  it('publishes live workspace-domain:context for root/resident sessions and omits it for subagents', async () => {
    const { host, makeAgent } = await fixture()
    const rootAgent = makeAgent('root-ctx-session')
    const assembled = await host.ctx.systemPrompt.assemble({ agent: rootAgent })
    const live = assembled.contexts.find(entry => entry.name === 'workspace-domain:context')
    expect(live).toBeDefined()
    expect(live?.text).toContain('Live Space workspace context:')
    expect(live?.text).toContain(host.space.id)
    expect(live?.text).toContain('todayUtcDay')
    expect(live?.text).toContain('todayIso')

    const subId = SessionId('sub-ctx-session')
    const subSession = Session.create(subId, [], {
      version: SESSION_FORMAT_VERSION,
      id: subId,
      createdAt: Date.now(),
      isSeeded: false,
      origin: 'subagent',
      delegationDepth: 1,
    })
    const subAgent = { id: subSession.id, session: subSession } as Agent
    const subAssembled = await host.ctx.systemPrompt.assemble({ agent: subAgent })
    const subCtx = subAssembled.contexts.find(entry => entry.name === 'workspace-domain:context')?.text ?? ''
    expect(subCtx).toContain('Delegated Space execution anchor:')
    expect(subCtx).not.toContain('Live Space workspace context:')
  })

  it('normalizes declarative schemaKit aliases, dates, enums, flat patches, and exposes workspace_schema + remediation', async () => {
    const { host, makeAgent, run } = await fixture()
    const sk = host.domain.schemaKit
    const captured: Array<{ action: string; input: unknown }> = []

    host.domain.registerAction('createTask', {
      authority: 'routine',
      kind: 'task',
      area: 'work',
      input: sk.object({
        title: sk.string({ min: 1, trim: true, aliases: ['name'] }),
        desc: sk.optional(sk.prose({ aliases: ['description'] })),
        project: sk.optional(sk.entityRef('project', { aliases: ['projectId'] })),
        prio: sk.optional(sk.enum([0, 1, 2, 3, 4] as const, {
          aliases: ['priority'],
          valueAliases: { urgent: 4, high: 3, medium: 2, low: 1, none: 0 },
        })),
        status: sk.optional(sk.enum(['backlog', 'todo', 'progress', 'review', 'done', 'canceled'] as const, {
          valueAliases: { in_progress: 'progress', completed: 'done' },
        })),
        due: sk.optional(sk.utcDay()),
      }),
      plan: input => ({
        target: { kind: 'task', id: 'probe' as never },
        text: { key: 'task.created' },
        apply: async () => {
          captured.push({ action: 'createTask', input })
          return { value: { id: 'CAN-1', ok: true }, patches: [] }
        },
      }),
    })

    host.domain.registerAction('updateGoal', {
      authority: 'routine',
      kind: 'goal',
      aliases: ['editGoal'],
      input: sk.patchEnvelope(
        { id: sk.entityRef('goal', { aliases: ['goalId'] }) },
        {
          confidence: sk.optional(sk.enum(['on', 'risk', 'off'] as const, { aliases: ['health'] })),
          end: sk.optional(sk.isoDate()),
        },
      ),
      plan: input => ({
        target: { kind: 'goal', id: input.id as never },
        text: { key: 'goal.updated' },
        apply: async () => {
          captured.push({ action: 'updateGoal', input })
          return { value: { id: input.id, ok: true }, patches: [] }
        },
      }),
    })

    const human = makeAgent('norm-human')
    const schemaRes = await run(human, 'workspace_schema', { action: 'editGoal' })
    expect(schemaRes.isError).toBe(false)
    expect(schemaRes.json).toMatchObject({
      found: true,
      schema: { name: 'updateGoal', aliases: ['editGoal'] },
    })

    await run(human, 'workspace_act', {
      action: 'createTask',
      input: { name: 'Ship', description: 'Details', projectId: 'orsus://project/p-1', priority: 'urgent', status: 'completed', due: '2026-12-06' },
    })
    await run(human, 'workspace_act', {
      action: 'editGoal',
      input: { goalId: 'g-1', health: 'risk', end: 20793 },
    })

    const bad = await run(human, 'workspace_act', {
      action: 'createTask',
      input: { title: 'Oops', bogusField: 123 },
    })
    expect(bad.json).toMatchObject({
      ok: false,
      status: 'invalid',
      remediation: { unknownFields: ['bogusField'] },
    })

    expect(captured).toEqual([
      { action: 'createTask', input: { title: 'Ship', desc: 'Details', project: 'p-1', prio: 4, status: 'done', due: 20793 } },
      { action: 'updateGoal', input: { id: 'g-1', patch: { confidence: 'risk', end: '2026-12-06' } } },
    ])
  })

  it('requests in-flight approval before applying sensitive agent actions and executes immediately on allowed-once', async () => {
    const { host, makeAgent, run } = await fixture()
    const askAgent = makeAgent('resident-inflight-ask', 'ask')
    const fullAgent = makeAgent('resident-inflight-full', 'full')
    await run(fullAgent, 'workspace_act', { action: 'note.write', input: { id: 'in-1', text: 'Allow me' } })
    await run(fullAgent, 'workspace_act', { action: 'note.write', input: { id: 'in-2', text: 'Reject me' } })

    const request = vi.fn<(...args: unknown[]) => Promise<'allowed-once' | 'rejected'>>()
      .mockResolvedValueOnce('allowed-once')
      .mockResolvedValueOnce('rejected')
    host.ctx.provide('approval' as never, {
      effectivePolicy: () => 'ask',
      request,
    } as never)

    // Open a turn so approval.request() precondition is satisfied.
    askAgent.session.append('turn/start' as never, { turn: 1 } as never)

    const allowed = await run(askAgent, 'workspace_act', { action: 'note.drop', input: { id: 'in-1' } })
    expect(allowed.isError).toBe(false)
    expect(allowed.json).toMatchObject({ ok: true, action: 'note.drop', value: null })
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(request.mock.calls[0])).toContain("Allow agent to run workspace action 'note.drop'")
    expect(host.inbox.items).toHaveLength(0)

    const rejected = await run(askAgent, 'workspace_act', { action: 'note.drop', input: { id: 'in-2' } })
    expect(rejected.isError).toBe(false)
    expect(rejected.json).toMatchObject({ ok: false, status: 'refused', action: 'note.drop' })
    expect(request).toHaveBeenCalledTimes(2)
    expect(host.inbox.items).toHaveLength(0)
  })

  it('counts a chat card only when the person who answered, or else the member behind the Session, may approve', async () => {
    const { host, makeAgent, run } = await fixture()
    const askAgent = makeAgent('resident-card-ask', 'ask')
    const fullAgent = makeAgent('resident-card-full', 'full')
    const starters: Record<string, string> = {}
    vi.spyOn(host.ctx.get('spaceRoot')!, 'starterOfSession').mockImplementation((id: string) => starters[id])
    let answeredBy: string | undefined
    host.ctx.provide('approval' as never, {
      effectivePolicy: () => 'ask',
      request: () => Promise.resolve('allowed-once'),
      originOf: () => answeredBy === undefined ? undefined : { by: answeredBy, source: 'inline' },
    } as never)
    askAgent.session.append('turn/start' as never, { turn: 1 } as never)
    let count = 0
    const drop = async () => {
      const id = `card-${++count}`
      await run(fullAgent, 'workspace_act', { action: 'note.write', input: { id, text: id } })
      return (await run(askAgent, 'workspace_act', { action: 'note.drop', input: { id } })).json
    }

    for (const person of [host.member, host.guest, host.stranger]) {
      answeredBy = person
      expect(await drop()).toMatchObject({ ok: false, status: 'pending-approval' })
    }
    answeredBy = host.owner
    expect(await drop()).toMatchObject({ ok: true })

    // Nobody is named by the answer: the member behind the Session stands, never the owner in their place.
    answeredBy = undefined
    expect(await drop()).toMatchObject({ ok: true })
    starters[String(askAgent.id)] = host.member
    expect(await drop()).toMatchObject({ ok: false, status: 'pending-approval' })
    // After leaving, the old Session of that member does nothing at all.
    await host.registry.removeMember(host.space.id, host.owner, host.member)
    answeredBy = host.member
    expect(await drop()).toBeUndefined()
    const left = makeAgent('plain-left')
    starters[String(left.id)] = host.member
    const refused = await run(left, 'workspace_act', { action: 'note.write', input: { id: 'late', text: 'late' } })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('not an active member')
  })
})
