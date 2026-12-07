/** Linked-project saves against the real Data Tree, mounted-file source, SQLite storage, and host files. */
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import * as Sqlite from '@moonweaveai/cantilune-storage-sqlite'
import * as Domain from '@moonweaveai/cantilune-storage-domain'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import ProjectGraph from '@moonweaveai/cantilune-project-graph'
import DataTree, { type DataResult, type DataTarget } from '@moonweaveai/cantilune-data-tree'
import * as DataFiles from '@moonweaveai/cantilune-data-files'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import CantiluneToolRegistry from '@moonweaveai/cantilune-cantilune-tools'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import SpaceController, { type Config } from '../src/index.ts'

const publication = vi.hoisted((): { rename?: (publish: () => Promise<void>) => Promise<void> } => ({}))

// Publication reaches the real filesystem; failure cases decide what happens around the one file replacement.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const rename: typeof actual.rename = async (from, to) => {
    const intercept = String(from).includes('.cantilune-data-stage-') ? publication.rename : undefined
    if (intercept === undefined) await actual.rename(from, to)
    else await intercept(() => actual.rename(from, to))
  }
  return { ...actual, rename }
})

const resources: { ctx: Context; root: string }[] = []
afterEach(async () => {
  delete publication.rename
  vi.restoreAllMocks()
  for (const { ctx, root } of resources.splice(0)) {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

async function boot(options: { config?: Config; files?: Partial<DataFiles.Config> | null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-project-save-'))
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
  // oxlint-disable-next-line typescript/no-misused-spread -- The schema resolves its defaults to a plain object.
  if (options.files !== null) await ctx.plugin(DataFiles, DataFiles.Config({ ...DataFiles.Config(), ...options.files }))
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(CantiluneToolRegistry)
  await ctx.plugin(SpaceController, options.config ?? {})
  const folder = join(root, 'linked')
  await mkdir(join(folder, 'area'), { recursive: true })
  await writeFile(join(folder, 'area', 'notes.md'), 'Initial source')
  const workspace = await ctx.workspaceRegistry.create(folder, 'Linked project')
  const controller = ctx.spaceController
  const { space } = await controller.createSpace({ title: 'Linked saves', mountWorkspaceId: workspace.id })
  const request = { spaceId: space.id, mountId: null as string | null, relativePath: 'area/notes.md', actorId: 'owner' }
  return { root, folder, ctx, controller, space, request }
}

type Fixture = Awaited<ReturnType<typeof boot>>

function value<T>(result: DataResult<T>): T {
  if (result.status !== 'resolved') throw new Error(JSON.stringify(result))
  return result.value
}

/** Walk the mount through the product listing, as the Files workbench does. */
async function listed(f: Fixture, mountId: string, path: string) {
  let target: DataTarget = { sourceKind: 'files', scopeId: mountId, objectId: 'root' }
  const names = path.split('/')
  for (const [index, name] of names.entries()) {
    const entry = value(await f.controller.dataQuery({ target, limit: 100 })).items.find(item => item.name === name)
    if (entry === undefined) throw new Error(`'${path}' is not listed`)
    if (index === names.length - 1) return entry
    target = entry.target
  }
  throw new Error('empty path')
}

const mountOf = (f: Fixture): string => f.ctx.spaceRegistry.snapshot(f.space.id).mounts[0]!.id
const history = async (f: Fixture, target: DataTarget) => value(await f.controller.dataHistory({ target, limit: 100 })).items
const pinnedText = async (f: Fixture, target: DataTarget, versionId: string) =>
  value(await f.controller.dataRead({ reference: { target, selection: { mode: 'pinned', versionId } }, offset: 0, maxBytes: 1024 })).content

async function save(f: Fixture, text: string, request = f.request) {
  const loaded = await f.controller.readProject(request)
  return f.controller.saveProject({ ...request, expectedDigest: loaded.digest, text })
}

it('continues a tracked file identity, history and checkpoint, and receipts the save under its actor', async () => {
  const f = await boot()
  const mountId = mountOf(f)
  const before = await listed(f, mountId, 'area/notes.md')
  const checkpoint = value(await f.controller.dataSnapshot({ spaceId: f.space.id, roots: [before.target],
    maxEntries: 1, maxBytes: 64 * 1024, retainContent: true, requireVerified: false }))
  expect(checkpoint.recoverability).toBe('complete')
  const applied = value(await f.controller.dataApply({ spaceId: f.space.id, requestId: 'earlier-edit', operations: [{
    operationId: 'edit', type: 'edit', target: before.target, expectedVersion: before.version.versionId, content: 'Through dataApply' }] }))
  const earlier = applied.operations[0]!.object!
  const admin = await f.ctx.spaceRegistry.inviteMember(f.space.id, 'owner', 'Admin', 'admin', 'project-password')
  const apply = vi.spyOn(f.ctx.dataTree, 'apply')
  await save(f, 'Saved by the admin', { ...f.request, actorId: admin.principalId })

  const after = await listed(f, mountId, 'area/notes.md')
  expect(after.target).toEqual(before.target)
  expect(after.version.parentVersionId).toBe(earlier.version.versionId)
  expect((await history(f, after.target)).map(item => item.versionId))
    .toEqual([after.version.versionId, earlier.version.versionId, before.version.versionId])
  expect(await pinnedText(f, before.target, before.version.versionId)).toBe('Initial source')
  const receipt = value(await apply.mock.results[0]!.value as Awaited<ReturnType<DataTree['apply']>>)
  expect(receipt).toMatchObject({ actorId: admin.principalId, status: 'complete',
    operations: [{ status: 'complete', resultReference: { target: before.target,
      selection: { mode: 'pinned', versionId: after.version.versionId } } }] })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Saved by the admin')
})

it('starts history at the loaded version of an untracked file and keeps it across later saves', async () => {
  const f = await boot()
  const request = { ...f.request, relativePath: 'area/fresh.md' }
  const created = await f.controller.createProjectFile({ ...request, text: 'Created' })
  await f.controller.saveProject({ ...request, expectedDigest: created.digest, text: 'First' })
  const first = await listed(f, mountOf(f), 'area/fresh.md')
  await save(f, 'Second', request)
  const second = await listed(f, mountOf(f), 'area/fresh.md')
  expect(second.target).toEqual(first.target)
  const versions = await history(f, second.target)
  expect(versions).toHaveLength(3)
  expect(versions.map(item => item.parentVersionId)).toEqual([versions[1]!.versionId, versions[2]!.versionId, undefined])
})

it('records saves in an additional mount and through an in-project link on the linked file', async () => {
  const f = await boot()
  const second = join(f.root, 'second')
  await mkdir(second)
  await writeFile(join(second, 'real.txt'), 'Real')
  await symlink(join(second, 'real.txt'), join(second, 'alias.txt'))
  const workspace = await f.ctx.workspaceRegistry.create(second, 'Second project')
  const mount = await f.ctx.spaceRegistry.attachMount(f.space.id, workspace.id, 'Second', null, hostname())
  const before = await listed(f, mount.id, 'real.txt')
  await save(f, 'Through the link', { ...f.request, mountId: mount.id, relativePath: 'alias.txt' })
  const after = await listed(f, mount.id, 'real.txt')
  expect(after.target).toEqual(before.target)
  expect(after.version.parentVersionId).toBe(before.version.versionId)
  expect((await lstat(join(second, 'alias.txt'))).isSymbolicLink()).toBe(true)
  expect(await readFile(join(second, 'real.txt'), 'utf8')).toBe('Through the link')
})

it('saves text above the wire receipt budget up to the project editing limit', async () => {
  const f = await boot()
  const text = '\n'.repeat(1_400_000)
  await expect(save(f, text)).resolves.toMatchObject({ byteSize: text.length })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe(text)
})

it.each(['before the digest check', 'after the digest check'])('reports a disk change %s as a conflict without a revision', async (when) => {
  const f = await boot()
  const loaded = await f.controller.readProject(f.request)
  const before = await listed(f, mountOf(f), 'area/notes.md')
  const external = () => writeFile(join(f.folder, 'area', 'notes.md'), 'External editor change')
  if (when === 'before the digest check') await external()
  else {
    const apply = f.ctx.dataTree.apply.bind(f.ctx.dataTree)
    vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async (...args) => { await external(); return apply(...args) })
  }
  await expect(f.controller.saveProject({ ...f.request, expectedDigest: loaded.digest, text: 'Draft' }))
    .rejects.toMatchObject({ code: 'space-project/conflict', details: { expectedDigest: loaded.digest } })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('External editor change')
  const current = await listed(f, mountOf(f), 'area/notes.md')
  expect(current.target).toEqual(before.target)
  for (const version of await history(f, current.target)) expect(version.digest).toBeUndefined()
})

it('refuses a save whose access is revoked before publication', async () => {
  const f = await boot()
  const admin = await f.ctx.spaceRegistry.inviteMember(f.space.id, 'owner', 'Admin', 'admin', 'project-password')
  const request = { ...f.request, actorId: admin.principalId }
  const loaded = await f.controller.readProject(request)
  const apply = f.ctx.dataTree.apply.bind(f.ctx.dataTree)
  vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async (...args) => {
    await f.ctx.spaceRegistry.removeMember(f.space.id, 'owner', admin.principalId)
    return apply(...args)
  })
  await expect(f.controller.saveProject({ ...request, expectedDigest: loaded.digest, text: 'Denied' }))
    .rejects.toMatchObject({ code: 'space-project/forbidden' })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
})

it('writes nothing and says so without a mounted-file source or with an exhausted file index', async () => {
  const unmanaged = await boot({ files: null })
  await expect(save(unmanaged, 'Unrecorded')).rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'absent' } })
  expect(await readFile(join(unmanaged.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  const full = await boot({ files: { maxReceipts: 1 } })
  await save(full, 'Recorded')
  await expect(save(full, 'Over budget')).rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'absent' } })
  expect(await readFile(join(full.folder, 'area', 'notes.md'), 'utf8')).toBe('Recorded')
})

it('reconciles a publication that reports failure after replacing the file, keeping one history', async () => {
  const f = await boot()
  const before = await listed(f, mountOf(f), 'area/notes.md')
  publication.rename = async (publish) => { await publish(); throw new Error('lost acknowledgement') }
  await expect(save(f, 'Published')).resolves.toMatchObject({ byteSize: 9 })
  const after = await listed(f, mountOf(f), 'area/notes.md')
  expect(after.target).toEqual(before.target)
  expect(after.version.parentVersionId).toBe(before.version.versionId)
})

it('reports an unestablished publication as unknown and a replaced-again file as unknown', async () => {
  const f = await boot()
  vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
  publication.rename = () => Promise.reject(new Error('rename failed'))
  await expect(save(f, 'Draft')).rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'unknown' } })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  publication.rename = async (publish) => {
    await publish()
    await writeFile(join(f.folder, 'area', 'notes.md'), 'Replaced again')
    throw new Error('lost acknowledgement')
  }
  await expect(save(f, 'Draft')).rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'unknown' } })
})

it('says the file holds the text when its history entry is not confirmed', async () => {
  const f = await boot()
  const log = vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
  publication.rename = async (publish) => { await publish() }
  const apply = f.ctx.dataTree.apply.bind(f.ctx.dataTree)
  vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async (...args) => {
    await apply(...args)
    throw new Error('receipt unavailable')
  })
  await expect(save(f, 'Landed')).rejects.toMatchObject({ code: 'space-project/save-failed',
    message: expect.stringContaining('file holds your text') as string, details: { outcome: 'unknown' } })
  expect(log).toHaveBeenCalled()
})

it('names repository metadata when refusing to create inside it', async () => {
  const f = await boot()
  await expect(f.controller.createProjectFile({ ...f.request, relativePath: '.git/config', text: 'x' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path', details: { relativePath: '.git/config', reason: 'repository-metadata' } })
})

it.each(['saveMount', 'restore'] as const)('continues the file identity and history through %s', async (operation) => {
  const f = await boot()
  const adopted = await f.controller.adopt({ spaceId: f.space.id, relativePath: f.request.relativePath, title: 'Notes', actorId: 'owner' })
  const page = { pageId: adopted.page.id, actorId: 'owner' }
  let head = adopted.revision.id
  if (operation === 'restore') {
    const saved = await f.controller.saveMount({ ...page, expectedHeadId: head, text: 'Page edit' })
    head = saved.revision!.id
  }
  const before = await listed(f, mountOf(f), 'area/notes.md')
  if (operation === 'saveMount') await f.controller.saveMount({ ...page, expectedHeadId: head, text: 'Page edit' })
  else await f.controller.restore({ ...page, expectedHeadId: head, revisionId: adopted.revision.id })
  const after = await listed(f, mountOf(f), 'area/notes.md')
  expect(after.target).toEqual(before.target)
  expect(after.version.parentVersionId).toBe(before.version.versionId)
})

async function memberPage(f: Fixture) {
  const member = await f.ctx.spaceRegistry.inviteMember(f.space.id, 'owner', 'Member', 'member', 'project-password')
  const adopted = await f.controller.adopt({ spaceId: f.space.id, relativePath: f.request.relativePath, title: 'Notes', actorId: 'owner' })
  const grant = { pageId: adopted.page.id, granteePrincipalId: member.principalId, actions: ['read', 'write'] as const,
    expiresAt: null, actorId: 'owner' }
  const previewId = await f.ctx.spaceRegistry.share({ ...grant, previewId: null })
  if (previewId !== null) await f.ctx.spaceRegistry.share({ ...grant, previewId })
  return { actorId: member.principalId, pageId: adopted.page.id, expectedHeadId: adopted.revision.id }
}

it('receipts a page-granted member save under the member without granting linked-project access', async () => {
  const f = await boot()
  const page = await memberPage(f)
  const before = await listed(f, mountOf(f), 'area/notes.md')
  const apply = vi.spyOn(f.ctx.dataTree, 'apply')
  await f.controller.saveMount({ ...page, text: 'Member edit' })
  const receipt = value(await apply.mock.results[0]!.value as Awaited<ReturnType<DataTree['apply']>>)
  expect(receipt).toMatchObject({ actorId: page.actorId, status: 'complete' })
  expect((await listed(f, mountOf(f), 'area/notes.md')).target).toEqual(before.target)
  const access = apply.mock.calls[0]![0]
  const other: DataTarget = { ...before.target, objectId: 'root' }
  expect(await f.ctx.dataTree.apply(access, { requestId: 'beyond-the-page', operations: [{ operationId: 'create', type: 'create',
    target: other, name: 'extra.txt', content: 'x' }] })).toMatchObject({ status: 'forbidden' })
  await expect(f.controller.readProject({ ...f.request, actorId: page.actorId })).rejects.toMatchObject({ code: 'space-project/forbidden' })
})

it('writes nothing when the page grant is revoked or the disk changes before publication', async () => {
  const f = await boot()
  const page = await memberPage(f)
  const apply = f.ctx.dataTree.apply.bind(f.ctx.dataTree)
  const spy = vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async (...args) => {
    await writeFile(join(f.folder, 'area', 'notes.md'), 'External editor change')
    return apply(...args)
  })
  await expect(f.controller.saveMount({ ...page, text: 'Draft' })).rejects.toMatchObject({ name: 'SpaceRevisionConflictError' })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('External editor change')
  await writeFile(join(f.folder, 'area', 'notes.md'), 'Initial source')
  spy.mockImplementationOnce(async (...args) => {
    await f.ctx.spaceRegistry.removeMember(f.space.id, 'owner', page.actorId)
    return apply(...args)
  })
  await expect(f.controller.saveMount({ ...page, text: 'Denied' })).rejects.toMatchObject({ code: 'page/forbidden' })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  expect(f.ctx.spaceRegistry.listRevisions(page.pageId)).toHaveLength(1)
})

it.each(['unknown', 'absent'] as const)('keeps the page head when a mounted save outcome is %s', async (outcome) => {
  const f = await boot(outcome === 'absent' ? { files: null } : {})
  const page = await memberPage(f)
  vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
  publication.rename = () => Promise.reject(new Error('rename failed'))
  await expect(f.controller.saveMount({ ...page, text: 'Draft' }))
    .rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome } })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  expect(f.ctx.spaceRegistry.listRevisions(page.pageId)).toHaveLength(1)
})

/** Run `during` after the save has prepared its access and before the Data Tree applies the change. */
function duringApply(f: Fixture, during: (access: Parameters<DataTree['apply']>[0]) => Promise<void> | void) {
  const apply = f.ctx.dataTree.apply.bind(f.ctx.dataTree)
  return vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async (...args) => { await during(args[0]); return apply(...args) })
}

/** Make the host resolve the linked workspace to another directory from now on. */
function relinkWorkspace(f: Fixture) {
  const get = f.ctx.workspaceRegistry.get.bind(f.ctx.workspaceRegistry)
  return vi.spyOn(f.ctx.workspaceRegistry, 'get').mockImplementation((id) => {
    const workspace = get(id)
    return workspace === undefined ? undefined : { ...workspace, path: join(f.root, 'relinked') }
  })
}

it('denies the publication once the linked root differs from the one the save started with', async () => {
  const f = await boot()
  const seen: unknown[] = []
  const target: DataTarget = { sourceKind: 'files', scopeId: 'mount', objectId: 'root' }
  duringApply(f, async (access) => {
    const relinked = relinkWorkspace(f)
    seen.push(await access.authorize?.(target, 'write'))
    expect(() => access.authorizeSync?.(target, 'write')).toThrow('The linked project changed while saving.')
    relinked.mockRestore()
    seen.push(await access.authorize?.(target, 'write'))
  })
  await save(f, 'Saved')
  expect(seen).toEqual([false, true])
})

it('reports the save as absent when the record is refused and the file can no longer be read', async () => {
  const f = await boot()
  const loaded = await f.controller.readProject(f.request)
  vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async () => {
    await rm(join(f.folder, 'area', 'notes.md'))
    return { status: 'unavailable', message: 'The source is offline.' } as never
  })
  await expect(f.controller.saveProject({ ...f.request, expectedDigest: loaded.digest, text: 'Draft' }))
    .rejects.toMatchObject({ code: 'space-project/save-failed', message: expect.stringContaining('The source is offline.') as string,
      details: { outcome: 'absent' } })
})

it('reports an unknown outcome when the file already holds the text of a refused record', async () => {
  const f = await boot()
  const log = vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
  const loaded = await f.controller.readProject(f.request)
  const failure = { status: 'unavailable', message: 'The source is offline.' }
  vi.spyOn(f.ctx.dataTree, 'apply').mockImplementationOnce(async () => {
    await writeFile(join(f.folder, 'area', 'notes.md'), 'Landed')
    return failure as never
  })
  await expect(f.controller.saveProject({ ...f.request, expectedDigest: loaded.digest, text: 'Landed' }))
    .rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'unknown' } })
  expect(log).toHaveBeenCalledWith(expect.stringContaining('could not confirm the save'), failure)
})

it.each(['the retried receipt cannot be read', 'the operation stays unresolved'])(
  'keeps the outcome unknown when %s', async (when) => {
    const f = await boot()
    const log = vi.spyOn(f.ctx.logger, 'error').mockImplementation(() => {})
    const loaded = await f.controller.readProject(f.request)
    const pending = { status: 'resolved', value: { status: 'unknown_outcome', operations: [{ status: 'unknown_outcome' }] } }
    const offline = { status: 'unavailable', message: 'The receipt store is offline.' }
    const apply = vi.spyOn(f.ctx.dataTree, 'apply').mockResolvedValueOnce(pending as never)
      .mockResolvedValueOnce((when === 'the operation stays unresolved' ? pending : offline) as never)
    await expect(f.controller.saveProject({ ...f.request, expectedDigest: loaded.digest, text: 'Draft' }))
      .rejects.toMatchObject({ code: 'space-project/save-failed', details: { outcome: 'unknown' } })
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply.mock.calls[1]![1]).toEqual(apply.mock.calls[0]![1])
    expect(log).toHaveBeenCalledWith(expect.any(String), when === 'the operation stays unresolved' ? 'unknown_outcome' : offline)
  })

it('refuses a mounted save whose path resolves elsewhere before publication', async () => {
  const f = await boot()
  const page = await memberPage(f)
  await mkdir(join(f.root, 'relinked', 'area'), { recursive: true })
  await writeFile(join(f.root, 'relinked', 'area', 'notes.md'), 'Other project')
  const append = f.ctx.spaceRegistry.appendRevision.bind(f.ctx.spaceRegistry)
  vi.spyOn(f.ctx.spaceRegistry, 'appendRevision').mockImplementationOnce((...args) => {
    relinkWorkspace(f)
    return append(...args)
  })
  await expect(f.controller.saveMount({ ...page, text: 'Draft' }))
    .rejects.toMatchObject({ code: 'space-project/invalid-path', details: { relativePath: 'area/notes.md' } })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  expect(await readFile(join(f.root, 'relinked', 'area', 'notes.md'), 'utf8')).toBe('Other project')
})

it('publishes over a mounted page whose head recorded no file digest, through restore and save', async () => {
  const f = await boot()
  const mount = f.ctx.spaceRegistry.snapshot(f.space.id).mounts[0]!
  const created = await f.ctx.spaceRegistry.createPage({ spaceId: f.space.id, title: 'Notes', kind: 'content',
    bodyKind: 'mount-file', mediaType: 'text/markdown', mountId: mount.id, mountRelativePath: f.request.relativePath,
    text: 'Retained text' })
  expect(created.revision.digest).toBeNull()
  const page = { pageId: created.page.id, actorId: 'owner' }
  const undigested = await f.ctx.spaceRegistry.appendRevision(page.pageId, created.revision.id, { text: 'Unrecorded edit' })
  // Neither head has a digest to compare with the disk, so both publications continue from the file as it is.
  const restored = await f.controller.restore({ ...page, expectedHeadId: undigested.id, revisionId: created.revision.id })
  expect(restored.revision).not.toBeNull()
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Retained text')
  const next = await f.ctx.spaceRegistry.appendRevision(page.pageId, restored.revision!.id, { text: 'Second unrecorded edit' })
  await f.controller.saveMount({ ...page, expectedHeadId: next.id, text: 'Page edit' })
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Page edit')
})

it('removes the mounted original only after the person confirms', async () => {
  const f = await boot()
  const adopted = await f.controller.adopt({ spaceId: f.space.id, relativePath: f.request.relativePath, title: 'Notes', actorId: 'owner' })
  const request = { pageId: adopted.page.id, actorId: 'owner' }
  const { previewId } = await f.controller.deleteOriginal({ ...request, previewId: null })
  expect(previewId).not.toBeNull()
  expect(await readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).toBe('Initial source')
  await expect(f.controller.deleteOriginal({ ...request, previewId })).resolves.toEqual({ previewId: null })
  await expect(readFile(join(f.folder, 'area', 'notes.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})
