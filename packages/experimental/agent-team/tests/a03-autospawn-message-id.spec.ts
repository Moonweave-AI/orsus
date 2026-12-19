import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { MessageId } from '@moonweaveai/orsus-llm/brand'
import { SessionId } from '@moonweaveai/orsus-session'
import TeamService, { TeamId } from '../src/index.ts'
import type { TeamMemberView } from '../src/types.ts'

const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

describe('agent-team auto-spawn sendMessage messageId integrity', () => {
  it('returns spawned.initialMessageId instead of fabricating a synthetic message id', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const acceptedId = MessageId('msg-accepted-by-runtime-42')
    const memberView: TeamMemberView = {
      id: SessionId('child-scout'),
      name: 'scout',
      description: 'Researcher',
      provider: 'spawn',
      context: 'fresh',
      role: 'teammate',
      status: 'running',
      diagnostics: [],
      residentId: 'res-scout',
      displayName: 'Scout',
    }
    const leadAgent = {
      id: SessionId('lead-a03'),
      session: { id: SessionId('lead-a03'), header: { origin: 'user' }, snapshotEvents: () => [] },
    } as never as Agent

    ctx.provide('agents' as never, { list: () => [], get: () => undefined } as never)
    ctx.provide('sessionProjections' as never, { register: () => () => {} } as never)
    ctx.provide('subagents' as never, {
      list: () => [],
      startActivation: vi.fn(async () => ({ childId: SessionId('child-scout'), messageId: acceptedId })),
    } as never)
    ctx.provide('residents' as never, {
      list: () => [{
        id: 'res-scout',
        name: 'Scout',
        state: 'active',
        charter: { role: { title: 'Researcher' }, purpose: 'Investigate' },
      }],
    } as never)

    const service = new TeamService(ctx, {})
    const internals = service as never as {
      roster: {
        membership: () => { root: Agent['session']; id: TeamId; role: 'lead'; name: string }
        resolveUnclaimedOrgResident: () => {
          matchedOrg: { residentId: string; displayName: string; slug: string; roleTitle: string }
          collided: false
        }
        spawn: ReturnType<typeof vi.fn>
      }
      journal: { state: () => { teamId: TeamId; members: never[]; tasks: never[]; messages: never[]; delivered: never[] } }
      activity: { notify: ReturnType<typeof vi.fn> }
    }

    internals.roster.membership = () => ({
      root: leadAgent.session,
      id: TeamId('team-a03'),
      role: 'lead',
      name: 'lead',
    })
    internals.roster.resolveUnclaimedOrgResident = () => ({
      matchedOrg: {
        residentId: 'res-scout',
        displayName: 'Scout',
        slug: 'scout',
        roleTitle: 'Researcher',
      },
      collided: false,
    })
    internals.roster.spawn = vi.fn(async () => ({
      member: memberView,
      initialMessageId: acceptedId,
    }))
    internals.journal.state = () => ({
      teamId: TeamId('team-a03'),
      members: [],
      tasks: [],
      messages: [],
      delivered: [],
    })
    internals.activity.notify = vi.fn()

    const sent = await service.sendMessage(leadAgent, {
      target: 'Scout',
      content: [{ type: 'text', text: 'Investigate dispatch guards' }],
      signal: new AbortController().signal,
    })

    expect(internals.roster.spawn).toHaveBeenCalledTimes(1)
    expect(internals.activity.notify).toHaveBeenCalledWith(TeamId('team-a03'))
    expect(sent).toEqual({ messageId: acceptedId })
  })
})
