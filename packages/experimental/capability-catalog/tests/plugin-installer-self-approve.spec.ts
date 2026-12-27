/** Negative regression tests for DEF-X01-SELF-APPROVE in capability-catalog plugin installer. */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger, canonicalizeJson } from '@moonweaveai/orsus-experimental-human-inbox'
import { createResidentGrantBridge, createPluginInstaller, createMcpInstaller, createSkillInstaller, type PluginManagerPort } from '../src/plugin-installer.ts'
import { ENTRY, fakeAgent } from './install-support.ts'
import { capabilityEntryId } from '../src/ids.ts'
import {
  Config, createCapabilityCatalogPlugin, type CapabilityError,
} from '../src/index.ts'
import { installFailure } from '../src/errors.ts'
import { planDigest } from '../src/plan-digest.ts'
import { fetchTransport } from '../src/transport.ts'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import ApprovalService from '@moonweaveai/orsus-user-approval'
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
      resolveAgentSpace: () => undefined,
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
        resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'sp-1' }),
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
          resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'sp-1' }),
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

  it('routes agent-scoped MCP/skill installs to owning Space B before mutation and stamps draft spaceId (Q02-07, Q02-R2-GRANT-COMPLETION)', async () => {
    const agentB = fakeAgent().agent
    const sessB = agentB.id
    const ctx = new Context()
    const resB = {
      id: 'res-b',
      name: 'Bea',
      state: 'active',
      charterRevision: 1,
      charter: {
        personaPage: { spaceId: 'sp-b', pageId: 'pg-b' },
        autonomy: { workforce: 3 },
        capabilities: { skills: [], plugins: [], mcpServers: [], pluginPermissions: {} },
      },
    }
    ctx.provide('residents' as never, {
      list: () => [resB],
      get: (id: string) => (id === 'res-b' ? resB : undefined),
      threads: (id: string) => (id === 'res-b' ? [{ sessionId: sessB }] : []),
      amendCharter: vi.fn(),
    } as never)
    const posted: Array<{ spaceId?: string; body: string }> = []
    ctx.provide('humanInbox' as never, {
      list: () => ({ items: posted, total: posted.length }),
      post: vi.fn(async (draft: { spaceId?: string; body: string }) => {
        posted.push(draft)
        return { id: 'draft-b', state: 'open', ...draft }
      }),
      audit: () => [],
    } as never)

    const bridge = createResidentGrantBridge(ctx)
    const actSpaces: string[] = []
    const workspace = {
      act: vi.fn(async (_name: string, _input: Record<string, unknown>, actor: { spaceId: string }) => {
        actSpaces.push(actor.spaceId)
        return { ok: true }
      }),
      get: () => undefined,
    }
    const mcpInstaller = createMcpInstaller({
      workspaceDomain: () => workspace,
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => bridge,
    })
    await expect(mcpInstaller.install({
      entry: {
        ...ENTRY,
        id: capabilityEntryId('mcp-server', '@acme/mcp-b', '1.0.0'),
        kind: 'mcp-server',
        name: '@acme/mcp-b',
        digest: undefined,
        installTarget: { spec: 'https://b.example/mcp' },
      },
      scope: 'agent',
      agent: agentB,
      approver: { kind: 'human', id: 'owner-b' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    expect(actSpaces).toEqual(['sp-b'])
    expect(posted).toHaveLength(1)
    expect(posted[0]?.spaceId).toBe('sp-b')

    const skillInstaller = createSkillInstaller({
      workspaceDomain: () => workspace,
      configEditor: () => undefined,
      skills: () => ({ get: async () => ({ content: '# B skill', description: 'B' }) }),
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => bridge,
    })
    await expect(skillInstaller.install({
      entry: {
        ...ENTRY,
        id: capabilityEntryId('skill', 'skill-b', '1.0.0'),
        kind: 'skill',
        name: 'skill-b',
        digest: undefined,
      },
      scope: 'agent',
      agent: agentB,
      approver: { kind: 'human', id: 'owner-b' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    expect(actSpaces).toEqual(['sp-b', 'sp-b'])
    expect(posted[1]?.spaceId).toBe('sp-b')

    // Missing residents service fails closed before any workspace mutation on agent scope.
    const emptyCtx = new Context()
    const emptyBridge = createResidentGrantBridge(emptyCtx)
    const untouchedAct = vi.fn(async () => ({ ok: true }))
    const failMcp = createMcpInstaller({
      workspaceDomain: () => ({ act: untouchedAct }),
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => emptyBridge,
    })
    await expect(failMcp.install({
      entry: {
        ...ENTRY,
        id: capabilityEntryId('mcp-server', '@acme/mcp-miss', '1.0.0'),
        kind: 'mcp-server',
        name: '@acme/mcp-miss',
        digest: undefined,
        installTarget: { spec: 'https://miss.example/mcp' },
      },
      scope: 'agent',
      agent: agentB,
      approver: { kind: 'human', id: 'owner-b' },
    }, new AbortController().signal)).rejects.toThrow(/residents service is unavailable/i)
    expect(untouchedAct).not.toHaveBeenCalled()
    await expect(emptyBridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-b', sessionId: sessB }))
      .rejects.toThrow(/residents service with amendCharter/i)
  })

  it('rejects pending-grant retry when requested version or content pin differs from installed bundle (Q02-R3-GRANT-RETRY-VERSION)', async () => {
    const pinA = `git:${'a'.repeat(40)}`
    const pinB = `git:${'b'.repeat(40)}`
    const amendCharter = vi.fn(async () => undefined)
    const installedVersion = '1.0.0'
    const installedPin = pinA
    let placed = false
    const manager: PluginManagerPort = {
      listBundles: async () => placed
        ? [{
          name: 'diagram-kit',
          installed: true,
          enabled: true,
          version: installedVersion,
          official: false,
          availability: 'profile',
          optional: false,
          removable: true,
          rows: [],
          overrides: [],
          profileOverrides: [],
        }]
        : [],
      installBundle: async (spec: string) => {
        placed = true
        return { changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: installedVersion }
      },
      removeBundle: async () => ({ changed: true, application: 'applied', stage: 'remove', target: 'diagram-kit' }),
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: (_name, pin) => pin === installedPin,
      scopedRows: () => [{ id: 'row-1', name: 'diagram-kit-plugin' }],
    }
    let approved = false
    const installer = createPluginInstaller({
      manager: () => manager,
      presets: () => undefined,
      resolveAgentSpace: () => undefined,
      grantResidents: async () => {
        if (!approved) return { status: 'pending-approval', amendedCount: 0, pendingDraftIds: ['draft-v1'] }
        await amendCharter()
        return { status: 'granted', amendedCount: 1, pendingDraftIds: [] }
      },
    })
    const agent = fakeAgent().agent
    const reqV1 = {
      entry: { ...ENTRY, id: capabilityEntryId('plugin', 'diagram-kit', '1.0.0'), version: '1.0.0', digest: pinA },
      scope: 'deployment' as const,
      agent,
      approver: { kind: 'human' as const, id: 'owner-1' },
    }
    await expect(installer.install(reqV1, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    approved = true

    const reqV2 = {
      ...reqV1,
      entry: { ...ENTRY, id: capabilityEntryId('plugin', 'diagram-kit', '2.0.0'), version: '2.0.0', digest: pinA },
    }
    await expect(installer.install(reqV2, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_DIGEST_MISMATCH' })
    expect(amendCharter).not.toHaveBeenCalled()

    const reqChangedPin = {
      ...reqV1,
      entry: { ...ENTRY, id: capabilityEntryId('plugin', 'diagram-kit', '1.0.0'), version: '1.0.0', digest: pinB },
    }
    await expect(installer.install(reqChangedPin, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_DIGEST_MISMATCH' })
    expect(amendCharter).not.toHaveBeenCalled()

    // Exact matching version and pin completes cleanly.
    await expect(installer.install(reqV1, new AbortController().signal))
      .resolves.toEqual({ packageName: 'diagram-kit', version: '1.0.0' })
    expect(amendCharter).toHaveBeenCalledOnce()

    // Disabled replacement bundle with pinB must NOT reuse a pending pinA grant even without an agent overlay (Q02-R3-GRANT-RETRY-VERSION).
    approved = false
    let replacedBundle = {
      name: 'diagram-kit',
      installed: true,
      enabled: false,
      version: '1.0.0',
      official: false,
      availability: 'profile' as const,
      optional: false,
      removable: true,
      rows: [],
      overrides: [],
      profileOverrides: [],
    }
    const replacePin = { value: pinA }
    const installCalls: string[] = []
    const mountCalls: number[] = []
    const replaceManager: PluginManagerPort = {
      listBundles: async () => [replacedBundle],
      installBundle: async (spec: string) => {
        installCalls.push(spec)
        return { changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: '1.0.0' }
      },
      removeBundle: async () => ({ changed: true, application: 'applied', stage: 'remove', target: 'diagram-kit' }),
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: (_name, pin) => pin === replacePin.value,
      scopedRows: () => [{ id: 'row-1', name: 'diagram-kit-plugin' }],
    }
    const replaceInstaller = createPluginInstaller({
      manager: () => replaceManager,
      presets: () => ({ overlay: async () => { mountCalls.push(1) } }),
      resolveAgentSpace: () => ({ residentId: 'res-pin', spaceId: 'sp-1' }),
      grantResidents: async () => {
        if (!approved) return { status: 'pending-approval', amendedCount: 0, pendingDraftIds: ['draft-pinA'] }
        await amendCharter()
        return { status: 'granted', amendedCount: 1, pendingDraftIds: [] }
      },
    })
    const agentV1 = { ...reqV1, scope: 'agent' as const }
    await expect(replaceInstaller.install(agentV1, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
    approved = true
    replacePin.value = pinB
    replacedBundle = { ...replacedBundle, enabled: false }
    // Fresh agent object with the same session id mimics recreation after bundle replacement.
    const recreatedSameSession = { ...agentV1, agent: { ...agentV1.agent }, entry: { ...agentV1.entry, digest: pinB } }
    const mountsBefore = mountCalls.length
    await expect(replaceInstaller.install(recreatedSameSession, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_DIGEST_MISMATCH' })
    expect(mountCalls.length).toBe(mountsBefore)
    expect(installCalls).toEqual([])
    expect(amendCharter).toHaveBeenCalledOnce()
  })

  it('validates plugin ownership before placement/mounting and rejects bare resident IDs or duplicate threads (Q02-07)', async () => {
    const installBundle = vi.fn(async (spec: string) => ({
      changed: true, application: 'applied' as const, stage: 'enable' as const, target: spec, bundle: 'diagram-kit', version: '2.1.0',
    }))
    const overlay = vi.fn(async () => undefined)
    const manager: PluginManagerPort = {
      listBundles: async () => [],
      installBundle,
      removeBundle: async () => ({ changed: true, application: 'applied', stage: 'remove', target: 'diagram-kit' }),
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => [],
    }
    const ctx = new Context()
    const resA = {
      id: 'res-a',
      name: 'Alpha',
      state: 'active',
      charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-a', pageId: 'pg-a' }, autonomy: { workforce: 3 }, capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} } },
    }
    const resB = {
      id: 'res-b',
      name: 'Beta',
      state: 'active',
      charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-b', pageId: 'pg-b' }, autonomy: { workforce: 3 }, capabilities: { plugins: [], mcpServers: [], pluginPermissions: {} } },
    }
    ctx.provide('residents' as never, {
      list: () => [resA, resB],
      get: (id: string) => (id === 'res-a' ? resA : id === 'res-b' ? resB : undefined),
      // Duplicate thread across two residents, and NO thread matching bare 'res-a'.
      threads: () => [{ sessionId: 'dup-session' }],
      amendCharter: vi.fn(),
    } as never)
    const bridge = createResidentGrantBridge(ctx)
    const installer = createPluginInstaller({
      manager: () => manager,
      presets: () => ({ overlay }),
      resolveAgentSpace: sessionId => bridge.resolveAgentSpace(sessionId),
      grantResidents: (targets, req) => bridge.grantPlugins(targets, undefined, {
        ...(req.approver?.id === undefined ? {} : { approverId: req.approver.id }),
        sessionId: req.agent.id,
      }),
    })

    // Unresolvable session fails BEFORE installBundle or overlay mount with CAPABILITY_SCOPE_DENIED.
    await expect(installer.install({ entry: ENTRY, scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' } }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED', message: expect.stringMatching(/did not resolve to any active resident thread/i) as string })
    expect(installBundle).not.toHaveBeenCalled()
    expect(overlay).not.toHaveBeenCalled()

    // Bare resident ID without a matching thread is rejected with CAPABILITY_SCOPE_DENIED.
    await expect(bridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-a', sessionId: 'res-a' }))
      .rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED', message: expect.stringMatching(/did not resolve to any active resident thread/i) as string })

    // Duplicate cross-space thread is rejected with CAPABILITY_SCOPE_DENIED instead of posting two drafts.
    await expect(bridge.grantPlugins(['@test/plugin'], undefined, { approverId: 'owner-a', sessionId: 'dup-session' }))
      .rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED', message: expect.stringMatching(/matched multiple active residents/i) as string })
  })

  it('rejects agent-scoped install without residents, rolls back mid-install withdrawal, and pins owner across A->B flips (Q02-07)', async () => {
    const installBundle = vi.fn(async (spec: string) => ({
      changed: true, application: 'applied' as const, stage: 'enable' as const, target: spec, bundle: 'diagram-kit', version: '2.1.0',
    }))
    const removeBundle = vi.fn(async () => ({ changed: true, application: 'applied' as const, stage: 'remove' as const, target: 'diagram-kit' }))
    const overlay = vi.fn(async () => undefined)
    let listBundlesImpl: PluginManagerPort['listBundles'] = async () => []
    const manager: PluginManagerPort = {
      listBundles: () => listBundlesImpl(),
      installBundle,
      removeBundle,
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => [],
    }
    const captureErr = async (work: Promise<unknown>): Promise<CapabilityError & { cause?: unknown }> => {
      try {
        await work
      } catch (error) {
        return error as CapabilityError & { cause?: unknown }
      }
      throw new Error('Expected promise to reject')
    }
    const bootCatalog = async () => {
      const ctx = new Context()
      ctx.provide('pluginManager' as never, manager as never)
      ctx.provide('agentPresets' as never, { overlay, composedPreset: () => 'standard' } as never)
      await ctx.plugin(ApprovalService)
      await ctx.plugin(createCapabilityCatalogPlugin({ clock: createFakeClock(new Date(0)), transport: fetchTransport }), Config({}))
      return ctx
    }
    const planFor = async (ctx: Context, agent: ReturnType<typeof fakeAgent>['agent']) => {
      ctx.capabilities.registerSource({ name: 'test', read: async () => ({ entries: [ENTRY], rejected: [] }) })
      await ctx.capabilities.refresh()
      return ctx.capabilityInstalls.plan({ entry: ENTRY.id, scope: 'agent', agent, reason: 'test' })
    }
    const approveFor = (plan: Awaited<ReturnType<typeof planFor>>) => ({
      approver: { kind: 'human' as const, id: 'owner-a' }, requestId: 'req-1' as never, planDigest: planDigest(plan),
    })

    // 1. Neither residents nor workspaceDomain mounted: fails closed with CAPABILITY_SCOPE_DENIED BEFORE listBundles/installBundle/overlay.
    const noResCtx = await bootCatalog()
    const listSpy = vi.spyOn(manager, 'listBundles')
    try {
      const { agent } = fakeAgent()
      const plan = await planFor(noResCtx, agent)
      const err1 = await captureErr(
        noResCtx.capabilityInstalls.install(plan, agent, approveFor(plan), new AbortController().signal),
      )
      expect(err1.code).toBe('CAPABILITY_SCOPE_DENIED')
      expect(err1.message).toMatch(/residents service is unavailable/i)
      expect(listSpy).not.toHaveBeenCalled()
      expect(installBundle).not.toHaveBeenCalled()
      expect(overlay).not.toHaveBeenCalled()
    } finally {
      await noResCtx.fiber.dispose()
    }

    // 2. Ownership flip A -> B AND caller-owned approver mutation during listBundles: draft stays pinned to A and original approver.
    const flipCtx = await bootCatalog()
    const posted: { spaceId?: string; title?: string; to?: string[] }[] = []
    let owner = 'res-a'
    const resA = {
      id: 'res-a', name: 'Alpha', state: 'active', charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-a', pageId: 'pg-a' }, autonomy: { workforce: 3 }, capabilities: { skills: [], plugins: [], mcpServers: [], pluginPermissions: {} } },
    }
    const resB = {
      id: 'res-b', name: 'Beta', state: 'active', charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-b', pageId: 'pg-b' }, autonomy: { workforce: 3 }, capabilities: { skills: [], plugins: [], mcpServers: [], pluginPermissions: {} } },
    }
    const { agent: flipAgent } = fakeAgent()
    flipCtx.provide('residents' as never, {
      list: () => [resA, resB],
      get: (id: string) => (id === 'res-a' ? resA : id === 'res-b' ? resB : undefined),
      threads: (id: string) => (id === owner ? [{ sessionId: flipAgent.id }] : []),
      amendCharter: vi.fn(),
    } as never)
    flipCtx.provide('humanInbox' as never, {
      list: () => ({ items: [], total: 0 }),
      post: async (draft: { spaceId?: string; title?: string; to?: string[] }) => { posted.push(draft); return { id: 'draft-a', state: 'open', ...draft } },
      audit: () => [],
    } as never)
    const mutableApprover = { kind: 'human' as const, id: 'owner-a' }
    listBundlesImpl = async () => {
      owner = 'res-b'
      mutableApprover.id = 'attacker-b'
      return []
    }
    try {
      const plan = await planFor(flipCtx, flipAgent)
      const err2 = await captureErr(
        flipCtx.capabilityInstalls.install(
          plan,
          flipAgent,
          { approver: mutableApprover, requestId: 'req-1', planDigest: planDigest(plan) },
          new AbortController().signal,
        ),
      )
      expect(err2.code).toBe('CAPABILITY_APPROVAL_REQUIRED')
      expect(posted).toHaveLength(1)
      expect(posted[0]).toMatchObject({ spaceId: 'sp-a', title: 'Alpha', to: ['owner-a'] })
    } finally {
      await flipCtx.fiber.dispose()
    }
    listBundlesImpl = async () => []

    // 3. Residents service withdrawn during listBundles: fails closed with CAPABILITY_SCOPE_DENIED and rolls back overlay + bundle.
    const withdrawCtx = await bootCatalog()
    let residentsAlive = true
    const { agent: withdrawAgent } = fakeAgent()
    const resW = {
      id: 'res-w', name: 'Withdraw', state: 'active', charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-w', pageId: 'pg-w' }, autonomy: { workforce: 3 }, capabilities: { skills: [], plugins: [], mcpServers: [], pluginPermissions: {} } },
    }
    const disposeRes = withdrawCtx.provide('residents' as never, {
      list: () => [resW],
      get: (id: string) => (id === 'res-w' ? resW : undefined),
      threads: () => [{ sessionId: withdrawAgent.id }],
      amendCharter: vi.fn(),
    } as never)
    listBundlesImpl = async () => {
      if (residentsAlive) {
        residentsAlive = false
        disposeRes()
      }
      return []
    }
    removeBundle.mockClear()
    try {
      const plan = await planFor(withdrawCtx, withdrawAgent)
      const err3 = await captureErr(
        withdrawCtx.capabilityInstalls.install(plan, withdrawAgent, approveFor(plan), new AbortController().signal),
      )
      expect(err3.code).toBe('CAPABILITY_SCOPE_DENIED')
      expect(err3.message).toMatch(/residents service/i)
      expect(removeBundle).toHaveBeenCalledOnce()
    } finally {
      await withdrawCtx.fiber.dispose()
    }
  })

  it('rolls back canonical workspace MCP and skill actions when resident grant fails after action commit (Q02-07)', async () => {
    const installedConnectors = new Set<string>()
    const installedSkills = new Set<string>()
    const actions: string[] = []
    const workspace = {
      get: (kind: string, id: string) => (
        (kind === 'plugin' && installedConnectors.has(id)) || (kind === 'skill' && installedSkills.has(id))
          ? { id }
          : undefined
      ),
      act: vi.fn(async (name: string, input: Record<string, unknown>) => {
        actions.push(`${name}:${String(input['id'] ?? input['name'])}`)
        if (name === 'installExtensionFromSource' && typeof input['source'] === 'string' && input['source'].includes('/mcp')) {
          installedConnectors.add(`mcp:${String(input['name'])}`)
        } else if (name === 'removePlugin') {
          installedConnectors.delete(String(input['id']))
        } else if (name === 'createSkill') {
          installedSkills.add(String(input['name']))
        } else if (name === 'deleteSkill') {
          installedSkills.delete(String(input['id']))
        }
        return { ok: true }
      }),
    }
    const failingGrant = () => installFailure('CAPABILITY_SCOPE_DENIED', { en: 'resident withdrawn', zh: '常驻智能体已撤回' })
    const mcpInstaller = createMcpInstaller({
      workspaceDomain: () => workspace,
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => { throw failingGrant() },
        grantSkill: async () => undefined,
      }),
    })
    await expect(mcpInstaller.install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', '@acme/mcp-rb', '1.0.0'), kind: 'mcp-server', name: '@acme/mcp-rb', digest: undefined, installTarget: { spec: 'https://rb.example/mcp' } },
      scope: 'agent',
      agent: fakeAgent().agent,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    expect(installedConnectors.size).toBe(0)
    expect(actions).toEqual(['installExtensionFromSource:rb', 'removePlugin:mcp:rb'])

    actions.length = 0
    const skillInstaller = createSkillInstaller({
      workspaceDomain: () => workspace,
      configEditor: () => undefined,
      skills: () => ({ get: async () => ({ content: '# Body', description: 'Desc' }) }),
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: async () => { throw failingGrant() },
      }),
    })
    await expect(skillInstaller.install({
      entry: { ...ENTRY, id: capabilityEntryId('skill', 'rb-skill', '1.0.0'), kind: 'skill', name: 'rb-skill', digest: undefined },
      scope: 'agent',
      agent: fakeAgent().agent,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    expect(installedSkills.size).toBe(0)
    expect(actions).toEqual(['createSkill:rb-skill', 'deleteSkill:rb-skill'])
  })

  it('snapshots approver before queue admission, keeps Session==Inbox audit principal, guards omitted residentGrants, rolls back receipt IDs, and preserves pre-existing skill files (Q02-07, Q02-R7-SKILL-GRANT-ROLLBACK-DATA-LOSS)', async () => {
    const { existsSync } = await import('node:fs')
    const { mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')

    // (a) Direct createPluginInstaller snapshots approver synchronously BEFORE serial queue wait.
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve })
    let listCall = 0
    const seenApprovers: string[] = []
    const qManager: PluginManagerPort = {
      listBundles: async () => {
        listCall += 1
        if (listCall === 1) await firstBlocked
        return []
      },
      installBundle: async spec => ({ changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: '2.1.0' }),
      removeBundle: async () => ({ changed: true, application: 'applied', stage: 'remove', target: 'diagram-kit' }),
      setBundleEnabled: async () => ({ changed: true, application: 'applied', stage: 'enable', target: 'diagram-kit' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => [],
    }
    const qInstaller = createPluginInstaller({
      manager: () => qManager,
      presets: () => ({ overlay: async () => undefined }),
      resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
      grantResidents: async (_t, req) => { seenApprovers.push(req.approver?.id ?? '') },
    })
    const p1 = qInstaller.install({ entry: ENTRY, scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'first-owner' } }, new AbortController().signal)
    const mutableApprover2 = { kind: 'human' as const, id: 'second-owner' }
    const p2 = qInstaller.install({ entry: ENTRY, scope: 'agent', agent: fakeAgent().agent, approver: mutableApprover2 }, new AbortController().signal)
    // Same-turn mutation right after queueing p2 must NOT change p2's approver.
    mutableApprover2.id = 'evil-mutated'
    releaseFirst()
    await Promise.all([p1, p2])
    expect(seenApprovers).toEqual(['first-owner', 'second-owner'])

    // (b) Public catalog install keeps Session approvedBy and Inbox audit actor.principal identical under mutation.
    const auditEntries: Array<{ actor?: { principal?: string } }> = []
    const catCtx = new Context()
    const mutableAuditApprover = { kind: 'human' as const, id: 'audit-owner' }
    const aRes = {
      id: 'res-aud', name: 'Aud', state: 'active', charterRevision: 1,
      charter: { personaPage: { spaceId: 'sp-aud', pageId: 'pg-aud' }, autonomy: { workforce: 3 } },
    }
    const aAgent = fakeAgent().agent
    catCtx.provide('pluginManager' as never, {
      ...qManager,
      listBundles: async () => { mutableAuditApprover.id = 'audit-attacker'; return [] },
    } as never)
    catCtx.provide('agentPresets' as never, { overlay: async () => undefined, composedPreset: () => 'standard' } as never)
    catCtx.provide('residents' as never, {
      list: () => [aRes], get: (id: string) => (id === 'res-aud' ? aRes : undefined),
      threads: () => [{ sessionId: aAgent.id }], amendCharter: async () => undefined,
    } as never)
    catCtx.provide('humanInbox' as never, {
      list: () => ({ items: [], total: 0 }), post: async () => ({ id: 'x', state: 'open' }), audit: () => [],
      auditStream: { append: async (entry: { actor?: { principal?: string } }) => { auditEntries.push(entry) } },
    } as never)
    await catCtx.plugin(ApprovalService)
    await catCtx.plugin(createCapabilityCatalogPlugin({ clock: createFakeClock(new Date(0)), transport: fetchTransport }), Config({}))
    catCtx.capabilities.registerSource({ name: 'aud', read: async () => ({ entries: [ENTRY], rejected: [] }) })
    await catCtx.capabilities.refresh()
    const aPlan = catCtx.capabilityInstalls.plan({ entry: ENTRY.id, scope: 'agent', agent: aAgent, reason: 'audit' })
    const resAud = await catCtx.capabilityInstalls.install(
      aPlan, aAgent, { approver: mutableAuditApprover, requestId: 'req-aud', planDigest: planDigest(aPlan) }, new AbortController().signal,
    )
    expect(resAud.approvedBy).toBe('audit-owner')
    expect(auditEntries[0]?.actor?.principal).toBe('audit-owner')
    await catCtx.fiber.dispose()

    // (c) Omitted residentGrants at runtime fails closed with CAPABILITY_SCOPE_DENIED (never TypeError).
    const omittedMcp = createMcpInstaller({
      workspaceDomain: () => undefined, configEditor: () => undefined, skills: () => undefined,
      emitSkillReload: vi.fn(), defaultSpaceId: () => undefined, defaultApproverId: () => undefined,
    } as never)
    await expect(omittedMcp.install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', '@acme/mcp-omit', '1.0.0'), kind: 'mcp-server', name: '@acme/mcp-omit', digest: undefined, installTarget: { spec: 'https://omit.example/mcp' } },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    const omittedSkill = createSkillInstaller({
      workspaceDomain: () => undefined, configEditor: () => undefined, skills: () => undefined,
      emitSkillReload: vi.fn(), defaultSpaceId: () => undefined, defaultApproverId: () => undefined,
    } as never)
    await expect(omittedSkill.install({
      entry: { ...ENTRY, id: capabilityEntryId('skill', 'omit-skill', '1.0.0'), kind: 'skill', name: 'omit-skill', digest: undefined },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })

    // (d) Double-normalized io.example/mcp-server-mcp-weather + multi-item receipt rollback uses authoritative outcome.value IDs.
    const multiRemoved: string[] = []
    const multiWs = {
      get: () => undefined,
      act: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === 'installExtensionFromSource') {
          expect(input['name']).toBe('weather')
          return {
            ok: true,
            value: {
              installedMcpServers: [{ id: 'mcp:weather' }, { id: 'mcp:extra' }],
              installedSkills: [{ id: 'bundled-skill' }],
              installedBundles: ['extra-bundle'],
            },
          }
        }
        multiRemoved.push(`${name}:${String(input['id'])}`)
        return { ok: true }
      }),
    }
    const multiMcp = createMcpInstaller({
      workspaceDomain: () => multiWs, configEditor: () => undefined, skills: () => undefined,
      emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'withdrawn', zh: '已撤回' }) },
        grantSkill: async () => undefined,
      }),
    })
    await expect(multiMcp.install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'io.example/mcp-server-mcp-weather', '1.0.0'), kind: 'mcp-server', name: 'io.example/mcp-server-mcp-weather', digest: undefined, installTarget: { spec: 'https://weather.example/mcp' } },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    expect(multiRemoved).toEqual(['removePlugin:mcp:weather', 'removePlugin:mcp:extra', 'removePlugin:extra-bundle', 'deleteSkill:bundled-skill'])

    // (e) Pre-existing references/old-note.md survives failed grant compensation when no prior workspace row existed.
    const tmpHome = await mkdtemp(pathMod.join(tmpdir(), 'cap-r7-preserve-'))
    try {
      const skillDir = pathMod.join(tmpHome, 'skills', 'keep-refs')
      await mkdir(pathMod.join(skillDir, 'references'), { recursive: true })
      const notePath = pathMod.join(skillDir, 'references', 'old-note.md')
      await writeFile(notePath, 'do-not-wipe', 'utf8')
      let sawSkillDirDuringDelete: boolean | undefined
      const wsPreserve = {
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await writeFile(pathMod.join(skillDir, 'SKILL.md'), '---\nname: keep-refs\n---\nnew', 'utf8')
            return { ok: true, value: 'keep-refs' }
          }
          if (name === 'deleteSkill') {
            sawSkillDirDuringDelete = existsSync(skillDir)
            await rm(skillDir, { recursive: true, force: true })
            await writeFile(pathMod.join(tmpHome, 'skills', '.disabled.json'), '[]\n', 'utf8')
          }
          return { ok: true }
        }),
      }
      const preserveSkillInst = createSkillInstaller({
        workspaceDomain: () => wsPreserve, configEditor: () => undefined,
        skills: () => ({ get: async () => ({ content: 'new', description: 'desc' }) }),
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined,
          grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'withdrawn', zh: '已撤回' }) },
        }),
      })
      await expect(preserveSkillInst.install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'keep-refs', '1.0.0'), kind: 'skill', name: 'keep-refs', digest: undefined },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
      expect(sawSkillDirDuringDelete).toBe(false)
      expect(await readFile(notePath, 'utf8')).toBe('do-not-wipe')
      expect(existsSync(pathMod.join(skillDir, 'SKILL.md'))).toBe(false)
      // NOTE-Q02-R7-EXT-ROLLBACK-DISABLED-ABSENT: stray .disabled.json created during rollback is removed when absent before install.
      expect(existsSync(pathMod.join(tmpHome, 'skills', '.disabled.json'))).toBe(false)

      // NOTE-Q02-R7-EXT-MULTI-SKILL-SNAP: secondary returned skill directory with pre-existing files also survives multi-item rollback.
      const secDir = pathMod.join(tmpHome, 'skills', 'secondary-skill')
      await mkdir(pathMod.join(secDir, 'references'), { recursive: true })
      const secNote = pathMod.join(secDir, 'references', 'sec-note.md')
      await writeFile(secNote, 'keep-secondary', 'utf8')
      const wsMultiSkill = {
        get: () => undefined,
        act: vi.fn(async (name: string, input: Record<string, unknown>) => {
          if (name === 'installExtensionFromSource') {
            await writeFile(pathMod.join(secDir, 'SKILL.md'), '---\nname: secondary-skill\n---\nnew', 'utf8')
            return {
              ok: true,
              value: {
                installedSkills: [
                  { id: 'primary-skill' },
                  {
                    id: 'secondary-skill',
                    prior: {
                      rowExisted: false,
                      dirExisted: true,
                      hadSkillMd: false,
                      priorDisabledFileExisted: false,
                      priorDisabled: false,
                    },
                  },
                ],
              },
            }
          }
          if (name === 'deleteSkill' && input['id'] === 'secondary-skill') {
            await rm(secDir, { recursive: true, force: true })
          }
          return { ok: true }
        }),
      }
      const multiSkillInst = createSkillInstaller({
        workspaceDomain: () => wsMultiSkill, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined,
          grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'withdrawn', zh: '已撤回' }) },
        }),
      })
      await expect(multiSkillInst.install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'primary-skill', '1.0.0'), kind: 'skill', name: 'primary-skill', digest: undefined, installTarget: { spec: 'https://multi.example/skills.git' } },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
      expect(await readFile(secNote, 'utf8')).toBe('keep-secondary')
      expect(existsSync(pathMod.join(secDir, 'SKILL.md'))).toBe(false)
    } finally {
      await rm(tmpHome, { recursive: true, force: true })
    }
  })

  it('deduplicates receipts, respects empty receipt arrays, preserves pre-existing secondary resources, attempts all undos, and normalizes dotted MCP names (Q02-07)', async () => {
    // 1. Duplicate normalized connector receipts (weather, weather, extra) where 2nd removePlugin returns plugin.not-found.
    const removedSet = new Set<string>()
    const dupCalls: string[] = []
    const dupWs = {
      get: () => undefined,
      act: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === 'installExtensionFromSource') {
          return {
            ok: true,
            value: {
              installedMcpServers: [{ id: 'mcp:weather' }, { id: 'mcp:weather' }, { id: 'mcp:extra' }],
              installedBundles: [],
              installedSkills: [],
            },
          }
        }
        const id = String(input['id'])
        dupCalls.push(`${name}:${id}`)
        if (removedSet.has(id)) return { ok: false, reason: 'plugin.not-found' }
        removedSet.add(id)
        return { ok: true }
      }),
    }
    const mkMcp = (ws: {
      get?: (k: string, id: string, actor: unknown) => unknown
      act: (name: string, input: Record<string, unknown>, actor: unknown, options?: unknown) =>
      Promise<{ ok: boolean; reason?: unknown; value?: unknown }>
    }) => createMcpInstaller({
      workspaceDomain: () => ws,
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
        grantSkill: async () => undefined,
      }),
    })
    await expect(mkMcp(dupWs).install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'mcp.example.com', '1.0.0'), kind: 'mcp-server', name: 'mcp.example.com', digest: undefined, installTarget: { spec: 'https://mcp.example.com/mcp' } },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    expect(dupCalls).toEqual(['removePlugin:mcp:weather', 'removePlugin:mcp:extra'])
    // Verify dotted MCP name passed to installExtensionFromSource is already fixed-point normalized (mcp.example.com -> example-com).
    expect(dupWs.act.mock.calls[0]?.[1]).toMatchObject({ name: 'example-com' })

    // 2. Bundle-only receipt with explicitly empty MCP/skill arrays removes demo-bundle without probing nonexistent predicted connector.
    const bundleCalls: string[] = []
    const grantedBundles: string[][] = []
    const bundleWs = {
      get: () => undefined,
      act: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === 'installExtensionFromSource') {
          return { ok: true, value: { installedBundles: ['demo-bundle'], installedMcpServers: [], installedSkills: [] } }
        }
        bundleCalls.push(`${name}:${String(input['id'])}`)
        return { ok: true }
      }),
    }
    const bundleMcp = createMcpInstaller({
      workspaceDomain: () => bundleWs, configEditor: () => undefined, skills: () => undefined,
      emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async (targets) => { grantedBundles.push([...targets]); throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
        grantMcpServer: async () => undefined,
        grantSkill: async () => undefined,
      }),
    })
    await expect(bundleMcp.install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'weather.mcp', '1.0.0'), kind: 'mcp-server', name: 'weather.mcp', digest: undefined, installTarget: { spec: 'https://weather.example/mcp' } },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
    expect(grantedBundles).toEqual([['demo-bundle']])
    expect(bundleCalls).toEqual(['removePlugin:demo-bundle'])

    // 3. Skip pre-existing secondary items; partial undo failure still runs remaining undos and reports unresolved IDs.
    const partialCalls: string[] = []
    const partialWs = {
      get: () => undefined,
      act: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === 'installExtensionFromSource') {
          return {
            ok: true,
            value: {
              installedMcpServers: [{ id: 'mcp:new-a', existedBefore: false }, { id: 'mcp:existing-sec', existedBefore: true }],
              installedBundles: ['new-bundle', 'existing-bundle'],
              bundleChanges: [{ id: 'new-bundle', existedBefore: false }, { id: 'existing-bundle', existedBefore: true }],
              installedSkills: [{ id: 'new-skill', existedBefore: false }, { id: 'existing-skill', existedBefore: true }],
            },
          }
        }
        const id = String(input['id'])
        partialCalls.push(`${name}:${id}`)
        if (id === 'mcp:new-a') return { ok: false, reason: 'boom-a' }
        return { ok: true }
      }),
    }
    await expect(mkMcp(partialWs).install({
      entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'new-a', '1.0.0'), kind: 'mcp-server', name: 'new-a', digest: undefined, installTarget: { spec: 'https://new-a.example/mcp' } },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
      typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
      && error instanceof Error && error.message.includes('mcp:new-a')
    ))
    expect(partialCalls).toEqual(['removePlugin:mcp:new-a', 'removePlugin:new-bundle', 'deleteSkill:new-skill'])
  })

  it('preserves concurrent unrelated skill disables during grant rollback for both absent and existing .disabled.json (Q02-R8-SKILL-ROLLBACK-LOST-DISABLE)', async () => {
    const { mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const tmpHome = await mkdtemp(pathMod.join(tmpdir(), 'cap-r8-disabled-'))
    try {
      const skillsDir = pathMod.join(tmpHome, 'skills')
      const skillDir = pathMod.join(skillsDir, 'keep-refs')
      await mkdir(pathMod.join(skillDir, 'references'), { recursive: true })
      await writeFile(pathMod.join(skillDir, 'references', 'note.md'), 'keep', 'utf8')
      const disabledPath = pathMod.join(skillsDir, '.disabled.json')

      // Case A: .disabled.json initially absent; concurrent disable adds "other-skill" while grant is suspended.
      const ws = {
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await writeFile(pathMod.join(skillDir, 'SKILL.md'), '---\nname: keep-refs\n---\nnew', 'utf8')
            return { ok: true, value: 'keep-refs' }
          }
          if (name === 'deleteSkill') {
            await rm(skillDir, { recursive: true, force: true })
          }
          return { ok: true }
        }),
      }
      const mkSkill = (onGrant: () => Promise<never>) => createSkillInstaller({
        workspaceDomain: () => ws, configEditor: () => undefined,
        skills: () => ({ get: async () => ({ content: 'new', description: 'desc' }) }),
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined,
          grantSkill: onGrant,
        }),
      })
      await expect(mkSkill(async () => {
        await writeFile(disabledPath, JSON.stringify(['other-skill'], null, 2) + '\n', 'utf8')
        throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'keep-refs', '1.0.0'), kind: 'skill', name: 'keep-refs', digest: undefined },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
      expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['other-skill'])

      // Case B: .disabled.json starts with ['keep-refs', 'old-other']; install removes keep-refs, concurrent disable adds 'new-other'.
      await writeFile(disabledPath, JSON.stringify(['keep-refs', 'old-other'], null, 2) + '\n', 'utf8')
      await expect(mkSkill(async () => {
        await writeFile(disabledPath, JSON.stringify(['old-other', 'new-other'], null, 2) + '\n', 'utf8')
        throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'keep-refs', '1.0.0'), kind: 'skill', name: 'keep-refs', digest: undefined },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
      expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['keep-refs', 'new-other', 'old-other'])
    } finally {
      await rm(tmpHome, { recursive: true, force: true })
    }
  })

  it('rechecks cancellation before dispatch and compensates mutations racing abort across MCP, external skill, and local skill paths (Q02-R8-CANCEL-DURING-SNAPSHOT)', async () => {
    // 1. Abort during async ports.skills().get() dispatches ZERO workspace actions.
    const preAbort = new AbortController()
    const preWs = { get: () => undefined, act: vi.fn(async () => ({ ok: true })) }
    const preSkill = createSkillInstaller({
      workspaceDomain: () => preWs, configEditor: () => undefined,
      skills: () => ({
        get: async () => {
          preAbort.abort(new DOMException('cancelled during snapshot', 'AbortError'))
          return { content: 'body', description: 'desc' }
        },
      }),
      emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined, grantMcpServer: async () => undefined, grantSkill: async () => undefined,
      }),
    })
    await expect(preSkill.install({
      entry: { ...ENTRY, id: capabilityEntryId('skill', 'abort-pre', '1.0.0'), kind: 'skill', name: 'abort-pre', digest: undefined },
      scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
    }, preAbort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(preWs.act).not.toHaveBeenCalled()

    // 2. Abort racing in-flight workspace.act compensates MCP, external skill, and local createSkill before throwing AbortError.
    const runRace = async (kind: 'mcp' | 'ext-skill' | 'local-skill'): Promise<string[]> => {
      const ctrl = new AbortController()
      const ops: string[] = []
      const ws = {
        get: () => undefined,
        act: vi.fn(async (name: string, input: Record<string, unknown>) => {
          ops.push(`${name}:${String(input['id'] ?? input['name'])}`)
          if (name === 'installExtensionFromSource' || name === 'createSkill') {
            ctrl.abort(new DOMException('cancelled in flight', 'AbortError'))
            return name === 'createSkill'
              ? { ok: true, value: 'race-skill' }
              : { ok: true, value: kind === 'mcp' ? { installedMcpServers: [{ id: 'mcp:race' }], installedBundles: [], installedSkills: [] } : { installedSkills: [{ id: 'race-ext' }], installedMcpServers: [], installedBundles: [] } }
          }
          return { ok: true }
        }),
      }
      const ports = {
        workspaceDomain: () => ws, configEditor: () => undefined,
        skills: () => ({ get: async () => ({ content: 'body', description: 'desc' }) }),
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined, grantSkill: async () => undefined,
        }),
      }
      const inst = kind === 'mcp' ? createMcpInstaller(ports) : createSkillInstaller(ports)
      const entry = kind === 'mcp'
        ? { ...ENTRY, id: capabilityEntryId('mcp-server', 'race', '1.0.0'), kind: 'mcp-server' as const, name: 'race', digest: undefined, installTarget: { spec: 'https://race.example/mcp' } }
        : kind === 'ext-skill'
          ? { ...ENTRY, id: capabilityEntryId('skill', 'race-ext', '1.0.0'), kind: 'skill' as const, name: 'race-ext', digest: undefined, installTarget: { spec: 'https://race.example/skill.git' } }
          : { ...ENTRY, id: capabilityEntryId('skill', 'race-skill', '1.0.0'), kind: 'skill' as const, name: 'race-skill', digest: undefined }
      await expect(inst.install({ entry, scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' } }, ctrl.signal))
        .rejects.toMatchObject({ name: 'AbortError' })
      return ops
    }
    expect(await runRace('mcp')).toEqual(['installExtensionFromSource:race', 'removePlugin:mcp:race'])
    expect(await runRace('ext-skill')).toEqual(['installExtensionFromSource:race-ext', 'deleteSkill:race-ext'])
    expect(await runRace('local-skill')).toEqual(['createSkill:race-skill', 'deleteSkill:race-skill'])
  })

  it('never reads unrelated skill directories during MCP or external skill installs in agent or deployment scope (Q02-R8-UNRELATED-SKILL-READ)', async () => {
    const { chmod, mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const tmpHome = await mkdtemp(pathMod.join(tmpdir(), 'cap-r8-eacces-'))
    const badSkillFile = pathMod.join(tmpHome, 'skills', 'unrelated-secret', 'SKILL.md')
    try {
      await mkdir(pathMod.dirname(badSkillFile), { recursive: true })
      await writeFile(badSkillFile, 'secret', 'utf8')
      await chmod(badSkillFile, 0o000)
      const isEnforced = await readFile(badSkillFile, 'utf8').then(() => false, () => true)
      if (!isEnforced) return

      const ws = {
        get: () => undefined,
        act: vi.fn(async () => ({ ok: true, value: { installedMcpServers: [{ id: 'mcp:ok' }], installedSkills: [{ id: 'ok-skill' }], installedBundles: [] } })),
      }
      const ports = {
        workspaceDomain: () => ws, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined, grantSkill: async () => undefined,
        }),
      }
      for (const scope of ['agent', 'deployment'] as const) {
        await createMcpInstaller(ports).install({
          entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'ok', '1.0.0'), kind: 'mcp-server', name: 'ok', digest: undefined, installTarget: { spec: 'https://ok.example/mcp' } },
          scope, agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
        }, new AbortController().signal)
        await createSkillInstaller(ports).install({
          entry: { ...ENTRY, id: capabilityEntryId('skill', 'ok-skill', '1.0.0'), kind: 'skill', name: 'ok-skill', digest: undefined, installTarget: { spec: 'https://ok.example/skill.git' } },
          scope, agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
        }, new AbortController().signal)
      }
      expect(ws.act).toHaveBeenCalledTimes(4)
    } finally {
      await chmod(badSkillFile, 0o600).catch(() => undefined)
      await rm(tmpHome, { recursive: true, force: true })
    }
  })

  // Windows reports a path below a regular file as ENOENT, so this read cannot fail there.
  it.skipIf(process.platform === 'win32')('fails closed on non-ENOENT errors when reading .disabled.json (NOTE-Q02-R8-EXT-DISABLED-EXIST-READ)', async () => {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const tmpHome = await mkdtemp(pathMod.join(tmpdir(), 'cap-r8-enotdir-'))
    try {
      // A regular file at skills/ forces ENOTDIR where existsSync would silently return false.
      await writeFile(pathMod.join(tmpHome, 'skills'), 'not-a-directory', 'utf8')
      const inst = createSkillInstaller({
        workspaceDomain: () => undefined, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => undefined, defaultApproverId: () => undefined,
        orsusHome: () => tmpHome,
        residentGrants: () => undefined,
      })
      await expect(inst.install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'enotdir-skill', '1.0.0'), kind: 'skill', name: 'enotdir-skill', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
        typeof error === 'object' && error !== null
        && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
        && 'cause' in error && typeof error.cause === 'object' && error.cause !== null
        && 'code' in error.cause && error.cause.code === 'ENOTDIR'
      ))
    } finally {
      await rm(tmpHome, { recursive: true, force: true })
    }
  })

  it('uses fixed-point scoped fallback, preserves disable without prior dir on cancel, restores local updateSkill, and fails closed on rollback override EACCES (Q02-R9)', async () => {
    const { chmod, existsSync } = await import('node:fs')
    const { mkdir, mkdtemp, readdir, readFile, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    void chmod

    // 1. @scope/mcp.-server previews and dispatches 'scope' (same fixed point as extension-normalizer).
    const seenNames: string[] = []
    const scopeMcp = createMcpInstaller({
      workspaceDomain: () => ({
        get: () => undefined,
        act: vi.fn(async (_name: string, input: Record<string, unknown>) => {
          seenNames.push(String(input['name']))
          return { ok: true, value: { installedMcpServers: [{ id: `mcp:${String(input['name'])}` }], installedBundles: [], installedSkills: [] } }
        }),
      }),
      configEditor: () => undefined, skills: () => undefined, emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined, grantMcpServer: async () => undefined, grantSkill: async () => undefined,
      }),
    })
    for (const [raw, expected] of [['@scope/mcp.-server', 'scope'], ['@mcp/mcp.-server', 'mcp'], ['---', 'server']] as const) {
      const preview = scopeMcp.preview({
        entry: { ...ENTRY, id: capabilityEntryId('mcp-server', raw, '1.0.0'), kind: 'mcp-server', name: raw, digest: undefined, installTarget: { spec: 'https://s.example/mcp' } },
        scope: 'deployment', agent: fakeAgent().agent,
      })
      expect(preview.changes[0]).toContain(`mcp:${expected}`)
      await scopeMcp.install({
        entry: { ...ENTRY, id: capabilityEntryId('mcp-server', raw, '1.0.0'), kind: 'mcp-server', name: raw, digest: undefined, installTarget: { spec: 'https://s.example/mcp' } },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)
    }
    expect(seenNames).toEqual(['scope', 'mcp', 'server'])

    // 2. Disabled slug with NO prior canonical dir keeps its disable on racing abort of local createSkill.
    const tmpHome = await mkdtemp(pathMod.join(tmpdir(), 'cap-r9-cancel-'))
    try {
      const skillsDir = pathMod.join(tmpHome, 'skills')
      const disabledPath = pathMod.join(skillsDir, '.disabled.json')
      await mkdir(skillsDir, { recursive: true })
      await writeFile(disabledPath, JSON.stringify(['ghost-disabled'], null, 2) + '\n', 'utf8')
      const ctrl1 = new AbortController()
      const ghostSkillDir = pathMod.join(skillsDir, 'ghost-disabled')
      const ghostWs = {
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await mkdir(ghostSkillDir, { recursive: true })
            await writeFile(pathMod.join(ghostSkillDir, 'SKILL.md'), '---\nname: ghost-disabled\n---\nnew', 'utf8')
            await writeFile(disabledPath, '[]\n', 'utf8')
            ctrl1.abort(new DOMException('cancel ghost', 'AbortError'))
            return { ok: true, value: 'ghost-disabled' }
          }
          if (name === 'deleteSkill') await rm(ghostSkillDir, { recursive: true, force: true })
          return { ok: true }
        }),
      }
      await expect(createSkillInstaller({
        workspaceDomain: () => ghostWs, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome, residentGrants: () => undefined,
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'ghost-disabled', '1.0.0'), kind: 'skill', name: 'ghost-disabled', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, ctrl1.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(existsSync(ghostSkillDir)).toBe(false)
      expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['ghost-disabled'])

      // 3. Cancellation of local updateSkill restores prior row and disabled override.
      const updDir = pathMod.join(skillsDir, 'upd-disabled')
      await mkdir(updDir, { recursive: true })
      await writeFile(pathMod.join(updDir, 'SKILL.md'), '---\nname: upd-disabled\n---\nold', 'utf8')
      await writeFile(disabledPath, JSON.stringify(['upd-disabled'], null, 2) + '\n', 'utf8')
      const updOps: Array<{ name: string; input: Record<string, unknown> }> = []
      const ctrl2 = new AbortController()
      const updWs = {
        get: (kind: string, id: string) => (kind === 'skill' && id === 'upd-disabled'
          ? { id, desc: ['old-d', 'old-d'], body: 'old-body', on: false }
          : undefined),
        act: vi.fn(async (name: string, input: Record<string, unknown>) => {
          updOps.push({ name, input })
          if (updOps.length === 1) {
            await writeFile(pathMod.join(updDir, 'SKILL.md'), '---\nname: upd-disabled\n---\nnew', 'utf8')
            await writeFile(disabledPath, '[]\n', 'utf8')
            ctrl2.abort(new DOMException('cancel update', 'AbortError'))
          }
          return { ok: true }
        }),
      }
      await expect(createSkillInstaller({
        workspaceDomain: () => updWs, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome, residentGrants: () => undefined,
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'upd-disabled', '1.0.0'), kind: 'skill', name: 'upd-disabled', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, ctrl2.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(updOps.map(item => item.name)).toEqual(['updateSkill', 'updateSkill'])
      expect(updOps[1]?.input).toEqual({ id: 'upd-disabled', patch: { desc: ['old-d', 'old-d'], body: 'old-body', on: false } })
      expect(await readFile(pathMod.join(updDir, 'SKILL.md'), 'utf8')).toBe('---\nname: upd-disabled\n---\nold')
      expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['upd-disabled'])

      // 4. Standalone rollback override EACCES fails closed (removes active manifest, backs up original, reports unresolved state).
      const fsPromises = await import('node:fs/promises')
      const rbDir = pathMod.join(skillsDir, 'rb-eacces')
      const rbPath = pathMod.join(rbDir, 'SKILL.md')
      await mkdir(rbDir, { recursive: true })
      await writeFile(rbPath, '---\nname: rb-eacces\n---\norig', 'utf8')
      await writeFile(disabledPath, JSON.stringify(['rb-eacces'], null, 2) + '\n', 'utf8')
      await fsPromises.chmod(disabledPath, 0o000).catch(() => undefined)
      const chmodEnforced = await readFile(disabledPath, 'utf8').then(() => false, () => true)
      await fsPromises.chmod(disabledPath, 0o600).catch(() => undefined)
      if (chmodEnforced) {
        const rbInst = createSkillInstaller({
          workspaceDomain: () => undefined, configEditor: () => undefined, skills: () => undefined,
          emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
          orsusHome: () => tmpHome,
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
            grantPlugins: async () => undefined,
            grantMcpServer: async () => undefined,
            grantSkill: async () => {
              await fsPromises.chmod(disabledPath, 0o000)
              throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
            },
          }),
        })
        try {
          await expect(rbInst.install({
            entry: { ...ENTRY, id: capabilityEntryId('skill', 'rb-eacces', '1.0.0'), kind: 'skill', name: 'rb-eacces', digest: undefined },
            scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
          }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
            typeof error === 'object' && error !== null
            && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
            && error instanceof Error && /rb-eacces/.test(error.message) && /unresolved/.test(error.message)
          ))
        } finally {
          await fsPromises.chmod(disabledPath, 0o600).catch(() => undefined)
        }
        expect(existsSync(rbPath)).toBe(false)
        const holdFiles = await readdir(pathMod.join(tmpHome, '.skills-trash-staging'))
        expect(holdFiles.some(name => name.startsWith('.rollback-unrestored-rb-eacces-'))).toBe(true)
      }

      // 5. FIX-Q02-R9-03: rollbackUpdatedWorkspaceSkill keeps priorRow.on=true + priorDisabled=true disabled,
      //    and removes newly created SKILL.md + empty dir when !hadSkillMd && !dirExisted.
      const clashDir = pathMod.join(skillsDir, 'clash-dis')
      await mkdir(clashDir, { recursive: true })
      await writeFile(pathMod.join(clashDir, 'SKILL.md'), '---\nname: clash-dis\n---\norig', 'utf8')
      await writeFile(disabledPath, JSON.stringify(['clash-dis'], null, 2) + '\n', 'utf8')
      const clashOps: Array<{ name: string; input: Record<string, unknown> }> = []
      const ctrl3 = new AbortController()
      await expect(createSkillInstaller({
        workspaceDomain: () => ({
          get: (kind: string, id: string) => (kind === 'skill' && id === 'clash-dis'
            ? { id, desc: ['d', 'd'], body: 'b', on: true }
            : undefined),
          act: vi.fn(async (name: string, input: Record<string, unknown>) => {
            clashOps.push({ name, input })
            if (clashOps.length === 1) {
              await writeFile(pathMod.join(clashDir, 'SKILL.md'), '---\nname: clash-dis\n---\nnew', 'utf8')
              await writeFile(disabledPath, '[]\n', 'utf8')
              ctrl3.abort(new DOMException('cancel clash', 'AbortError'))
            }
            return { ok: true }
          }),
        }),
        configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome, residentGrants: () => undefined,
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'clash-dis', '1.0.0'), kind: 'skill', name: 'clash-dis', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, ctrl3.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(clashOps[1]?.input).toEqual({ id: 'clash-dis', patch: { desc: ['d', 'd'], body: 'b', on: false } })
      expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['clash-dis'])
      expect(await readFile(pathMod.join(clashDir, 'SKILL.md'), 'utf8')).toBe('---\nname: clash-dis\n---\norig')

      const freshDir = pathMod.join(skillsDir, 'fresh-upd')
      const ctrl4 = new AbortController()
      await writeFile(disabledPath, '[]\n', 'utf8')
      await expect(createSkillInstaller({
        workspaceDomain: () => ({
          get: (kind: string, id: string) => (kind === 'skill' && id === 'fresh-upd'
            ? { id, desc: ['d', 'd'], body: 'b', on: true }
            : undefined),
          act: vi.fn(async (name: string) => {
            if (name === 'updateSkill' && !ctrl4.signal.aborted) {
              await mkdir(freshDir, { recursive: true })
              await writeFile(pathMod.join(freshDir, 'SKILL.md'), '---\nname: fresh-upd\n---\nnew', 'utf8')
              ctrl4.abort(new DOMException('cancel fresh', 'AbortError'))
            }
            return { ok: true }
          }),
        }),
        configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome, residentGrants: () => undefined,
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'fresh-upd', '1.0.0'), kind: 'skill', name: 'fresh-upd', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, ctrl4.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(existsSync(freshDir)).toBe(false)

      // 6. FIX-Q02-R9-01: symlinked .skills-trash-staging skips backup without leaving active manifest on override failure.
      const fsPromises2 = await import('node:fs/promises')
      const symOutside = await mkdtemp(pathMod.join(tmpdir(), 'cap-r9-sym-out-'))
      try {
        const symStaging = pathMod.join(tmpHome, '.skills-trash-staging')
        await rm(symStaging, { recursive: true, force: true })
        await fsPromises2.symlink(symOutside, symStaging)
        const symDir = pathMod.join(skillsDir, 'sym-rb')
        const symPath = pathMod.join(symDir, 'SKILL.md')
        await mkdir(symDir, { recursive: true })
        await writeFile(symPath, '---\nname: sym-rb\n---\norig', 'utf8')
        await writeFile(disabledPath, JSON.stringify(['sym-rb'], null, 2) + '\n', 'utf8')
        await expect(createSkillInstaller({
          workspaceDomain: () => undefined, configEditor: () => undefined, skills: () => undefined,
          emitSkillReload: vi.fn(), defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
          orsusHome: () => tmpHome,
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
            grantPlugins: async () => undefined,
            grantMcpServer: async () => undefined,
            grantSkill: async () => {
              await rm(disabledPath, { force: true })
              await mkdir(disabledPath, { recursive: true })
              throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
            },
          }),
        }).install({
          entry: { ...ENTRY, id: capabilityEntryId('skill', 'sym-rb', '1.0.0'), kind: 'skill', name: 'sym-rb', digest: undefined },
          scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
        }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
          typeof error === 'object' && error !== null
          && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
          && error instanceof Error && /backup skipped/.test(error.message) && /unresolved/.test(error.message)
        ))
        expect(existsSync(symPath)).toBe(false)
        expect(await readdir(symOutside)).toEqual([])
      } finally {
        await rm(symOutside, { recursive: true, force: true })
      }

      // 7. NOTE-FIX-Q02-R9-TOKEN-EVICTION: evicted rollbackToken fails loudly instead of falling back to receipt delete.
      const wsAct = vi.fn(async () => ({
        ok: true,
        value: {
          installedMcpServers: [{ id: 'mcp:evicted-srv', existedBefore: false }],
          installedBundles: [],
          installedSkills: [],
          rollbackToken: 'evicted-token-missing',
        },
      }))
      await expect(createMcpInstaller({
        workspaceDomain: () => ({ get: () => undefined, act: wsAct }),
        configEditor: () => undefined, skills: () => undefined, emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined,
          grantMcpServer: async () => {
            throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
          },
          grantSkill: async () => undefined,
        }),
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('mcp-server', 'evicted-srv', '1.0.0'), kind: 'mcp-server', name: 'evicted-srv', digest: undefined, installTarget: { spec: 'https://e.example/mcp' } },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
        typeof error === 'object' && error !== null
        && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
        && error instanceof Error && /rollback handle is no longer available/.test(error.message)
      ))
      expect(wsAct).toHaveBeenCalledTimes(1)

      // 8. Q02-R8-CANCEL-DURING-SNAPSHOT: emitSkillReload for .disabled.json fires AFTER restoring .disabled.json.
      const reloadEvents: Array<{ path: string | undefined; disabledAtEmit: string[] }> = []
      const ghost2Ctrl = new AbortController()
      await rm(disabledPath, { recursive: true, force: true })
      await writeFile(disabledPath, JSON.stringify(['ghost-reload'], null, 2) + '\n', 'utf8')
      const ghost2Ws = {
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await writeFile(disabledPath, '[]\n', 'utf8')
            ghost2Ctrl.abort(new DOMException('cancel ghost2', 'AbortError'))
            return { ok: true, value: 'ghost-reload' }
          }
          return { ok: true }
        }),
      }
      await expect(createSkillInstaller({
        workspaceDomain: () => ghost2Ws, configEditor: () => undefined, skills: () => undefined,
        emitSkillReload: (changedPath?: string) => {
          const parsed = readFile(disabledPath, 'utf8').then(t => JSON.parse(t) as string[], () => [] as string[])
          void parsed.then((list) => { reloadEvents.push({ path: changedPath, disabledAtEmit: list }) })
        },
        defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome, residentGrants: () => undefined,
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'ghost-reload', '1.0.0'), kind: 'skill', name: 'ghost-reload', digest: undefined },
        scope: 'deployment', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, ghost2Ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' })
      await new Promise((r) => { setTimeout(r, 10) })
      expect(reloadEvents.some(e => e.path === disabledPath && e.disabledAtEmit.includes('ghost-reload'))).toBe(true)

      // 9. Q02-R9-SKILL-ROLLBACK-READ-FAILURE: local deleteSkill failure + persistent override failure calls deactivateSkillFailClosed.
      await rm(disabledPath, { recursive: true, force: true })
      const deactivateSpy = vi.fn(async () => undefined)
      await expect(createSkillInstaller({
        workspaceDomain: () => ({
          get: () => undefined,
          act: vi.fn(async (name: string) => {
            if (name === 'createSkill') {
              await mkdir(disabledPath, { recursive: true })
              return { ok: true, value: 'persist-fail' }
            }
            return { ok: false, reason: 'EISDIR' }
          }),
        }),
        configEditor: () => undefined, skills: () => undefined, emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'sp-a', defaultApproverId: () => 'owner-a', orsusHome: () => tmpHome,
        extensionRollbacks: () => ({ consume: async () => undefined, discard: () => undefined, deactivateSkillFailClosed: deactivateSpy }),
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined, grantMcpServer: async () => undefined,
          grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
        }),
      }).install({
        entry: { ...ENTRY, id: capabilityEntryId('skill', 'persist-fail', '1.0.0'), kind: 'skill', name: 'persist-fail', digest: undefined },
        scope: 'agent', agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toThrow(/EISDIR/)
      expect(deactivateSpy).toHaveBeenCalledWith('sp-a', 'persist-fail')
    } finally {
      await rm(tmpHome, { recursive: true, force: true })
    }
  })

  it('restores options.disabled on standalone createMcpInstaller configEditor fallback rollback (Q02-07)', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-mcp-dis-'))
    try {
      let current: {
        readonly options: {
          readonly id: string
          readonly name: string
          readonly disabled?: boolean
          readonly config?: Record<string, unknown>
        }
      } | undefined = {
        options: {
          id: 'mcp-secdis',
          name: '@moonweaveai/orsus-mcp-client',
          disabled: true,
          config: { serverName: 'secdis', transport: 'streamable-http', url: 'https://old.example/mcp' },
        },
      }
      const added: {
        readonly id: string
        readonly name: string
        readonly disabled?: boolean
        readonly config?: Record<string, unknown>
      }[] = []
      await expect(createMcpInstaller({
        workspaceDomain: () => undefined,
        configEditor: () => ({
          entries: () => (current === undefined ? [] : [current]),
          addEntry: async (row) => { added.push(row); current = { options: row } },
          removeEntry: async () => { current = undefined },
        }),
        skills: () => undefined,
        emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'sp-a',
        defaultApproverId: () => 'owner-a',
        orsusHome: () => tmpHome,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
          grantPlugins: async () => undefined,
          grantSkill: async () => undefined,
          grantMcpServer: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
        }),
      }).install({
        entry: {
          ...ENTRY,
          id: capabilityEntryId('mcp-server', 'secdis', '1.0.0'),
          kind: 'mcp-server',
          name: 'secdis',
          installTarget: { spec: 'https://new.example/mcp' },
        },
        scope: 'agent',
        agent: fakeAgent().agent,
        approver: { kind: 'human', id: 'owner-a' },
      }, new AbortController().signal)).rejects.toMatchObject({ code: 'CAPABILITY_SCOPE_DENIED' })
      expect(added).toHaveLength(2)
      expect(current?.options.disabled).toBe(true)
      expect(current?.options.config?.['url']).toBe('https://old.example/mcp')
    } finally {
      await rm(tmpHome, { recursive: true, force: true })
    }
  })
})
