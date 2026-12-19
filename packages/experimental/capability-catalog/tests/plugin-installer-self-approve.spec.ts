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
})
