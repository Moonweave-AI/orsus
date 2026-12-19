/** Negative regression tests for DEF-X01-SELF-APPROVE in capability-catalog plugin installer. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger } from '@moonweaveai/orsus-experimental-human-inbox'
import { createResidentGrantBridge } from '../src/plugin-installer.ts'

describe('DEF-X01-SELF-APPROVE: createResidentGrantBridge', () => {
  it('posts an open draft and refuses to self-approve or amend charter without genuine human decision', async () => {
    const ctx = new Context()
    const amendCharter = vi.fn(() => Promise.resolve(undefined))
    const decide = vi.fn(() => Promise.resolve(undefined))
    const posted: Array<{
      id: string
      state: string
      kind: string
      from: { kind: string; principal: string }
      section: string
      basis: { trigger?: string }
    }> = []
    const resident = {
      id: 'res-1',
      name: 'Ada',
      state: 'active',
      charterRevision: 3,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-1' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resident],
      get: (id: string) => (id === 'res-1' ? resident : undefined),
      amendCharter,
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'sp-1' }],
      listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
    } as never)
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: posted, total: posted.length }),
      post: vi.fn(async (draft: {
        kind: string
        from: { kind: string; principal: string }
        section: string
        basis: { trigger?: string }
      }) => {
        const entry = { id: 'draft-1', state: 'open', ...draft }
        posted.push(entry)
        return entry
      }),
      decide,
      audit: () => [],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    await bridge.grantPlugins(['@test/plugin'], 'sp-1')

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ id: 'draft-1', state: 'open' })
    expect(decide).not.toHaveBeenCalled()
    expect(amendCharter).not.toHaveBeenCalled()

    // Re-running while draft is still open must NOT amend or call decide.
    await bridge.grantPlugins(['@test/plugin'], 'sp-1')
    expect(decide).not.toHaveBeenCalled()
    expect(amendCharter).not.toHaveBeenCalled()
  })

  it('throws loudly when humanInbox is unavailable instead of forging a human ApprovalRef', async () => {
    const ctx = new Context()
    const amendCharter = vi.fn(() => Promise.resolve(undefined))
    const resident = {
      id: 'res-2',
      name: 'Grace',
      state: 'active',
      charterRevision: 1,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-2' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resident],
      get: (id: string) => (id === 'res-2' ? resident : undefined),
      amendCharter,
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'sp-1' }],
      listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    await expect(bridge.grantPlugins(['@test/plugin'], 'sp-1')).rejects.toThrow(/genuine human approval/i)
    expect(amendCharter).not.toHaveBeenCalled()
  })

  it('amends charter only when an authentic human-approved draft with human audit entry already exists', async () => {
    const ctx = new Context()
    const amendCharter = vi.fn<(...args: unknown[]) => Promise<undefined>>(() => Promise.resolve(undefined))
    const resident = {
      id: 'res-3',
      name: 'Lin',
      state: 'active',
      charterRevision: 2,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-3' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resident],
      get: (id: string) => (id === 'res-3' ? resident : undefined),
      amendCharter,
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'sp-1' }],
      listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
    } as never)
    ctx.provide('humanInbox' as never, {
      list: () => ({
        items: [{
          id: 'approved-1',
          kind: 'draft',
          state: 'approved',
          from: { kind: 'human', principal: 'owner-1' },
          section: AGENT_APPROVAL_SECTION,
          basis: { trigger: agentApprovalTrigger('update', 'res-3', 2) },
        }],
        total: 1,
      }),
      post: vi.fn(),
      audit: () => [{ action: 'approved', actor: { kind: 'human', principal: 'owner-1' }, at: 1_700_000_000_000 }],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    await bridge.grantPlugins(['@test/plugin'], 'sp-1')

    expect(amendCharter).toHaveBeenCalledOnce()
    expect(amendCharter.mock.calls[0]?.[3]).toMatchObject({
      kind: 'human',
      principal: 'owner-1',
      requestId: 'approved-1',
      at: new Date(1_700_000_000_000),
    })
  })
})
