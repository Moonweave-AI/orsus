/** Persistent level 1 caps: binding recheck, admission effect, editor-only release, and restart. */

import { describe, expect, it, vi } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { CharterApprovalRejected } from '@moonweaveai/cantilune-experimental-resident'
import type { ApprovalRef, ResidentToolGuard } from '@moonweaveai/cantilune-experimental-resident'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import {
  AutonomyCaps, AutonomyCapsClosed, AutonomyCapStale, AutonomyDraftId, AutonomyNotCapped, autonomyCapDomainSpec, type AutonomyActionRecord,
} from '../src/index.ts'
import { ResidentId, agentOf, boot, charter, residentView, turnToken, type Host } from './harness.ts'

const EDITOR: ApprovalRef = { kind: 'human', principal: 'editor', at: new Date('2026-11-13T09:00:00.000Z'), requestId: 'release-1' }
const OUTSIDER: ApprovalRef = { ...EDITOR, principal: 'outsider', requestId: 'release-2' }

function resident(host: Host, id = 'ada') {
  const agent = agentOf(`session-${id}`, host.ctx)
  host.bind(agent, charter({}, id))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
  return agent
}

function registerRead(host: Host) {
  const ran = vi.fn(() => Promise.resolve('local data'))
  const definition: ToolDefinition = {
    name: 'inspect_local', description: 'Inspect local state', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: ran,
  }
  host.ctx.tools.register(definition)
  host.ctx.tools.attestEffect(definition, { plugin: '@test/read', effect: 'read' })
  return ran
}

describe('lower', () => {
  it('stores a level 1 cap once and reports a repeat without rewriting it', async () => {
    const host = await boot()
    const agent = resident(host)
    const first = await host.ctx.autonomyCaps.lower({
      residentId: ResidentId('ada'), sessionId: agent.id, reason: 'sends', incidentId: 'incident-1',
    })
    await host.clock.advance(60_000)
    const repeat = await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'again' })
    expect(first).toEqual({ alreadyCapped: false, cap: {
      residentId: 'ada', level: 1, reason: 'sends', cappedAt: host.clock.now().getTime() - 60_000,
      observedSession: agent.id, incidentId: 'incident-1',
    } })
    expect(repeat).toEqual({ alreadyCapped: true, cap: first.cap })
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toEqual(first.cap)
  })

  it('stores a cap without an incident id', async () => {
    const host = await boot()
    const agent = resident(host)
    const { cap } = await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'x' })
    expect(cap).not.toHaveProperty('incidentId')
  })

  it.each([
    ['a Session of another resident', async (host: Host) => {
      const other = resident(host, 'bob')
      return { residentId: ResidentId('ada'), sessionId: other.id }
    }],
    ['an unbound Session', async (host: Host) => {
      resident(host)
      return { residentId: ResidentId('ada'), sessionId: SessionId('unbound') }
    }],
    ['an unknown resident', async (host: Host) => {
      const agent = resident(host)
      return { residentId: ResidentId('ghost'), sessionId: agent.id }
    }],
    ['an archived resident', async (host: Host) => {
      const agent = resident(host)
      host.owners.residents.set('ada', residentView('ada', 'archived'))
      return { residentId: ResidentId('ada'), sessionId: agent.id }
    }],
  ])('rejects %s and stores nothing', async (_name, request) => {
    const host = await boot()
    const target = await request(host)
    await expect(host.ctx.autonomyCaps.lower({ ...target, reason: 'x' })).rejects.toBeInstanceOf(AutonomyCapStale)
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toBeUndefined()
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ghost'))).toBeUndefined()
  })

  it('serializes concurrent requests for one resident into one stored cap', async () => {
    const host = await boot()
    const agent = resident(host)
    const results = await Promise.all([1, 2, 3].map(n => host.ctx.autonomyCaps.lower({
      residentId: ResidentId('ada'), sessionId: agent.id, reason: `r${n}`,
    })))
    expect(results.filter(result => !result.alreadyCapped)).toHaveLength(1)
    expect(new Set(results.map(result => result.cap.reason)).size).toBe(1)
  })
})

describe('admission', () => {
  it('limits every class to level 1 at the next evaluation and drafts instead of running', async () => {
    const host = await boot()
    const agent = resident(host)
    const ran = registerRead(host)
    const drafts: AutonomyActionRecord[] = []
    host.service.registerInbox({
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postReport: () => Promise.resolve(),
      postDraft: (record) => { drafts.push(record); return Promise.resolve(AutonomyDraftId('draft-1')) },
    })
    expect((await host.run(agent, 'inspect_local')).isError).toBe(false)
    expect(ran).toHaveBeenCalledOnce()
    expect(host.service.evaluate(agent, 'inspect_local', {}, charter({}, 'ada'), 'read'))
      .toMatchObject({ effectiveLevel: 4, capLevel: undefined })

    await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'sends' })
    const result = await host.run(agent, 'inspect_local')
    expect(result.error?.info?.code).toBe('AUTONOMY_DRAFTED')
    expect(ran).toHaveBeenCalledOnce()
    expect(drafts).toHaveLength(1)
    expect(host.service.evaluate(agent, 'inspect_local', {}, charter({}, 'ada'), 'read'))
      .toMatchObject({ effectiveLevel: 1, capLevel: 1 })
  })

  it('does not cap another resident', async () => {
    const host = await boot()
    const ada = resident(host)
    const bob = resident(host, 'bob')
    await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: ada.id, reason: 'x' })
    expect(host.service.evaluate(bob, 'inspect_local', {}, charter({}, 'bob'), 'read').effectiveLevel).toBe(4)
  })

  it('refuses the body when the cap lands after pre-execute allowed the call', async () => {
    const host = await boot()
    const agent = resident(host)
    const ran = registerRead(host)
    const allowed = vi.fn()
    host.ctx.on('tools/pre-execute', async (_exec, next) => {
      const decision = await next()
      expect(decision.kind).toBe('allow')
      allowed()
      await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'x' })
      return decision
    }, { prepend: true })
    expect((await host.run(agent, 'inspect_local')).isError).toBe(true)
    expect(allowed).toHaveBeenCalledOnce()
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toMatchObject({ level: 1, reason: 'x', observedSession: agent.id })
    expect(ran).not.toHaveBeenCalled()
  })
})

describe('release', () => {
  async function capped(media?: MemoryStorageMedia) {
    const host = await boot({}, [], 'native', undefined, media)
    const agent = resident(host)
    await host.ctx.autonomyCaps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'sends' })
    return { host, agent }
  }

  it('lets only a verified editor release and restores the charter level', async () => {
    const { host, agent } = await capped()
    const ran = registerRead(host)
    await expect(host.ctx.autonomyCaps.release(ResidentId('ada'), OUTSIDER)).rejects.toBeInstanceOf(CharterApprovalRejected)
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toMatchObject({
      level: 1, reason: 'sends', observedSession: agent.id,
    })
    expect(ran).not.toHaveBeenCalled()
    expect(host.ctx.residentBindings.boundResidentId(agent.id)).toBe(ResidentId('ada'))
    expect(host.service.evaluate(agent, 'inspect_local', {}, charter({}, 'ada'), 'read').effectiveLevel).toBe(1)
    expect((await host.run(agent, 'inspect_local')).isError).toBe(true)

    await expect(host.ctx.autonomyCaps.release(ResidentId('ada'), EDITOR)).resolves.toMatchObject({ reason: 'sends' })
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toBeUndefined()
    expect(host.service.evaluate(agent, 'inspect_local', {}, charter({}, 'ada'), 'read').effectiveLevel).toBe(4)
  })

  it('rejects a resident without a cap before judging the approval', async () => {
    const host = await boot()
    const verify = vi.spyOn(host.ctx.residentControls, 'verifyEditor')
    await expect(host.ctx.autonomyCaps.release(ResidentId('ada'), EDITOR)).rejects.toBeInstanceOf(AutonomyNotCapped)
    expect(verify).not.toHaveBeenCalled()
  })

  it('keeps the cap when the approval cannot be verified', async () => {
    const { host } = await capped()
    vi.spyOn(host.ctx.residentControls, 'verifyEditor').mockRejectedValue(new Error('directory down'))
    await expect(host.ctx.autonomyCaps.release(ResidentId('ada'), EDITOR)).rejects.toThrow('directory down')
    expect(host.ctx.autonomyCaps.capOf(ResidentId('ada'))).toBeDefined()
  })

  it('keeps the cap across a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await capped(media)
    const stored = first.host.ctx.autonomyCaps.capOf(ResidentId('ada'))
    await first.host.ctx.fiber.dispose()
    const second = await boot({}, [], 'native', undefined, media)
    expect(second.ctx.autonomyCaps.capOf(ResidentId('ada'))).toEqual(stored)
  })

  it('refuses changes after the plugin unloads', async () => {
    const { host, agent } = await capped()
    const caps = host.ctx.autonomyCaps
    await host.plugin.dispose()
    await expect(caps.lower({ residentId: ResidentId('ada'), sessionId: agent.id, reason: 'x' })).rejects.toBeInstanceOf(AutonomyCapsClosed)
    await expect(caps.release(ResidentId('ada'), EDITOR)).rejects.toBeInstanceOf(AutonomyCapsClosed)
  })

  it('refuses a release that races the unload after approval was verified', async () => {
    const { host } = await capped()
    const caps = host.ctx.autonomyCaps
    vi.spyOn(host.ctx.residentControls, 'verifyEditor').mockImplementation(() => {
      void (caps as AutonomyCaps).dispose()
      return Promise.resolve()
    })
    await expect(caps.release(ResidentId('ada'), EDITOR)).rejects.toBeInstanceOf(AutonomyCapsClosed)
  })
})

describe('stored cap schema', () => {
  it('accepts a level 1 cap and rejects any other level', () => {
    const schema = autonomyCapDomainSpec.tables.autonomy_caps.valueSchema
    const cap = { residentId: 'ada', level: 1, reason: 'x', cappedAt: 1, observedSession: 's' }
    expect(schema.safeParse(cap).success).toBe(true)
    expect(schema.safeParse({ ...cap, level: 2 }).success).toBe(false)
    expect(schema.safeParse({ ...cap, incidentId: '' }).success).toBe(false)
  })
})

it('refuses body authority when a captured binding was withdrawn or replaced', async () => {
  let guard: ResidentToolGuard | undefined
  const host = await boot({}, [], 'native', async (ctx) => {
    const register = ctx.residentToolPolicy.register.bind(ctx.residentToolPolicy)
    vi.spyOn(ctx.residentToolPolicy, 'register').mockImplementation((installed) => {
      guard = installed
      return register(installed)
    })
  })
  const agent = resident(host)
  const definition = host.ctx.tools.get('read', agent)
  if (guard === undefined || definition === undefined) throw new Error('missing installed policy')
  const execution = {
    name: 'read', arguments: {}, agent,
    callId: ToolCallId('captured'), rootCallId: ToolCallId('captured'), token: Symbol('captured') as ToolExecutionToken,
    signal: new AbortController().signal,
  }
  host.bindings.set(agent.id, ResidentId('bob'))
  expect(guard(execution, definition, ResidentId('ada'), agent)).toContain('authority could not be verified')
  host.bindings.delete(agent.id)
  expect(guard(execution, definition, ResidentId('ada'), agent)).toContain('authority could not be verified')
})
