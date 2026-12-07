/** Linked-project file state against a scripted Space Remote: listings, retained tabs, drafts and Data Tree outcomes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError, type RemoteResult } from '@moonweaveai/cantilune-typert-protocol'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { DataObject } from '@moonweaveai/cantilune-data-tree/types'
import { projectPanes, projectScope, projectTabKey, type ProjectEntry, type ProjectTab } from '../src/client/project.ts'
import { ProjectStore } from '../src/client/project-store.ts'
import type { SpaceApi, SpaceScreen } from '../src/client/store-types.ts'

type Request<K extends keyof SpaceApi> = Parameters<NonNullable<SpaceApi[K]>>[0]

const ok = <T>(value: T) => ({ ok: true as const, value })
const refused = (message: string, code = 'space/forbidden') => ({ ok: false as const,
  error: new RemoteError(code as 'space/forbidden', message, {}) })
const resolved = <T>(value: T) => ok({ status: 'resolved' as const, value })
const unresolved = (message: string) => ok({ status: 'conflict' as const, message })
const bytesDigest = (bytes: Uint8Array) => bytesToHex(sha256(bytes))

/** A promise whose settlement the test chooses, to order overlapping requests. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((onValue, onError) => { resolve = onValue; reject = onError })
  return { promise, resolve, reject }
}

function object(objectId: string, extra: Partial<DataObject> = {}): DataObject {
  const target = { sourceKind: 'files', scopeId: 'mount', objectId }
  return { target, name: objectId, kind: 'file', version: { versionId: `${objectId}-v1`, target, createdAt: 1,
    availability: 'readable', retention: 'source' }, ...extra }
}

function entry(relativePath: string, dataObject?: DataObject): ProjectEntry {
  return { name: relativePath, relativePath, kind: 'file', byteSize: 1, mediaType: 'text/plain',
    ...dataObject === undefined ? {} : { dataObject } }
}

function file(relativePath: string, text = 'saved', digest = 'digest-1') {
  return { mountId: 'mount', relativePath, mediaType: 'text/plain', body: { kind: 'text' as const, text, mediaType: 'text/plain' },
    digest, byteSize: text.length, writable: true, desktopAvailable: true }
}

function tab(extra: Partial<ProjectTab> = {}): ProjectTab {
  return { mountId: 'mount', relativePath: 'src/a.txt', body: { kind: 'text', text: 'saved', mediaType: 'text/plain' },
    digest: 'digest-1', writable: true, desktopAvailable: true, reset: 0, editVersion: 0, draft: null, saving: false,
    error: null, ...extra }
}

function harness(api: Partial<Record<keyof SpaceApi, unknown>> = {}, screen: Partial<SpaceScreen> = {}) {
  let current = { spaceId: 'space', actorId: null, snapshot: null, ...screen } as SpaceScreen
  let identity = 0
  const cancelled = vi.fn()
  const store = new ProjectStore({
    api: api as SpaceApi,
    screen: () => current,
    replace: (next) => { current = next },
    identityGeneration: () => identity,
    cancelReferenceNavigation: cancelled,
  })
  const scope = projectScope('space', null)
  return {
    store, cancelled, scope,
    screen: () => current,
    set: (next: Partial<SpaceScreen>) => { current = { ...current, ...next } },
    changeIdentity: () => { identity++ },
    project: () => current.projectWorkspaces![scope]!,
    seed(tabs: Record<string, ProjectTab>, directoryEntries: readonly ProjectEntry[] = []) {
      current = { ...current, projectWorkspaces: { [scope]: { mountId: 'mount', relativePath: '', entries: [], truncated: false,
        loading: false, error: null, selected: Object.keys(tabs)[0] ?? null, tabs, closeRequest: null,
        directories: directoryEntries.length === 0 ? {} : { [projectTabKey('mount', '')]: { entries: directoryEntries,
          truncated: false, loading: false, error: null, expanded: true } } } } }
    },
  }
}

const key = projectTabKey('mount', 'src/a.txt')

afterEach(() => { vi.unstubAllGlobals() })

describe('directories', () => {
  it('expands every ancestor, and stops loading at the first refusal', async () => {
    const browse = vi.fn(async ({ relativePath }: Request<'browseProject'>) => relativePath === 'a'
      ? refused('No listing') : ok({ entries: [entry('a')], truncated: false }))
    const h = harness({ browseProject: browse })
    await h.store.browseProject('mount', 'a/b')
    expect(browse.mock.calls.map(call => call[0].relativePath)).toEqual(['', 'a'])
    expect(h.project()).toMatchObject({ relativePath: 'a/b', loading: false })
    expect(h.project().directories[projectTabKey('mount', 'a')]).toMatchObject({ error: 'No listing', expanded: true })
    expect(h.cancelled).toHaveBeenCalledTimes(1)
  })

  it.each([new Error('Offline'), 'Offline'])('reports a listing that throws %s and keeps earlier entries', async (failure) => {
    let fail = false
    const h = harness({ browseProject: async () => {
      if (fail) throw failure
      return ok({ entries: [entry('kept')], truncated: true })
    } })
    await h.store.reloadProjectDirectory('mount', '')
    fail = true
    await h.store.reloadProjectDirectory('mount', '')
    expect(h.project().directories[projectTabKey('mount', '')]).toMatchObject({ error: 'Offline', loading: false,
      entries: [{ relativePath: 'kept' }], truncated: true })
  })

  it('lets the latest browse and the latest listing win over slower ones', async () => {
    const pending: ReturnType<typeof deferred<unknown>>[] = []
    const h = harness({ browseProject: () => { const next = deferred<unknown>(); pending.push(next); return next.promise } })
    const slow = h.store.browseProject('mount', 'a')
    const fast = h.store.browseProject('mount', 'b')
    pending[1]!.resolve(ok({ entries: [entry('newest')], truncated: false }))
    await vi.waitFor(() => { expect(pending).toHaveLength(3) })
    pending[2]!.resolve(ok({ entries: [], truncated: false }))
    await fast
    pending[0]!.resolve(ok({ entries: [entry('stale')], truncated: false }))
    await slow
    expect(pending).toHaveLength(3)
    expect(h.project().directories[projectTabKey('mount', '')]!.entries.map(item => item.relativePath)).toEqual(['newest'])

    const first = h.store.reloadProjectDirectory('mount', 'c')
    const second = h.store.reloadProjectDirectory('mount', 'c')
    pending[4]!.resolve(ok({ entries: [], truncated: false }))
    pending[3]!.reject(new Error('late failure'))
    await Promise.all([first, second])
    expect(h.project().directories[projectTabKey('mount', 'c')]).toMatchObject({ error: null, loading: false })
  })

  it('continues no ancestor after a newer browse supersedes a running one', async () => {
    const gate = deferred<unknown>()
    const paths: string[] = []
    let first = true
    const h = harness({ browseProject: ({ relativePath }: Request<'browseProject'>) => {
      paths.push(relativePath)
      if (first) { first = false; return gate.promise }
      return Promise.resolve(ok({ entries: [], truncated: false }))
    } })
    const slow = h.store.browseProject('mount', 'old/child')
    await h.store.browseProject('other', '')
    gate.resolve(ok({ entries: [], truncated: false }))
    await slow
    expect(paths).toEqual(['', ''])
    expect(h.project()).toMatchObject({ mountId: 'other', relativePath: '' })
  })

  it('maps Data Tree objects of the mounted folder and marks a partial page truncated', async () => {
    const items = [
      object('folder', { kind: 'container' }),
      object('note', { kind: 'document', path: 'elsewhere/note', mediaType: 'text/markdown',
        version: { ...object('note').version, byteLength: 12 } }),
      object('plain'),
    ]
    const query = vi.fn(async ({ target }: Request<'dataQuery'>) => target.objectId === 'root'
      ? resolved({ items: [items[0]!], completeness: 'partial' as const })
      : resolved({ items, completeness: 'complete' as const, nextCursor: 'more' }))
    const snapshot = { space: { mountWorkspaceId: 'workspace' }, mounts: [{ id: 'mount', directoryWorkspaceId: 'workspace' }] }
    const h = harness({ dataQuery: query }, { snapshot: snapshot as SpaceScreen['snapshot'] })
    await h.store.reloadProjectDirectory(null, '')
    expect(query.mock.calls[0]![0].target).toEqual({ sourceKind: 'files', scopeId: 'mount', objectId: 'root' })
    expect(h.project()).toBeDefined()
    expect(h.project().directories[projectTabKey(null, '')]).toMatchObject({ truncated: true, entries: [{ kind: 'directory', relativePath: 'folder' }] })
    await h.store.reloadProjectDirectory(null, 'folder')
    expect(h.project().directories[projectTabKey(null, 'folder')]).toMatchObject({ truncated: true, entries: [
      { kind: 'directory', relativePath: 'folder/folder', byteSize: null, mediaType: null },
      { kind: 'other', relativePath: 'elsewhere/note', byteSize: 12, mediaType: 'text/markdown' },
      { kind: 'file', relativePath: 'folder/plain' },
    ] })
  })

  it('reports refused, unresolved and thrown Data Tree listings, ignoring superseded ones', async () => {
    const replies: (() => Promise<unknown>)[] = [
      async () => refused('Not yours'),
      async () => unresolved('Source moved'),
      async () => { throw new Error('Source offline') },
      async () => { throw 'Source gone' },
    ]
    const snapshot = { space: {}, mounts: [{ id: 'mount' }] }
    const h = harness({ dataQuery: () => replies.shift()!() }, { snapshot: snapshot as SpaceScreen['snapshot'] })
    const error = () => h.project().directories[projectTabKey('mount', '')]!.error
    for (const expected of ['Not yours', 'Source moved', 'Source offline', 'Source gone']) {
      await h.store.reloadProjectDirectory('mount', '')
      expect(error()).toBe(expected)
    }
    const slowValue = deferred<unknown>(), slowFailure = deferred<unknown>()
    replies.push(() => slowValue.promise, async () => resolved({ items: [], completeness: 'complete' }),
      () => slowFailure.promise, async () => resolved({ items: [], completeness: 'complete' }))
    const first = h.store.reloadProjectDirectory('mount', '')
    await h.store.reloadProjectDirectory('mount', '')
    slowValue.resolve(refused('stale refusal'))
    await first
    const third = h.store.reloadProjectDirectory('mount', '')
    await h.store.reloadProjectDirectory('mount', '')
    slowFailure.reject(new Error('stale throw'))
    await third
    expect(error()).toBeNull()
    expect(h.project().directories[projectTabKey('mount', '')]!.truncated).toBe(false)
  })

  it('loads a folder when first expanded or after an error, not when collapsed or loaded', async () => {
    let fail = true
    const browse = vi.fn(async () => fail ? refused('Later') : ok({ entries: [], truncated: false }))
    const h = harness({ browseProject: browse })
    await h.store.toggleProjectDirectory('mount', 'a')
    await h.store.toggleProjectDirectory('mount', 'a')
    expect(browse).toHaveBeenCalledTimes(1)
    fail = false
    await h.store.toggleProjectDirectory('mount', 'a')
    await h.store.toggleProjectDirectory('mount', 'a')
    await h.store.toggleProjectDirectory('mount', 'a')
    expect(browse).toHaveBeenCalledTimes(2)
  })

  it('does nothing without a current Space', async () => {
    const h = harness({}, { spaceId: null })
    await h.store.browseProject('mount')
    await h.store.toggleProjectDirectory('mount', '')
    await h.store.reloadProjectDirectory('mount', '')
    await h.store.openProjectFile('mount', 'a')
    await h.store.checkpointProjectFile(key)
    await h.store.openProjectPath(key, 'open', new AbortController().signal)
    expect(await h.store.saveProjectFile(key)).toBe(false)
    await h.store.discardProjectFile(key)
    await expect(h.store.downloadProjectFile(key, new AbortController().signal)[Symbol.asyncIterator]().next())
      .rejects.toThrow('Project download is unavailable')
    expect(h.screen().projectWorkspaces).toBeUndefined()
    expect(ProjectStore.hasUnsavedTabs(h.screen())).toBe(false)
  })
})

describe('opening files', () => {
  it('shares one buffer across clicks and follows a renamed object', async () => {
    const read = vi.fn(async ({ relativePath }: Request<'readProject'>) => ok(file(relativePath)))
    const h = harness({ readProject: read })
    await h.store.openProjectFile('mount', 'src/a.txt')
    await h.store.openProjectFile('mount', 'src/a.txt')
    expect(read).toHaveBeenCalledTimes(1)
    const moved = object('stable')
    h.seed({ [key]: tab({ dataObject: moved }) }, [entry('src/renamed.txt', moved)])
    await h.store.openProjectFile('mount', 'src/renamed.txt')
    expect(h.project().tabs[key]!.relativePath).toBe('src/renamed.txt')
    expect(Object.keys(h.project().tabs)).toEqual([key])
  })

  it('keeps the newest selection and reports only the latest open failure', async () => {
    const pending: ReturnType<typeof deferred<unknown>>[] = []
    const h = harness({ readProject: () => { const next = deferred<unknown>(); pending.push(next); return next.promise } })
    const [a, b] = [h.store.openProjectFile('mount', 'a'), h.store.openProjectFile('mount', 'b')]
    pending[1]!.resolve(ok(file('b')))
    await b
    pending[0]!.resolve(ok(file('a')))
    await a
    expect(h.project().selected).toBe(projectTabKey('mount', 'b'))
    expect(Object.keys(h.project().tabs)).toHaveLength(2)
    for (const settle of [
      (next: ReturnType<typeof deferred<unknown>>) => { next.reject(new Error('stale throw')) },
      (next: ReturnType<typeof deferred<unknown>>) => { next.resolve(refused('stale refusal')) },
    ]) {
      const start = pending.length
      const older = h.store.openProjectFile('mount', `old-${start}`), newer = h.store.openProjectFile('mount', `new-${start}`)
      pending[start + 1]!.resolve(ok(file(`new-${start}`)))
      await newer
      settle(pending[start]!)
      await older
      expect(h.project().error).toBeNull()
    }
    for (const [failure, message] of [[new Error('Read broke'), 'Read broke'], ['Read stopped', 'Read stopped']] as const) {
      const opening = h.store.openProjectFile('mount', message)
      pending.at(-1)!.reject(failure)
      await opening
      expect(h.project().error).toBe(message)
    }
    const opening = h.store.openProjectFile('mount', 'denied')
    pending.at(-1)!.resolve(refused('Denied'))
    await opening
    expect(h.project().error).toBe('Denied')
  })

  const listed = object('listed', { path: 'src/a.txt' })
  async function openThroughDataRead(content: unknown, presented: unknown) {
    const h = harness({ dataRead: async () => content, readProject: async () => presented })
    h.seed({}, [entry('src/a.txt', listed)])
    await h.store.openProjectFile('mount', 'src/a.txt')
    return h
  }
  const contentOf = (bytes: Uint8Array, extra: Record<string, unknown> = {}, source: DataObject = listed) => resolved({
    object: source, content: Buffer.from(bytes).toString('base64'), encoding: 'base64' as const, offset: 0,
    totalBytes: bytes.length, truncated: false, ...extra,
  })

  it('reports a refused or unresolved Data Tree read', async () => {
    const denied = await openThroughDataRead(refused('Read refused'), ok(file('src/a.txt')))
    expect(denied.project().error).toBe('Read refused')
    const moved = await openThroughDataRead(unresolved('Version gone'), ok(file('src/a.txt')))
    expect(moved.project().error).toBe('Version gone')
    const hidden = await openThroughDataRead(contentOf(new Uint8Array([1])), refused('Presentation refused'))
    expect(hidden.project().error).toBe('Presentation refused')
  })

  it('takes the presented body when versions or bytes agree', async () => {
    const versioned = object('v', { path: undefined, version: { ...listed.version, digest: 'digest-1' } })
    const sameVersion = await openThroughDataRead(contentOf(new Uint8Array(), {}, versioned), ok(file('src/a.txt')))
    expect(sameVersion.project().tabs[key]).toMatchObject({ digest: 'digest-1', dataObject: { name: 'v' } })
    const text = new TextEncoder().encode('same bytes')
    const sameBytes = await openThroughDataRead(resolved({ object: listed, content: 'same bytes', encoding: 'utf8',
      offset: 0, totalBytes: text.length, truncated: false }), ok(file('src/a.txt', 'presented', bytesDigest(text))))
    expect(sameBytes.project().tabs[key]!.body).toMatchObject({ text: 'presented' })
  })

  it('shows the pinned Data Tree bytes when the file on disk differs', async () => {
    const text = new TextEncoder().encode('pinned text')
    const pinned = await openThroughDataRead(contentOf(text), ok(file('src/a.txt', 'newer')))
    expect(pinned.project().tabs[key]).toMatchObject({ writable: true, digest: bytesDigest(text),
      body: { kind: 'text', text: 'pinned text' } })
    for (const bytes of [new Uint8Array([97, 0, 98]), new Uint8Array([0xff, 0xfe, 0xfd])]) {
      const binary = await openThroughDataRead(contentOf(bytes), ok(file('src/a.txt', 'newer')))
      expect(binary.project().tabs[key]).toMatchObject({ writable: false,
        body: { kind: 'bytes', data: Buffer.from(bytes).toString('base64') } })
    }
    const nul = await openThroughDataRead(resolved({ object: listed, content: 'a\0', encoding: 'utf8', offset: 0,
      totalBytes: 2, truncated: false }), ok(file('src/a.txt', 'newer')))
    expect(nul.project().tabs[key]!.body).toMatchObject({ kind: 'bytes', data: Buffer.from('a\0').toString('base64') })
    for (const digest of ['pinned-digest', undefined]) {
      const source = object('big', { path: 'src/a.txt', version: { ...listed.version, digest } })
      const large = await openThroughDataRead(contentOf(new Uint8Array([1]), { truncated: true }, source), ok(file('src/a.txt')))
      expect(large.project().tabs[key]).toMatchObject({ writable: false, digest: digest ?? '',
        body: { kind: 'unavailable', reason: 'too-large' } })
    }
  })

  it('does not disguise a decoder fault as binary content', async () => {
    vi.stubGlobal('TextDecoder', class { decode(): string { throw new RangeError('decoder fault') } })
    const h = await openThroughDataRead(contentOf(new Uint8Array([97])), ok(file('src/a.txt', 'newer')))
    expect(h.project().error).toBe('decoder fault')
  })
})

describe('history and checkpoints', () => {
  const source = object('source')
  const version = source.version

  it('loads history, marking partial pages, and reports each failure on the tab', async () => {
    const replies: unknown[] = [
      resolved({ items: [version], completeness: 'complete' }),
      resolved({ items: [], completeness: 'partial' }),
      resolved({ items: [], completeness: 'complete', nextCursor: 'next' }),
      unresolved('History moved'), refused('History refused'),
    ]
    const h = harness({ dataHistory: async () => {
      const reply = replies.shift()
      if (reply === undefined) throw new Error('History offline')
      return reply
    } })
    h.seed({ [key]: tab({ dataObject: source }) })
    const current = () => h.project().tabs[key]!
    for (const partial of [false, true, true]) {
      await h.store.loadProjectHistory(key)
      expect(current()).toMatchObject({ dataHistoryPartial: partial, dataHistoryError: null, dataHistoryLoading: false })
    }
    for (const message of ['History moved', 'History refused', 'History offline']) {
      await h.store.loadProjectHistory(key)
      expect(current().dataHistoryError).toBe(message)
    }
  })

  it('skips tabs without a source and drops results for a closed tab', async () => {
    const pending: ReturnType<typeof deferred<unknown>>[] = []
    const next = () => { const value = deferred<unknown>(); pending.push(value); return value.promise }
    const h = harness({ dataHistory: next, dataSnapshot: next })
    h.seed({ [key]: tab() })
    await h.store.loadProjectHistory(key)
    await h.store.checkpointProjectFile(key)
    expect(pending).toHaveLength(0)
    for (const run of [() => h.store.loadProjectHistory(key), () => h.store.checkpointProjectFile(key)]) {
      for (const settle of ['resolve', 'reject'] as const) {
        h.seed({ [key]: tab({ dataObject: source }) })
        const running = run()
        await run()
        h.store.closeProjectFile(key)
        if (settle === 'resolve') pending.at(-1)!.resolve(resolved({ items: [], completeness: 'complete' }))
        else pending.at(-1)!.reject(new Error('closed'))
        await running
        expect(h.project().tabs).toEqual({})
      }
    }
    expect(pending).toHaveLength(4)
  })

  it('records checkpoint coverage and reloads history, or reports the failure', async () => {
    const replies: unknown[] = [resolved({ coverage: 'complete', recoverability: 'complete' }),
      unresolved('Snapshot conflict'), refused('Snapshot refused'), new Error('Snapshot offline'), 'Snapshot stopped']
    const history = vi.fn(async () => resolved({ items: [version], completeness: 'complete' }))
    const h = harness({ dataHistory: history, dataSnapshot: async () => {
      const reply = replies.shift()
      if (reply instanceof Error || typeof reply === 'string') throw reply
      return reply
    } })
    h.seed({ [key]: tab({ dataObject: source }) })
    const current = () => h.project().tabs[key]!
    await h.store.checkpointProjectFile(key)
    expect(current()).toMatchObject({ checkpoint: { coverage: 'complete', recoverability: 'complete' }, dataHistory: [version] })
    for (const message of ['Snapshot conflict', 'Snapshot refused', 'Snapshot offline', 'Snapshot stopped']) {
      await h.store.checkpointProjectFile(key)
      expect(current().dataHistoryError).toBe(message)
    }
    expect(history).toHaveBeenCalledTimes(1)
  })

  it('reports a history call that throws a non-error', async () => {
    const h = harness({ dataHistory: async () => { throw 'History stopped' } })
    h.seed({ [key]: tab({ dataObject: source }) })
    await h.store.loadProjectHistory(key)
    expect(h.project().tabs[key]!.dataHistoryError).toBe('History stopped')
  })
})

describe('native open and download', () => {
  it.each([
    [ok({}), 'open', 'opened'], [ok({}), 'reveal', 'revealed'],
    [refused('x', 'space-project/desktop-unavailable'), 'open', 'unavailable'],
    [refused('x', 'space-project/changed'), 'open', 'changed'], [refused('x', 'space-project/conflict'), 'open', 'changed'],
    [refused('x', 'space-project/forbidden'), 'open', 'denied'], [refused('x', 'space-project/invalid-path'), 'open', 'denied'],
    [refused('x', 'space-project/other'), 'open', 'failed'], [undefined, 'open', 'failed'],
  ] as const)('reports %o for %s as %s', async (reply, action, kind) => {
    const h = harness({ openProjectPath: async () => {
      if (reply === undefined) throw new Error('Carrier lost')
      return reply
    } })
    h.seed({ [key]: tab() })
    await h.store.openProjectPath(key, action, new AbortController().signal)
    expect(h.screen().projectFileNotice).toMatchObject({ kind, name: 'a.txt' })
    const seq = h.screen().projectFileNotice!.seq
    h.store.dismissProjectFileNotice(seq + 1)
    expect(h.screen().projectFileNotice).not.toBeNull()
    h.store.dismissProjectFileNotice(seq)
    expect(h.screen().projectFileNotice).toBeNull()
  })

  it('says opening is unavailable without a desktop, and stays silent once the gesture is obsolete', async () => {
    const h = harness({ openProjectPath: async () => ok({}) })
    h.seed({ [key]: tab({ desktopAvailable: false }) })
    await h.store.openProjectPath(key, 'open', new AbortController().signal)
    expect(h.screen().projectFileNotice?.kind).toBe('unavailable')
    h.set({ projectFileNotice: null })
    await h.store.openProjectPath('missing', 'open', new AbortController().signal)
    const aborted = new AbortController()
    aborted.abort()
    await h.store.openProjectPath(key, 'open', aborted.signal)
    h.seed({ [key]: tab() })
    for (const change of [() => { h.changeIdentity() }, () => { h.set({ spaceId: 'other' }) }, () => { h.set({ actorId: 'else' }) }]) {
      h.set({ spaceId: 'space', actorId: null })
      const running = h.store.openProjectPath(key, 'open', new AbortController().signal)
      change()
      await running
    }
    expect(h.screen().projectFileNotice).toBeNull()
  })

  type Frame = { readonly kind: string }
  const frames = (...items: Frame[]) => async function* () { yield* items }
  async function drain(h: ReturnType<typeof harness>, signal = new AbortController().signal, between: () => void = () => {}) {
    const seen: string[] = []
    for await (const frame of h.store.downloadProjectFile(key, signal)) { seen.push(frame.kind); between() }
    return seen
  }

  it('yields frames through completion and rejects a short or revoked transfer', async () => {
    const complete = harness({ downloadProject: frames({ kind: 'chunk' }, { kind: 'complete' }, { kind: 'chunk' }) })
    complete.seed({ [key]: tab() })
    expect(await drain(complete)).toEqual(['chunk', 'complete'])
    const short = harness({ downloadProject: frames({ kind: 'chunk' }) })
    short.seed({ [key]: tab() })
    await expect(drain(short)).rejects.toThrow('Project download was interrupted')
    for (const change of [
      (h: ReturnType<typeof harness>) => { h.set({ spaceId: 'other' }) },
      (h: ReturnType<typeof harness>) => { h.set({ actorId: 'else' }) },
      (h: ReturnType<typeof harness>) => { h.seed({ [key]: tab({ digest: 'changed' }) }) },
    ]) {
      const revoked = harness({ downloadProject: frames({ kind: 'chunk' }, { kind: 'chunk' }) })
      revoked.seed({ [key]: tab() })
      await expect(drain(revoked, undefined, () => { change(revoked) })).rejects.toThrow('Project download access changed')
    }
    const unsupported = harness()
    unsupported.seed({ [key]: tab() })
    await expect(drain(unsupported)).rejects.toThrow('Project download is unavailable')
  })
})

describe('editing, saving, discarding and closing', () => {
  const source = object('source', { path: 'src/a.txt' })

  it('keeps a draft only while it differs from the saved text of a writable text file', () => {
    const h = harness()
    h.seed({ [key]: tab() })
    h.store.editProjectFile('missing', 'x')
    h.store.editProjectFile(key, 'saved')
    expect(h.project().tabs[key]!.editVersion).toBe(0)
    h.store.editProjectFile(key, 'draft')
    expect(ProjectStore.hasUnsavedTabs(h.screen())).toBe(true)
    h.store.editProjectFile(key, 'saved')
    expect(h.project().tabs[key]).toMatchObject({ draft: null, editVersion: 2 })
    for (const blocked of [tab({ writable: false }), tab({ body: { kind: 'unavailable', reason: 'too-large' } })]) {
      h.seed({ [key]: blocked })
      h.store.editProjectFile(key, 'draft')
      expect(h.project().tabs[key]!.draft).toBeNull()
    }
  })

  it('saves only a writable, idle draft and keeps text typed during the write', async () => {
    const gate = deferred<RemoteResult<{ digest: string; byteSize: number }>>()
    const save = vi.fn(() => gate.promise)
    const h = harness({ saveProject: save })
    h.seed({ [key]: tab() })
    expect(await h.store.saveProjectFile('missing')).toBe(false)
    expect(await h.store.saveProjectFile(key)).toBe(true)
    h.seed({ [key]: tab({ draft: 'x', writable: false }) })
    expect(await h.store.saveProjectFile(key)).toBe(false)
    h.seed({ [key]: tab({ draft: 'first' }) })
    const saving = h.store.saveProjectFile(key)
    expect(await h.store.saveProjectFile(key)).toBe(false)
    h.store.editProjectFile(key, 'second')
    gate.resolve(ok({ digest: 'digest-2', byteSize: 5 }))
    expect(await saving).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ digest: 'digest-2', draft: 'second', body: { text: 'first' } })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ kind: 'unavailable', reason: 'too-large' }, ''],
    [{ kind: 'text', text: 'saved', mediaType: 'text/plain' }, 'saved'],
  ] as const)('keeps the replaced buffer text as a draft when a save lands over %o', async (body, draft) => {
    const gate = deferred<unknown>()
    const h = harness({ saveProject: () => gate.promise })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    const saving = h.store.saveProjectFile(key)
    h.seed({ [key]: tab({ body, saving: true }) })
    gate.resolve(ok({ digest: 'digest-2', byteSize: 4 }))
    expect(await saving).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ draft, body: { text: 'mine' } })
  })

  it('retains the draft after a refusal or a thrown save', async () => {
    const replies: (() => Promise<unknown>)[] = [async () => refused('Changed on disk'),
      async () => { throw new Error('Disk offline') }, async () => { throw 'Disk gone' }]
    const h = harness({ saveProject: () => replies.shift()!() })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    for (const message of ['Changed on disk', 'Disk offline', 'Disk gone']) {
      expect(await h.store.saveProjectFile(key)).toBe(false)
      expect(h.project().tabs[key]).toMatchObject({ draft: 'mine', saving: false, error: message })
    }
  })

  it.each([
    ['space-project/conflict', 'conflict'], ['space-project/forbidden', 'forbidden'],
    ['space-project/invalid-path', 'invalid-path'], ['space-project/too-large', 'too-large'],
    ['space-project/not-text', 'not-text'], ['gateway/disconnected', 'unconfirmed'], ['space/forbidden', 'failed'],
  ])('classifies a %s save refusal as %s and keeps the draft', async (code, expected) => {
    const h = harness({ saveProject: async () => refused('Refused', code) })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    expect(await h.store.saveProjectFile(key)).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ draft: 'mine', digest: 'digest-1', saveFailure: expected })
  })

  it('names a Git metadata save refusal and keeps the draft', async () => {
    const h = harness({ saveProject: async () => ({ ok: false, error: new RemoteError('space-project/invalid-path' as 'space/forbidden',
      'No', { relativePath: 'src/a.txt', reason: 'repository-metadata' }) }) })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    expect(await h.store.saveProjectFile(key)).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ draft: 'mine', saveFailure: 'repository-metadata' })
  })

  it('keeps a conflict visible while typing, and overwrites only against the digest read for that decision', async () => {
    const saves: Request<'saveProject'>[] = []
    const h = harness({
      saveProject: async (request: Request<'saveProject'>) => {
        saves.push(request)
        return request.expectedDigest === 'disk-digest' ? ok({ digest: 'saved-digest', byteSize: 5 })
          : refused('Changed', 'space-project/conflict')
      },
      readProject: async () => ok(file('src/a.txt', 'theirs', 'disk-digest')),
    })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    expect(await h.store.saveProjectFile(key)).toBe(false)
    h.store.editProjectFile(key, 'mine too')
    expect(h.project().tabs[key]).toMatchObject({ draft: 'mine too', saveFailure: 'conflict' })
    expect(await h.store.overwriteProjectFile(key)).toBe(true)
    expect(saves.map(request => [request.expectedDigest, request.text]))
      .toEqual([['digest-1', 'mine'], ['disk-digest', 'mine too']])
    expect(h.project().tabs[key]).toMatchObject({ draft: null, saveFailure: null, digest: 'saved-digest' })
  })

  it.each([['absent', 'not-saved'], ['unknown', 'unconfirmed'], [undefined, 'unconfirmed']])(
    'reports a save-failed outcome of %s as %s and keeps the draft', async (outcome, expected) => {
      const h = harness({ saveProject: async () => ({ ok: false, error: new RemoteError('space-project/save-failed' as 'space/forbidden',
        'Reason', { relativePath: 'src/a.txt', outcome }) }) })
      h.seed({ [key]: tab({ draft: 'mine' }) })
      expect(await h.store.saveProjectFile(key)).toBe(false)
      expect(h.project().tabs[key]).toMatchObject({ draft: 'mine', saveFailure: expected })
    })

  it('records the editing limit of a too-large refusal', async () => {
    const h = harness({ saveProject: async () => ({ ok: false, error: new RemoteError('space-project/too-large' as 'space/forbidden',
      'Large', { relativePath: 'src/a.txt', limit: 12 }) }) })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    expect(await h.store.saveProjectFile(key)).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ draft: 'mine', saveFailure: 'too-large', saveLimit: 12 })
  })

  it('reads history on screen again after a save', async () => {
    const history = vi.fn(async () => resolved({ items: [], completeness: 'complete' }))
    const h = harness({ saveProject: async () => ok({ digest: 'd', byteSize: 6 }), dataHistory: history })
    h.seed({ [key]: tab({ dataObject: source, dataHistory: [source.version], draft: 'edited' }) })
    expect(await h.store.saveProjectFile(key)).toBe(true)
    expect(history).toHaveBeenCalledTimes(1)
    expect(h.project().tabs[key]).toMatchObject({ dataObject: source, dataHistory: [] })
  })

  it('ignores a save, read or failure that lands after the tab closed', async () => {
    for (const run of [
      (h: ReturnType<typeof harness>) => h.store.saveProjectFile(key),
      (h: ReturnType<typeof harness>) => h.store.discardProjectFile(key),
    ]) {
      for (const fail of [false, true]) {
        const gate = deferred<unknown>()
        const h = harness({ saveProject: () => gate.promise, readProject: () => gate.promise })
        h.seed({ [key]: tab({ draft: 'mine' }) })
        const running = run(h)
        h.seed({})
        if (fail) gate.reject(new Error('after close'))
        else gate.resolve(ok(file('src/a.txt')))
        await running
        expect(h.project().tabs).toEqual({})
      }
    }
  })

  it('discards a draft by reading disk again, keeping newer typing and reporting failures', async () => {
    const replies: (() => Promise<unknown>)[] = [async () => ok(file('src/a.txt', 'disk', 'digest-2'))]
    const h = harness({ readProject: () => replies.shift()!() })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    await h.store.discardProjectFile('missing')
    await h.store.discardProjectFile(key)
    expect(h.project().tabs[key]).toMatchObject({ draft: null, reset: 1, digest: 'digest-2' })
    for (const [reply, message] of [
      [async () => refused('Gone'), 'Gone'], [async () => { throw new Error('Offline') }, 'Offline'],
      [async () => { throw 'Stopped' }, 'Stopped'],
    ] as const) {
      replies.push(reply)
      await h.store.discardProjectFile(key)
      expect(h.project().tabs[key]).toMatchObject({ saving: false, error: message })
    }
    for (const [typed, body, expected] of [
      ['typed meanwhile', undefined, 'typed meanwhile'],
      [null, undefined, 'saved'],
      [null, { kind: 'unavailable', reason: 'too-large' }, null],
    ] as const) {
      const gate = deferred<unknown>()
      replies.push(() => gate.promise)
      h.seed({ [key]: tab({ ...body === undefined ? {} : { body } }) })
      const running = h.store.discardProjectFile(key)
      await h.store.discardProjectFile(key)
      const live = h.project().tabs[key]!
      h.seed({ [key]: { ...live, draft: typed, editVersion: live.editVersion + 1 } })
      gate.resolve(ok(file('src/a.txt', 'disk')))
      await running
      expect(h.project().tabs[key]).toMatchObject({ draft: expected, reset: 0 })
    }
  })

  it('rereads a Data Tree file through its latest listing', async () => {
    const latest = object('source', { path: 'src/a.txt', version: { ...source.version, digest: 'digest-1' } })
    const reads: string[] = []
    let listed = true
    const h = harness({
      dataQuery: async () => resolved({ items: listed ? [latest] : [], completeness: 'complete' }),
      dataRead: async ({ reference }: Request<'dataRead'>) => {
        reads.push(reference.target.objectId)
        return resolved({ object: latest, content: '', encoding: 'utf8', offset: 0, totalBytes: 0, truncated: false })
      },
      readProject: async () => ok(file('src/a.txt')),
    }, { snapshot: { space: {}, mounts: [{ id: 'mount' }] } as SpaceScreen['snapshot'] })
    for (const present of [true, false]) {
      listed = present
      h.seed({ [projectTabKey('mount', 'a.txt')]: tab({ relativePath: 'a.txt', dataObject: source, draft: 'mine' }) })
      await h.store.discardProjectFile(projectTabKey('mount', 'a.txt'))
      expect(h.project().tabs[projectTabKey('mount', 'a.txt')]).toMatchObject({ draft: null, dataObject: { name: 'source' } })
    }
    expect(reads).toEqual(['source', 'source'])
  })

  it('keeps the conflict and the loaded digest when text is typed while a discard reloads', async () => {
    const gate = deferred<unknown>()
    const saveProject = vi.fn(async (_request: { expectedDigest: string }) => refused('Changed', 'space-project/conflict'))
    const h = harness({ readProject: () => gate.promise, saveProject })
    h.seed({ [key]: tab({ draft: 'mine', saveFailure: 'conflict', error: 'Changed' }) })
    const loaded = h.project().tabs[key]!.digest
    const running = h.store.discardProjectFile(key)
    const live = h.project().tabs[key]!
    h.seed({ [key]: { ...live, draft: 'typed meanwhile', editVersion: live.editVersion + 1 } })
    gate.resolve(ok(file('src/a.txt', 'external', 'digest-external')))
    await running
    expect(h.project().tabs[key]).toMatchObject({
      draft: 'typed meanwhile', digest: loaded, saveFailure: 'conflict', error: 'Changed', saving: false,
    })
    await h.store.saveProjectFile(key)
    expect(saveProject).toHaveBeenCalledWith(expect.objectContaining({ expectedDigest: loaded }))
  })

  it('asks before closing unsaved text, and closes only the captured file after the decision holds', async () => {
    const gate = deferred<unknown>()
    let reply: () => Promise<unknown> = async () => refused('Conflict')
    const h = harness({ saveProject: () => reply() })
    const other = projectTabKey('mount', 'b')
    h.seed({ [key]: tab({ draft: 'mine' }), [other]: tab({ relativePath: 'b' }) })
    h.store.closeProjectFile('missing')
    expect(await h.store.confirmProjectClose('discard')).toBe(false)
    h.store.closeProjectFile(key)
    expect(h.project().closeRequest).toEqual({ key })
    h.store.cancelProjectClose()
    expect(h.project().closeRequest).toBeNull()
    h.store.closeProjectFile(key)
    expect(await h.store.confirmProjectClose('save')).toBe(false)
    reply = () => gate.promise
    const saving = h.store.confirmProjectClose('save')
    expect(await h.store.confirmProjectClose('discard')).toBe(false)
    h.store.cancelProjectClose()
    gate.resolve(ok({ digest: 'digest-2', byteSize: 4 }))
    expect(await saving).toBe(false)
    expect(h.project().tabs[key]).toBeDefined()
    h.store.closeProjectFile(other)
    expect(h.project().tabs[other]).toBeUndefined()
    h.store.editProjectFile(key, 'again')
    h.store.closeProjectFile(key)
    expect(await h.store.confirmProjectClose('discard')).toBe(true)
    expect(h.project()).toMatchObject({ tabs: {}, selected: null, closeRequest: null })
  })

  it('keeps the file open when the decided tab is gone or a newer edit follows the save', async () => {
    const h = harness({ saveProject: async () => ok({ digest: 'digest-2', byteSize: 4 }) })
    h.seed({ [key]: tab({ draft: 'mine' }) })
    h.store.closeProjectFile(key)
    const state = h.project()
    h.set({ projectWorkspaces: { [h.scope]: { ...state, tabs: {} } } })
    expect(await h.store.confirmProjectClose('discard')).toBe(false)
    h.seed({ [key]: tab({ draft: 'mine' }) })
    h.store.closeProjectFile(key)
    const deciding = h.store.confirmProjectClose('save')
    queueMicrotask(() => { h.store.editProjectFile(key, 'typed after saving') })
    expect(await deciding).toBe(false)
    expect(h.project().tabs[key]!.draft).toBe('typed after saving')
  })
})

describe('new files', () => {
  const create = (reply: () => Promise<unknown>, listed = false) => {
    const browse = vi.fn(async () => ok({ entries: [], truncated: false }))
    const h = harness({ createProjectFile: reply, browseProject: browse, readProject: async () => ok(file('notes/new.md', '# new', 'd')) })
    h.seed({}, listed ? [entry('x')] : [])
    return { h, browse }
  }

  it('opens a created file', async () => {
    const { h } = create(async () => ok({ digest: 'd', byteSize: 5 }))
    expect(await h.store.createProjectFile('mount', 'notes/new.md', '# new')).toEqual({ status: 'created' })
    expect(h.project().selected).toBe(projectTabKey('mount', 'notes/new.md'))
  })

  it.each([
    ['forbidden'], ['invalid-path'], ['exists'], ['missing-parent'], ['too-large'], ['not-text'],
  ])('reports the %s refusal without opening a tab', async (reason) => {
    const { h } = create(async () => refused('No', `space-project/${reason}`))
    expect(await h.store.createProjectFile('mount', 'notes/new.md', '')).toEqual({ status: reason })
    expect(h.project().tabs).toEqual({})
  })

  it('reports a named Git metadata refusal of a new file', async () => {
    const { h } = create(async () => ({ ok: false, error: new RemoteError('space-project/invalid-path' as 'space/forbidden', 'No',
      { relativePath: '.git/config', reason: 'repository-metadata' }) }))
    expect(await h.store.createProjectFile('mount', '.git/config', '')).toEqual({ status: 'repository-metadata' })
    expect(h.project().tabs).toEqual({})
  })

  it.each([
    ['an absent outcome', async () => ({ ok: false, error: new RemoteError('space-project/create-failed' as 'space/forbidden', 'x',
      { outcome: 'absent' }) }), 'absent'],
    ['an unknown outcome', async () => ({ ok: false, error: new RemoteError('space-project/create-failed' as 'space/forbidden', 'x',
      { outcome: 'unknown' }) }), 'unknown'],
    ['a lost connection', async () => refused('Gone', 'gateway/disconnected'), 'unknown'],
    ['a thrown carrier error', async (): Promise<unknown> => { throw new Error('offline') }, 'unknown'],
  ])('reports %s as %s', async (_name, reply, status) => {
    const { h, browse } = create(reply, true)
    expect(await h.store.createProjectFile('mount', 'new.md', '')).toEqual({ status })
    expect(browse.mock.calls.length).toBe(status === 'unknown' ? 1 : 0)
  })
})

describe('split panes', () => {
  const second = projectTabKey('mount', 'src/b.txt')
  const open = () => {
    const h = harness()
    h.seed({ [key]: tab({ draft: 'kept' }), [second]: tab({ relativePath: 'src/b.txt' }) })
    return h
  }
  const panes = (h: ReturnType<typeof harness>) => projectPanes(h.project()).map(pane => [pane.id, pane.keys, pane.selected, pane.focused])

  it('splits, focuses, moves and merges without changing buffers', () => {
    const h = open()
    h.store.toggleProjectSplit()
    expect(panes(h)).toEqual([['start', [key], key, true], ['end', [second], second, false]])
    h.store.focusProjectPane('end')
    expect(h.project().selected).toBe(second)
    h.store.selectProjectTab(key)
    expect(panes(h)).toEqual([['start', [key], key, true], ['end', [second], second, false]])
    h.store.moveProjectTab(key)
    expect(panes(h)).toEqual([['start', [], null, false], ['end', [second, key], key, true]])
    h.store.toggleProjectSplit()
    expect(panes(h)).toEqual([['start', [key, second], key, true]])
    expect(h.project().tabs[key]!.draft).toBe('kept')
  })

  it('splits when a file is moved from a single pane and keeps panes consistent after a close', () => {
    const h = open()
    h.store.moveProjectTab(second)
    expect(panes(h)).toEqual([['start', [key], key, false], ['end', [second], second, true]])
    h.store.closeProjectFile(second)
    expect(panes(h)).toEqual([['start', [key], key, false], ['end', [], null, true]])
    h.store.setProjectViewMode(key, 'preview')
    expect(h.project().tabs[key]).toMatchObject({ mode: 'preview', draft: 'kept' })
  })

  it('keeps another reader from seeing a draft and returns it to the same reader', () => {
    const h = open()
    h.set({ actorId: 'reader' })
    h.store.selectProjectTab(key)
    expect(h.screen().projectWorkspaces![projectScope('space', 'reader')]).toBeUndefined()
    h.set({ actorId: null })
    expect(h.project().tabs[key]!.draft).toBe('kept')
  })
})

describe('overwriting after a conflict', () => {
  const conflicted = () => tab({ draft: 'mine', saveFailure: 'conflict', error: 'changed' })

  it('does nothing without a Space, an open tab, an idle buffer or a draft', async () => {
    const read = vi.fn()
    const closed = harness({ readProject: read }, { spaceId: null })
    expect(await closed.store.overwriteProjectFile(key)).toBe(false)
    for (const blocked of [tab(), tab({ draft: 'mine', saving: true })]) {
      const h = harness({ readProject: read })
      h.seed({ [key]: blocked })
      expect(await h.store.overwriteProjectFile(key)).toBe(false)
      expect(await h.store.overwriteProjectFile('missing')).toBe(false)
    }
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    ['throws an error', async (): Promise<unknown> => { throw new Error('offline') }, { error: 'offline', saveFailure: 'failed' }],
    ['throws a value', async (): Promise<unknown> => { throw 'dropped' }, { error: 'dropped', saveFailure: 'failed' }],
    ['is refused', async () => refused('No access', 'space-project/forbidden'), { error: 'No access', saveFailure: 'forbidden' }],
    ['finds bytes', async () => ok({ ...file('src/a.txt'), body: { kind: 'unavailable', reason: 'too-large' } }),
      { error: null, saveFailure: 'not-text' }],
    ['finds a read-only file', async () => ok({ ...file('src/a.txt'), writable: false }), { error: null, saveFailure: 'not-text' }],
  ])('keeps the draft and writes nothing when the fresh read %s', async (_name, readProject, expected) => {
    const save = vi.fn()
    const h = harness({ readProject, saveProject: save })
    h.seed({ [key]: conflicted() })
    expect(await h.store.overwriteProjectFile(key)).toBe(false)
    expect(h.project().tabs[key]).toMatchObject({ ...expected, draft: 'mine', saving: false })
    expect(save).not.toHaveBeenCalled()
  })

  it.each(['the tab closed', 'the reader changed'])('writes nothing when %s during the fresh read', async (change) => {
    const gate = deferred<unknown>()
    const save = vi.fn()
    const h = harness({ readProject: () => gate.promise, saveProject: save })
    h.seed({ [key]: conflicted() })
    const pending = h.store.overwriteProjectFile(key)
    if (change === 'the tab closed') h.seed({})
    else h.set({ actorId: 'someone-else' })
    gate.resolve(ok(file('src/a.txt', 'theirs', 'digest-2')))
    expect(await pending).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps the loaded media type of text and labels a replaced non-text body as plain text', async () => {
    const h = harness({ saveProject: async () => ok({ digest: 'digest-2', byteSize: 4 }) })
    h.seed({ [key]: tab({ draft: 'mine', body: { kind: 'bytes', mediaType: 'application/octet-stream', data: '' } }) })
    expect(await h.store.saveProjectFile(key)).toBe(true)
    expect(h.project().tabs[key]!.body).toEqual({ kind: 'text', text: 'mine', mediaType: 'text/plain' })
  })
})

describe('guards without a Space or a target', () => {
  it('refuses a new file without a Space', async () => {
    const create = vi.fn()
    const h = harness({ createProjectFile: create }, { spaceId: null })
    expect(await h.store.createProjectFile('mount', 'a.md', '')).toEqual({ status: 'forbidden' })
    expect(create).not.toHaveBeenCalled()
  })

  it('reads a refusal whose details are missing as an ordinary invalid path', async () => {
    const h = harness({ createProjectFile: async () => ({ ok: false, error: { code: 'space-project/invalid-path', message: 'No' } }) })
    expect(await h.store.createProjectFile('mount', 'a.md', '')).toEqual({ status: 'invalid-path' })
  })

  it('leaves panes and tabs unchanged for unknown keys and the focused pane', () => {
    const second = projectTabKey('mount', 'src/b.txt')
    const h = harness()
    h.seed({ [key]: tab(), [second]: tab({ relativePath: 'src/b.txt' }) })
    const before = h.project()
    h.store.focusProjectPane('end')
    h.store.moveProjectTab('missing')
    h.store.setProjectViewMode('missing', 'preview')
    expect(h.project()).toEqual(before)
    h.store.toggleProjectSplit()
    const split = h.project()
    h.store.focusProjectPane('start')
    expect(h.project()).toEqual(split)
  })

  it('splits a lone file into an empty focused second pane and merges back to it', () => {
    const h = harness()
    h.seed({ [key]: tab() })
    h.store.toggleProjectSplit()
    expect(h.project()).toMatchObject({ selected: null, split: { endKeys: [], focus: 'end', other: key } })
    h.store.toggleProjectSplit()
    expect(h.project()).toMatchObject({ selected: key, split: null })
  })

  it('moves a file back to the first pane and falls back inside the other pane after closing it', () => {
    const second = projectTabKey('mount', 'src/b.txt'), third = projectTabKey('mount', 'src/c.txt')
    const h = harness()
    h.seed({ [key]: tab(), [second]: tab({ relativePath: 'src/b.txt' }), [third]: tab({ relativePath: 'src/c.txt' }) })
    h.store.moveProjectTab(second)
    h.store.moveProjectTab(third)
    h.store.moveProjectTab(second)
    expect(projectPanes(h.project()).map(pane => [pane.keys, pane.selected])).toEqual([[[key, second], second], [[third], third]])
    h.store.selectProjectTab(third)
    h.store.closeProjectFile(second)
    expect(h.project()).toMatchObject({ selected: third, split: { focus: 'end', other: key, endKeys: [third] } })
    h.store.selectProjectTab(key)
    h.store.closeProjectFile(third)
    expect(h.project()).toMatchObject({ selected: key, split: { focus: 'start', other: null, endKeys: [] } })
  })

  it('opens a file into the focused second pane', async () => {
    const h = harness({ readProject: async () => ok(file('src/new.txt')) })
    h.seed({ [key]: tab() })
    h.store.toggleProjectSplit()
    await h.store.openProjectFile('mount', 'src/new.txt')
    expect(projectPanes(h.project()).map(pane => [pane.id, pane.keys])).toEqual(
      [['start', [key]], ['end', [projectTabKey('mount', 'src/new.txt')]]])
  })
})
