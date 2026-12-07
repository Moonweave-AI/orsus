import { afterEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import DataTree from '@moonweaveai/cantilune-data-tree'
import type { DataAccess, DataObject, DataResult, DataTarget } from '@moonweaveai/cantilune-data-tree'
import { FilesAdapter } from '../src/adapter.ts'
import { fileDomainSpec } from '../src/spec.ts'
import type { Config } from '../src/index.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

function value<T>(result: DataResult<T>): T { if (result.status !== 'resolved') throw new Error(JSON.stringify(result)); return result.value }
const reference = (target: DataTarget) => ({ target, selection: { mode: 'current' as const } })
async function fixture(overrides: Partial<Config> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'data-files-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const project = join(directory, 'project'); await mkdir(project)
  const ctx = new Context()
  const backend = new JsonStorageBackend(join(directory, 'storage'))
  cleanup.push(() => backend.close())
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.provide('storageDomain', facility)
  ctx.storage.mount('domain', facility)
  cleanup.push(() => facility.closeAll())
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Files', 'workspace')
  const mount = await ctx.spaceRegistry.attachMount(space.id, 'workspace', 'Project', null, hostname())
  ctx.provide('workspaceRegistry', { get: () => ({ path: project }) })
  const config: Config = { maxIndexBytes: 1024 * 1024, maxDirectoryEntries: 1000, maxListEntries: 100, maxReadBytes: 1024,
    maxRetainedFileBytes: 1024, maxRetainedBytes: 4096,
    maxObjects: 1000, maxVersions: 1000, maxReceipts: 100, ...overrides }
  let domain = await facility.open(fileDomainSpec)
  let adapter = new FilesAdapter(ctx, config, domain)
  cleanup.push(() => adapter.close())
  const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'files', scopeId: mount.id }] }
  const root: DataTarget = { sourceKind: 'files', scopeId: mount.id, objectId: 'root' }
  const children = async (target = root) => value(await adapter.list(access, target, { limit: 100 })).items
  const stat = async (target: DataTarget) => value(await adapter.stat(access, reference(target)))
  return { ctx, project, access, root, children, stat, get adapter() { return adapter }, get domain() { return domain }, async reopen() {
    await adapter.close(); domain = await facility.open(fileDomainSpec); adapter = new FilesAdapter(ctx, config, domain); return adapter
  } }
}

it('preserves descendant identities across system directory renames and restores retained bytes', async () => {
  const f = await fixture()
  await mkdir(join(f.project, 'src'))
  await writeFile(join(f.project, 'src', 'model.txt'), 'version one')
  const directory = (await f.children())[0]!
  const file = (await f.children(directory.target))[0]!
  const retained = value(await f.adapter.retain(f.access, reference(file.target)))
  expect(retained.version.retention).toBe('retained')
  const moved = await f.adapter.apply(f.access, { operationId: 'rename', type: 'rename', target: directory.target,
    expectedVersion: (await f.stat(directory.target)).version.versionId, name: 'renamed' }, 'move-directory')
  expect(moved.status).toBe('complete')
  const after = (await f.children(directory.target))[0]!
  expect(after.target).toEqual(file.target)
  expect(after.path).toBe('renamed/model.txt')
  const edited = await f.adapter.apply(f.access, { operationId: 'edit', type: 'edit', target: after.target,
    expectedVersion: after.version.versionId, content: 'version two' }, 'edit-file')
  expect(edited.status).toBe('complete')
  const pinned = value(await f.adapter.read(f.access, { target: file.target,
    selection: { mode: 'pinned', versionId: retained.version.versionId } }, { offset: 0, maxBytes: 1024 }))
  expect(Buffer.from(pinned.content, pinned.encoding === 'base64' ? 'base64' : 'utf8').toString()).toBe('version one')
  const restored = await f.adapter.apply(f.access, { operationId: 'restore', type: 'restore', target: file.target,
    expectedVersion: edited.object!.version.versionId, restoreVersionId: retained.version.versionId }, 'restore-file')
  expect(restored.status).toBe('complete')
  expect(await readFile(join(f.project, 'renamed', 'model.txt'), 'utf8')).toBe('version one')
  await f.reopen()
  expect((await f.stat(file.target)).target).toEqual(file.target)
})

it('reconciles complete mutation retries without replay and keeps source observations metadata-only', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'sample.txt'), 'original')
  const file = (await f.children())[0]!
  const operation = { operationId: 'rename', type: 'rename' as const, target: file.target, expectedVersion: file.version.versionId, name: 'next.txt' }
  expect((await f.adapter.apply(f.access, operation, 'once')).status).toBe('complete')
  await f.reopen()
  expect((await f.adapter.apply(f.access, operation, 'once')).status).toBe('complete')
  expect((await f.adapter.apply(f.access, { ...operation, name: 'different.txt' }, 'once')).failure?.status).toBe('conflict')
  await writeFile(join(f.project, 'next.txt'), 'external change')
  const history = value(await f.adapter.history(f.access, file.target, { limit: 100 }))
  expect(history.items.find(item => item.versionId === file.version.versionId)).toMatchObject({ retention: 'observed', availability: 'metadata-only' })
  expect((await f.adapter.read(f.access, { target: file.target, selection: { mode: 'pinned', versionId: file.version.versionId } }, { offset: 0, maxBytes: 100 })).status).not.toBe('resolved')
})

it('returns new observed identities for unpaired external renames and reconciles lost delete events', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'first.txt'), 'same bytes')
  const first = (await f.children())[0]!
  await rename(join(f.project, 'first.txt'), join(f.project, 'second.txt'))
  const second = (await f.children())[0]!
  expect(second.target.objectId).not.toBe(first.target.objectId)
  expect(second.identityConfidence).toBe('observed')
  expect(value(await f.adapter.stat(f.access, reference(first.target))).deleted).toBe(true)
})

it('trashes a directory reversibly and rechecks current authorization for retained content', async () => {
  const f = await fixture()
  await mkdir(join(f.project, 'folder')); await writeFile(join(f.project, 'folder', 'a.txt'), 'saved')
  const directory = (await f.children())[0]!
  const file = (await f.children(directory.target))[0]!
  value(await f.adapter.retain(f.access, reference(file.target)))
  const trashed = await f.adapter.apply(f.access, { operationId: 'trash', type: 'delete', target: directory.target,
    expectedVersion: directory.version.versionId }, 'trash')
  expect(trashed.status).toBe('complete')
  expect(await f.children()).toEqual([])
  const restored = await f.adapter.apply(f.access, { operationId: 'restore', type: 'restore', target: directory.target,
    expectedVersion: trashed.object!.version.versionId }, 'restore')
  expect(restored.status).toBe('complete')
  expect(await readFile(join(f.project, 'folder', 'a.txt'), 'utf8')).toBe('saved')
  expect((await f.children(directory.target))[0]!.target).toEqual(file.target)
  expect((await f.adapter.read({ ...f.access, authorize: async () => false }, reference(file.target), { offset: 0, maxBytes: 100 })).status).not.toBe('resolved')
})

it.skipIf(process.platform === 'win32')('never follows linked directory entries or final symlinks', async () => {
  const f = await fixture()
  const outside = join(f.project, '..', 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.txt'), 'secret')
  await symlink(outside, join(f.project, 'linked'))
  await symlink(join(outside, 'secret.txt'), join(f.project, 'linked.txt'))
  const links = await f.children()
  expect(links.every(item => item.kind === 'link')).toBe(true)
  for (const link of links) {
    expect((await f.adapter.read(f.access, reference(link.target), { offset: 0, maxBytes: 100 })).status).not.toBe('resolved')
    expect((await f.adapter.list(f.access, link.target, { limit: 100 })).status).not.toBe('resolved')
  }
})

it('refuses to create, edit, move, or delete Git metadata', async () => {
  const f = await fixture()
  await mkdir(join(f.project, '.git')); await writeFile(join(f.project, '.git', 'config'), 'original')
  await writeFile(join(f.project, 'plain.txt'), 'plain')
  const children = await f.children()
  const metadata = children.find(item => item.path === '.git')!
  const plain = children.find(item => item.path === 'plain.txt')!
  const config = (await f.children(metadata.target))[0]!
  const root = await f.stat(f.root)
  const attempts = [
    { operationId: 'edit', type: 'edit' as const, target: config.target, expectedVersion: config.version.versionId, content: 'changed' },
    { operationId: 'delete', type: 'delete' as const, target: metadata.target,
      expectedVersion: (await f.stat(metadata.target)).version.versionId },
    { operationId: 'create', type: 'create' as const, target: f.root, objectKind: 'container' as const,
      expectedVersion: root.version.versionId, name: '.G\u200cit' },
    { operationId: 'rename', type: 'rename' as const, target: plain.target, expectedVersion: plain.version.versionId, name: 'GIT~1' },
  ]
  for (const operation of attempts) {
    const receipt = await f.adapter.apply(f.access, operation, operation.operationId)
    expect(receipt, operation.operationId).toMatchObject({ status: 'failed', failure: { status: 'forbidden' } })
  }
  expect(await readFile(join(f.project, '.git', 'config'), 'utf8')).toBe('original')
  expect(await readFile(join(f.project, 'plain.txt'), 'utf8')).toBe('plain')
})

it('reports bounded retention failure without pretending historical bytes were retained', async () => {
  const f = await fixture({ maxRetainedFileBytes: 3 })
  await writeFile(join(f.project, 'large.txt'), 'four')
  const file: DataObject = (await f.children())[0]!
  expect((await f.adapter.retain(f.access, reference(file.target))).status).toBe('unsupported')
  expect((await f.stat(file.target)).version.retention).toBe('source')
})

it('recovers the published bytes after metadata failure without replaying the source write', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'a.txt'), 'before')
  const file = (await f.children())[0]!
  const persist = f.domain.global.set.bind(f.domain.global)
  let rejected = false
  f.domain.global.set = async (state) => {
    if (!rejected && state.intents.some(intent => intent.state === 'complete')) { rejected = true; throw new Error('selected metadata failure') }
    await persist(state)
  }
  const operation = { operationId: 'edit', type: 'edit' as const, target: file.target, expectedVersion: file.version.versionId, content: 'after' }
  expect((await f.adapter.apply(f.access, operation, 'crash-window')).status).toBe('unknown_outcome')
  expect(await readFile(join(f.project, 'a.txt'), 'utf8')).toBe('after')
  await f.reopen()
  expect((await f.adapter.reconcile(f.access, operation, 'crash-window')).status).toBe('complete')
  await writeFile(join(f.project, 'a.txt'), 'later external edit')
  expect((await f.adapter.apply(f.access, operation, 'crash-window')).status).toBe('complete')
  expect(await readFile(join(f.project, 'a.txt'), 'utf8')).toBe('later external edit')
})

it('keeps binary snapshot evidence exact after a later source overwrite', async () => {
  const f = await fixture()
  const original = Buffer.from([0, 255, 1, 128, 3])
  await writeFile(join(f.project, 'binary.dat'), original)
  const file = (await f.children())[0]!
  await f.ctx.plugin(DataTree)
  const remove = f.ctx.dataTree.register(f.adapter)
  cleanup.push(remove)
  const snapshot = value(await f.ctx.dataTree.snapshot(f.access, { roots: [file.target], maxEntries: 10,
    maxBytes: 10000, retainContent: true, requireVerified: true }))
  expect(snapshot.recoverability).toBe('complete')
  await writeFile(join(f.project, 'binary.dat'), Buffer.from([99]))
  const evidence = value(await f.ctx.dataTree.getSnapshot(f.access, snapshot.snapshotId))
  expect(Buffer.from(evidence.entries[0]!.content!.content, 'base64')).toEqual(original)
  const retained = value(await f.adapter.read(f.access, evidence.entries[0]!.reference, { offset: 0, maxBytes: 100 }))
  expect(Buffer.from(retained.content, 'base64')).toEqual(original)
})

it('creates directories and files with exact versions and captures a complete paginated subtree', async () => {
  const f = await fixture({ maxListEntries: 1 })
  const root = await f.stat(f.root)
  const directory = await f.adapter.apply(f.access, { operationId: 'directory', type: 'create', target: f.root,
    objectKind: 'container', expectedVersion: root.version.versionId, name: 'folder' }, 'create-directory')
  expect(directory.status).toBe('complete')
  const created = await f.adapter.apply(f.access, { operationId: 'file', type: 'create', target: directory.object!.target,
    objectKind: 'file', expectedVersion: directory.object!.version.versionId, name: 'first.bin',
    content: 'AP8B', encoding: 'base64' }, 'create-file')
  expect(created.status).toBe('complete')
  await writeFile(join(f.project, 'folder', 'second.txt'), 'another')
  await f.ctx.plugin(DataTree, { maxPageSize: 1 })
  const remove = f.ctx.dataTree.register(f.adapter); cleanup.push(remove)
  const snapshot = value(await f.ctx.dataTree.snapshot(f.access, { roots: [f.root], maxEntries: 10,
    maxBytes: 10000, retainContent: true, requireVerified: true }))
  expect(snapshot.coverage).toBe('complete')
  expect(snapshot.recoverability).toBe('complete')
  expect(snapshot.entries).toHaveLength(4)
  expect(await readFile(join(f.project, 'folder', 'first.bin'))).toEqual(Buffer.from([0, 255, 1]))
})

it('rechecks the live principal and detached mount before serving retained file evidence', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'private.txt'), 'private bytes')
  const file = (await f.children())[0]!
  const retained = value(await f.adapter.retain(f.access, reference(file.target)))
  const pinned = { target: file.target, selection: { mode: 'pinned' as const, versionId: retained.version.versionId } }
  expect((await f.adapter.read({ ...f.access, actorId: 'outsider' }, pinned, { offset: 0, maxBytes: 100 })).status).toBe('forbidden')
  await f.ctx.spaceRegistry.detachMount(f.root.scopeId)
  expect((await f.adapter.read(f.access, pinned, { offset: 0, maxBytes: 100 })).status).toBe('forbidden')
})

it('rejects corrupted retained bytes when the durable domain is loaded', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'checkpoint.txt'), 'complete')
  const file = (await f.children())[0]!
  value(await f.adapter.retain(f.access, reference(file.target)))
  const state = f.domain.global.get()
  expect(fileDomainSpec.global.schema.safeParse({ ...state, versions: state.versions.map(version => version.retained === undefined
    ? version : { ...version, retained: 'Y29ycnVwdGVk' }) }).success).toBe(false)
})

it('returns exact UTF-8 text and preserves byte windows that split multibyte characters', async () => {
  const f = await fixture()
  const text = '\ufeffé🚀\r\n'
  await writeFile(join(f.project, 'unicode.txt'), text)
  const file = (await f.children())[0]!
  const complete = value(await f.adapter.read(f.access, reference(file.target), { offset: 0, maxBytes: 100 }))
  expect(complete.encoding).toBe('utf8')
  expect(complete.content).toBe(text)
  const window = value(await f.adapter.read(f.access, reference(file.target), { offset: 4, maxBytes: 1 }))
  expect(window.encoding).toBe('base64')
  expect(Buffer.from(window.content, 'base64')).toEqual(Buffer.from(text).subarray(4, 5))
})

it('does not substitute retained history for a deleted current source', async () => {
  const f = await fixture()
  await writeFile(join(f.project, 'current.txt'), 'retained history')
  const file = (await f.children())[0]!
  const retained = value(await f.adapter.retain(f.access, reference(file.target)))
  await rm(join(f.project, 'current.txt'))
  expect((await f.adapter.read(f.access, reference(file.target), { offset: 0, maxBytes: 100 })).status).toBe('not_found')
  const historical = value(await f.adapter.read(f.access, { target: file.target,
    selection: { mode: 'pinned', versionId: retained.version.versionId } }, { offset: 0, maxBytes: 100 }))
  expect(historical.content).toBe('retained history')
})

it('rejects malformed binary content before creating a source or mutation intent', async () => {
  const f = await fixture()
  const root = await f.stat(f.root)
  const result = await f.adapter.apply(f.access, { operationId: 'binary', type: 'create', target: f.root,
    expectedVersion: root.version.versionId, name: 'invalid.bin', content: '!!!!', encoding: 'base64' }, 'malformed-bytes')
  expect(result).toMatchObject({ status: 'failed', failure: { status: 'invalid_request' } })
  expect(f.domain.global.get().intents).toEqual([])
  expect(await f.children()).toEqual([])
})

it('bounds the complete serialized file index before publishing an observation', async () => {
  const f = await fixture({ maxIndexBytes: 1 })
  expect((await f.adapter.stat(f.access, reference(f.root))).status).toBe('unsupported')
  expect(f.domain.global.get().identities).toEqual([])
  expect(f.domain.global.get().versions).toEqual([])
})
