/**
 * X08 rollback and URL-safety tests for canonical plugin, MCP server, and skill installers.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  capabilityEntryId,
  createMcpInstaller,
  createPluginInstaller,
  createSkillInstaller,
  type CapabilityEntry,
  type InstallRequest,
  type PluginManagerPort,
  type PresetPort,
} from '../src/index.ts'
import { COMMIT, ENTRY, fakeAgent } from './install-support.ts'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function requestOf(scope: InstallRequest['scope'] = 'agent', entry: CapabilityEntry = ENTRY): InstallRequest {
  return { entry, scope, agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-1' } }
}

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

describe('X08 canonical installer rollback and validation', () => {
  it('rolls back placed bundle, agent overlay, and enabled deployment bundle when grantResidents rejects', async () => {
    const removals: string[] = []
    const enables: Array<{ name: string; on: boolean }> = []
    const overlays: Array<{ rows: unknown[] } | undefined> = []
    const manager = fakeOf<PluginManagerPort>({
      listBundles: () => Promise.resolve([]),
      installBundle: async (spec: string) => ({
        changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: '2.1.0',
      }),
      removeBundle: async (name: string) => { removals.push(name); return { changed: true, application: 'applied' } },
      setBundleEnabled: async (name: string, on: boolean) => { enables.push({ name, on }); return { changed: true, application: 'applied' } },
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => [{ id: 'row-1', name: 'file:///bundle/plugin.mjs' }],
    })
    const presets = fakeOf<PresetPort>({
      overlay: async (_ctx: unknown, next: { rows: unknown[] } | undefined) => { overlays.push(next) },
    })
    const agentInstaller = createPluginInstaller({
      manager: () => manager,
      presets: () => presets,
      resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
      grantResidents: () => Promise.reject(new Error('humanInbox unavailable')),
    })
    await expect(agentInstaller.install(requestOf('agent'), new AbortController().signal))
      .rejects.toThrow('humanInbox unavailable')
    expect(removals).toEqual(['diagram-kit'])
    expect(overlays).toHaveLength(2)
    expect(overlays[1]).toBeUndefined()

    const preinstalledManager = fakeOf<PluginManagerPort>({
      listBundles: () => Promise.resolve([{ name: 'diagram-kit', installed: true, enabled: false, version: '2.1.0' }]),
      setBundleEnabled: async (name: string, on: boolean) => { enables.push({ name, on }); return { changed: true, application: 'applied' } },
      removeBundle: async (name: string) => { removals.push(name); return { changed: true, application: 'applied' } },
      verifyBundlePin: () => true,
      scopedRows: () => [{ id: 'row-1', name: 'file:///bundle/plugin.mjs' }],
    })
    const deploymentInstaller = createPluginInstaller({
      manager: () => preinstalledManager,
      presets: () => undefined,
      resolveAgentSpace: () => undefined,
      grantResidents: () => Promise.reject(new Error('approval required')),
    })
    await expect(deploymentInstaller.install(requestOf('deployment', { ...ENTRY, digest: `git:${COMMIT}` }), new AbortController().signal))
      .rejects.toThrow('approval required')
    expect(enables).toEqual([{ name: 'diagram-kit', on: true }, { name: 'diagram-kit', on: false }])
    expect(removals).toEqual(['diagram-kit'])
  })

  it('rejects credentialed or fragmented MCP URLs and restores prior configEditor entry on failure', async () => {
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = [
      {
        options: {
          id: 'mcp-linear',
          name: '@moonweaveai/orsus-mcp-client',
          config: { transport: 'streamable-http', serverName: 'linear', url: 'https://old.example/mcp' },
        },
      },
    ]
    const installer = createMcpInstaller({
      workspaceDomain: () => undefined,
      configEditor: () => ({
        entries: () => entries,
        removeEntry: async (id: string) => {
          const idx = entries.findIndex(item => item.options.id === id)
          if (idx >= 0) entries.splice(idx, 1)
        },
        addEntry: async (row) => { entries.push({ options: row }) },
      }),
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'space-1',
      defaultApproverId: () => 'owner-1',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
        grantPlugins: async () => undefined,
        grantMcpServer: () => Promise.reject(new Error('grant refused')),
        grantSkill: async () => undefined,
      }),
    })

    const badCreds: CapabilityEntry = {
      ...ENTRY,
      id: capabilityEntryId('mcp-server', '@acme/mcp-linear', '1.0.0'),
      kind: 'mcp-server',
      name: '@acme/mcp-linear',
      version: '1.0.0',
      digest: undefined,
      installTarget: { spec: 'https://user:secret@mcp.example/mcp' },
    }
    expect(() => installer.preview(requestOf('agent', badCreds))).toThrow(expect.objectContaining({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' }))
    const badFrag: CapabilityEntry = { ...badCreds, installTarget: { spec: 'https://mcp.example/mcp#frag' } }
    expect(() => installer.preview(requestOf('agent', badFrag))).toThrow(expect.objectContaining({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' }))

    const validUpdate: CapabilityEntry = { ...badCreds, installTarget: { spec: 'https://new.example/mcp' } }
    await expect(installer.install(requestOf('agent', validUpdate), new AbortController().signal))
      .rejects.toThrow('grant refused')
    expect(entries).toEqual([{
      options: {
        id: 'mcp-linear',
        name: '@moonweaveai/orsus-mcp-client',
        config: { transport: 'streamable-http', serverName: 'linear', url: 'https://old.example/mcp' },
      },
    }])

    // Fresh install rolls back newly added entry on grant failure.
    const freshEntry: CapabilityEntry = {
      ...badCreds,
      id: capabilityEntryId('mcp-server', '@acme/mcp-notes', '1.0.0'),
      name: '@acme/mcp-notes',
      installTarget: { spec: 'https://notes.example/mcp' },
    }
    await expect(installer.install(requestOf('agent', freshEntry), new AbortController().signal))
      .rejects.toThrow('grant refused')
    expect(entries.some(item => item.options.id === 'mcp-notes')).toBe(false)
  })

  it('restores prior SKILL.md and .disabled.json and removes fresh SKILL.md when standalone skill grant fails', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'x08-skill-rb-'))
    tempDirs.push(tempHome)
    const skillsDir = join(tempHome, 'skills')
    const existingDir = join(skillsDir, 'alpha-skill')
    await mkdir(existingDir, { recursive: true })
    await writeFile(join(existingDir, 'SKILL.md'), 'old-skill-body', 'utf8')
    await writeFile(join(skillsDir, '.disabled.json'), '["alpha-skill"]\n', 'utf8')
    const reloaded: Array<string | undefined> = []

    const installer = createSkillInstaller({
      workspaceDomain: () => undefined,
      configEditor: () => undefined,
      skills: () => ({ get: async () => ({ content: 'new-body', description: 'New desc' }) }),
      emitSkillReload: (p) => { reloaded.push(p) },
      defaultSpaceId: () => 'space-1',
      defaultApproverId: () => 'owner-1',
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: () => Promise.reject(new Error('inbox offline')),
      }),
      orsusHome: () => tempHome,
    })

    const updateEntry: CapabilityEntry = {
      ...ENTRY,
      id: capabilityEntryId('skill', 'alpha-skill', '2.0.0'),
      kind: 'skill',
      name: 'alpha-skill',
      version: '2.0.0',
      digest: undefined,
    }
    await expect(installer.install(requestOf('agent', updateEntry), new AbortController().signal))
      .rejects.toThrow('inbox offline')
    expect(await readFile(join(existingDir, 'SKILL.md'), 'utf8')).toBe('old-skill-body')
    expect(JSON.parse(await readFile(join(skillsDir, '.disabled.json'), 'utf8'))).toEqual(['alpha-skill'])
    expect(reloaded.length).toBeGreaterThanOrEqual(4)

    const freshEntry: CapabilityEntry = {
      ...ENTRY,
      id: capabilityEntryId('skill', 'fresh-skill', '1.0.0'),
      kind: 'skill',
      name: 'fresh-skill',
      version: '1.0.0',
      digest: undefined,
    }
    await expect(installer.install(requestOf('agent', freshEntry), new AbortController().signal))
      .rejects.toThrow('inbox offline')
    await expect(readFile(join(skillsDir, 'fresh-skill', 'SKILL.md'), 'utf8')).rejects.toThrow()
  })

  it('rolls back placed bundle and overlay when manager.scopedRows throws (Q02-11)', async () => {
    const removals: string[] = []
    const overlays: Array<{ rows: unknown[] } | undefined> = []
    const manager = fakeOf<PluginManagerPort>({
      listBundles: () => Promise.resolve([]),
      installBundle: async (spec: string) => ({
        changed: true, application: 'applied', stage: 'enable', target: spec, bundle: 'diagram-kit', version: '2.1.0',
      }),
      removeBundle: async (name: string) => { removals.push(name); return { changed: true, application: 'applied' } },
      setBundleEnabled: async () => ({ changed: true, application: 'applied' }),
      cancelInstall: async () => ({ status: 'cancelled' }),
      verifyBundlePin: () => true,
      scopedRows: () => { throw new Error('scopedRows unreadable') },
    })
    const presets = fakeOf<PresetPort>({
      overlay: async (_ctx: unknown, next: { rows: unknown[] } | undefined) => { overlays.push(next) },
    })
    const installer = createPluginInstaller({
      manager: () => manager,
      presets: () => presets,
      resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
      grantResidents: vi.fn(async () => undefined),
    })
    await expect(installer.install(requestOf('agent'), new AbortController().signal))
      .rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED' })
    expect(removals).toEqual(['diagram-kit'])
    expect(overlays.at(-1)).toBeUndefined()

    // Deployment scope also propagates scopedRows failure and rolls back placed bundle instead of swallowing it.
    removals.length = 0
    await expect(installer.install(requestOf('deployment'), new AbortController().signal))
      .rejects.toThrow('scopedRows unreadable')
    expect(removals).toEqual(['diagram-kit'])
  })
})
