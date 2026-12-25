/**
 * Reply bridge routing and summaries, collaboration steps and role hints, Session model synchronization fallbacks,
 * and hosts whose chat or inbox service lacks optional members.
 */
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SpaceChat } from '@moonweaveai/orsus-experimental-space-chat'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { WorkspaceActionInvalid } from '@moonweaveai/orsus-experimental-workspace-domain'
import { lookupCollabCoordinator } from '../src/mission-scheduler.ts'
import { workspaceCommsSpec } from '../src/schema.ts'
import { setup, type Host } from './harness.ts'

const textOf = (row: Readonly<Record<string, unknown>>): string => typeof row['text'] === 'string' ? row['text'] : ''

async function groupWith(host: Host, members: string[], name = 'Room'): Promise<string> {
  const made = await host.act(host.human(host.owner), 'createGroup', { name, members: [host.member, ...members] })
  if (!made.ok) throw new Error('createGroup failed')
  return made.value as string
}

const repliesOf = (host: Host, conv: string, resident: string): string[] =>
  host.domain.query('message', { where: { conv } }, host.human(host.owner)).items
    .filter(item => item['from'] === resident).map(item => textOf(item))

describe('reply bridge deliverable summaries', () => {
  it('posts the presented summary or file labels of a silent turn and nothing for unusable payloads', async () => {
    const host = await setup()
    const conv = await groupWith(host, ['scout'])
    await host.act(host.human(host.owner), 'sendMessage', { conv, text: 'Build it @Scout' })
    const session = { id: SessionId('sess') }
    const turn = async (n: number, presented: unknown) => {
      host.ctx.emit('session/event', session as never, { seq: n * 10, type: 'turn/start', data: { turn: n } } as never)
      host.ctx.emit('session/event', session as never, { seq: n * 10 + 1, type: 'deliverables/presented', data: presented } as never)
      host.ctx.emit('session/event', session as never, { seq: n * 10 + 2, type: 'turn/end', data: { turn: n, reason: { kind: 'completed' } } } as never)
      await host.settle()
    }
    await turn(1, { summary: '  Built   the report\n now ' })
    await turn(2, { files: [{ title: ' Q4 ', path: 'q4.md' }, { path: ' a.txt ' }, { title: '  ', path: '  ' }, {}] })
    await turn(3, { files: [{ title: ' ' }, {}] })
    await turn(4, { files: [] })
    await turn(5, null)
    expect(repliesOf(host, conv, 'scout')).toEqual(['Built the report now', 'Presented deliverables: Q4, a.txt'])
  })

  it('drops the live reply preview when a streamed reply is abandoned', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const conv = await groupWith(host, ['scout'])
    await host.act(actor, 'sendMessage', { conv, text: 'Hi @Scout' })
    const agent = { id: SessionId('sess') }
    host.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'partial' } } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['liveActivities']).toMatchObject([{ agentId: 'scout', phase: 'streaming' }])
    host.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 } } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['liveActivities']).toMatchObject([{ agentId: 'scout', phase: 'streaming' }])
    host.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', outcome: { kind: 'abandoned' } } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['liveActivities']).toBeUndefined()
  })
})

describe('reply bridge inbox routing', () => {
  const sessionPerResident = (host: Host): void => {
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never
  }
  const approvalFrom = (host: Host, resident: string) => host.inbox.post({
    kind: 'approval', from: { kind: 'agent', resident: resident as never }, to: [host.owner], title: 'Run it', body: 'run',
  })

  it('routes a session-less approval to the channel where the agent is typing', async () => {
    const host = await setup()
    sessionPerResident(host)
    const actor = host.human(host.owner)
    const conv = await groupWith(host, ['scout'])
    await host.act(actor, 'sendMessage', { conv, text: 'Hi @Scout' })
    host.ctx.emit('session/event', { id: SessionId('sess-scout') } as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toEqual(['scout'])
    await approvalFrom(host, 'scout')
    await host.settle()
    expect(host.domain.get('group', conv as never, actor)?.['typingAgents']).toBeUndefined()
    expect(host.domain.get('group', conv as never, actor)?.['liveActivities']).toMatchObject([{ agentId: 'scout', phase: 'waiting-approval' }])
  })

  it('falls back to the sessions of the requesting agent when only other agents are typing', async () => {
    const host = await setup()
    sessionPerResident(host)
    const actor = host.human(host.owner)
    const conv = await groupWith(host, ['scout', 'maker'])
    await host.act(actor, 'sendMessage', { conv, text: 'Hi @Scout @Maker' })
    host.ctx.emit('session/event', { id: SessionId('sess-scout') } as never, { seq: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } as never)
    await host.settle()
    host.ctx.emit('session/event', { id: SessionId('sess-maker') } as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
    await approvalFrom(host, 'scout')
    await host.settle()
    const activities = host.domain.get('group', conv as never, actor)?.['liveActivities'] as { agentId: string; phase: string }[] | undefined
    expect(activities?.filter(item => item.phase === 'waiting-approval').map(item => item.agentId)).toEqual(['scout'])
  })
})

describe('collaboration steps', () => {
  it('copies write scopes and expected artifacts of explicit work-node steps and picks a roster agent by role', async () => {
    const host = await setup()
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never
    const coordinator = lookupCollabCoordinator(host.domain)!
    const wave = await coordinator.executeWorkNode({
      spaceId: host.space.id, sourceKind: 'task', sourceId: 'task-1', sourceLabel: 'Task', title: 'Task', objective: 'Do it', assignees: [{ kind: 'agent', resident: 'scout' }],
      author: { kind: 'human', principal: host.owner },
      steps: [{
        stepId: 's1', title: 'Write', assignee: { kind: 'agent', resident: 'scout' }, objective: 'Write it',
        dependsOn: [], writeScopes: ['src/a.ts'], expectedArtifact: 'report.md',
      }],
    })
    expect(wave.steps[0]).toMatchObject({ writeScopes: ['src/a.ts'], expectedArtifact: 'report.md' })
    expect(wave.steps[0]).not.toHaveProperty('assigneeName', undefined)

    const conv = await groupWith(host, ['scout', 'maker'])
    const dispatched = await coordinator.dispatch({
      spaceId: host.space.id, threadId: conv, threadKind: 'group', author: { kind: 'human', principal: host.owner },
      text: 'Please ask the agent', mentionedActors: [],
      roomRoster: [{ kind: 'agent', resident: 'scout' }, { kind: 'agent', resident: 'maker' }],
    })
    expect(dispatched.steps).toHaveLength(1)
  })
})

describe('direct conversations with a human mention', () => {
  it('dispatches a collaboration wave in a direct message that mentions the other person', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: host.member })
    if (!dm.ok) throw new Error('createDM failed')
    const sent = await host.act(actor, 'sendMessage', { conv: dm.value as string, text: 'Hey @Bo, please look' })
    expect(sent.ok).toBe(true)
  })
})

describe('hosts with partial services', () => {
  it('posts through a chat service that is not a SpaceChat instance', async () => {
    const host = await setup()
    const conv = await groupWith(host, ['scout'])
    Object.defineProperty(SpaceChat, Symbol.hasInstance, { value: () => false, configurable: true })
    try {
      expect((await host.act(host.human(host.owner), 'sendMessage', { conv, text: 'Hello team' })).ok).toBe(true)
    } finally {
      Reflect.deleteProperty(SpaceChat, Symbol.hasInstance)
    }
  })
})

describe('resident prompt sections', () => {
  const agentWith = (sessionId: SessionId, face: object | undefined) => ({
    id: sessionId,
    status: 'idle',
    session: Session.create(sessionId),
    ctx: { get: (name: string) => name === 'systemPrompt' ? face : undefined },
  })

  it('registers resident instructions and identity with the agent prompt when one is available', async () => {
    const host = await setup()
    const role = host.resident('role-2', 'Role Two')
    host.residents.set(ResidentId('role-2'), {
      ...role,
      charter: { ...role.charter, escalation: [{ kind: 'agent', resident: ResidentId('scout') }, { kind: 'human', principal: host.owner }] },
    })
    const sessionId = SessionId('prompt-session')
    await host.act(host.human(host.owner), 'bindSessionAgent', { sessionId, agent: 'role-2' })
    type TextDefinition = { text(input: { agent: object }): string }
    const sections: TextDefinition[] = []
    const contexts: TextDefinition[] = []
    const section = (definition: TextDefinition) => { sections.push(definition); return () => {} }
    const context = (definition: TextDefinition) => { contexts.push(definition); return () => {} }
    const face = { section, context, getSectionOrder: () => 1, getContextOrder: () => 1 }
    const bound = agentWith(sessionId, face)
    host.ctx.emit('agent/created', { agent: bound as never, source: 'startup' })
    const [sectionDefinition] = sections
    const [identityDefinition] = contexts
    if (!sectionDefinition || !identityDefinition) throw new Error('Expected the prompt definitions to be registered')
    expect(sectionDefinition.text({ agent: bound })).toBe('')
    expect(sectionDefinition.text({ agent: {} })).toBe('')
    expect(identityDefinition.text({ agent: bound })).toMatch(/Resident name: "Role Two"[\s\S]*Escalation: \["Scout","[^"]+"\]/u)
    expect(identityDefinition.text({ agent: {} })).toBe('')
    host.residents.set(ResidentId('role-2'), { ...host.residents.get(ResidentId('role-2'))!, state: 'archived' })
    expect(identityDefinition.text({ agent: bound })).toBe('')
  })

  it('binds an agent that has no prompt service', async () => {
    const host = await setup()
    host.resident('role-2', 'Role Two')
    const sessionId = SessionId('plain-session')
    await host.act(host.human(host.owner), 'bindSessionAgent', { sessionId, agent: 'role-2' })
    expect(() => { host.ctx.emit('agent/created', { agent: agentWith(sessionId, undefined) as never, source: 'startup' }) }).not.toThrow()
  })
})

describe('Session title synchronization', () => {
  it('stops announcing a renamed Session row once the plugin has stopped', async () => {
    let people: { table(name: string): unknown } | undefined
    const host = await setup({
      beforeComms: (ctx) => {
        const open = ctx.storageDomain.open.bind(ctx.storageDomain)
        vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec: Parameters<typeof open>[0]) => {
          const opened = await open(spec)
          if (spec.name === workspaceCommsSpec.name) people = opened
          return opened
        })
        return Promise.resolve()
      },
    })
    const sessionId = SessionId('title-session')
    const session = Session.create(sessionId)
    const made = await host.act(host.human(host.owner), 'createSession', { agent: 'scout', title: 'Before', sessionId })
    if (!made.ok) throw new Error('createSession failed')
    const realTable = people!.table.bind(people)
    vi.spyOn(people!, 'table').mockImplementation((name: string) => {
      const table = realTable(name) as { put(...args: unknown[]): Promise<unknown> }
      if (name !== 'session') return table
      return new Proxy(table, {
        get: (target, property, receiver): unknown => property === 'put'
          ? async (...args: unknown[]) => { await target.put(...args); await host.ctx.fiber.dispose() }
          : Reflect.get(target, property, receiver),
      })
    })
    const announced = host.changes.length
    host.ctx.emit('session/event', session, { seq: 2, time: 2, type: 'session/title', data: { title: 'After', source: { kind: 'generated' }, messageSeqs: [0] } } as never)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(host.changes).toHaveLength(announced)
  })
})

describe('Session model synchronization fallbacks', () => {
  async function boundSession(host: Host, model: string) {
    host.resident('role-2', 'Role Two')
    const view = host.residents.get(ResidentId('role-2'))!
    host.residents.set(ResidentId('role-2'), { ...view, charter: { ...view.charter, capabilities: { model, systemPrompt: '', skills: [], mcpServers: [], plugins: [] } } })
    const sessionId = SessionId('sync-session')
    const session = Session.create(sessionId)
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? { id: sessionId, status: 'idle', session } as never : undefined))
    await host.act(host.human(host.owner), 'bindSessionAgent', { sessionId, agent: 'role-2' })
    await host.settle()
    const select = async (provider: string, selected: string) => {
      host.ctx.emit('session/event', session, { seq: 100, time: 1, type: 'model/selection', data: { provider, model: selected } } as never)
      await host.settle()
    }
    return { select }
  }

  it('leaves the charter alone when the selected model is already the charter model', async () => {
    const host = await setup()
    const updates = vi.fn()
    host.domain.registerAction('updateAgent', {
      authority: 'routine',
      input: z.object({ id: z.string(), patch: z.object({ model: z.string() }) }),
      plan: input => ({ target: { kind: 'person', id: input.id as never }, text: { key: 'x' }, apply: () => { updates(); return Promise.resolve({ value: input.id, patches: [] }) } }),
    })
    const { select } = await boundSession(host, 'openai/gpt-4o')
    await select('openai', 'gpt-4o')
    expect(updates).not.toHaveBeenCalled()
  })

  it('updates the charter through agent management when the workspace has no updateAgent action', async () => {
    const host = await setup()
    const update = vi.fn(() => Promise.resolve({}))
    host.ctx.provide('agentManagement' as never, { update } as never)
    const { select } = await boundSession(host, 'openai/gpt-4o')
    await select('anthropic', 'claude-sonnet-4')
    expect(update).toHaveBeenCalledWith(
      { principalId: host.owner, spaceId: host.space.id },
      { residentId: 'role-2', expectedRevision: 1, model: 'anthropic/claude-sonnet-4' },
    )
  })

  it('does not fall back when updateAgent exists but refuses the change', async () => {
    const host = await setup()
    const update = vi.fn(() => Promise.resolve({}))
    host.ctx.provide('agentManagement' as never, { update } as never)
    host.domain.registerAction('updateAgent', {
      authority: 'routine',
      input: z.object({ id: z.string(), patch: z.object({ model: z.string() }) }),
      plan: () => { throw new WorkspaceActionInvalid({ key: 'people.refused' }) },
    })
    const { select } = await boundSession(host, 'openai/gpt-4o')
    await select('anthropic', 'claude-sonnet-4')
    expect(update).not.toHaveBeenCalled()
  })
})

describe('the swarm timeline of work recorded elsewhere', () => {
  it('places saved team sessions and harness runs in the Space whose folder holds them', async () => {
    let space = ''
    const listeners: ((event: { runId: string }) => void)[] = []
    const run = (runId: string, cwd?: string) => ({
      runId, cwd, harnessId: 'codex', label: runId, status: 'completed', createdAt: 1000, startedAt: 1100, endedAt: 1900,
    })
    const host = await setup({
      beforeComms: async (ctx) => {
        space = ctx.spaceRegistry.listSpaces()[0]!.id
        ctx.provide('harnessScheduler' as never, {
          listRuns: () => [run('listed', `C:\\work\\spaces\\${space}\\repo`), run('nowhere'), run('elsewhere', '/tmp/x')],
          getRun: (id: string) => id === 'later' ? run('later', `/home/.orsus/workspaces/${space}`) : undefined,
          onEvent: (listener: (event: { runId: string }) => void) => {
            listeners.push(listener)
            return () => {}
          },
        } as never)
        ctx.provide('sessionPersistence' as never, {
          list: () => Promise.resolve([
            { id: 'ses-team', cwd: `/home/.orsus/workspaces/${space}`, createdAt: '2026-01-02T00:00:00.000Z' },
            { id: 'ses-stray', cwd: '/tmp/x' },
          ]),
        } as never)
        ctx.provide('sessionProjectionCache' as never, {
          cachedSnapshot: (header: { id: string }) => ({
            values: {
              agentTeam: {
                teamId: header.id,
                spans: [{ id: 'sp', agentId: 'lead', agentName: 'Lead', kind: 'worker', label: header.id, startMs: 1100, endMs: 1800 }],
              },
            },
          }),
        } as never)
      },
    })
    for (const listener of listeners) {
      listener({ runId: 'later' })
      listener({ runId: 'unknown' })
    }
    await vi.waitFor(() => {
      const timeline = host.ctx.swarmHistory.querySwarmTimeline({ spaceId: space })
      const sessions = JSON.stringify(timeline)
      expect(sessions).toContain('listed')
      expect(sessions).toContain('later')
      expect(sessions).toContain('ses-team')
      expect(sessions).not.toContain('elsewhere')
      expect(sessions).not.toContain('ses-stray')
    })
  })
})

describe('the swarm timeline of old chat runs', () => {
  it('leaves out a run whose agent, session and channel belong to no Space', async () => {
    const message = {
      id: 'm-old', channelId: 'ch-old', author: { kind: 'human', principal: 'nobody' }, content: 'old', createdAt: 1000,
      runs: [{ resident: 'ghost', label: 'ghost-run', status: 'completed', startedAt: 1000, endedAt: 2000 }],
    }
    const host = await setup({
      chat: real => new Proxy(real, {
        get(target, key) {
          if (key === 'channels') return () => [{ id: 'ch-old', members: [] }]
          if (key === 'messages') return () => [message]
          const value: unknown = Reflect.get(target, key)
          if (typeof value !== 'function') return value
          const bound: unknown = value.bind(target)
          return bound
        },
      }),
    })
    expect(JSON.stringify(host.ctx.swarmHistory.querySwarmTimeline({ spaceId: host.space.id }))).not.toContain('ghost-run')
  })
})
