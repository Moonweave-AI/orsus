/** The `list` endpoint: the same containment gates as `read`, plus the entry cap. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failureOf, openWorkspace, signal, type Harness } from './harness.ts'

let harness: Harness
let workspace: string
let outside: string

beforeEach(async () => {
  harness = await openWorkspace('orsus-workspace-files-list-')
  workspace = harness.workspace
  outside = harness.outside
})

afterEach(async () => {
  await harness.dispose()
})

const endpoint = (caps?: { maxEntries?: number }): ReturnType<Harness['endpoint']> => harness.endpoint(caps)

/** Create a link to a directory: a Windows junction where junctions exist, a directory symlink elsewhere. */
const directoryLink = (target: string, link: string): Promise<void> =>
  symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')

describe('workspaceFiles.list — the happy path', () => {
  it('lists the root as the empty workspace path, with types and file sizes', async () => {
    await mkdir(join(workspace, 'src'))
    await writeFile(join(workspace, 'notes.txt'), 'hello', 'utf8')
    await writeFile(join(workspace, '.hidden'), '', 'utf8')
    const listing = await endpoint().list(harness.scope, '.', undefined, signal())
    expect(listing.path).toBe('')
    expect(listing.truncated).toBe(false)
    expect(listing.entries).toEqual([
      { name: '.hidden', type: 'file', size: 0 },
      { name: 'notes.txt', type: 'file', size: 5 },
      { name: 'src', type: 'directory' },
    ])
  })

  it('accepts the absolute workspace root and reports the same empty path', async () => {
    const listing = await endpoint().list(harness.scope, workspace, undefined, signal())
    expect(listing.path).toBe('')
    expect(listing.entries).toEqual([])
  })

  it('reports a nested directory as its `/`-joined path relative to the root, decoded', async () => {
    await mkdir(join(workspace, 'src', 'my dir', '子目录'), { recursive: true })
    await writeFile(join(workspace, 'src', 'my dir', '子目录', 'a.ts'), '', 'utf8')
    const listing = await endpoint().list(harness.scope, 'src/my dir/子目录', undefined, signal())
    expect(listing.path).toBe('src/my dir/子目录')
    expect(listing.entries.map(entry => entry.name)).toEqual(['a.ts'])
  })

  it('reports a symlink child as what it points to, and a dangling one as other', async () => {
    await writeFile(join(workspace, 'real.txt'), 'x', 'utf8')
    await mkdir(join(workspace, 'dir'))
    await symlink(join(workspace, 'real.txt'), join(workspace, 'to-file'))
    await symlink(join(workspace, 'dir'), join(workspace, 'to-dir'))
    await symlink(join(workspace, 'missing'), join(workspace, 'dangling'))
    const listing = await endpoint().list(harness.scope, '.', undefined, signal())
    expect(listing.entries).toEqual([
      { name: 'dangling', type: 'other' },
      { name: 'dir', type: 'directory' },
      { name: 'real.txt', type: 'file', size: 1 },
      { name: 'to-dir', type: 'directory' },
      { name: 'to-file', type: 'file', size: 1 },
    ])
  })

  it('lists a directory link whose target is inside the workspace', async () => {
    await mkdir(join(workspace, 'real-dir'))
    await writeFile(join(workspace, 'real-dir', 'child.txt'), 'x', 'utf8')
    await directoryLink(join(workspace, 'real-dir'), join(workspace, 'dir-link'))
    const listing = await endpoint().list(harness.scope, 'dir-link', undefined, signal())
    expect(listing.path).toBe('real-dir')
    expect(listing.entries).toEqual([{ name: 'child.txt', type: 'file', size: 1 }])
  })
})

describe('workspaceFiles.list — the entry cap', () => {
  it('cuts at the cap in name order and says so', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) await writeFile(join(workspace, name), '', 'utf8')
    const listing = await endpoint({ maxEntries: 2 }).list(harness.scope, '.', undefined, signal())
    expect(listing.entries.map(entry => entry.name)).toEqual(['a', 'b'])
    expect(listing.truncated).toBe(true)
  })

  it('does not report a cut at exactly the cap', async () => {
    for (const name of ['a', 'b']) await writeFile(join(workspace, name), '', 'utf8')
    const listing = await endpoint({ maxEntries: 2 }).list(harness.scope, '.', undefined, signal())
    expect(listing.entries).toHaveLength(2)
    expect(listing.truncated).toBe(false)
  })
})

describe('workspaceFiles.list — gates', () => {
  it('rejects an absolute directory outside the workspace', async () => {
    const failure = await failureOf(endpoint().list(harness.scope, outside, undefined, signal()))
    expect(failure.code).toBe('workspace-file/outside-workspace')
  })

  it('rejects a traversal that climbs out of the workspace', async () => {
    const failure = await failureOf(endpoint().list(harness.scope, '..', undefined, signal()))
    expect(failure.code).toBe('workspace-file/outside-workspace')
  })

  it('rejects a directory link that resolves outside the workspace', async () => {
    await directoryLink(outside, join(workspace, 'escape'))
    const failure = await failureOf(endpoint().list(harness.scope, 'escape', undefined, signal()))
    expect(failure.code).toBe('workspace-file/outside-workspace')
  })

  it('rejects a directory link whose target is gone', async () => {
    await mkdir(join(workspace, 'vanishing'))
    await directoryLink(join(workspace, 'vanishing'), join(workspace, 'dangling'))
    await rm(join(workspace, 'vanishing'), { recursive: true })
    const failure = await failureOf(endpoint().list(harness.scope, 'dangling', undefined, signal()))
    expect(failure.code).toBe('workspace-file/not-directory')
    expect(failure.details).toMatchObject({ path: 'dangling', kind: 'symlink' })
  })

  it('rejects a file, which has no children to list', async () => {
    await writeFile(join(workspace, 'notes.txt'), 'hello', 'utf8')
    const failure = await failureOf(endpoint().list(harness.scope, 'notes.txt', undefined, signal()))
    expect(failure.code).toBe('workspace-file/not-directory')
    expect(failure.details).toMatchObject({ path: 'notes.txt', kind: 'file' })
  })

  it('reports a missing path as not found', async () => {
    const failure = await failureOf(endpoint().list(harness.scope, 'nope', undefined, signal()))
    expect(failure.code).toBe('workspace-file/not-found')
  })

  it('refuses an empty path as a bad request', async () => {
    const failure = await failureOf(endpoint().list(harness.scope, '', undefined, signal()))
    expect(failure.code).toBe('gateway/bad-request')
  })
})

describe('workspaceFiles.list — kept remote listings and mutation invalidation', () => {
  it('forwards fresh/stale/fetchedAt/offline for remote workspaces and invalidates on mutations', async () => {
    const sshLoc = { kind: 'ssh' as const, profileId: 'p1' }
    const invalidateDirectory = vi.fn()
    const listDirectory = vi.fn(async (_loc, targetPath: string | undefined, opts?: { fresh?: boolean }) => ({
      path: targetPath ?? '/srv/repo',
      home: '/srv/repo',
      platform: 'linux' as const,
      entries: [
        { name: 'pkg', type: 'directory' as const, path: '/srv/repo/pkg' },
        { name: 'README.md', type: 'file' as const, path: '/srv/repo/README.md', size: 128 },
      ],
      truncated: false,
      stale: opts?.fresh !== true,
      fetchedAt: 1_720_000_000_000,
      ...(opts?.fresh !== true ? { offline: true } : {}),
    }))
    harness.ctx.provide('workspaceRegistry', {
      list: () => [{
        id: 'ws-remote' as never,
        path: '/srv/repo',
        location: sshLoc,
        sessionIds: [harness.scope.sessionId],
      }],
    } as never)
    harness.ctx.provide('workspaceLocationResolver', {
      resolve: async () => { throw new Error('kept listing must not lease or resolve inline') },
      listDirectory,
      invalidateDirectory,
    })

    const wf = endpoint()
    const remoteScope = { sessionId: harness.scope.sessionId, workspaceRoot: '/srv/repo' }

    // Outside-workspace traversal is rejected lexically with zero resolver calls.
    const escaped = await failureOf(wf.list(remoteScope, '../etc', undefined, signal()))
    expect(escaped.code).toBe('workspace-file/outside-workspace')
    expect(listDirectory).not.toHaveBeenCalled()

    const cached = await wf.list(remoteScope, '.', undefined, signal())
    expect(cached).toEqual({
      path: '',
      entries: [
        { name: 'pkg', type: 'directory' },
        { name: 'README.md', type: 'file', size: 128 },
      ],
      truncated: false,
      stale: true,
      fetchedAt: 1_720_000_000_000,
      offline: true,
    })

    const fresh = await wf.list(remoteScope, 'pkg', { fresh: true }, signal())
    expect(fresh).toMatchObject({ path: 'pkg', stale: false, fetchedAt: 1_720_000_000_000 })
    expect(fresh.offline).toBeUndefined()
  })

  it('invalidates workspaceLocationResolver directory cache on local writeFile, createDirectory, renameEntry, uploadBytes, and deleteEntry', async () => {
    const invalidateDirectory = vi.fn()
    harness.ctx.provide('workspaceLocationResolver', {
      resolve: async () => ({ fs: harness.ctx.fs, platform: process.platform, defaultRootPath: workspace }),
      invalidateDirectory,
    })
    const wf = endpoint()
    await wf.createDirectory(harness.scope, 'sub', {}, signal())
    await wf.writeFile(harness.scope, 'sub/a.txt', 'hello', {}, signal())
    await wf.renameEntry(harness.scope, 'sub/a.txt', 'sub/b.txt', {}, signal())
    await wf.uploadBytes(harness.scope, 'sub/raw.bin', { base64: Buffer.from('ok').toString('base64') }, signal())
    await wf.deleteEntry(harness.scope, 'sub/b.txt', {}, signal())
    expect(invalidateDirectory).toHaveBeenCalledTimes(5)
  })
})
