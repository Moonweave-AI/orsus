/** Docs and Files Remotes: renames, trash, uploads, access requests, templates, member counts and trash retention. */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import * as Sqlite from '@moonweaveai/orsus-storage-sqlite'
import * as Domain from '@moonweaveai/orsus-storage-domain'
import * as Persistence from '@moonweaveai/orsus-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/orsus-space'
import ProjectGraph from '@moonweaveai/orsus-project-graph'
import DataTree from '@moonweaveai/orsus-data-tree'
import * as DataFiles from '@moonweaveai/orsus-data-files'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import OrsusToolRegistry from '@moonweaveai/orsus-workspace-tools'
import WorkspaceRegistry from '@moonweaveai/orsus-workspace'
import SpaceController, { type Config } from '../src/index.ts'

const faults = vi.hoisted(() => ({ rename: undefined as Error | undefined, platform: undefined as NodeJS.Platform | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (faults.rename !== undefined) throw faults.rename
      await actual.rename(from, to)
    },
  }
})

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: () => faults.platform ?? actual.platform() }
})

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  faults.rename = undefined
  faults.platform = undefined
  vi.restoreAllMocks()
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function boot(config: Config = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orsus-docs-files-'))
  const ctx = new Context()
  resources.push({ ctx, root })
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: join(root, 'space.sqlite'), journalMode: 'wal' })
  await ctx.plugin(Domain, { backend: 'sqlite', routes: {} })
  await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(DataTree)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(DataFiles)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(OrsusToolRegistry)
  await ctx.plugin(SpaceController, { trashSweepIntervalMs: 0, ...config })
  return { root, ctx, space: ctx.spaceRegistry, controller: ctx.spaceController }
}

async function linked(config: Config = {}) {
  const booted = await boot({ projectTrashDirectory: '', ...config })
  const folder = join(booted.root, 'linked')
  await mkdir(join(folder, 'guides'), { recursive: true })
  await writeFile(join(folder, 'guides', 'a.md'), 'alpha')
  const workspace = await booted.ctx.workspaceRegistry.create(folder, 'Linked')
  const { space } = await booted.controller.createSpace({ title: 'Files', mountWorkspaceId: workspace.id })
  const request = { spaceId: space.id, mountId: null as string | null, actorId: 'owner' }
  return { ...booted, folder, request, spaceId: space.id }
}

it('renames a project file, follows it with mounted pages, and announces the old and new paths', async () => {
  const f = await linked()
  const page = await f.space.createPage({ spaceId: f.spaceId, title: 'a', kind: 'content', bodyKind: 'mount-file',
    mediaType: 'text/markdown', text: 'alpha', mountRelativePath: 'guides/a.md', mountId: null })
  const events: unknown[] = []
  f.ctx.on('space/changed', (event) => { if (event.reason === 'project-file-renamed') events.push(event) })
  const moved = await f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/a.md', to: 'guides/b.md' })
  expect(moved).toEqual({ mountId: null, from: 'guides/a.md', to: 'guides/b.md', pagesMoved: 1 })
  expect(events).toEqual([{ spaceId: f.spaceId, reason: 'project-file-renamed', rename: { mountId: null, from: 'guides/a.md', to: 'guides/b.md' } }])
  expect(f.space.getPage(page.page.id)?.mountRelativePath).toBe('guides/b.md')
  expect(await readFile(join(f.folder, 'guides', 'b.md'), 'utf8')).toBe('alpha')
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/a.md', to: 'x.md' })).rejects.toMatchObject({ code: 'space-project/missing' })
  await writeFile(join(f.folder, 'taken.md'), 't')
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/b.md', to: 'taken.md' })).rejects.toMatchObject({ code: 'space-project/exists' })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/b.md', to: 'nowhere/x.md' })).rejects.toMatchObject({ code: 'space-project/missing-parent' })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides', to: 'guides/inner' })).rejects.toMatchObject({ code: 'space-project/into-itself' })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/b.md', to: '../out.md' })).rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/b.md', to: '.git/config' })).rejects.toMatchObject({ code: 'space-project/invalid-path', details: { reason: 'repository-metadata' } })
  await expect(f.controller.renameProjectPath({ ...f.request, actorId: 'stranger', relativePath: 'guides/b.md', to: 'c.md' })).rejects.toMatchObject({ code: 'space-project/forbidden' })
})

it('moves a deleted entry to the configured trash and refuses when none exists', async () => {
  const trash = await mkdtemp(join(tmpdir(), 'orsus-trash-'))
  const f = await linked({ projectTrashDirectory: trash })
  const events: string[] = []
  f.ctx.on('space/changed', (event) => { events.push(event.reason) })
  const deleted = await f.controller.deleteProjectPath({ ...f.request, relativePath: 'guides' })
  expect(events).toContain('project-file-deleted')
  expect(await readFile(join(trash, deleted.trashedAs, 'a.md'), 'utf8')).toBe('alpha')
  expect(await readdir(f.folder)).toEqual([])
  await expect(f.controller.deleteProjectPath({ ...f.request, relativePath: 'guides' })).rejects.toMatchObject({ code: 'space-project/missing' })
  await expect(f.controller.deleteProjectPath({ ...f.request, relativePath: '.git' })).rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await rm(trash, { recursive: true, force: true })
})

it('uploads bytes without replacing an entry and enforces the configured limit', async () => {
  const f = await linked({ maxUploadBytes: 6 })
  const bytes = Buffer.from([0, 1, 2, 255])
  const saved = await f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/blob.bin', data: bytes.toString('base64') })
  expect(saved.byteSize).toBe(4)
  expect([...await readFile(join(f.folder, 'guides', 'blob.bin'))]).toEqual([...bytes])
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/blob.bin', data: 'AAAA' })).rejects.toMatchObject({ code: 'space-project/exists' })
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/big.bin', data: Buffer.alloc(7).toString('base64') }))
    .rejects.toMatchObject({ code: 'space-project/upload-refused', details: { reason: 'too-large', limit: 6 } })
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/huge.bin', data: 'A'.repeat(400) }))
    .rejects.toMatchObject({ code: 'space-project/upload-refused', details: { reason: 'too-large' } })
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/bad.bin', data: 'a!b?' }))
    .rejects.toMatchObject({ code: 'space-project/upload-refused', details: { reason: 'not-base64' } })
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: '.git/x', data: 'AAAA' })).rejects.toMatchObject({ code: 'space-project/invalid-path' })
})

it('lists Spaces with member counts and refuses a duplicate Space name', async () => {
  const { controller, space } = await boot()
  const created = (await controller.createSpace({ title: 'Team' })).space
  await space.setMember(created.id, 'alice', 'owner')
  await space.setMember(created.id, 'bob', 'member')
  expect((controller.listSpaces({ actorId: null })).memberCounts).toEqual({ [created.id]: 2 })
  await expect(controller.createSpace({ title: 'team' })).rejects.toMatchObject({ code: 'space/duplicate-name' })
})

it('purges trash after the configured retention', async () => {
  const { controller, space } = await boot({ trashRetentionDays: 3 })
  const created = (await controller.createSpace({ title: 'Retention' })).space
  const page = await space.createPage({ spaceId: created.id, title: 'Old', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await space.trashPage(page.page.id)
  const at = new Date(space.getPage(page.page.id)!.trashedAt!).getTime()
  const day = 24 * 60 * 60 * 1000
  expect(await controller.sweepTrash({ spaceId: created.id, now: new Date(at + 2 * day).toISOString() })).toEqual({ purged: 0 })
  expect(await controller.sweepTrash({ spaceId: created.id, now: new Date(at + 4 * day).toISOString() })).toEqual({ purged: 1 })
  const second = await space.createPage({ spaceId: created.id, title: 'Newer', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await space.trashPage(second.page.id)
  expect(await controller.sweepTrash({ spaceId: created.id, now: new Date(at).toISOString(), all: true })).toEqual({ purged: 1 })
})

it('runs access requests, templates and block authors through the Remotes', async () => {
  const { controller, space } = await boot()
  const created = (await controller.createSpace({ title: 'Docs' })).space
  for (const [id, role] of [['alice', 'owner'], ['bob', 'member']] as const) await space.setMember(created.id, id, role)
  const page = await space.createPage({ spaceId: created.id, title: 'Plan', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: 'alice' })
  const updated = await controller.updatePage({ pageId: page.page.id, expectedHeadId: page.revision.id, actorId: 'alice', aclMode: 'restrict', template: true })
  expect(updated.page?.template).toBe(true)
  expect((controller.listTemplates({ spaceId: created.id, actorId: 'alice' })).pages.map(row => row.title)).toEqual(['Plan'])
  expect((controller.listTemplates({ spaceId: created.id, actorId: 'bob' })).pages).toEqual([])
  const asked = await controller.requestPageAccess({ spaceId: created.id, pageId: page.page.id, actorId: 'bob', level: 'read', note: 'please' })
  expect(JSON.stringify(asked)).not.toContain('Plan')
  expect((controller.listAccessRequests({ spaceId: created.id, actorId: 'alice' })).requests[0]).toMatchObject({ pageTitle: 'Plan', note: 'please' })
  expect(controller.accessState({ spaceId: created.id, kind: 'page', pageId: page.page.id, actorId: 'bob' }))
    .toEqual({ viewOnly: true, pending: true })
  const withdrawn = await controller.withdrawAccessRequest({ requestId: asked.request.id, actorId: 'bob' })
  expect(withdrawn.request.state).toBe('withdrawn')
  const again = await controller.requestPageAccess({ spaceId: created.id, pageId: page.page.id, actorId: 'bob', level: 'comment' })
  const decided = await controller.decideAccessRequest({ requestId: again.request.id, actorId: 'alice', decision: 'approved', level: 'read' })
  expect(decided.request).toMatchObject({ state: 'approved', grantedLevel: 'read' })
  const decidedAt = await controller.decideAccessRequest({ requestId: (await controller.requestPageAccess({ spaceId: created.id, pageId: page.page.id, actorId: 'bob', level: 'write' })).request.id,
    actorId: 'alice', decision: 'denied' })
  expect(decidedAt.request.state).toBe('denied')
  const sessionAsk = await controller.requestPageAccess({ spaceId: created.id, kind: 'page', pageId: page.page.id, actorId: 'bob', level: 'write' })
  expect(sessionAsk.request.kind).toBe('page')
  const edited = await space.editBlocks(page.page.id, space.getPage(page.page.id)!.headRevisionId, [{ id: 'p', type: 'paragraph', text: 'hello' }], 'alice')
  expect(edited.blocks).toHaveLength(1)
  expect((controller.pageBlockAuthors({ pageId: page.page.id, actorId: 'alice' })).authors).toEqual([{ blockId: 'p', authorId: 'alice', revisionId: edited.id }])
})

it('refuses a base64 upload that decodes past the limit although its encoded length fits the bound', async () => {
  const f = await linked({ maxUploadBytes: 4 })
  await expect(f.controller.uploadProjectFile({ ...f.request, relativePath: 'guides/six.bin', data: Buffer.alloc(6).toString('base64') }))
    .rejects.toMatchObject({ code: 'space-project/upload-refused', details: { reason: 'too-large', limit: 4 } })
})

it('reports a rename across volumes, a failed trash move and a host without a trash', async () => {
  const trash = await mkdtemp(join(tmpdir(), 'orsus-trash-'))
  const f = await linked({ projectTrashDirectory: trash })
  faults.rename = Object.assign(new Error('EXDEV'), { code: 'EXDEV', syscall: 'rename' })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides', to: 'moved' }))
    .rejects.toMatchObject({ code: 'space-project/cross-device' })
  faults.rename = Object.assign(new Error('EIO'), { code: 'EIO', syscall: 'rename' })
  await expect(f.controller.deleteProjectPath({ ...f.request, relativePath: 'guides' }))
    .rejects.toMatchObject({ code: 'space-project/move-failed' })
  await rm(trash, { recursive: true, force: true })

  faults.rename = undefined
  faults.platform = 'win32'
  const bare = await linked()
  await expect(bare.controller.deleteProjectPath({ ...bare.request, relativePath: 'guides' }))
    .rejects.toMatchObject({ code: 'space-project/trash-unavailable' })
})

it('stops a rename or delete when the grant changes the linked folder before the move', async () => {
  const f = await linked({ projectTrashDirectory: await mkdtemp(join(tmpdir(), 'orsus-trash-')) })
  const prototype = Object.getPrototypeOf(f.controller) as { authorizedProjectRoot: (request: object) => string }
  const original = prototype.authorizedProjectRoot
  let calls = 0
  // Each remote resolves the root once up front and once more immediately before the move; the second answer differs.
  vi.spyOn(prototype, 'authorizedProjectRoot').mockImplementation(function (this: unknown, request: object) {
    const root = original.call(this, request)
    calls += 1
    return calls % 2 === 0 ? join(root, 'elsewhere') : root
  })
  await expect(f.controller.renameProjectPath({ ...f.request, relativePath: 'guides/a.md', to: 'guides/b.md' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  await expect(f.controller.deleteProjectPath({ ...f.request, relativePath: 'guides/a.md' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path' })
  expect(await readFile(join(f.folder, 'guides', 'a.md'), 'utf8')).toBe('alpha')
})
