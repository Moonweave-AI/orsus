/** Real composition: resident, duty and heartbeat plugins over a host with a scripted model. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDutyPlugin, Config as DutyConfig } from '@moonweaveai/orsus-experimental-duty'
import { DutyId, TopicKey, type DutySpec } from '@moonweaveai/orsus-experimental-resident/types'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as systemPlugin from '../src/index.ts'
import { Config, createHeartbeatPlugin } from '../src/index.ts'

const start = new Date('2026-12-07T10:00:00.000Z')

const heartbeatDuty: DutySpec = {
  id: DutyId('heartbeat'), kind: 'routine', triggers: [{ kind: 'heartbeat', config: {} }],
  procedure: 'Run the heartbeat checklist.', output: 'memory-only', autonomy: 1,
  topicKey: { template: '{topicHint}' }, cooldownMs: 0, maxActivationsPerDay: 0,
}

beforeEach(() => { vi.useFakeTimers({ now: start, toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

type Script = NonNullable<NonNullable<Parameters<typeof bootHost>[1]>['script']>

async function boot(config: Partial<Config> = {}, script: Script = []) {
  const host = await bootHost(await makeDisk(), { start, script })
  const { ctx, clock } = host
  await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'mock/mock' }))
  const charter = charterDraft({ quietHours: [] })
  const resident = await ctx.residents.provision(provisionRequest('Beat', {
    charter: {
      ...charter, duties: [heartbeatDuty], budget: { dailyCostLimitUsd: 10 },
      heartbeat: { intervalMinutes: 30, jitterMinutes: 0, checklist: ['Look for urgent mail'] },
    },
  }), approval)
  const plugin = await ctx.plugin(createHeartbeatPlugin({ clock, random: () => 0 }), Config(config))
  return { ...host, plugin, resident }
}

describe('heartbeat plugin composition', () => {
  it('provides the service, runs a tick through a real thread and records a silent acknowledgement', async () => {
    const h = await boot({}, [textResponse('nothing-to-report')])
    h.ctx.heartbeat.registerAgenda('check', { name: 'mail', collect: async () => [{ kind: 'mail', summary: '2 unread mails', ref: 'mail:1' }] })
    await h.clock.advance(30 * 60_000)
    await vi.waitFor(() => { expect(h.ctx.heartbeat.ticks(h.resident.id)[0]?.state).toBe('nothing-to-report') })
    const [tick] = h.ctx.heartbeat.ticks(h.resident.id)
    expect(tick).toMatchObject({ reason: 'model-acknowledged', agenda: { check: 1 } })
    const agent = h.ctx.agents.get(tick!.sessionId!)
    await agent?.whenIdle()
    const events = agent?.session.ownEvents() ?? []
    const prompt = events.filter(event => event.type === 'user/message')
    expect(JSON.stringify(prompt)).toContain('2 unread mails')
    expect(JSON.stringify(prompt)).toContain('Look for urgent mail')
    expect(events.some(event => event.type === 'heartbeat/tick')).toBe(true)
    await stopHost(h.ctx)
  })

  it('names the work session after the agent and puts what needs a person into the Inbox as a question', async () => {
    const h = await boot({}, [textResponse('NEEDS YOU: Send the report today?')])
    // Naming and marking write to the Session, which refuses a write while it publishes the event that started the look.
    const write = (session: { append(type: string, data: object, options: object): unknown }): void => {
      session.append('test/named', {}, { ignorable: true })
    }
    const rename = vi.fn(write)
    const markWork = vi.fn(write)
    h.ctx.provide('sessionController', { markWork } as never)
    const noteSessionStarter = vi.fn(async () => undefined)
    h.ctx.provide('spaceRoot', { noteSessionStarter } as never)
    const post = vi.fn(async () => ({}))
    h.ctx.provide('sessionTitle', { get: () => undefined, rename } as never)
    const list = vi.fn((_principal: string, _section: undefined, page: { readonly states: readonly string[] }) => ({
      items: page.states.includes('open')
        ? [{ id: 'i1', kind: 'question', title: 'Beat', body: 'Renew the certificate?', from: { kind: 'agent', resident: h.resident.id }, basis: {} }]
        : [],
    }))
    h.ctx.provide('humanInbox', { post, list } as never)
    h.ctx.heartbeat.registerAgenda('check', { name: 'mail', collect: async () => [{ kind: 'mail', summary: '2 unread mails', ref: 'mail:1' }] })
    await h.clock.advance(30 * 60_000)
    await vi.waitFor(() => { expect(post).toHaveBeenCalled() })
    const session = h.ctx.heartbeat.ticks(h.resident.id)[0]!.sessionId!
    expect(JSON.stringify(h.ctx.agents.get(session)?.session.ownEvents())).toContain('- Renew the certificate?')
    expect(rename).toHaveBeenCalledWith(expect.anything(), 'Beat · works on its own')
    const person = h.resident.charter.escalation.find(member => member.kind === 'human')!
    expect(noteSessionStarter).toHaveBeenCalledWith(h.resident.charter.personaPage.spaceId, session, person.principal)
    expect(markWork).toHaveBeenCalledWith(expect.anything(), { kind: 'automation', ref: h.resident.id })
    expect(h.ctx.heartbeat.ticks(h.resident.id)[0]?.state).toBe('reported')
    expect(post).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'question', question: { questions: [{ id: 'reply', question: 'Send the report today?' }] },
      basis: expect.objectContaining({ trigger: `works-alone:${session}` }) as object,
    }))
    await stopHost(h.ctx)
  })

  it('removes its service and source when the plugin is disposed', async () => {
    const h = await boot()
    expect(h.ctx.get('heartbeat')).toBeDefined()
    await h.plugin.dispose()
    expect(h.ctx.get('heartbeat')).toBeUndefined()
    await h.clock.advance(60 * 60_000)
    await stopHost(h.ctx)
  })

  it('rejects settings that cannot run', async () => {
    const h = await boot()
    await h.plugin.dispose()
    const plugin = createHeartbeatPlugin({ clock: h.clock, random: () => 0 })
    await expect(h.ctx.plugin(plugin, Config({ timeZone: 'Mars/Base' }))).rejects.toThrow(/not an IANA time zone/u)
    await expect(h.ctx.plugin(plugin, Config({ intervalMinutes: 5, jitterMinutes: 5 }))).rejects.toThrow(/below intervalMinutes/u)
    await expect(h.ctx.plugin(plugin, Config({ customAgendaClasses: ['Bad Class!'] }))).rejects.toThrow(/kebab-case/u)
    await expect(h.ctx.plugin(plugin, Config({ customAgendaClasses: ['check'] }))).rejects.toThrow(/duplicate or built-in/u)
    await stopHost(h.ctx)
  })

  it('supports custom agenda classes declared in Config and executes them through a real heartbeat thread', async () => {
    const h = await boot({ customAgendaClasses: ['curate'] }, [textResponse('Curated 1 new reading note.')])
    expect(h.ctx.heartbeat.agendaClasses()).toEqual(['check', 'prepare', 'maintain', 'learn', 'reflect', 'curate'])
    h.ctx.heartbeat.registerAgenda('curate', {
      name: 'curator',
      collect: async () => [{ kind: 'reading-queue', summary: 'Curate weekly digest', ref: 'curate:1' }],
    })
    await h.clock.advance(30 * 60_000)
    await vi.waitFor(() => { expect(h.ctx.heartbeat.ticks(h.resident.id)[0]?.state).toBe('reported') })
    const [tick] = h.ctx.heartbeat.ticks(h.resident.id)
    expect(tick).toMatchObject({ reason: 'model-reported', agenda: { curate: 1 } })
    const agent = h.ctx.agents.get(tick!.sessionId!)
    await agent?.whenIdle()
    const prompt = (agent?.session.ownEvents() ?? []).filter(event => event.type === 'user/message')
    expect(JSON.stringify(prompt)).toContain('curate:')
    expect(JSON.stringify(prompt)).toContain('Curate weekly digest')
    await stopHost(h.ctx)
  })

  it('reads stored ticks again after a restart, starts timers for residents added later and reports a failing provider', async () => {
    const h = await boot({}, [textResponse('nothing-to-report')])
    h.ctx.heartbeat.registerAgenda('check', { name: 'mail', collect: async () => [{ kind: 'mail', summary: 'one', ref: 'm' }] })
    await h.clock.advance(30 * 60_000)
    await vi.waitFor(() => { expect(h.ctx.heartbeat.ticks(h.resident.id)[0]?.state).toBe('nothing-to-report') })
    await h.plugin.dispose()
    const second = await h.ctx.plugin(createHeartbeatPlugin({ clock: h.clock, random: () => 0 }), Config({}))
    expect(h.ctx.heartbeat.ticks(h.resident.id)[0]).toMatchObject({ residentId: h.resident.id, state: 'nothing-to-report' })
    const charter = charterDraft({ quietHours: [] })
    const later = await h.ctx.residents.provision(provisionRequest('Later', {
      charter: {
        ...charter, duties: [heartbeatDuty], budget: { dailyCostLimitUsd: 10 }, heartbeat: { intervalMinutes: 10, jitterMinutes: 0 },
      },
    }), approval)
    h.ctx.heartbeat.registerAgenda('prepare', { name: 'broken', collect: async () => { throw new Error('provider down') } })
    await h.clock.advance(10 * 60_000)
    await vi.waitFor(() => {
      expect(h.warn).toHaveBeenCalledWith(expect.stringContaining(`resident '${later.id}' was skipped`), expect.any(Error))
    })
    await second.dispose()
    await stopHost(h.ctx)
  })

  it('runs over the system clock when loaded as a module', async () => {
    const h = await boot()
    await h.plugin.dispose()
    const plugin = await h.ctx.plugin(systemPlugin, Config({}))
    expect(h.ctx.get('heartbeat')).toBeDefined()
    await plugin.dispose()
    await stopHost(h.ctx)
  })

  it('validates its config', () => {
    expect(Config({})).toMatchObject({ intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', reflectAfter: '21:00', topicHint: 'heartbeat' })
    expect(() => Config({ reflectAfter: '25:00' })).toThrow()
    expect(() => Config({ idleBudgetShare: 2 })).toThrow()
    expect(TopicKey('heartbeat')).toBe('heartbeat')
  })
})

describe('dream notes in a shared Space', () => {
  it('names Space entries only while one person works on this Host', async () => {
    const h = await boot()
    const members: { principalId: string; role: string; status: string }[] = [
      { principalId: 'ada', role: 'owner', status: 'active' },
      { principalId: 'res-1', role: 'member', status: 'active' },
    ]
    h.ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 's1' }],
      listMembers: () => members,
      getPrincipal: (id: string) => ({ kind: id === 'res-1' ? 'agent' : 'local-user' }),
    } as never)
    h.ctx.provide('workspaceDomain' as never, {
      query: () => ({ items: [{ id: 't1', title: 'Private salary plan' }] }),
    } as never)
    // A cycle that finds nothing keeps no note.
    const note = async () => JSON.stringify(await h.ctx.heartbeat.runDreamCycle() ?? null)

    expect(await note()).toContain('Private salary plan')
    for (const role of ['member', 'guest']) {
      members.push({ principalId: `ben-${role}`, role, status: 'active' })
      expect(await note()).not.toContain('Private salary plan')
      members.pop()
    }
    await stopHost(h.ctx)
  })
})
