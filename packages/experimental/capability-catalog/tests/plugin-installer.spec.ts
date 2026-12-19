import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { describe, expect, it, vi } from 'vitest'
import {
  CAPABILITY_OVERLAY_LAYER, Config, capabilityEntryId, CapabilityError, createCapabilityCatalogPlugin,
  createMcpInstaller, createPluginInstaller, createSkillInstaller, type CapabilityEntry, type InstallRequest,
  type PluginManagerPort, type PresetPort,
} from '../src/index.ts'
import { COMMIT, ENTRY, fakeAgent } from './install-support.ts'

type ChangeResult = Awaited<ReturnType<PluginManagerPort['installBundle']>>
type Bundle = Awaited<ReturnType<PluginManagerPort['listBundles']>>[number]
type InstallOptions = NonNullable<Parameters<PluginManagerPort['installBundle']>[1]>

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

interface Calls {
  installs: { spec: string; options: InstallOptions | undefined }[]
  removals: string[]
  enables: string[]
  cancels: string[]
  verified: { name: string; pin: string }[]
  overlays: { rows: unknown[]; layer: string | undefined }[]
}

function ports(options: {
  bundles?: Partial<Bundle>[]
  result?: { [K in keyof ChangeResult]?: ChangeResult[K] | undefined }
  rows?: () => unknown[]
  overlay?: () => Promise<void>
  mounted?: boolean
  /** Answers of `verifyBundlePin` in order; the last one repeats. Default: always true. */
  pins?: boolean[]
  enable?: { [K in keyof ChangeResult]?: ChangeResult[K] | undefined }
  /** Runs inside `installBundle`, so a test can abort while the package manager works. */
  during?: (installOptions: InstallOptions | undefined) => Promise<void>
} = {}) {
  const calls: Calls = { installs: [], removals: [], enables: [], cancels: [], verified: [], overlays: [] }
  const answers = [...options.pins ?? [true]]
  const manager = fakeOf<PluginManagerPort>({
    listBundles: () => Promise.resolve(options.bundles ?? []),
    installBundle: async (spec: string, installOptions?: InstallOptions) => {
      calls.installs.push({ spec, options: installOptions })
      await options.during?.(installOptions)
      return { changed: true, application: 'applied', stage: 'enable', target: spec, bundle: spec.split('@')[0], version: spec.split('@')[1], ...options.result }
    },
    removeBundle: (name: string) => { calls.removals.push(name); return Promise.resolve({}) },
    setBundleEnabled: (name: string) => { calls.enables.push(name); return Promise.resolve({ changed: true, application: 'applied', ...options.enable }) },
    cancelInstall: (requestId: string) => { calls.cancels.push(requestId); return Promise.resolve({ status: 'cancelled' }) },
    verifyBundlePin: (name: string, pin: string) => {
      calls.verified.push({ name, pin })
      return answers.length > 1 ? answers.shift() === true : answers[0] === true
    },
    scopedRows: options.rows ?? (() => [{ id: 'diagram-kit-row', name: 'file:///bundle/plugin.mjs' }]),
  })
  const presets = fakeOf<PresetPort>({
    overlay: async (_ctx: unknown, overlay: { rows: unknown[] } | undefined, layer?: string) => {
      await options.overlay?.()
      if (overlay !== undefined) calls.overlays.push({ rows: overlay.rows, layer })
    },
  })
  return {
    calls,
    installer: createPluginInstaller({
      manager: () => options.mounted === false ? undefined : manager,
      presets: () => options.mounted === false ? undefined : presets,
      resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
    }),
  }
}

function requestOf(scope: InstallRequest['scope'] = 'agent', entry: InstallRequest['entry'] = ENTRY): InstallRequest {
  return { entry, scope, agent: fakeAgent().agent, approver: { kind: 'human', id: 'owner-1' } }
}

async function failure(run: () => Promise<unknown>): Promise<CapabilityError> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof CapabilityError) return error
    throw error
  }
  throw new Error('expected a CapabilityError')
}

const signal = new AbortController().signal
const PIN = `git:${COMMIT}`

describe('plugin installer preview', () => {
  it('describes the agent-scoped install as profile-disabled and mounted for one Agent', () => {
    const { installer } = ports()
    const { changes } = installer.preview(requestOf())
    expect(changes[0]).toBe('Install package diagram-kit@2.1.0 into the profile, disabled for the deployment.')
    expect(changes[1]).toBe(`Verify the installed package against ${PIN} before it is enabled; any other content is removed.`)
    expect(changes[2]).toMatch(/requesting Agent's own composition only/)
  })

  it('describes the deployment install and refuses agent scope without presets', () => {
    const { installer } = ports()
    expect(installer.preview(requestOf('deployment')).changes[0]).toBe('Install package diagram-kit@2.1.0 into the profile and enable it for every Session of the profile.')
    const bare = ports({ mounted: false }).installer
    expect(() => bare.preview(requestOf())).toThrow(expect.objectContaining({ code: 'CAPABILITY_SCOPE_DENIED' }))
  })

  it('names the install target of the entry and says when nothing can be verified', () => {
    const { installer } = ports()
    const target = { spec: `git+https://example.test/acme/diagram-kit.git#${COMMIT}` }
    expect(installer.preview(requestOf('agent', { ...ENTRY, installTarget: target })).changes[0]).toContain(target.spec)
    const unpinned = installer.preview(requestOf('agent', { ...ENTRY, digest: undefined })).changes[1]
    expect(unpinned).toMatch(/pins no content.*never reused/)
  })

  it('refuses before anyone is asked a content pin that is not a git commit', () => {
    const { installer } = ports()
    for (const digest of ['sha256:abc', 'git:abc123', `git:${COMMIT.toUpperCase()}`]) {
      expect(() => installer.preview(requestOf('agent', { ...ENTRY, digest }))).toThrow(expect.objectContaining({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' }))
    }
  })
})

describe('plugin installer install', () => {
  it('installs disabled with the pin and a request id, and mounts the rows in the capabilities layer for the Agent', async () => {
    const { installer, calls } = ports()
    const request = requestOf()
    expect(await installer.install(request, signal)).toEqual({ packageName: 'diagram-kit', version: '2.1.0' })
    expect(calls.installs).toHaveLength(1)
    expect(calls.installs[0]).toMatchObject({ spec: 'diagram-kit@2.1.0', options: { enabled: false, pin: PIN } })
    expect(calls.installs[0]?.options?.requestId).toMatch(/^[0-9a-f-]{36}$/)
    expect(calls.verified).toEqual([{ name: 'diagram-kit', pin: PIN }])
    expect(calls.overlays).toEqual([{ rows: [{ id: 'diagram-kit-row', name: 'file:///bundle/plugin.mjs' }], layer: CAPABILITY_OVERLAY_LAYER }])
    expect((await failure(() => installer.install(request, signal))).code).toBe('CAPABILITY_ALREADY_INSTALLED')
  })

  it('installs from the target the entry names, with its registry', async () => {
    const { installer, calls } = ports({ result: { bundle: 'diagram-kit', version: '2.1.0' } })
    const entry = { ...ENTRY, installTarget: { spec: `git+https://example.test/acme/diagram-kit.git#${COMMIT}`, registry: 'https://registry.example.test/' } }
    await installer.install(requestOf('agent', entry), signal)
    expect(calls.installs[0]?.spec).toBe(entry.installTarget.spec)
    expect(calls.installs[0]?.options).toMatchObject({ registry: 'https://registry.example.test/', pin: PIN })
  })

  it('installs an entry without a pin unpinned', async () => {
    const { installer, calls } = ports()
    await installer.install(requestOf('agent', { ...ENTRY, digest: undefined }), signal)
    expect(calls.installs[0]?.options).not.toHaveProperty('pin')
    expect(calls.verified).toEqual([])
  })

  it('accumulates the rows of later installs of the same Agent', async () => {
    const { installer, calls } = ports()
    const agent = fakeAgent().agent
    const approver = { kind: 'human' as const, id: 'owner-1' }
    await installer.install({ entry: ENTRY, scope: 'agent', agent, approver }, signal)
    const second = { ...ENTRY, name: 'chart-kit', id: capabilityEntryId('plugin', 'chart-kit', ENTRY.version) }
    await installer.install({ entry: { ...second, version: '2.1.0' }, scope: 'agent', agent, approver }, signal)
    expect(calls.overlays).toHaveLength(2)
    expect(calls.overlays[1]?.rows).toHaveLength(2)
  })

  it('enables the package for the deployment without mounting', async () => {
    const { installer, calls } = ports()
    await installer.install(requestOf('deployment'), signal)
    expect(calls.installs[0]?.options).toMatchObject({ enabled: true })
    expect(calls.overlays).toEqual([])
    expect(calls.enables).toEqual([])
  })

  it('refuses a package that is already enabled', async () => {
    const present = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: true, version: '2.1.0' }] })
    expect((await failure(() => present.installer.install(requestOf(), signal))).code).toBe('CAPABILITY_ALREADY_INSTALLED')
  })

  describe('a package that is already in the profile, disabled', () => {
    const disabled = [{ name: 'diagram-kit', installed: true, enabled: false, version: '2.1.0' }]

    it('is reused only after its content matches the pin', async () => {
      const reuse = ports({ bundles: disabled })
      await reuse.installer.install(requestOf(), signal)
      expect(reuse.calls.installs).toEqual([])
      expect(reuse.calls.verified).toEqual([{ name: 'diagram-kit', pin: PIN }])
      expect(reuse.calls.overlays).toHaveLength(1)
    })

    it('is refused, and left in place, when its content is not the pin', async () => {
      const other = ports({ bundles: disabled, pins: [false] })
      const error = await failure(() => other.installer.install(requestOf(), signal))
      expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
      expect(other.calls.removals).toEqual([])
      expect(other.calls.overlays).toEqual([])
    })

    it('is refused when the entry has no pin to verify it against', async () => {
      const unpinned = ports({ bundles: disabled })
      const error = await failure(() => unpinned.installer.install(requestOf('agent', { ...ENTRY, digest: undefined }), signal))
      expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
      expect(unpinned.calls.verified).toEqual([])
      expect(unpinned.calls.overlays).toEqual([])
    })

    it('is refused when its version differs from the approved one, and is not removed', async () => {
      const stale = ports({ bundles: [{ name: 'diagram-kit', installed: true, enabled: false, version: '1.0.0' }] })
      expect((await failure(() => stale.installer.install(requestOf(), signal))).code).toBe('CAPABILITY_DIGEST_MISMATCH')
      expect(stale.calls.removals).toEqual([])
    })

    it('is enabled for the deployment after its content was verified', async () => {
      const wide = ports({ bundles: disabled })
      await wide.installer.install(requestOf('deployment'), signal)
      expect(wide.calls.enables).toEqual(['diagram-kit'])
      expect(wide.calls.installs).toEqual([])
      const refused = ports({ bundles: disabled, enable: { application: 'failed', error: { code: 'operation-error' } } })
      expect((await failure(() => refused.installer.install(requestOf('deployment'), signal))).code).toBe('CAPABILITY_INSTALL_FAILED')
      const cancelled = ports({ bundles: disabled, enable: { application: 'cancelled' } })
      expect((await failure(() => cancelled.installer.install(requestOf('deployment'), signal))).message).toMatch(/\(cancelled\)/)
      const mismatched = ports({ bundles: disabled, pins: [false] })
      await failure(() => mismatched.installer.install(requestOf('deployment'), signal))
      expect(mismatched.calls.enables).toEqual([])
    })

    it('does not remove a package it did not place when mounting fails', async () => {
      const { installer, calls } = ports({ bundles: disabled, overlay: () => Promise.reject(new Error('refused')) })
      await failure(() => installer.install(requestOf(), signal))
      expect(calls.removals).toEqual([])
    })
  })

  it('fails typed without touching anything when services are missing or the manager fails', async () => {
    expect((await failure(() => ports({ mounted: false }).installer.install(requestOf(), signal))).code).toBe('CAPABILITY_INSTALL_FAILED')
    for (const result of [{ application: 'failed' as const, error: { code: 'network' as never } }, { application: 'cancelled' as const }]) {
      const { installer, calls } = ports({ result })
      const error = await failure(() => installer.install(requestOf(), signal))
      expect(error.code).toBe('CAPABILITY_INSTALL_FAILED')
      expect(calls.overlays).toEqual([])
      expect(calls.removals).toEqual([])
    }
  })

  it('removes a package the manager placed under another name', async () => {
    const { installer, calls } = ports({ result: { bundle: 'other' } })
    expect((await failure(() => installer.install(requestOf(), signal))).code).toBe('CAPABILITY_INSTALL_FAILED')
    expect(calls.removals).toEqual(['other'])
    expect(calls.overlays).toEqual([])
  })

  it('reports a pin the manager refused as a digest mismatch and enables nothing', async () => {
    const { installer, calls } = ports({ result: { application: 'failed', error: { code: 'content-mismatch' } } })
    const error = await failure(() => installer.install(requestOf(), signal))
    expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(calls.overlays).toEqual([])
    expect(calls.removals).toEqual([])
  })

  it('removes a package whose lockfile content differs from the pin once the manager returned', async () => {
    const { installer, calls } = ports({ pins: [false] })
    const error = await failure(() => installer.install(requestOf(), signal))
    expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(calls.removals).toEqual(['diagram-kit'])
    expect(calls.overlays).toEqual([])
  })

  it('removes a package whose installed version differs from the approved one', async () => {
    const { installer, calls } = ports({ result: { version: '9.9.9' } })
    const error = await failure(() => installer.install(requestOf(), signal))
    expect(error.code).toBe('CAPABILITY_DIGEST_MISMATCH')
    expect(error.message).toMatch(/9\.9\.9/)
    expect(calls.removals).toEqual(['diagram-kit'])
    const unknownVersion = ports({ result: { version: undefined } })
    expect((await failure(() => unknownVersion.installer.install(requestOf(), signal))).localized?.en).toMatch(/unknown/)
  })

  it('rolls the package back when its rows cannot be read or mounted', async () => {
    for (const options of [{ rows: () => { throw new Error('unreadable patch') } }, { overlay: () => Promise.reject(new Error('refused')) }]) {
      const { installer, calls } = ports(options)
      const error = await failure(() => installer.install(requestOf(), signal))
      expect(error.code).toBe('CAPABILITY_INSTALL_FAILED')
      expect(error.message).not.toMatch(/unreadable|refused/)
      expect(calls.removals).toEqual(['diagram-kit'])
    }
  })

  it('stops before the package manager when already aborted', async () => {
    const { installer, calls } = ports()
    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(installer.install(requestOf(), aborted)).rejects.toThrow('stop')
    expect(calls.installs).toEqual([])
  })

  describe('cancellation', () => {
    it('asks the package manager to stop the install it started when the signal fires', async () => {
      const controller = new AbortController()
      const { installer, calls } = ports({
        result: { application: 'cancelled' },
        during: () => { controller.abort(new Error('timed out')); return Promise.resolve() },
      })
      await expect(installer.install(requestOf(), controller.signal)).rejects.toThrow('timed out')
      expect(calls.cancels).toEqual([calls.installs[0]?.options?.requestId])
      expect(calls.removals).toEqual([])
      expect(calls.overlays).toEqual([])
    })

    it('removes a package that finished too late to be stopped', async () => {
      const controller = new AbortController()
      const { installer, calls } = ports({ during: () => { controller.abort(new Error('closed')); return Promise.resolve() } })
      await expect(installer.install(requestOf(), controller.signal)).rejects.toThrow('closed')
      expect(calls.removals).toEqual(['diagram-kit'])
      expect(calls.overlays).toEqual([])
    })

    it('reports the abort, not an install failure, when the manager answers failed after it', async () => {
      const controller = new AbortController()
      const { installer } = ports({
        result: { application: 'failed' },
        during: () => { controller.abort(new Error('closed')); return Promise.resolve() },
      })
      await expect(installer.install(requestOf(), controller.signal)).rejects.toThrow('closed')
    })
  })

  describe('canonical isomorphism across all 4 capability kinds (plugin, pack, mcp-server, skill)', () => {
    it('registers default installers for plugin, pack, mcp-server, and skill on ctx.capabilityInstalls', async () => {
      const ctx = new Context()
      const clock = createFakeClock(new Date('2026-12-08T00:00:00Z'))
      const { agent } = fakeAgent(ctx)
      await ctx.plugin(createCapabilityCatalogPlugin({
        clock,
        transport: () => Promise.reject(new Error('unused')),
      }), Config({}))
      const mcpEntry: CapabilityEntry = {
        ...ENTRY,
        id: capabilityEntryId('mcp-server', '@acme/mcp-linear', '1.0.0'),
        kind: 'mcp-server',
        name: '@acme/mcp-linear',
        version: '1.0.0',
        digest: undefined,
        installTarget: { spec: 'https://mcp.linear.app/mcp' },
      }
      const skillEntry: CapabilityEntry = {
        ...ENTRY,
        id: capabilityEntryId('skill', 'release-checklist', '1.0.0'),
        kind: 'skill',
        name: 'release-checklist',
        description: 'Check releases carefully',
        digest: undefined,
      }
      ctx.capabilities.registerSource({
        name: 'canonical-test',
        read: () => Promise.resolve({ entries: [mcpEntry, skillEntry], rejected: [] }),
      })
      await ctx.capabilities.refresh()
      expect(ctx.capabilityInstalls.plan({ entry: mcpEntry.id, scope: 'agent', agent, reason: 'need linear' }).changes.length).toBeGreaterThan(0)
      expect(ctx.capabilityInstalls.plan({ entry: skillEntry.id, scope: 'agent', agent, reason: 'need checklist' }).changes.length).toBeGreaterThan(0)
      await ctx.fiber.dispose()
    })

    it('installs mcp-server canonically via workspaceDomain delegation and falls back to configEditor + Resident grants', async () => {
      const act = vi.fn(async () => ({ ok: true }))
      const delegated = createMcpInstaller({
        workspaceDomain: () => ({ act }),
        configEditor: () => undefined,
        skills: () => undefined,
        emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'space-1',
        defaultApproverId: () => 'owner-1',
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
          grantPlugins: async () => undefined,
          grantMcpServer: async () => undefined,
          grantSkill: async () => undefined,
        }),
      })
      const mcpEntry: CapabilityEntry = {
        ...ENTRY,
        id: capabilityEntryId('mcp-server', '@acme/mcp-linear', '1.0.0'),
        kind: 'mcp-server',
        name: '@acme/mcp-linear',
        version: '1.0.0',
        digest: undefined,
        installTarget: { spec: 'https://mcp.linear.app/mcp' },
      }
      const mcpReq = { ...requestOf('agent', mcpEntry), approver: { kind: 'human' as const, id: 'owner-1' } }
      const res = await delegated.install(mcpReq, new AbortController().signal)
      expect(res).toEqual({ packageName: '@acme/mcp-linear', version: '1.0.0' })
      expect(act).toHaveBeenCalledWith(
        'installExtensionFromSource',
        { source: 'https://mcp.linear.app/mcp', name: 'linear', grantAgents: false },
        { kind: 'human', id: 'owner-1', spaceId: 'space-1' },
        { force: true },
      )

      const added: Array<{ id: string; name: string; config?: Record<string, unknown> }> = []
      const grantMcpServer = vi.fn(async () => undefined)
      const standalone = createMcpInstaller({
        workspaceDomain: () => undefined,
        configEditor: () => ({
          entries: () => [],
          addEntry: async (row) => { added.push(row) },
          removeEntry: async () => undefined,
        }),
        skills: () => undefined,
        emitSkillReload: vi.fn(),
        defaultSpaceId: () => 'space-1',
        defaultApproverId: () => 'owner-1',
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
          grantPlugins: async () => undefined,
          grantMcpServer,
          grantSkill: async () => undefined,
        }),
      })
      await standalone.install(mcpReq, new AbortController().signal)
      expect(added).toEqual([{
        id: 'mcp-linear',
        name: '@moonweaveai/orsus-mcp-client',
        config: { transport: 'streamable-http', serverName: 'linear', url: 'https://mcp.linear.app/mcp', failOnStartupError: false },
      }])
      expect(grantMcpServer).toHaveBeenCalledWith('linear', 'space-1', { approverId: 'owner-1', residentId: 'res-1' })

      // Q02-07/11/13 & Q02-R2-HTTP: refuse missing approver, unpersisted MCP, non-loopback HTTP, and invalid schemes.
      const unapprovedMcp: InstallRequest = { entry: mcpEntry, scope: 'agent', agent: mcpReq.agent }
      await expect(standalone.install(unapprovedMcp, new AbortController().signal))
        .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
      const { installer: pluginInst } = ports()
      const unapprovedPlugin: InstallRequest = { entry: ENTRY, scope: 'agent', agent: mcpReq.agent }
      await expect(pluginInst.install(unapprovedPlugin, new AbortController().signal))
        .rejects.toMatchObject({ code: 'CAPABILITY_APPROVAL_REQUIRED' })
      const unpersisted = createMcpInstaller({
        workspaceDomain: () => undefined,
        configEditor: () => undefined,
        skills: () => undefined,
        emitSkillReload: vi.fn(),
        defaultSpaceId: () => undefined,
        defaultApproverId: () => undefined,
        residentGrants: () => ({
          resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
          grantPlugins: async () => undefined,
          grantMcpServer: async () => undefined,
          grantSkill: async () => undefined,
        }),
      })
      await expect(unpersisted.install(mcpReq, new AbortController().signal))
        .rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' })
      for (const badSpec of ['javascript:foo', 'data:text/plain,x', 'http:foo', 'mailto:x', 'x:foo', 'http://example.org/mcp']) {
        const badEntry: CapabilityEntry = { ...mcpEntry, installTarget: { spec: badSpec } }
        expect(() => standalone.preview(requestOf('agent', badEntry)))
          .toThrow(expect.objectContaining({ code: 'CAPABILITY_INSTALL_UNSUPPORTED' }))
      }
      for (const okSpec of [
        'https://mcp.example/mcp',
        'http://127.0.0.1:8080/mcp',
        'http://localhost:8080/mcp',
        'http://[::1]:8080/mcp',
      ]) {
        const okEntry: CapabilityEntry = { ...mcpEntry, installTarget: { spec: okSpec } }
        expect(standalone.preview(requestOf('agent', okEntry)).changes.length).toBeGreaterThan(0)
      }
    })

    it('installs skill canonically into $ORSUS_HOME/skills/<slug>/SKILL.md, reloads ctx.skills, and grants Residents', async () => {
      const tempHome = await mkdtemp(join(tmpdir(), 'cap-skill-install-'))
      try {
        const reloaded: Array<string | undefined> = []
        const grantSkill = vi.fn(async () => undefined)
        const installer = createSkillInstaller({
          workspaceDomain: () => undefined,
          configEditor: () => undefined,
          skills: () => ({
            get: async () => ({ content: '# Checklist\nRun tests.', description: 'Release checklist' }),
          }),
          emitSkillReload: (p) => { reloaded.push(p) },
          defaultSpaceId: () => 'space-1',
          defaultApproverId: () => 'owner-1',
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
            grantPlugins: async () => undefined,
            grantMcpServer: async () => undefined,
            grantSkill,
          }),
          orsusHome: () => tempHome,
        })
        const skillEntry: CapabilityEntry = {
          ...ENTRY,
          id: capabilityEntryId('skill', 'release-checklist', '1.0.0'),
          kind: 'skill',
          name: 'release-checklist',
          version: '1.0.0',
          description: 'Release checklist',
          digest: undefined,
        }
        const skillReq = { ...requestOf('agent', skillEntry), approver: { kind: 'human' as const, id: 'owner-1' } }
        const installed = await installer.install(skillReq, new AbortController().signal)
        expect(installed).toEqual({ packageName: 'release-checklist', version: '1.0.0' })
        const diskPath = join(tempHome, 'skills', 'release-checklist', 'SKILL.md')
        const diskContent = await readFile(diskPath, 'utf8')
        expect(diskContent).toContain('name: release-checklist')
        expect(diskContent).toContain('enabled: true')
        expect(diskContent).toContain('# Checklist\nRun tests.')
        expect(reloaded).toContain(diskPath)
        expect(grantSkill).toHaveBeenCalledWith('release-checklist', 'space-1', { approverId: 'owner-1', residentId: 'res-1' })
      } finally {
        await rm(tempHome, { recursive: true, force: true })
      }
    })

    it('fails loudly without direct configEditor or disk SKILL.md dual-writes when workspaceDomain.act refuses', async () => {
      const tempHome = await mkdtemp(join(tmpdir(), 'cap-no-fallback-'))
      try {
        const addEntry = vi.fn(async () => undefined)
        const grantMcpServer = vi.fn(async () => undefined)
        const mcpInstaller = createMcpInstaller({
          workspaceDomain: () => ({ act: async () => ({ ok: false, reason: 'policy denied' }) }),
          configEditor: () => ({ entries: () => [], addEntry, removeEntry: async () => undefined }),
          skills: () => undefined,
          emitSkillReload: vi.fn(),
          defaultSpaceId: () => 'space-1',
          defaultApproverId: () => 'owner-1',
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
            grantPlugins: async () => undefined,
            grantMcpServer,
            grantSkill: async () => undefined,
          }),
        })
        const mcpEntry: CapabilityEntry = {
          ...ENTRY,
          id: capabilityEntryId('mcp-server', '@acme/mcp-linear', '1.0.0'),
          kind: 'mcp-server',
          name: '@acme/mcp-linear',
          version: '1.0.0',
          digest: undefined,
          installTarget: { spec: 'https://mcp.linear.app/mcp' },
        }
        await expect(mcpInstaller.install(
          { ...requestOf('agent', mcpEntry), approver: { kind: 'human', id: 'owner-1' } },
          new AbortController().signal,
        ))
          .rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED', message: expect.stringContaining('policy denied') as string })
        expect(addEntry).not.toHaveBeenCalled()
        expect(grantMcpServer).not.toHaveBeenCalled()

        const emitSkillReload = vi.fn()
        const grantSkill = vi.fn(async () => undefined)
        const skillInstaller = createSkillInstaller({
          workspaceDomain: () => ({ act: async () => ({ ok: false, reason: 'denied by guard' }) }),
          configEditor: () => undefined,
          skills: () => ({ get: async () => ({ content: '# Body', description: 'Desc' }) }),
          emitSkillReload,
          defaultSpaceId: () => 'space-1',
          defaultApproverId: () => 'owner-1',
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
            grantPlugins: async () => undefined,
            grantMcpServer: async () => undefined,
            grantSkill,
          }),
          orsusHome: () => tempHome,
        })
        const skillEntry: CapabilityEntry = {
          ...ENTRY,
          id: capabilityEntryId('skill', 'guarded-skill', '1.0.0'),
          kind: 'skill',
          name: 'guarded-skill',
          version: '1.0.0',
          digest: undefined,
        }
        await expect(skillInstaller.install(
          { ...requestOf('agent', skillEntry), approver: { kind: 'human', id: 'owner-1' } },
          new AbortController().signal,
        ))
          .rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED', message: expect.stringContaining('denied by guard') as string })
        await expect(readFile(join(tempHome, 'skills', 'guarded-skill', 'SKILL.md'), 'utf8')).rejects.toThrow()
        expect(emitSkillReload).not.toHaveBeenCalled()
        expect(grantSkill).not.toHaveBeenCalled()
      } finally {
        await rm(tempHome, { recursive: true, force: true })
      }
    })

    it('fails closed when standalone .disabled.json is malformed instead of clobbering overrides', async () => {
      const tempHome = await mkdtemp(join(tmpdir(), 'cap-disabled-json-'))
      try {
        const skillsDir = join(tempHome, 'skills')
        await mkdir(skillsDir, { recursive: true })
        await writeFile(join(skillsDir, '.disabled.json'), '{not-json', 'utf8')
        const installer = createSkillInstaller({
          workspaceDomain: () => undefined,
          configEditor: () => undefined,
          skills: () => ({ get: async () => ({ content: '# Body', description: 'Desc' }) }),
          emitSkillReload: vi.fn(),
          defaultSpaceId: () => undefined,
          defaultApproverId: () => undefined,
          residentGrants: () => ({
            resolveAgentSpace: () => ({ residentId: 'res-1', spaceId: 'space-1' }),
            grantPlugins: async () => undefined,
            grantMcpServer: async () => undefined,
            grantSkill: async () => undefined,
          }),
          orsusHome: () => tempHome,
        })
        const skillEntry: CapabilityEntry = {
          ...ENTRY,
          id: capabilityEntryId('skill', 'alpha-skill', '1.0.0'),
          kind: 'skill',
          name: 'alpha-skill',
          version: '1.0.0',
          digest: undefined,
        }
        await expect(installer.install(
          { ...requestOf('agent', skillEntry), approver: { kind: 'human', id: 'owner-1' } },
          new AbortController().signal,
        ))
          .rejects.toMatchObject({ code: 'CAPABILITY_INSTALL_FAILED' })
        expect(await readFile(join(skillsDir, '.disabled.json'), 'utf8')).toBe('{not-json')
      } finally {
        await rm(tempHome, { recursive: true, force: true })
      }
    })
  })
})
