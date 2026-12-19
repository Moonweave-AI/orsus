/** Negative regression tests for DEF-X01-SELF-APPROVE in capability-catalog plugin installer. */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger, canonicalizeJson } from '@moonweaveai/orsus-experimental-human-inbox'
import { createResidentGrantBridge, createPluginInstaller, createMcpInstaller, createSkillInstaller, type PluginManagerPort } from '../src/plugin-installer.ts'
import { ENTRY, fakeAgent } from './install-support.ts'
import { capabilityEntryId } from '../src/ids.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

  it('resolves sessionId through residents.threads and fails closed on unresolvable or out-of-space targets (Q02-07)', async () => {
    const ctx = new Context()
    const posted: Array<{ to: string[]; body: string; basis: { trigger?: string } }> = []
    const resActual = {
      id: 'res-actual',
      name: 'Actual',
      state: 'active',
      charterRevision: 4,
      charter: {
        personaPage: { spaceId: 'sp-2', pageId: 'pg-actual' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resActual],
      get: (id: string) => (id === 'res-actual' ? resActual : undefined),
      threads: (id: string) => (id === 'res-actual' ? [{ sessionId: 'session-xyz' }] : []),
      amendCharter: vi.fn(),
    } as never)
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: [], total: 0 }),
      post: vi.fn(async (draft: { to: string[]; body: string; basis: { trigger?: string } }) => {
        posted.push(draft)
        return { id: 'draft-session', state: 'open', ...draft }
      }),
      audit: () => [],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    const outcome = await bridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-2', sessionId: 'session-xyz' })
    expect(outcome).toEqual({ status: 'pending-approval', amendedCount: 0, pendingDraftIds: ['draft-session'] })
    expect(posted).toHaveLength(1)
    expect(posted[0]?.body).toContain('res-actual')
    expect(posted[0]?.to).toEqual(['owner-2'])

    await expect(bridge.grantPlugins(['@test/plugin'], 'sp-1', { approverId: 'owner-2', sessionId: 'session-xyz' }))
      .rejects.toThrow(/outside space 'sp-1'/i)
    await expect(bridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-2', sessionId: 'session-missing' }))
      .rejects.toThrow(/did not resolve to any active resident/i)
    await expect(bridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-2', residentId: 'res-missing' }))
      .rejects.toThrow(/is not active or does not exist/i)
  })

  it('signals CAPABILITY_APPROVAL_REQUIRED until approved and completes the grant on installer retry (Q02-R2-GRANT-COMPLETION)', async () => {
    const ctx = new Context()
    const resident = {
      id: 'res-retry',
      name: 'Ada',
      state: 'active',
      charterRevision: 1,
      charter: {
        personaPage: { spaceId: 'sp-1', pageId: 'pg-retry' },
        autonomy: { workforce: 3 },
        capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    const amendCharter = vi.fn(async (id: string, patch: { readonly capabilities: Record<string, unknown> }, expected: number) => {
      if (id !== resident.id || expected !== resident.charterRevision) throw new Error('unexpected amendment')
      resident.charterRevision += 1
      Object.assign(resident.charter.capabilities, patch.capabilities)
    })
    ctx.provide('residents' as never, {
      list: () => [resident],
      get: (id: string) => (id === resident.id ? resident : undefined),
      amendCharter,
    } as never)
    const inboxItems: Array<{
      id: string
      kind: string
      state: string
      from: { kind: string; principal: string }
      section: string
      body: string
      basis: { trigger?: string }
    }> = []
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: inboxItems, total: inboxItems.length }),
      post: vi.fn(async (draft: {
        kind: string
        from: { kind: string; principal: string }
        section: string
        body: string
        basis: { trigger?: string }
      }) => {
        const created = { id: `draft-${inboxItems.length + 1}`, state: 'open', ...draft }
        inboxItems.push(created)
        return created
      }),
      audit: (id: string) => inboxItems.some(item => item.id === id && item.state === 'approved')
        ? [{ action: 'approved', actor: { kind: 'human', principal: 'owner-1' }, at: 1_700_000_000_123 }]
        : [],
    } as never)

    let installed = false
    const manager: PluginManagerPort = {
      listBundles: async () => installed
        ? [{ name: 'diagram-kit', installed: true, enabled: true, version: '2.1.0', official: false, availability: 'profile', optional: false, removable: true, rows: [], overrides: [], profileOverrides: [] }]
        : [],
      installBundle: async (spec: string) => {
        installed = true
        return { changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: '2.1.0' }
      },
      removeBundle: async () => {
        installed = false
        return { changed: true, application: 'applied', stage: 'remove', target: 'diagram-kit' }
      },
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => [{ id: 'row-1', name: 'diagram-kit-plugin' }],
    }
    const bridge = createResidentGrantBridge(ctx)
    const installer = createPluginInstaller({
      manager: () => manager,
      presets: () => undefined,
      grantResidents: (targets, req) => bridge.grantPlugins(
        targets,
        undefined,
        req.approver === undefined ? undefined : { approverId: req.approver.id },
      ),
    })
    const req = { entry: ENTRY, scope: 'deployment' as const, agent: fakeAgent().agent, approver: { kind: 'human' as const, id: 'owner-1' } }

    await expect(installer.install(req, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED', message: expect.stringContaining('draft-1') as string })
    expect(installed).toBe(true)
    expect(amendCharter).not.toHaveBeenCalled()

    // Retrying while still open stays pending rather than CAPABILITY_ALREADY_INSTALLED.
    await expect(installer.install(req, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED', message: expect.stringContaining('draft-1') as string })
    expect(amendCharter).not.toHaveBeenCalled()

    // After genuine human approval, retrying completes the exact charter amendment and succeeds.
    inboxItems[0]!.state = 'approved'
    await expect(installer.install(req, new AbortController().signal))
      .resolves.toEqual({ packageName: 'diagram-kit', version: '2.1.0' })
    expect(amendCharter).toHaveBeenCalledOnce()
    expect(resident.charter.capabilities.plugins).toContain('diagram-kit-plugin')

    // Standalone MCP and skill installers also surface CAPABILITY_APPROVAL_REQUIRED without rolling back staged state.
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const mcpInstaller = createMcpInstaller({
      workspaceDomain: () => undefined,
      configEditor: () => ({
        entries: () => entries,
        addEntry: async (row) => { entries.push({ options: row }) },
        removeEntry: async () => undefined,
      }),
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-1',
      defaultApproverId: () => 'owner-1',
      residentGrants: () => ({
        grantPlugins: async () => undefined,
        grantMcpServer: async () => ({ status: 'pending-approval', amendedCount: 0, pendingDraftIds: ['draft-mcp'] }),
        grantSkill: async () => undefined,
      }),
    })
    await expect(mcpInstaller.install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', '@acme/mcp-notes', '1.0.0'), kind: 'mcp-server', name: '@acme/mcp-notes', digest: undefined, installTarget: { spec: 'https://notes.example/mcp' } },
      scope: 'deployment',
      agent: fakeAgent().agent,
      approver: { kind: 'human', id: 'owner-1' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED', message: expect.stringContaining('draft-mcp') as string })
    expect(entries).toHaveLength(1)

    const tempHome = await mkdtemp(join(tmpdir(), 'cap-skill-pending-'))
    try {
      const skillInstaller = createSkillInstaller({
        workspaceDomain: () => undefined,
        configEditor: () => undefined,
        skills: () => ({ get: async () => ({ content: '# Body', description: 'Desc' }) }),
        emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'sp-1',
        defaultApproverId: () => 'owner-1',
        residentGrants: () => ({
          grantPlugins: async () => undefined,
          grantMcpServer: async () => undefined,
          grantSkill: async () => ({ status: 'pending-approval', amendedCount: 0, pendingDraftIds: ['draft-skill'] }),
        }),
        orsusHome: () => tempHome,
      })
      await expect(skillInstaller.install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'pending-skill', '1.0.0'), kind: 'skill', name: 'pending-skill', digest: undefined },
        scope: 'deployment',
        agent: fakeAgent().agent,
        approver: { kind: 'human', id: 'owner-1' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED', message: expect.stringContaining('draft-skill') as string })
      expect(await readFile(join(tempHome, 'skills', 'pending-skill', 'SKILL.md'), 'utf8')).toContain('name: pending-skill')
    } finally {
      await rm(tempHome, { recursive: true, force: true })
    }
  })
})
