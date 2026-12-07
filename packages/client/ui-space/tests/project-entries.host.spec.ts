/** Rename, move, delete and upload of linked-project entries against a scripted Space Remote. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { bytesToBase64, followProjectMove, projectScope, projectTabKey, type ProjectEntry, type ProjectTab, type ProjectWorkbenchState } from '../src/client/project.ts'
import { ProjectStore } from '../src/client/project-store.ts'
import type { SpaceApi, SpaceScreen } from '../src/client/store-types.ts'

const ok = <T>(value: T) => ({ ok: true as const, value })
const refused = (code: string, details: unknown = {}) => ({ ok: false as const, error: new RemoteError(code as 'space/forbidden', 'No', details as {}) })

function tab(relativePath: string, extra: Partial<ProjectTab> = {}): ProjectTab {
  return { mountId: 'mount', relativePath, body: { kind: 'text', text: 'saved', mediaType: 'text/plain' }, digest: 'd', writable: true,
    reset: 0, editVersion: 0, draft: null, saving: false, error: null, ...extra }
}
const entry = (relativePath: string): ProjectEntry => ({ name: relativePath, relativePath, kind: 'file', byteSize: 1, mediaType: 'text/plain' })
const key = (path: string, mount: string | null = 'mount') => projectTabKey(mount, path)

function state(tabs: Record<string, ProjectTab>, extra: Partial<ProjectWorkbenchState> = {}): ProjectWorkbenchState {
  return { mountId: 'mount', relativePath: '', entries: [], truncated: false, loading: false, error: null,
    selected: Object.keys(tabs)[0] ?? null, tabs, closeRequest: null, directories: {}, ...extra }
}

describe('followProjectMove', () => {
  it('rewrites tabs, selection, panes, close request and listings under a moved directory only', () => {
    const before = state({
      [key('guides/a.md')]: tab('guides/a.md', { draft: 'mine' }), [key('guides/sub/b.md')]: tab('guides/sub/b.md'),
      [key('guides-other/c.md')]: tab('guides-other/c.md'), [key('guides/a.md', 'other')]: tab('guides/a.md', { mountId: 'other' }),
    }, {
      selected: key('guides/a.md'), closeRequest: { key: key('guides/sub/b.md') },
      split: { endKeys: [key('guides/sub/b.md')], focus: 'start', other: key('guides/sub/b.md') },
      directories: { [key('guides')]: { entries: [entry('guides/a.md')], truncated: false, loading: false, error: null, expanded: true },
        [key('guides/sub')]: { entries: [], truncated: false, loading: false, error: null, expanded: true },
        [key('')]: { entries: [entry('guides')], truncated: false, loading: false, error: null, expanded: true } },
    })
    const after = followProjectMove(before, { mountId: 'mount', from: 'guides', to: 'notes' })
    expect(Object.keys(after.tabs)).toEqual([key('notes/a.md'), key('notes/sub/b.md'), key('guides-other/c.md'), key('guides/a.md', 'other')])
    expect(after.tabs[key('notes/a.md')]).toMatchObject({ relativePath: 'notes/a.md', draft: 'mine' })
    expect(after.selected).toBe(key('notes/a.md'))
    expect(after.closeRequest).toEqual({ key: key('notes/sub/b.md') })
    expect(after.split).toEqual({ endKeys: [key('notes/sub/b.md')], focus: 'start', other: key('notes/sub/b.md') })
    expect(Object.keys(after.directories)).toEqual([key('')])
  })

  it('returns the same state for an unrelated move and handles empty selections', () => {
    const before = state({ [key('a.txt')]: tab('a.txt') }, { selected: null, split: { endKeys: [], focus: 'start', other: null } })
    expect(followProjectMove(before, { mountId: 'mount', from: 'x', to: 'y' })).toBe(before)
    const single = state({ [key('a.txt')]: tab('a.txt') })
    expect(followProjectMove(single, { mountId: 'mount', from: 'a.txt', to: 'b.txt' }).selected).toBe(key('b.txt'))
    expect(followProjectMove(single, { mountId: 'mount', from: 'a.txt', to: 'b.txt' }).split).toBeUndefined()
  })
})

it('encodes bytes in chunks', () => {
  expect(bytesToBase64(new Uint8Array([104, 105]))).toBe('aGk=')
  const large = new Uint8Array(0x8000 * 2 + 3).fill(65)
  expect(atob(bytesToBase64(large))).toBe('A'.repeat(large.length))
})

function harness(api: Partial<Record<keyof SpaceApi, unknown>>, screen: Partial<SpaceScreen> = {}) {
  let current = { spaceId: 'space', actorId: null, snapshot: null, ...screen } as SpaceScreen
  const store = new ProjectStore({ api: api as SpaceApi, screen: () => current, replace: (next) => { current = next },
    identityGeneration: () => 0, cancelReferenceNavigation: () => {} })
  const scope = projectScope('space', null)
  return { store, scope, project: () => current.projectWorkspaces![scope]!,
    seed(tabs: Record<string, ProjectTab>, entries: readonly ProjectEntry[] = []) {
      current = { ...current, projectWorkspaces: { [scope]: state(tabs, { directories: { [key('')]: { entries, truncated: false,
        loading: false, error: null, expanded: true } } }) } }
    } }
}

describe('renameProjectEntry', () => {
  it('moves the open buffers with the entry and reloads the listed parent', async () => {
    const browse = vi.fn(async () => ok({ entries: [entry('b.txt')], truncated: false }))
    const rename = vi.fn(async () => ok({ mountId: 'mount', from: 'a.txt', to: 'b.txt', pagesMoved: 0 }))
    const h = harness({ renameProjectPath: rename, browseProject: browse })
    h.seed({ [key('a.txt')]: tab('a.txt', { draft: 'unsaved' }) }, [entry('a.txt')])
    expect(await h.store.renameProjectEntry('mount', 'a.txt', 'b.txt')).toEqual({ status: 'done' })
    expect(rename).toHaveBeenCalledWith({ spaceId: 'space', actorId: 'owner', mountId: 'mount', relativePath: 'a.txt', to: 'b.txt' })
    expect(h.project().tabs[key('b.txt')]).toMatchObject({ relativePath: 'b.txt', draft: 'unsaved' })
    expect(h.project().directories[key('')]?.entries.map(item => item.relativePath)).toEqual(['b.txt'])
  })

  it.each([
    ['space-project/exists', 'exists'], ['space-project/missing', 'missing'], ['space-project/missing-parent', 'missing-parent'],
    ['space-project/invalid-path', 'invalid-path'], ['space-project/into-itself', 'into-itself'],
    ['space-project/cross-device', 'cross-device'], ['space-project/trash-unavailable', 'trash-unavailable'],
    ['space-project/forbidden', 'forbidden'], ['space-project/move-failed', 'failed'], ['gateway/disconnected', 'unknown'],
  ])('reports %s as %s and leaves open buffers alone', async (code, status) => {
    const h = harness({ renameProjectPath: async () => refused(code) })
    h.seed({ [key('a.txt')]: tab('a.txt') })
    expect(await h.store.renameProjectEntry('mount', 'a.txt', 'b.txt')).toEqual({ status })
    expect(Object.keys(h.project().tabs)).toEqual([key('a.txt')])
  })

  it('names repository metadata, a thrown carrier failure and a missing Space', async () => {
    const meta = harness({ renameProjectPath: async () => refused('space-project/invalid-path', { reason: 'repository-metadata' }) })
    expect(await meta.store.renameProjectEntry('mount', 'a', 'b')).toEqual({ status: 'repository-metadata' })
    const thrown = harness({ renameProjectPath: async () => { throw new Error('offline') } })
    expect(await thrown.store.renameProjectEntry('mount', 'a', 'b')).toEqual({ status: 'unknown' })
    const none = harness({}, { spaceId: null })
    expect(await none.store.renameProjectEntry('mount', 'a', 'b')).toEqual({ status: 'forbidden' })
  })

  it('also follows a move announced for every reader of the Space and skips other Spaces', () => {
    const h = harness({})
    h.seed({ [key('a.txt')]: tab('a.txt') })
    h.store.followProjectMove('other', { mountId: 'mount', from: 'a.txt', to: 'z.txt' })
    expect(Object.keys(h.project().tabs)).toEqual([key('a.txt')])
    h.store.followProjectMove('space', { mountId: 'mount', from: 'a.txt', to: 'z.txt' })
    expect(Object.keys(h.project().tabs)).toEqual([key('z.txt')])
    h.store.followProjectMove('space', { mountId: 'mount', from: 'nothing', to: 'z' })
    expect(Object.keys(h.project().tabs)).toEqual([key('z.txt')])
  })
})

describe('deleteProjectEntry', () => {
  it('closes clean tabs under the entry, keeps drafts and reloads the parent', async () => {
    const del = vi.fn(async () => ok({ trashedAs: 'x' }))
    const h = harness({ deleteProjectPath: del, browseProject: async () => ok({ entries: [], truncated: false }) })
    h.seed({ [key('guides/a.md')]: tab('guides/a.md'), [key('guides/b.md')]: tab('guides/b.md', { draft: 'keep' }),
      [key('guides/c.md')]: tab('guides/c.md', { saving: true }), [key('other.md')]: tab('other.md') }, [entry('guides')])
    expect(await h.store.deleteProjectEntry('mount', 'guides')).toEqual({ status: 'done' })
    expect(Object.keys(h.project().tabs)).toEqual([key('guides/b.md'), key('guides/c.md'), key('other.md')])
    expect(h.project().directories[key('')]?.entries).toEqual([])
  })

  it('reports refusals and a missing Space', async () => {
    const h = harness({ deleteProjectPath: async () => refused('space-project/trash-unavailable') })
    expect(await h.store.deleteProjectEntry('mount', 'a')).toEqual({ status: 'trash-unavailable' })
    const thrown = harness({ deleteProjectPath: async () => { throw new Error('x') } })
    expect(await thrown.store.deleteProjectEntry('mount', 'a')).toEqual({ status: 'unknown' })
    expect(await harness({}, { spaceId: null }).store.deleteProjectEntry('mount', 'a')).toEqual({ status: 'forbidden' })
  })
})

describe('uploadProjectFile', () => {
  it('reloads the listed folder after a stored file, an existing one or an unknown outcome', async () => {
    const browse = vi.fn(async () => ok({ entries: [entry('up.bin')], truncated: false }))
    const h = harness({ uploadProjectFile: async () => ok({ digest: 'd', byteSize: 1 }), browseProject: browse })
    h.seed({}, [])
    expect(await h.store.uploadProjectFile('mount', 'up.bin', 'AAAA')).toEqual({ status: 'done' })
    expect(browse).toHaveBeenCalledTimes(1)
    const exists = harness({ uploadProjectFile: async () => refused('space-project/exists'), browseProject: browse })
    exists.seed({})
    expect(await exists.store.uploadProjectFile('mount', 'up.bin', 'AAAA')).toEqual({ status: 'exists' })
    expect(browse).toHaveBeenCalledTimes(2)
  })

  it('maps upload refusals and failures', async () => {
    const big = harness({ uploadProjectFile: async () => refused('space-project/upload-refused', { reason: 'too-large' }) })
    expect(await big.store.uploadProjectFile('mount', 'a', 'AAAA')).toEqual({ status: 'too-large' })
    const bad = harness({ uploadProjectFile: async () => refused('space-project/upload-refused', { reason: 'not-base64' }) })
    expect(await bad.store.uploadProjectFile('mount', 'a', 'AAAA')).toEqual({ status: 'not-base64' })
    const thrown = harness({ uploadProjectFile: async () => { throw new Error('x') } })
    expect(await thrown.store.uploadProjectFile('mount', 'a', 'AAAA')).toEqual({ status: 'unknown' })
    expect(await harness({}, { spaceId: null }).store.uploadProjectFile('mount', 'a', 'AAAA')).toEqual({ status: 'forbidden' })
  })
})
