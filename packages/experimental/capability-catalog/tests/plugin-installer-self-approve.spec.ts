/** Negative regression tests for DEF-X01-SELF-APPROVE in capability-catalog plugin installer. */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger, canonicalizeJson } from '@moonweaveai/orsus-experimental-human-inbox'
import { createResidentGrantBridge } from '../src/plugin-installer.ts'

function digestOf(amendment: unknown): string {
  return createHash('sha256').update(canonicalizeJson(amendment)).digest('hex')
}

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
    await expect(bridge.grantPlugins(['@test/plugin'], 'sp-1')).rejects.toThrow(/explicit authenticated human approver/i)
    await bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'owner-1' })

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ id: 'draft-1', state: 'open' })
    expect(decide).not.toHaveBeenCalled()
    expect(amendCharter).not.toHaveBeenCalled()

    // Re-running while draft is still open must NOT amend or call decide.
    await bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'owner-1' })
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
    await expect(bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'owner-1' })).rejects.toThrow(/genuine human approval/i)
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
    const expectedAmendment = {
      capabilities: {
        plugins: ['@test/plugin'],
        mcpServers: [],
        pluginPermissions: { '@test/plugin': 'write' },
      },
    }
    const approvedTrigger = agentApprovalTrigger('update', 'res-3', 2, digestOf(expectedAmendment))
    const posted: Array<{
      id: string
      kind: string
      state: string
      from: { kind: string; principal: string }
      section: string
      body: string
      basis: { trigger?: string }
    }> = [{
      id: 'approved-1',
      kind: 'draft',
      state: 'approved',
      from: { kind: 'human', principal: 'owner-1' },
      section: AGENT_APPROVAL_SECTION,
      body: approvedTrigger,
      basis: { trigger: approvedTrigger },
    }]
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: posted, total: posted.length }),
      post: vi.fn(async (draft: {
        kind: string
        from: { kind: string; principal: string }
        section: string
        body: string
        basis: { trigger?: string }
      }) => {
        const entry = { id: `draft-${posted.length + 1}`, state: 'open', ...draft }
        posted.push(entry)
        return entry
      }),
      audit: () => [{ action: 'approved', actor: { kind: 'human', principal: 'owner-1' }, at: 1_700_000_000_000 }],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    await bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'owner-1' })

    expect(amendCharter).toHaveBeenCalledOnce()
    expect(amendCharter.mock.calls[0]?.[3]).toMatchObject({
      kind: 'human',
      principal: 'owner-1',
      requestId: 'approved-1',
      at: new Date(1_700_000_000_000),
    })

    // Q02-06: the approved plugin draft at revision 2 MUST NOT authorize a different MCP grant at revision 2.
    await bridge.grantMcpServer('github', 'sp-1', { approverId: 'owner-1' })
    expect(amendCharter).toHaveBeenCalledOnce()
    expect(posted).toHaveLength(2)
    expect(posted[1]?.state).toBe('open')
    expect(posted[1]?.basis.trigger).not.toBe(approvedTrigger)
    expect(posted[1]?.body).toContain('github')
    expect(posted[1]?.body).toContain('mcp:github')
  })

  it('targets only the requesting resident and explicit approver when scoped (Q02-07)', async () => {
    const ctx = new Context()
    const posted: Array<{ to: string[]; body: string; basis: { trigger?: string } }> = []
    const resA = {
      id: 'res-a',
      name: 'Alpha',
      state: 'active',
      charterRevision: 1,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-a' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    const resB = {
      id: 'res-b',
      name: 'Beta',
      state: 'active',
      charterRevision: 1,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-b' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resA, resB],
      get: (id: string) => (id === 'res-a' ? resA : id === 'res-b' ? resB : undefined),
      amendCharter: vi.fn(),
    } as never)
    ctx.provide('spaceRegistry' as never, {
      listSpaces: () => [{ id: 'sp-1' }],
      listMembers: () => [{ principalId: 'default-owner', role: 'owner', status: 'active' }],
    } as never)
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: [], total: 0 }),
      post: vi.fn(async (draft: { to: string[]; body: string; basis: { trigger?: string } }) => {
        posted.push(draft)
        return { id: 'draft-scoped', state: 'open', ...draft }
      }),
      audit: () => [],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    await bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'explicit-admin', residentId: 'res-a' })

    expect(posted).toHaveLength(1)
    expect(posted[0]?.to).toEqual(['explicit-admin'])
    expect(posted[0]?.body).toContain('res-a')
    expect(posted[0]?.body).not.toContain('res-b')
    expect(posted[0]?.body).toContain('@test/plugin')
  })
})
