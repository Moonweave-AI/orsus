/** Model-facing v7 workspace domain tools: workspace_list, workspace_get, workspace_act, workspace_activity, and prompt guidance. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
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
    expect(host.domain.listKinds()).toEqual(expect.arrayContaining(['label', 'note']))
    expect(host.domain.listActions()).toEqual(expect.arrayContaining(['note.write', 'note.drop']))

    const assembled = await host.ctx.systemPrompt.assemble({})
    const section = assembled.sections.find(entry => entry.name === 'workspace-domain.tools')
    expect(section).toBeDefined()
    expect(section?.text).toContain('workspace_list')
    expect(section?.text).toContain('workspace_act')
    expect(section?.text).toContain('note')
    expect(section?.text).toContain('createBlock')
    expect(section?.text).toContain('createGoal')
    expect(section?.text).toContain('installPlugin')
    expect(section?.text).toContain('createSkill')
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
})
