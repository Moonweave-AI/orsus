/** Workspace git status: porcelain parsing and the subprocess-backed Remote. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore from '@moonweaveai/orsus-session'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import RemoteAccessService from '@moonweaveai/orsus-api-remote-access'
import WorkspaceController from '../src/index.ts'
import { parseGitStatus } from '../src/git-status.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'

const roots: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One scripted git outcome: its exit code and stdout text, or a resolution failure. */
type Script = { readonly exitCode: number; readonly stdout: string } | 'no-git' | 'hang'

async function harness(script: Script | undefined, timeoutMs = 5_000) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orsus-git-status-')))
  dirs.push(root)
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const storageDomain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', storageDomain)
  ctx.provide('storageDomain', storageDomain)
  ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
  await ctx.plugin(WorkspaceRegistry)
  const dispose = (): void => {}
  ctx.provide('typert', {
    lookups: { configure: () => dispose },
    contexts: { configureHost: () => dispose },
    resources: { register: vi.fn(() => dispose) },
  } as never)
  new RemoteAccessService(ctx)
  const specs: SubprocessSpawnSpec[] = []
  if (script !== undefined) {
    ctx.provide('subprocess', {
      resolveExecutable: () => script === 'no-git' ? Promise.reject(new Error('git not found')) : Promise.resolve('/usr/bin/git'),
      spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
        specs.push(spec)
        const settled = script === 'no-git' || script === 'hang'
          ? undefined
          : script
        const done = settled === undefined
          ? new Promise<never>((_resolve, reject) => { spec.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }) })
          : Promise.resolve({ exitCode: settled.exitCode })
        const handle: SubprocessHandle = {
          collected: { stdout: { readFrom: () => ({ text: settled?.stdout ?? '', lossy: false }) } },
          done: script === 'hang' ? done.catch(() => ({ exitCode: null })) : done,
        } as never
        return handle
      },
    } as never)
  }
  const controller = new WorkspaceController(ctx, { documentsDirectory: root, gitStatusTimeoutMs: timeoutMs })
  const path = join(root, 'repo')
  mkdirSync(path)
  const { workspace } = await controller.create({ path })
  return { controller, workspaceId: workspace.workspaceId, specs, path }
}

const PORCELAIN = [
  '# branch.oid abc',
  '# branch.head main',
  '# branch.upstream origin/main',
  '# branch.ab +2 -1',
  '1 M. N... 100644 100644 100644 a b staged.ts',
  '1 .M N... 100644 100644 100644 a b edited.ts',
  '1 MM N... 100644 100644 100644 a b both.ts',
  '2 R. N... 100644 100644 100644 a b R100 new.ts',
  'old.ts',
  'u UU N... 100644 100644 100644 100644 a b c conflict.ts',
  '? untracked.ts',
  '',
].join('\0')

describe('parseGitStatus', () => {
  it('counts staged, unstaged, untracked and conflicted entries with branch distance', () => {
    expect(parseGitStatus(PORCELAIN)).toEqual({
      repository: true,
      branch: 'main',
      detached: false,
      ahead: 2,
      behind: 1,
      staged: 3,
      unstaged: 2,
      untracked: 1,
      conflicted: 1,
    })
  })

  it('reports a detached HEAD without a branch and zero distance without an upstream', () => {
    expect(parseGitStatus(['# branch.oid abc', '# branch.head (detached)', ''].join('\0'))).toEqual({
      repository: true, detached: true, ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    })
  })

  it('ignores an unreadable distance line', () => {
    expect(parseGitStatus('# branch.head main\0# branch.ab nonsense\0')).toMatchObject({ branch: 'main', ahead: 0, behind: 0 })
  })
})

describe('Workspace gitStatus Remote', () => {
  it('runs a sandboxed porcelain status in the Workspace directory', async () => {
    const { controller, workspaceId, specs, path } = await harness({ exitCode: 0, stdout: PORCELAIN })
    const status = await controller.gitStatus({ workspaceId }, new AbortController().signal)
    expect(status).toMatchObject({ repository: true, branch: 'main', staged: 3 })
    expect(specs[0]?.cwd).toBe(path)
    expect(specs[0]?.argv).toEqual(expect.arrayContaining(['status', '--porcelain=v2', '--branch', '-z', 'core.hooksPath=/dev/null']))
  })

  it('answers repository false outside a work tree and without git', async () => {
    const outside = await harness({ exitCode: 128, stdout: '' })
    await expect(outside.controller.gitStatus({ workspaceId: outside.workspaceId }, new AbortController().signal))
      .resolves.toEqual({ repository: false })
    const bare = await harness('no-git')
    await expect(bare.controller.gitStatus({ workspaceId: bare.workspaceId }, new AbortController().signal))
      .resolves.toEqual({ repository: false })
  })

  it('rejects an unknown Workspace, a missing subprocess runtime, a timeout and an aborted call', async () => {
    const withGit = await harness({ exitCode: 0, stdout: '' })
    await expect(withGit.controller.gitStatus({ workspaceId: 'missing' as never }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'workspace/not-found' })
    const without = await harness(undefined)
    await expect(without.controller.gitStatus({ workspaceId: without.workspaceId }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'workspace/git-unavailable' })
    const slow = await harness('hang', 1)
    await expect(slow.controller.gitStatus({ workspaceId: slow.workspaceId }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'workspace/git-unavailable' })
    const abort = new AbortController()
    abort.abort()
    await expect(withGit.controller.gitStatus({ workspaceId: withGit.workspaceId }, abort.signal)).rejects.toThrow()
    const aborted = await harness('no-git')
    await expect(aborted.controller.gitStatus({ workspaceId: aborted.workspaceId }, abort.signal)).rejects.toThrow()
  })
})

describe('concurrent git status requests', () => {
  it('shares one git program per directory and ends it only when every caller has left', async () => {
    const { controller, workspaceId, specs } = await harness('hang')
    const first = new AbortController()
    const second = new AbortController()
    const one = controller.gitStatus({ workspaceId }, first.signal)
    const two = controller.gitStatus({ workspaceId }, second.signal)
    await vi.waitFor(() => { expect(specs).toHaveLength(1) })
    first.abort()
    await expect(one).rejects.toThrow()
    expect(specs[0]!.signal?.aborted).toBe(false)
    second.abort()
    await expect(two).rejects.toThrow()
    expect(specs[0]!.signal?.aborted).toBe(true)
  })

  it('reads again for a request made after the shared one finished', async () => {
    const { controller, workspaceId, specs } = await harness({ exitCode: 0, stdout: PORCELAIN })
    const signal = new AbortController().signal
    const [one, two] = await Promise.all([
      controller.gitStatus({ workspaceId }, signal), controller.gitStatus({ workspaceId }, signal),
    ])
    expect(one).toEqual(two)
    expect(specs).toHaveLength(1)
    await controller.gitStatus({ workspaceId }, signal)
    expect(specs).toHaveLength(2)
  })

  it('runs remote Workspace git status via workspaceLocationResolver without Host subprocess and isolates same-path hosts', async () => {
    const { controller, specs: hostSpecs } = await harness({ exitCode: 0, stdout: PORCELAIN })
    const rootCtx = roots.at(-1)!
    const remoteCalls: Array<{ readonly profileId: string; readonly cwd: string }> = []
    const released: string[] = []
    const holdA = Promise.withResolvers<undefined>()

    rootCtx.provide('workspaceLocationResolver', {
      resolve: async (location) => {
        if (location.kind !== 'ssh') throw new Error('expected ssh location')
        const branch = location.profileId === 'server-a' ? 'feat/server-a' : 'feat/server-b'
        return {
          fs: {} as never,
          platform: 'linux',
          defaultRootPath: '/home/dev',
          release: async () => { released.push(location.profileId) },
          subprocess: {
            resolveExecutable: async () => '/usr/bin/git',
            spawn: (spec: SubprocessSpawnSpec): SubprocessHandle => {
              remoteCalls.push({ profileId: location.profileId, cwd: spec.cwd ?? '' })
              const done = (async () => {
                if (location.profileId === 'server-a') await holdA.promise
                return { exitCode: 0 }
              })()
              return {
                collected: { stdout: { readFrom: () => ({ text: `# branch.head ${branch}\0`, lossy: false }) } },
                done,
              } as never
            },
          } as never,
        }
      },
    })

    const wsA = await controller.create({
      path: '/workspace/app',
      location: { kind: 'ssh', profileId: 'server-a' },
    })
    const wsB = await controller.create({
      path: '/workspace/app',
      location: { kind: 'ssh', profileId: 'server-b' },
    })

    const signal = new AbortController().signal
    const statusA = controller.gitStatus({ workspaceId: wsA.workspace.workspaceId }, signal)
    const statusB = await controller.gitStatus({ workspaceId: wsB.workspace.workspaceId }, signal)
    expect(statusB).toMatchObject({ repository: true, branch: 'feat/server-b' })
    holdA.resolve(undefined)
    await expect(statusA).resolves.toMatchObject({ repository: true, branch: 'feat/server-a' })

    expect(hostSpecs).toHaveLength(0)
    expect(remoteCalls).toEqual([
      { profileId: 'server-a', cwd: '/workspace/app' },
      { profileId: 'server-b', cwd: '/workspace/app' },
    ])
    expect(released.sort()).toEqual(['server-a', 'server-b'])
  })
})
