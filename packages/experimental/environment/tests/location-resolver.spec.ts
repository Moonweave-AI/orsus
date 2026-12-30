/** Tests for {@link EnvironmentLocationResolver}: isolated remote service mounting and SSH target filtering. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import { RemoteHelperFileSystem } from '@moonweaveai/orsus-fs-remote-helper'
import { RemoteHelperService, SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { RemoteHelperSubprocessRuntime } from '@moonweaveai/orsus-subprocess-remote-helper'
import type { EnvironmentLease, EnvironmentService } from '../src/host-types.ts'
import { EnvironmentId } from '../src/ids.ts'
import { EnvironmentLocationResolver } from '../src/location-resolver.ts'
import type { EnvironmentRecord } from '../src/types.ts'

function createRecordingHelper(): HelperConnection & { readonly requests: string[] } {
  const requests: string[] = []
  return {
    requests,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
    request: async <T>(method: string, params: unknown, result: { parse(value: unknown): T }): Promise<T> => {
      requests.push(method)
      if (method === 'fs.resolve') {
        const path = (params as { path: string }).path
        return result.parse({ targetKey: path, displayPath: path })
      }
      throw new Error(`unexpected helper method ${method}`)
    },
    connectStream: () => Promise.reject(new Error('no streams in test helper')),
    dispose: () => Promise.resolve(),
  }
}

function createFakeEnvironmentService(
  helper: HelperConnection,
  onRelease: () => void,
): EnvironmentService {
  const records: EnvironmentRecord[] = []
  const now = new Date().toISOString()
  const fake: Partial<EnvironmentService> = {
    list: filter => records.filter(record => filter?.provider === undefined || record.provider === filter.provider),
    resolve: async request => ({
      provider: request.provider ?? 'ssh',
      image: request.image ?? 'ssh/test-host',
      isolation: 'remote',
      network: { posture: 'disabled', allow: [], deny: [] },
      volumes: [],
      resources: {},
      idleSuspendMinutes: 0,
      destroyAfterDays: 0,
      guiIdleStopMinutes: 0,
    } as never),
    provision: async (spec, owner) => {
      const record = {
        id: EnvironmentId(`env-${records.length + 1}`),
        provider: spec.provider,
        image: spec.image,
        isolation: 'remote',
        state: 'running',
        owner,
        workspacePath: '/workspace',
        volumes: [],
        network: { posture: 'disabled', allow: [], deny: [] },
        resources: {},
        revision: 1,
        createdAt: now,
        updatedAt: now,
      } as never as EnvironmentRecord
      records.push(record)
      return record
    },
    lease: async (id): Promise<EnvironmentLease> => ({
      environmentId: id,
      connection: { kind: 'remote-helper', connection: helper },
      release: async () => { onRelease() },
    } as never),
  }
  return fake as EnvironmentService
}

describe('EnvironmentLocationResolver', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: process.cwd() })
    await ctx.plugin(RemoteHelperService)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('resolves an SSH location in an isolated realm without colliding with root fs, subprocess, or sandboxPolicy', async () => {
    const helper = createRecordingHelper()
    let released = 0
    const environments = createFakeEnvironmentService(helper, () => { released++ })
    const resolver = new EnvironmentLocationResolver(ctx, environments)

    const rootFs = ctx.get('fs')
    const rootSubprocess = ctx.get('subprocess')
    expect(rootFs).toBeDefined()
    expect(rootSubprocess).toBeDefined()

    const resolved = await resolver.resolve({ kind: 'ssh', profileId: 'test-host' })
    expect(resolved.fs).toBeInstanceOf(RemoteHelperFileSystem)
    expect(resolved.subprocess).toBeInstanceOf(RemoteHelperSubprocessRuntime)
    expect(resolved.platform).toBe('linux')
    expect(resolved.defaultRootPath).toBe('/workspace')

    // Root services remain intact and the resolved fs routes through the remote helper.
    expect(ctx.get('fs')).toBeInstanceOf(LocalFileSystem)
    expect(ctx.get('subprocess')).toBeInstanceOf(LocalSubprocessRuntime)
    const target = await resolved.fs.resolve('/workspace/project')
    expect(target.displayPath).toBe('/workspace/project')
    expect(helper.requests).toContain('fs.resolve')

    await resolved.release?.()
    expect(released).toBe(1)
    // Calling release a second time is idempotent.
    await resolved.release?.()
    expect(released).toBe(1)
  })

  it('cleans up lease and connection when aborted during remote resolution', async () => {
    let resolveReady: ((value: Awaited<HelperConnection['ready']>) => void) | undefined
    const helper: HelperConnection = {
      ...createRecordingHelper(),
      ready: new Promise((resolve) => { resolveReady = resolve }),
    }
    let released = 0
    const environments = createFakeEnvironmentService(helper, () => { released++ })
    const resolver = new EnvironmentLocationResolver(ctx, environments)

    const controller = new AbortController()
    const pending = resolver.resolve({ kind: 'ssh', profileId: 'slow-host' }, controller.signal)
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    expect(released).toBe(1)
    resolveReady?.({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    })
  })

  it('excludes shellless git hosting aliases from SSH targets in listTargets()', async () => {
    const helper = createRecordingHelper()
    const environments = createFakeEnvironmentService(helper, () => {})
    const sshProfiles = {
      listProfiles: async () => [
        { id: 'p-github', alias: 'gh-work', host: 'github.com', label: 'GitHub Work' },
        { id: 'p-dev', alias: 'devbox', host: '10.0.0.5', label: 'Dev Box' },
        { id: 'p-shellless', alias: 'custom-git', host: 'git.internal', label: 'Custom Git' },
      ],
      listConfigHosts: async () => [
        'github.com',
        'ssh.github.com',
        'gist.github.com',
        'gitlab.com',
        'bitbucket.org',
        'codeberg.org',
        'test-host',
      ],
      isShelllessHost: (alias: string) => alias === 'custom-git',
      getProfile: (idOrAlias: string) => idOrAlias === 'gh-work'
        ? { id: 'p-github', alias: 'gh-work', host: 'github.com', label: 'GitHub Work' }
        : undefined,
    }
    ctx.provide('sshProfiles' as never, sshProfiles as never)

    const resolver = new EnvironmentLocationResolver(ctx, environments)
    const targets = await resolver.listTargets()
    const labels = targets.map(target => target.label)

    expect(labels).toContain('Dev Box')
    expect(labels).toContain('test-host')
    expect(labels).not.toContain('github.com')
    expect(labels).not.toContain('ssh.github.com')
    expect(labels).not.toContain('gist.github.com')
    expect(labels).not.toContain('gitlab.com')
    expect(labels).not.toContain('bitbucket.org')
    expect(labels).not.toContain('codeberg.org')
    expect(labels).not.toContain('GitHub Work')
    expect(labels).not.toContain('Custom Git')
  })
})
