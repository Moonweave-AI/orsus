import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { matchOrgResident, resolveSessionOrgResident, resolveSessionSwarmModeFromWorkspace } from '../src/org-bridge.ts'

const hosts: Context[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose())) })

function host(services: Record<string, object>): Context {
  const ctx = new Context()
  hosts.push(ctx)
  for (const [name, value] of Object.entries(services)) ctx.provide(name as never, value as never)
  return ctx
}

const lead = SessionId('lead-session')
type Row = Record<string, unknown>
const workspaceWith = (rows: Row[]) => ({ query: () => ({ items: rows }) })

describe('Swarm Mode preferences on a Lead Session row', () => {
  it('is absent without a workspace domain', () => {
    expect(resolveSessionSwarmModeFromWorkspace(host({}), lead)).toBeUndefined()
  })

  it('reads the open row matched by id when the Space registry cannot list Spaces', () => {
    const ctx = host({
      spaceRegistry: {},
      workspaceDomain: workspaceWith([
        { id: lead, status: 'closed', swarmMode: { enabled: false } },
        { id: 'other', swarmMode: { enabled: false } },
        { id: lead, swarmMode: { enabled: true, selectedAgentIds: ['a', ' ', 7], teamId: ' team-1 ' } },
      ]),
    })
    expect(resolveSessionSwarmModeFromWorkspace(ctx, lead)).toEqual({ enabled: true, selectedAgentIds: ['a'], teamId: 'team-1' })
  })

  it('falls back to an unscoped query when listing Spaces throws, matching the row by sessionId', () => {
    const ctx = host({
      spaceRegistry: { listSpaces: () => { throw new Error('closed') } },
      workspaceDomain: workspaceWith([{ id: 'row-1', sessionId: lead, swarmMode: { enabled: true } }]),
    })
    expect(resolveSessionSwarmModeFromWorkspace(ctx, lead)).toEqual({ enabled: true, selectedAgentIds: [] })
  })

  it('rejects malformed Swarm Mode values', () => {
    const malformed = (swarmMode: unknown) => resolveSessionSwarmModeFromWorkspace(
      host({ workspaceDomain: workspaceWith([{ id: lead, swarmMode }]) }), lead,
    )
    expect(malformed(null)).toBeUndefined()
    expect(malformed([])).toBeUndefined()
    expect(malformed({ enabled: 'yes' })).toBeUndefined()
  })
})

describe('Org Resident lookup through the workspace domain', () => {
  const resident = { id: 'res-bound', name: 'Bound Agent', state: 'active' }

  it('binds the Lead Session to the resident named on its open workspace row', () => {
    const ctx = host({
      residents: { get: (id: string) => (id === resident.id ? resident : undefined), list: () => [] },
      workspaceDomain: workspaceWith([
        { sessionId: lead, status: 'closed', agent: 'res-closed' },
        { sessionId: 'someone-else', agent: 'res-other' },
        { sessionId: lead, agentId: ` ${resident.id} ` },
      ]),
    })
    expect(resolveSessionOrgResident(ctx, lead)).toMatchObject({ residentId: resident.id, displayName: 'Bound Agent' })
  })
})

describe('Org Resident matching', () => {
  it('matches an active resident by display name through the Host residents service', () => {
    const ctx = host({
      residents: {
        list: () => [
          { id: 'res-old', name: 'Old', state: 'archived' },
          { id: 'res-ada', name: 'Ada Lovelace', state: 'active' },
        ],
      },
    })
    expect(matchOrgResident(ctx, { displayName: 'ada lovelace' })).toMatchObject({ residentId: 'res-ada' })
    expect(matchOrgResident(ctx, { name: 'Old' })).toBeUndefined()
  })
})
