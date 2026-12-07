/** Unit tests for ExecutionEnvelopeService (`ctx.executionEnvelope`), `$local` Resident resolution, and subagent lineage inheritance. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import type { Session } from '@moonweaveai/cantilune-session'
import * as domainPlugin from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

function fakeSession(id: string, opts: {
  readonly parentSession?: string
  readonly origin?: string
  readonly delegationDepth?: number
  readonly cwd?: string
  readonly spaceId?: string
} = {}): Session {
  const events = opts.spaceId === undefined ? [] : [{ type: 'space/context', data: { spaceId: opts.spaceId } }]
  return {
    id,
    header: {
      id,
      cwd: opts.cwd ?? '/tmp/demo',
      ...(opts.parentSession === undefined ? {} : { parentSession: opts.parentSession }),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
      ...(opts.delegationDepth === undefined ? {} : { delegationDepth: opts.delegationDepth }),
    },
    snapshotEvents: () => events,
  } as never
}

describe('ExecutionEnvelopeService and $local Resident authority', () => {
  it('normalizes $local personaPage.spaceId to the real active Space UUID and allows the Resident to act without act.unknown-actor', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    const space = await ctx.spaceRegistry.createSpace('本地空间')
    const owner = (await ctx.spaceRegistry.inviteMember(space.id, null, 'Ada', 'owner', 'secret-1234')).principalId

    const residents = new Map<string, unknown>([
      ['res-local', {
        id: 'res-local',
        state: 'active',
        charter: { personaPage: { spaceId: '$local' }, autonomy: { 'write-domain': 3 } },
      }],
    ])
    ctx.provide('humanInbox' as never, { post: async () => ({ id: 'item-1' }), onChange: () => () => {} } as never)
    ctx.provide('residents' as never, {
      get: (id: string) => residents.get(id),
      list: () => [...residents.values()],
      threads: () => [],
    } as never)
    ctx.provide('residentBindings' as never, {
      boundResidentId: (sid: string) => sid === 'ses-parent' ? 'res-local' : undefined,
    } as never)

    await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))

    const parentSession = fakeSession('ses-parent', { spaceId: '$local' })
    const childSession = fakeSession('ses-child', {
      parentSession: 'ses-parent',
      origin: 'subagent',
      delegationDepth: 1,
    })
    ctx.provide('sessions' as never, {
      get: (id: string) => id === 'ses-parent' ? parentSession : id === 'ses-child' ? childSession : undefined,
    } as never)

    const parentEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-parent', session: parentSession } as never,
    })
    expect(parentEnv.spaceId).toBe(space.id)
    expect(parentEnv.actor).toEqual({ kind: 'agent', id: 'res-local', spaceId: space.id })
    expect(parentEnv.origin).toBe('main')
    expect(parentEnv.authority).toBe('full')

    const childEnv = ctx.executionEnvelope.resolve({
      agent: { id: 'ses-child', session: childSession } as never,
    })
    expect(childEnv.spaceId).toBe(space.id)
    expect(childEnv.actor).toEqual({ kind: 'agent', id: 'res-local', spaceId: space.id })
    expect(childEnv.origin).toBe('subagent')
    expect(childEnv.delegationDepth).toBe(1)
    expect(childEnv.parentSessionId).toBe('ses-parent')

    const anchor = ctx.executionEnvelope.formatSubagentAnchor(childEnv)
    expect(anchor).toContain('Delegated Space execution anchor:')
    expect(anchor).toContain(space.id)

    const created = await ctx.workspaceDomain.act('createLabel', { name: 'P0', color: '#ef4444' }, childEnv.actor)
    expect(created.ok).toBe(true)
    expect(owner).toBeTruthy()
  })
})
