/** Project buffers use the production controller and SQLite with real source files. */
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import * as DataFiles from '@moonweaveai/dsh-data-files'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { SpaceScreenStore } from '../src/client/store.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-project-buffers-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  const host = await api()
  cleanups.push(() => host.dispose())
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Linked source')
  await writeFile(join(directory, 'first.txt'), 'First source')
  await writeFile(join(directory, 'second.txt'), 'Second source')
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Project workbench')
  const spaceId = store.getSnapshot().spaceId!
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Linked source' })
  if (!attached.ok) throw new Error(attached.error.message)
  const mountId = attached.value.mount.id
  const scope = projectScope(spaceId, 'owner')
  const first = projectTabKey(mountId, 'first.txt')
  const second = projectTabKey(mountId, 'second.txt')
  const state = () => store.getSnapshot().projectWorkspaces?.[scope]
  return { host, store, directory, spaceId, mountId, first, second, state }
}

async function dataFixture() {
  const result = await fixture()
  await result.host.ctx.plugin(DataFiles, new DataFiles.Config())
  const access = { actorId: 'owner', scopes: [{ sourceKind: 'files', scopeId: result.mountId }] }
  const tree = result.host.ctx.dataTree
  result.host.api.dataQuery = async request => ({ ok: true, value: await tree.query(access, request.target, request) })
  result.host.api.dataRead = async request => ({ ok: true, value: await tree.read(access, request.reference, request) })
  result.host.api.dataHistory = async request => ({ ok: true, value: await tree.history(access, request.target, request) })
  result.host.api.dataSnapshot = async request => ({ ok: true, value: await tree.snapshot(access, request) })
  result.host.api.dataApply = async request => ({ ok: true, value: await tree.apply(access, request) })
  await result.store.refresh()
  return result
}

it('opens authorized source, document, media and unknown files without a narrower Data Tree preview cutoff', async () => {
  const f = await dataFixture()
  const files = [
    ['script.sh', Buffer.from('#!/bin/sh\necho source-only\n'), 'text'],
    ['notes.custom', Buffer.from('Unknown extension, readable text.\n'), 'text'],
    ['document.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]), 'bytes'],
    ['recording.mp3', Buffer.from([0x49, 0x44, 0x33, 0, 1]), 'bytes'],
    ['opaque.custom', Buffer.from([0, 0xff, 0x80, 1]), 'bytes'],
    ['larger.mp4', Buffer.alloc(1_100_000, 0), 'bytes'],
  ] as const
  for (const [name, bytes] of files) await writeFile(join(f.directory, name), bytes)
  await f.store.projects.browseProject(f.mountId)
  for (const [name, bytes, kind] of files) {
    await f.store.projects.openProjectFile(f.mountId, name)
    const tab = f.state()?.tabs[projectTabKey(f.mountId, name)]
    expect(tab?.body.kind).toBe(kind)
    if (tab?.body.kind === 'bytes') expect(Buffer.from(tab.body.data, 'base64')).toEqual(bytes)
    else if (tab?.body.kind === 'text') expect(tab.body.text).toBe(bytes.toString('utf8'))
  }
}, 60_000)

it.each([
  { name: 'text', original: Buffer.from('Exact earlier text'),
    body: { kind: 'text', text: 'Exact earlier text' }, writable: true },
  { name: 'binary', original: Buffer.from([0xff, 0x80, 0x01]),
    body: { kind: 'bytes', data: '/4AB' }, writable: false },
  { name: 'truncated', original: Buffer.alloc(1024 * 1024 + 1, 0x61),
    body: { kind: 'unavailable', reason: 'too-large' }, writable: false },
])('keeps $name tied to the observed version when disk changes between project reads', async ({ original, body, writable }) => {
  const { host, store, directory, mountId, first, state } = await dataFixture()
  const path = join(directory, 'first.txt')
  const replacement = 'Externally updated source'
  await writeFile(path, original)
  await store.projects.browseProject(mountId)
  const read = host.api.dataRead
  if (read === undefined) throw new Error('The Data Tree reader was not registered')
  host.api.dataRead = async (request) => {
    const result = await read(request)
    if (!result.ok || result.value.status !== 'resolved') throw new Error('The original version was not read')
    await writeFile(path, replacement)
    return result
  }
  try { await store.projects.openProjectFile(mountId, 'first.txt') }
  finally { host.api.dataRead = read }
  const digest = createHash('sha256').update(original).digest('hex')
  expect(state()?.tabs[first]).toMatchObject({ body, digest, dataObject: { version: { digest } }, writable })
  expect(await readFile(path, 'utf8')).toBe(replacement)
  if (writable) {
    store.projects.editProjectFile(first, 'Local draft from the earlier version')
    expect(await store.projects.saveProjectFile(first)).toBe(false)
    expect(state()?.tabs[first]).toMatchObject({ draft: 'Local draft from the earlier version', saving: false,
      error: expect.stringContaining('current project object version') })
    expect(await readFile(path, 'utf8')).toBe(replacement)
  }
  await store.projects.discardProjectFile(first)
  const refreshedDigest = createHash('sha256').update(replacement).digest('hex')
  expect(state()?.tabs[first]).toMatchObject({ body: { kind: 'text', text: replacement }, draft: null, error: null,
    digest: refreshedDigest, dataObject: { version: { digest: refreshedDigest } }, writable: true })
})

it('does not open an observed source if the linked mount is detached before presentation', async () => {
  const { host, store, directory, spaceId, mountId, first, state } = await dataFixture()
  await store.projects.browseProject(mountId)
  const read = host.api.dataRead
  if (read === undefined) throw new Error('The Data Tree reader was not registered')
  host.api.dataRead = async (request) => {
    const result = await read(request)
    if (!result.ok || result.value.status !== 'resolved') throw new Error('The authorized version was not read')
    const detached = await host.api.detachMount({ mountId })
    if (!detached.ok) throw new Error(detached.error.message)
    return result
  }
  try { await store.projects.openProjectFile(mountId, 'first.txt') }
  finally { host.api.dataRead = read }
  expect(state()).toMatchObject({ selected: null, tabs: {}, error: 'The linked project is not authorized on this host.' })
  expect(state()?.tabs[first]).toBeUndefined()
  expect(host.space.snapshot(spaceId).mounts.find(mount => mount.id === mountId)?.status).toBe('detached')
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('First source')
})

it('requires project access to adopt a file and confirmation to write it', async () => {
  const { host, store, directory, spaceId } = await fixture()
  const path = join(directory, 'first.txt')
  const member = await host.space.inviteMember(spaceId, 'owner', 'Project reader', 'member', 'reader-fixture-password')
  const reader = new SpaceScreenStore(host.api)
  await reader.selectSpace(spaceId)
  await reader.login('Project reader', 'reader-fixture-password')
  expect(reader.getSnapshot().actorId).toBe(member.principalId)
  await reader.adopt('first.txt')
  expect(reader.getSnapshot()).toMatchObject({ pageId: null, error: 'The linked project is not authorized on this host.' })
  expect(host.space.snapshot(spaceId).pages).toEqual([])

  await store.adopt('first.txt')
  const pageId = store.getSnapshot().pageId
  if (pageId === null) throw new Error('The adopted page was not opened')
  const firstRevision = host.space.resolveReadableRevision(pageId, 'owner')
  if (firstRevision === undefined) throw new Error('The adopted revision was not saved')
  expect(host.space.getPage(pageId)).toMatchObject({ title: 'first.txt', bodyKind: 'mount-file', mountRelativePath: 'first.txt' })
  expect(firstRevision).toMatchObject({ text: 'First source', digest: createHash('sha256').update('First source').digest('hex') })

  const space = host.space.getSpace(spaceId)
  if (space === undefined) throw new Error('The project space was not saved')
  const settings = await host.api.updateSettings({ spaceId, expectedRevision: space.settings.revision,
    confirm: { ...space.settings.confirm, edit: 'confirm' } })
  expect(settings.ok).toBe(true)
  await store.refresh()
  const changed = 'Reviewed mounted edit'
  expect(await store.saveDocument(pageId, changed, [], firstRevision.id)).toBe(false)
  const confirmation = store.getSnapshot().confirmation
  if (confirmation === null) throw new Error('The mounted edit did not offer confirmation')
  expect(confirmation.kind).toBe('edit')
  expect(host.space.snapshot(spaceId).previews).toContainEqual(expect.objectContaining({ id: confirmation.previewId, status: 'open' }))
  expect(await readFile(path, 'utf8')).toBe('First source')
  expect(host.space.getPage(pageId)?.headRevisionId).toBe(firstRevision.id)

  await store.confirmOperation()
  expect(store.getSnapshot()).toMatchObject({ confirmation: null, documentDrafts: {} })
  expect(await readFile(path, 'utf8')).toBe(changed)
  expect(host.space.listRevisions(pageId)).toMatchObject([
    { id: firstRevision.id, text: 'First source' },
    { text: changed, digest: createHash('sha256').update(changed).digest('hex') },
  ])
  expect(host.space.snapshot(spaceId).previews).toContainEqual(expect.objectContaining({ id: confirmation.previewId, status: 'consumed' }))
})

it('downloads original bytes beyond the inline preview budget and rejects a changed source', async () => {
  const f = await fixture()
  const name = 'large.custom', key = projectTabKey(f.mountId, name)
  const bytes = Buffer.alloc(1_600_000, 0xab)
  await writeFile(join(f.directory, name), bytes)
  await f.store.projects.openProjectFile(f.mountId, name)
  expect(f.state()?.tabs[key]?.body).toEqual({ kind: 'unavailable', reason: 'too-large' })
  const parts: Uint8Array[] = []
  let complete = false
  for await (const frame of f.store.projects.downloadProjectFile(key, new AbortController().signal)) {
    if (frame.kind === 'data') {
      const data = Buffer.from(frame.data, 'base64')
      expect(data.byteLength).toBeLessThanOrEqual(64 * 1024)
      expect(data.toString('base64')).toBe(frame.data)
      parts.push(data)
    }
    else if (frame.kind === 'start') expect(frame.memoryLimit).toBe(32 * 1024 * 1024)
    else if (frame.kind === 'complete') complete = true
  }
  expect(complete).toBe(true)
  expect(Buffer.concat(parts)).toEqual(bytes)
  await writeFile(join(f.directory, name), Buffer.from('Changed external file'))
  const changed = async (): Promise<void> => {
    for await (const frame of f.store.projects.downloadProjectFile(key, new AbortController().signal)) {
      expect(frame.kind).not.toBe('complete')
    }
  }
  await expect(changed()).rejects.toHaveProperty('message', 'The project file changed. Reopen it before downloading.')
}, 60_000)

it('stops a transfer after mount removal and after the active actor changes', async () => {
  for (const change of ['mount', 'actor'] as const) {
    const f = await fixture()
    const key = projectTabKey(f.mountId, 'first.txt')
    await f.store.projects.openProjectFile(f.mountId, 'first.txt')
    const stream = f.store.projects.downloadProjectFile(key, new AbortController().signal)[Symbol.asyncIterator]()
    try {
      const first = await stream.next()
      if (first.done) throw new Error('The project download ended before its header')
      expect(first.value.kind).toBe('start')
      if (change === 'mount') await f.host.api.detachMount({ mountId: f.mountId })
      else { await f.store.invite('Download reader', 'local-test-password', 'member'); await f.store.login('Download reader', 'local-test-password') }
      await expect(stream.next()).rejects.toBeDefined()
    } finally { await stream.return?.() }
  }
})

it('keeps source identity and exact saved-version history through a Data Tree editor save', async () => {
  const f = await dataFixture()
  await f.store.projects.browseProject(f.mountId)
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  const original = f.state()!.tabs[f.first]!.dataObject!
  expect(original.target.sourceKind).toBe('files')
  await f.store.projects.checkpointProjectFile(f.first)
  expect(f.state()!.tabs[f.first]!.checkpoint).toEqual({ coverage: 'complete', recoverability: 'complete' })
  expect(f.state()!.tabs[f.first]!.dataHistory?.some(version => version.retention === 'retained')).toBe(true)
  f.store.projects.editProjectFile(f.first, 'Saved through Data Tree')
  expect(await f.store.projects.saveProjectFile(f.first)).toBe(true)
  expect(f.state()!.tabs[f.first]!.dataObject!.target).toEqual(original.target)
  expect(f.state()!.tabs[f.first]!.dataObject!.version.versionId).not.toBe(original.version.versionId)
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('Saved through Data Tree')
  await f.store.projects.loadProjectHistory(f.first)
  expect(f.state()!.tabs[f.first]!.dataHistory).toHaveLength(2)
})

it('preserves the local buffer when an external edit invalidates the exact loaded file version', async () => {
  const f = await dataFixture()
  await f.store.projects.browseProject(f.mountId)
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  f.store.projects.editProjectFile(f.first, 'Local unsaved text')
  await writeFile(join(f.directory, 'first.txt'), 'External current text')
  expect(await f.store.projects.saveProjectFile(f.first)).toBe(false)
  expect(f.state()!.tabs[f.first]!.draft).toBe('Local unsaved text')
  expect(f.state()!.tabs[f.first]!.error).not.toBeNull()
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('External current text')
  await f.store.projects.discardProjectFile(f.first)
  expect(f.state()!.tabs[f.first]!.body).toMatchObject({ kind: 'text', text: 'External current text' })
  expect(f.state()!.tabs[f.first]!.pendingDataChange).toBeUndefined()
})

it('rebinds an explicitly discarded buffer to a replacement file observed at the same path', async () => {
  const f = await dataFixture()
  await f.store.projects.browseProject(f.mountId)
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  const original = f.state()!.tabs[f.first]!.dataObject!.target
  f.store.projects.editProjectFile(f.first, 'Local unsaved text')
  await writeFile(join(f.directory, 'replacement.txt'), 'Replacement disk bytes')
  await rename(join(f.directory, 'replacement.txt'), join(f.directory, 'first.txt'))
  expect(await f.store.projects.saveProjectFile(f.first)).toBe(false)
  expect(f.state()!.tabs[f.first]!.draft).toBe('Local unsaved text')
  await f.store.projects.discardProjectFile(f.first)
  expect(f.state()!.tabs[f.first]!.body).toMatchObject({ kind: 'text', text: 'Replacement disk bytes' })
  expect(f.state()!.tabs[f.first]!.dataObject!.target).not.toEqual(original)
})

it('browses and edits real linked files without creating pages and retains drafts across tabs and refresh', async () => {
  const { host, store, directory, spaceId, mountId, first, second, state } = await fixture()
  const before = host.space.snapshot(spaceId).pages.length
  await store.projects.browseProject(mountId)
  expect(state()?.entries.map(entry => entry.name)).toEqual(['first.txt', 'second.txt'])
  await store.projects.openProjectFile(mountId, 'first.txt')
  expect(state()?.tabs[first]?.body).toMatchObject({ kind: 'text', text: 'First source' })
  store.projects.editProjectFile(first, 'Temporary edit')
  store.projects.editProjectFile(first, 'First source')
  expect(state()?.tabs[first]?.draft).toBeNull()
  store.projects.editProjectFile(first, 'Uncommitted draft')
  await store.projects.openProjectFile(mountId, 'second.txt')
  expect(state()?.selected).toBe(second)
  await store.refresh()
  expect(state()?.tabs[first]?.draft).toBe('Uncommitted draft')
  await store.projects.openProjectFile(mountId, 'first.txt')
  expect(state()?.tabs[first]?.draft).toBe('Uncommitted draft')
  store.projects.closeProjectFile(first)
  expect(state()?.tabs[first]).toBeDefined()
  await store.projects.saveProjectFile(first)
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Uncommitted draft')
  expect(state()?.tabs[first]?.draft).toBeNull()
  expect(state()?.tabs[first]?.error).toBeNull()
  expect(host.space.snapshot(spaceId).pages).toHaveLength(before)
  store.projects.closeProjectFile(first)
  expect(state()?.tabs[first]).toBeUndefined()
})

it('preserves the project draft and external source when its loaded digest is stale', async () => {
  const { store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  const digest = state()?.tabs[first]?.digest
  store.projects.editProjectFile(first, 'Local draft')
  await writeFile(join(directory, 'first.txt'), 'Changed by external editor')
  await store.projects.saveProjectFile(first)
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Changed by external editor')
  expect(state()?.tabs[first]).toMatchObject({ draft: 'Local draft', digest, saving: false })
  expect(state()?.tabs[first]?.error).toContain('changed')
  await store.refresh()
  await store.projects.openProjectFile(mountId, 'second.txt')
  await store.projects.openProjectFile(mountId, 'first.txt')
  expect(state()?.tabs[first]?.draft).toBe('Local draft')
  await store.projects.discardProjectFile(first)
  expect(state()?.tabs[first]).toMatchObject({ body: { kind: 'text', text: 'Changed by external editor' }, draft: null, error: null, reset: 1 })
  store.projects.editProjectFile(first, 'Edit after reload')
  await store.projects.saveProjectFile(first)
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Edit after reload')
  expect(state()?.tabs[first]?.draft).toBeNull()
})

it('keeps edits typed during a real save response and commits them against the acknowledged digest', async () => {
  const { host, store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'First committed edit')
  const save = host.api.saveProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  // Hold delivery after the actual filesystem commit; no operation or response is simulated.
  host.api.saveProject = async (request) => {
    const result = await save(request)
    reached.resolve(undefined)
    await release.promise
    return result
  }
  const pending = store.projects.saveProjectFile(first)
  try {
    await reached.promise
    store.projects.editProjectFile(first, 'Later unsaved edit')
    await store.projects.openProjectFile(mountId, 'second.txt')
    release.resolve(undefined)
    await pending
    expect(state()?.tabs[first]?.draft).toBe('Later unsaved edit')
    expect(state()?.tabs[first]?.body).toMatchObject({ kind: 'text', text: 'First committed edit' })
    host.api.saveProject = save
    await store.projects.saveProjectFile(first)
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Later unsaved edit')
    expect(state()?.tabs[first]?.draft).toBeNull()
  } finally {
    release.resolve(undefined)
    await pending
    host.api.saveProject = save
  }
})

it('keeps the latest selected source when an earlier real read finishes later', async () => {
  const { host, store, mountId, first, second, state } = await fixture()
  const read = host.api.readProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  host.api.readProject = async (request) => {
    const result = await read(request)
    if (request.relativePath === 'first.txt') {
      reached.resolve(undefined)
      await release.promise
    }
    return result
  }
  const pending = store.projects.openProjectFile(mountId, 'first.txt')
  try {
    await reached.promise
    await store.projects.openProjectFile(mountId, 'second.txt')
    expect(state()?.selected).toBe(second)
    release.resolve(undefined)
    await pending
    expect(state()?.selected).toBe(second)
    expect(state()?.tabs[first]?.body).toMatchObject({ kind: 'text', text: 'First source' })
  } finally {
    release.resolve(undefined)
    await pending
    host.api.readProject = read
  }
})

it('retains text entered while an explicit project reload is in flight', async () => {
  const { host, store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Discarded draft')
  await writeFile(join(directory, 'first.txt'), 'External revision')
  const read = host.api.readProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  host.api.readProject = async (request) => {
    const result = await read(request)
    reached.resolve(undefined)
    await release.promise
    return result
  }
  const pending = store.projects.discardProjectFile(first)
  try {
    await reached.promise
    store.projects.editProjectFile(first, 'New draft during reload')
    release.resolve(undefined)
    await pending
    expect(state()?.tabs[first]).toMatchObject({ body: { kind: 'text', text: 'External revision' }, draft: 'New draft during reload', saving: false, reset: 0 })
    await store.projects.saveProjectFile(first)
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('New draft during reload')
  } finally {
    release.resolve(undefined)
    await pending
    host.api.readProject = read
  }
})

it('does not publish an earlier read failure over a newer successfully selected file', async () => {
  const { host, store, mountId, second, state } = await fixture()
  const read = host.api.readProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  host.api.readProject = async (request) => {
    const result = await read(request)
    if (request.relativePath === 'missing.txt') {
      reached.resolve(undefined)
      await release.promise
    }
    return result
  }
  const pending = store.projects.openProjectFile(mountId, 'missing.txt')
  try {
    await reached.promise
    await store.projects.openProjectFile(mountId, 'second.txt')
    release.resolve(undefined)
    await pending
    expect(state()?.selected).toBe(second)
    expect(state()?.error).toBeNull()
    expect(state()?.tabs[second]?.error).toBeNull()
  } finally {
    release.resolve(undefined)
    await pending
    host.api.readProject = read
  }
})

it('retains the latest read error when an earlier successful source read is delivered', async () => {
  const { host, store, mountId, first, state } = await fixture()
  const read = host.api.readProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  host.api.readProject = async (request) => {
    const result = await read(request)
    if (request.relativePath === 'first.txt') {
      reached.resolve(undefined)
      await release.promise
    }
    return result
  }
  const pending = store.projects.openProjectFile(mountId, 'first.txt')
  try {
    await reached.promise
    await store.projects.openProjectFile(mountId, 'missing.txt')
    const error = state()?.error
    expect(error).toBeTruthy()
    release.resolve(undefined)
    await pending
    expect(state()?.error).toBe(error)
    expect(state()?.selected).toBeNull()
    expect(state()?.tabs[first]?.body).toMatchObject({ kind: 'text', text: 'First source' })
  } finally {
    release.resolve(undefined)
    await pending
    host.api.readProject = read
  }
})

it('loads project branches on demand and retains expanded siblings, buffers, and failed-refresh entries', async () => {
  const { store, directory, mountId, first, state } = await fixture()
  await mkdir(join(directory, 'source', 'nested'), { recursive: true })
  await mkdir(join(directory, 'docs'))
  await writeFile(join(directory, 'docs', 'guide.txt'), 'Guide')
  await writeFile(join(directory, 'source', 'nested', 'code.txt'), 'Code')
  const rootKey = projectTabKey(mountId, ''), docsKey = projectTabKey(mountId, 'docs')
  const sourceKey = projectTabKey(mountId, 'source'), nestedKey = projectTabKey(mountId, 'source/nested')
  await store.projects.toggleProjectDirectory(mountId, '')
  expect(Object.keys(state()!.directories)).toEqual([rootKey])
  expect(state()?.directories[rootKey]?.expanded).toBe(true)
  await store.projects.toggleProjectDirectory(mountId, 'docs')
  expect(state()?.directories[docsKey]?.entries.map(entry => entry.name)).toEqual(['guide.txt'])
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Retained buffer')
  await store.projects.browseProject(mountId, 'source/nested')
  for (const key of [rootKey, docsKey, sourceKey, nestedKey]) expect(state()?.directories[key]?.expanded).toBe(true)
  expect(state()?.directories[nestedKey]?.entries.map(entry => entry.name)).toEqual(['code.txt'])
  expect(state()?.tabs[first]?.draft).toBe('Retained buffer')
  await store.projects.toggleProjectDirectory(mountId, 'source')
  expect(state()?.directories[sourceKey]?.expanded).toBe(false)
  expect(state()?.directories[nestedKey]?.expanded).toBe(true)
  await rm(join(directory, 'docs'), { recursive: true })
  await store.projects.reloadProjectDirectory(mountId, 'docs')
  expect(state()?.directories[docsKey]).toMatchObject({ expanded: true, loading: false, entries: [{ name: 'guide.txt' }] })
  expect(state()?.directories[docsKey]?.error).toBeTruthy()
  await mkdir(join(directory, 'docs'))
  await writeFile(join(directory, 'docs', 'updated.txt'), 'Updated')
  await store.projects.reloadProjectDirectory(mountId, 'docs')
  expect(state()?.directories[docsKey]?.entries.map(entry => entry.name)).toEqual(['updated.txt'])
  expect(state()?.directories[docsKey]?.error).toBeNull()
})

it('keeps independent directory requests and rejects a stale listing without reopening a collapsed node', async () => {
  const { host, store, directory, mountId, state } = await fixture()
  await mkdir(join(directory, 'branch'))
  await writeFile(join(directory, 'branch', 'old.txt'), 'Old')
  const key = projectTabKey(mountId, 'branch'), rootKey = projectTabKey(mountId, '')
  const browse = host.api.browseProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  let held = false
  host.api.browseProject = async (request) => {
    const result = await browse(request)
    if (request.relativePath === 'branch' && !held) {
      held = true
      reached.resolve(undefined)
      await release.promise
    }
    return result
  }
  const pending = store.projects.toggleProjectDirectory(mountId, 'branch')
  try {
    await reached.promise
    await store.projects.toggleProjectDirectory(mountId, '')
    expect(state()?.directories[rootKey]?.entries.length).toBeGreaterThan(0)
    await store.projects.toggleProjectDirectory(mountId, 'branch')
    await writeFile(join(directory, 'branch', 'new.txt'), 'New')
    await store.projects.reloadProjectDirectory(mountId, 'branch')
    release.resolve(undefined)
    await pending
    expect(state()?.directories[key]?.entries.map(entry => entry.name)).toEqual(['new.txt', 'old.txt'])
    expect(state()?.directories[key]).toMatchObject({ expanded: false, loading: false })
    expect(state()?.directories[rootKey]?.expanded).toBe(true)
  } finally {
    release.resolve(undefined)
    await pending
    host.api.browseProject = browse
  }
})

it('isolates directory trees between mounts, spaces, and signed-in people', async () => {
  const { host, store, directory, spaceId, mountId, state } = await fixture()
  await mkdir(join(directory, 'other'))
  await writeFile(join(directory, 'other', 'separate.txt'), 'Separate')
  const workspace = await host.ctx.workspaceRegistry.create(join(directory, 'other'), 'Other mount')
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Other mount' })
  if (!attached.ok) throw new Error(attached.error.message)
  await store.projects.toggleProjectDirectory(mountId, '')
  await store.projects.toggleProjectDirectory(attached.value.mount.id, '')
  expect(state()?.directories[projectTabKey(attached.value.mount.id, '')]?.entries.map(entry => entry.name)).toEqual(['separate.txt'])
  expect(state()?.directories[projectTabKey(mountId, '')]?.entries.map(entry => entry.name)).toContain('first.txt')
  await store.createSpace('Separate space')
  expect(store.getSnapshot().projectWorkspaces?.[projectScope(store.getSnapshot().spaceId, 'owner')]).toBeUndefined()
  await store.selectSpace(spaceId)
  expect(state()?.directories[projectTabKey(mountId, '')]?.expanded).toBe(true)
  await store.invite('Project reader', 'local-project-password', 'member')
  await store.login('Project reader', 'local-project-password')
  const actorScope = projectScope(spaceId, store.getSnapshot().actorId)
  expect(store.getSnapshot().projectWorkspaces?.[actorScope]).toBeUndefined()
  await store.projects.toggleProjectDirectory(mountId, '')
  expect(store.getSnapshot().projectWorkspaces?.[actorScope]?.directories[projectTabKey(mountId, '')]?.entries).toEqual([])
  expect(store.getSnapshot().projectWorkspaces?.[actorScope]?.directories[projectTabKey(mountId, '')]?.error).toBeTruthy()
  expect(state()?.directories[projectTabKey(mountId, '')]?.entries.map(entry => entry.name)).toContain('first.txt')
})

it('closes clean text and binary files and applies explicit cancel, discard, and save choices to dirty files', async () => {
  const { store, directory, mountId, first, second, state } = await fixture()
  await writeFile(join(directory, 'data.bin'), Uint8Array.from([0, 1, 2, 255]))
  const binary = projectTabKey(mountId, 'data.bin')
  await store.projects.openProjectFile(mountId, 'data.bin')
  expect(state()?.tabs[binary]).toMatchObject({ body: { kind: 'bytes' }, draft: null })
  store.projects.closeProjectFile(binary)
  expect(state()?.tabs[binary]).toBeUndefined()
  expect(state()?.closeRequest).toBeNull()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.closeProjectFile(first)
  expect(state()?.tabs[first]).toBeUndefined()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Local work')
  store.projects.closeProjectFile(first)
  expect(state()?.closeRequest?.key).toBe(first)
  store.projects.cancelProjectClose()
  expect(state()?.tabs[first]?.draft).toBe('Local work')
  expect(state()?.closeRequest).toBeNull()
  store.projects.closeProjectFile(first)
  await store.projects.openProjectFile(mountId, 'second.txt')
  expect(await store.projects.confirmProjectClose('discard')).toBe(true)
  expect(state()?.tabs[first]).toBeUndefined()
  expect(state()?.selected).toBe(second)
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('First source')
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Saved on close')
  store.projects.closeProjectFile(first)
  expect(await store.projects.confirmProjectClose('save')).toBe(true)
  expect(state()?.tabs[first]).toBeUndefined()
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Saved on close')
})

it('keeps the close decision, buffer, and conflict visible when saving before close fails', async () => {
  const { store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Unsaved work')
  await writeFile(join(directory, 'first.txt'), 'External work')
  store.projects.closeProjectFile(first)
  expect(await store.projects.confirmProjectClose('save')).toBe(false)
  expect(state()?.closeRequest?.key).toBe(first)
  expect(state()?.tabs[first]).toMatchObject({ draft: 'Unsaved work', saving: false })
  expect(state()?.tabs[first]?.error).toBeTruthy()
  expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('External work')
  store.projects.cancelProjectClose()
  expect(state()?.tabs[first]?.error).toBeTruthy()
})

it.each(['Newer input', 'First source'])('retains input %s entered during a save-before-close response', async (newerText) => {
  const { host, store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Submitted input')
  store.projects.closeProjectFile(first)
  const save = host.api.saveProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  host.api.saveProject = async (request) => {
    const result = await save(request)
    reached.resolve(undefined)
    await release.promise
    return result
  }
  const pending = store.projects.confirmProjectClose('save')
  try {
    await reached.promise
    expect(await store.projects.confirmProjectClose('discard')).toBe(false)
    store.projects.editProjectFile(first, newerText)
    release.resolve(undefined)
    expect(await pending).toBe(false)
    expect(state()?.tabs[first]).toMatchObject({ draft: newerText, body: { kind: 'text', text: 'Submitted input' }, saving: false })
    expect(state()?.closeRequest?.key).toBe(first)
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Submitted input')
    host.api.saveProject = save
    expect(await store.projects.confirmProjectClose('save')).toBe(true)
    expect(state()?.tabs[first]).toBeUndefined()
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe(newerText)
  } finally {
    release.resolve(undefined)
    await pending
    host.api.saveProject = save
  }
})

it('does not close a newly requested dialog when an earlier save decision was cancelled', async () => {
  const { host, store, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Saved input')
  store.projects.closeProjectFile(first)
  const save = host.api.saveProject.bind(host.api)
  const reached = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  host.api.saveProject = async (request) => {
    const result = await save(request)
    reached.resolve(undefined)
    await release.promise
    return result
  }
  const pending = store.projects.confirmProjectClose('save')
  try {
    await reached.promise
    store.projects.cancelProjectClose()
    store.projects.closeProjectFile(first)
    const request = state()?.closeRequest
    release.resolve(undefined)
    expect(await pending).toBe(false)
    expect(state()?.closeRequest).toBe(request)
    expect(state()?.tabs[first]?.draft).toBeNull()
    store.projects.cancelProjectClose()
    store.projects.closeProjectFile(first)
    expect(state()?.tabs[first]).toBeUndefined()
  } finally {
    release.resolve(undefined)
    await pending
    host.api.saveProject = save
  }
})

it('retains an edit delivered by a subscriber during the save acknowledgement', async () => {
  const { store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Committed work')
  store.projects.closeProjectFile(first)
  let entered = false
  const unsubscribe = store.subscribe(() => {
    const tab = state()?.tabs[first]
    if (!entered && tab?.body.kind === 'text' && tab.body.text === 'Committed work' && !tab.saving) {
      entered = true
      store.projects.editProjectFile(first, 'Edit at acknowledgement')
    }
  })
  try {
    expect(await store.projects.confirmProjectClose('save')).toBe(false)
    expect(state()?.tabs[first]?.draft).toBe('Edit at acknowledgement')
    expect(state()?.closeRequest?.key).toBe(first)
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Committed work')
  } finally { unsubscribe() }
})

it('releases busy state and retains the buffer when a real response connection is interrupted', async () => {
  const { host, store, directory, mountId, first, state } = await fixture()
  await store.projects.openProjectFile(mountId, 'first.txt')
  store.projects.editProjectFile(first, 'Retained after disconnect')
  await store.projects.browseProject(mountId)
  const rootKey = projectTabKey(mountId, '')
  const entries = state()?.directories[rootKey]?.entries
  const server = createServer((request) => { request.socket.destroy() })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const read = host.api.readProject.bind(host.api), save = host.api.saveProject.bind(host.api)
  const browse = host.api.browseProject.bind(host.api)
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('the test transport did not bind TCP')
    const url = `http://127.0.0.1:${address.port}/response`
    // Execute the production operation, then lose delivery through an actual aborted HTTP connection.
    host.api.browseProject = async (request) => {
      const result = await browse(request)
      await fetch(url)
      return result
    }
    await store.projects.reloadProjectDirectory(mountId, '')
    expect(state()?.directories[rootKey]).toMatchObject({ entries, loading: false, expanded: true })
    expect(state()?.directories[rootKey]?.error).toBeTruthy()
    host.api.browseProject = browse
    await store.projects.reloadProjectDirectory(mountId, '')
    expect(state()?.directories[rootKey]).toMatchObject({ entries, loading: false, error: null })
    host.api.readProject = async (request) => {
      const result = await read(request)
      await fetch(url)
      return result
    }
    await store.projects.discardProjectFile(first)
    expect(state()?.tabs[first]).toMatchObject({ saving: false, draft: 'Retained after disconnect', reset: 0 })
    expect(state()?.tabs[first]?.error).toBeTruthy()
    host.api.saveProject = async (request) => {
      const result = await save(request)
      await fetch(url)
      return result
    }
    expect(await store.projects.saveProjectFile(first)).toBe(false)
    expect(state()?.tabs[first]).toMatchObject({ saving: false, draft: 'Retained after disconnect' })
    expect(state()?.tabs[first]?.error).toBeTruthy()
    expect(await readFile(join(directory, 'first.txt'), 'utf8')).toBe('Retained after disconnect')
  } finally {
    host.api.readProject = read
    host.api.saveProject = save
    host.api.browseProject = browse
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    })
  }
})
