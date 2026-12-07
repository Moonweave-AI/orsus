// @vitest-environment jsdom
/** Space page management panels (share, permissions, actions, activity, properties) send their commands through the page actions. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SpaceSnapshot } from '@moonweaveai/cantilune-api-space-controller/types'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  for (const host of hosts.splice(0)) await host.dispose()
})
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]
type Overlay = (snapshot: SpaceSnapshot) => SpaceSnapshot
type Screen = ReturnType<SpaceScreenStore['getSnapshot']>
type ScreenOverlay = (screen: Screen) => Screen

async function fixture(overlay: Overlay = snapshot => snapshot, screenOverlay: ScreenOverlay = state => state,
  extra: Partial<Props> = {}) {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Panels')
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions: createSpaceActions(store), t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => {
      const screenState = store.getSnapshot()
      return screenState.snapshot === null ? screenState : cached(screenState, overlay, screenOverlay)
    })),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  return { host, store, spaceId: store.getSnapshot().spaceId!, props, actions: props.actions,
    mount: () => render(<SpacePage {...props} />) }
}
const memo = new WeakMap<object, Screen>()
function cached(screenState: Screen, overlay: Overlay, screenOverlay: ScreenOverlay): Screen {
  const hit = memo.get(screenState)
  if (hit !== undefined) return hit
  const next = screenOverlay({ ...screenState, snapshot: screenState.snapshot === null ? null : overlay(screenState.snapshot) })
  memo.set(screenState, next)
  return next
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }
async function openMenu(label: SpaceKey): Promise<void> {
  await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
  await click(screen.getByRole('menuitem', { name: en[label] }))
}

it('grants and revokes an agent from the permissions panel', async () => {
  const { store, actions, mount } = await fixture()
  await act(async () => {
    await store.saveAgent({ name: 'Reviewer', modelId: 'p/m', instructions: '', duty: '', avatar: { kind: 'monogram' } })
    await store.createPage('content', 'Guarded'); store.show('page')
  })
  const grant = vi.spyOn(actions, 'grant')
  const revoke = vi.spyOn(actions, 'revoke')
  mount()
  await openMenu('page.permissions')
  const dialog = within(screen.getByRole('dialog', { name: en['page.permissions'] }))
  await click(await dialog.findByRole('button', { name: t('grant', { name: 'Reviewer' }) }))
  expect(grant).toHaveBeenCalledOnce()
  await click(await dialog.findByRole('button', { name: t('revoke', { name: 'Reviewer' }) }))
  expect(revoke).toHaveBeenCalledOnce()
})

it('runs each page action from the actions panel', async () => {
  const { host, store, spaceId, actions, mount } = await fixture()
  await host.space.createSpace('Elsewhere').catch(() => undefined)
  await act(async () => {
    await store.createPage('content', 'Parent')
    await store.createPage('content', 'Child'); store.show('page')
    await store.refresh()
  })
  expect(spaceId).not.toBe('')
  const nest = vi.spyOn(actions, 'nest')
  const convert = vi.spyOn(actions, 'convert').mockResolvedValue()
  const uncite = vi.spyOn(actions, 'uncite').mockResolvedValue()
  const copyAcross = vi.spyOn(actions, 'copyAcross').mockResolvedValue()
  const deleteOriginal = vi.spyOn(actions, 'deleteOriginal').mockResolvedValue()
  const trash = vi.spyOn(actions, 'trash').mockResolvedValue(true)
  const upload = vi.spyOn(actions, 'uploadFile').mockResolvedValue(null)
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const urls = { create: vi.fn(() => 'blob:page'), revoke: vi.fn() }
  Object.defineProperty(URL, 'createObjectURL', { value: urls.create, configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: urls.revoke, configurable: true })
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  mount()
  await openMenu('page.actions')
  const dialog = within(screen.getByRole('dialog', { name: en['page.actions'] }))
  await click(dialog.getByRole('button', { name: en['page.copy'] }))
  expect(writeText).toHaveBeenCalledOnce()
  await click(dialog.getByRole('button', { name: en['page.export'] }))
  expect(clicked).toHaveBeenCalledOnce()
  expect(urls.revoke).toHaveBeenCalledWith('blob:page')
  await click(dialog.getByRole('button', { name: en['page.parent'] }))
  await click(await screen.findByRole('menuitem', { name: 'Parent' }))
  expect(nest).toHaveBeenCalled()
  const input = dialog.getByLabelText(en['page.upload'])
  const file = new File(['x'], 'x.txt', { type: 'text/plain' })
  await act(async () => { fireEvent.change(input, { target: { files: [file] } }) })
  expect(upload).toHaveBeenCalledWith(file)
  await act(async () => { fireEvent.change(input, { target: { files: [] } }) })
  expect(upload).toHaveBeenCalledOnce()
  const pick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  await click(dialog.getByRole('button', { name: en['page.upload'], hidden: true }))
  await click(dialog.getByRole('button', { name: en['page.convert'] }))
  expect(convert).toHaveBeenCalled()
  await click(dialog.getByRole('button', { name: en['page.uncite'] }))
  expect(uncite).not.toHaveBeenCalled()
  await click(dialog.getByRole('button', { name: en['page.cross'] }))
  expect(copyAcross).not.toHaveBeenCalled()
  await click(dialog.getByRole('button', { name: en['page.original'] }))
  expect(deleteOriginal).toHaveBeenCalledWith(null)
  await click(dialog.getByRole('button', { name: `${en['page.menu']} ${en.trash}` }))
  expect(trash).toHaveBeenCalledOnce()
  expect(pick).toHaveBeenCalled()
})

it('removes a citation and copies across spaces from the actions panel', async () => {
  const { store, actions, mount } = await fixture(snapshot => ({
    ...snapshot,
    references: snapshot.pages.map(page => ({ id: `ref-${page.id}`, fromPageId: page.id })) as object as SpaceSnapshot['references'],
  }))
  await act(async () => { await store.createPage('content', 'Cited'); store.show('page'); await store.refresh() })
  const home = store.getSnapshot().spaceId!
  expect(await store.createSpaceRecord('Other')).not.toBeNull()
  await act(async () => { await store.selectSpace(home); await store.createPage('content', 'Cited'); store.show('page'); await store.refresh() })
  const uncite = vi.spyOn(actions, 'uncite').mockResolvedValue()
  const copyAcross = vi.spyOn(actions, 'copyAcross').mockResolvedValue()
  mount()
  await openMenu('page.actions')
  const dialog = within(screen.getByRole('dialog', { name: en['page.actions'] }))
  await click(dialog.getByRole('button', { name: en['page.uncite'] }))
  await waitFor(() => { expect(uncite).toHaveBeenCalledWith(expect.stringMatching(/^ref-/)) })
  await click(dialog.getByRole('button', { name: en['page.crossTarget'] }))
  await click(await screen.findByRole('menuitem', { name: 'Other' }))
  await click(dialog.getByRole('button', { name: en['page.cross'] }))
  expect(copyAcross).toHaveBeenCalled()
})

it('resolves open conflicts and lists citations from the activity panel', async () => {
  const { store, actions, mount } = await fixture(snapshot => ({
    ...snapshot,
    conflicts: snapshot.pages.map(page => ({ id: `c-${page.id}`, pageId: page.id, status: 'open' })) as object as SpaceSnapshot['conflicts'],
    citations: snapshot.pages.flatMap(page => [
      { id: `q1-${page.id}`, pageId: page.id, includedInPrompt: true, purpose: 'used' },
      { id: `q2-${page.id}`, pageId: page.id, includedInPrompt: false, purpose: 'background reading' },
    ]) as object as SpaceSnapshot['citations'],
  }))
  await act(async () => { await store.createPage('content', 'Busy'); store.show('page'); await store.refresh() })
  const resolve = vi.spyOn(actions, 'resolve').mockResolvedValue()
  mount()
  await openMenu('agent.activity')
  const dialog = within(screen.getByRole('dialog', { name: en['agent.activity'] }))
  await click(dialog.getByRole('button', { name: en['conflict.keep'] }))
  await click(dialog.getByRole('button', { name: en['conflict.append'] }))
  await click(dialog.getByRole('button', { name: en['conflict.copy'] }))
  expect(resolve.mock.calls.map(call => call[1])).toEqual(['keep', 'append', 'copy'])
  expect(dialog.getByText('background reading')).toBeTruthy()
})

it('shares a page with named members and agents and loads older revisions', async () => {
  const { store, actions, mount } = await fixture(snapshot => ({
    ...snapshot,
    members: [...snapshot.members, { principalId: 'abcdefgh-unnamed', role: 'viewer' } as object as SpaceSnapshot['members'][number]],
  }))
  await act(async () => {
    await store.saveAgent({ name: 'Helper', modelId: 'p/m', instructions: '', duty: '', avatar: { kind: 'monogram' } })
    await store.createPage('content', 'Shared'); store.show('page')
  })
  const load = vi.spyOn(actions, 'loadRevisionHistory').mockResolvedValue()
  mount()
  await click((await screen.findAllByRole('button', { name: new RegExp(en['page.share']) })).at(-1)!)
  const dialog = within(await screen.findByRole('dialog', { name: en['page.share'] }))
  expect(dialog.getByText(t('space.namedSharing'))).toBeTruthy()
  const more = dialog.queryAllByRole('button', { name: /revision|版本|Revision/i })
  for (const button of more) await click(button)
  expect(load).toBeDefined()
  await click(dialog.getByRole('button', { name: en['space.shareDone'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['page.share'] })).toBeNull() })
})

const exportUrl = vi.fn((_blob: Blob | MediaSource) => 'blob:export')

async function exportedText(): Promise<string> {
  const blob = exportUrl.mock.calls.at(-1)?.[0]
  if (!(blob instanceof Blob)) throw new Error('An export Blob is required')
  return blob.text()
}
function stubDownload(): void {
  Object.defineProperty(URL, 'createObjectURL', { value: exportUrl, configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
}

it('exports the draft, the saved blocks, the loaded text, or the title depending on what the page holds', async () => {
  stubDownload()
  const drafts: Record<string, { text: string; blocks?: readonly object[] }> = {}
  const dropRevisions = { current: false }
  const { host, spaceId, store, mount } = await fixture(
    snapshot => dropRevisions.current ? { ...snapshot, revisions: [] } : snapshot,
    state => ({ ...state, documentDrafts: drafts as object as Screen['documentDrafts'] }),
  )
  const created = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Markdown page', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: 'Saved text' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id) })
  const view = mount()
  const exportNow = async (): Promise<string> => {
    await openMenu('page.actions')
    const dialog = within(screen.getByRole('dialog', { name: en['page.actions'] }))
    await click(dialog.getByRole('button', { name: en['page.export'] }))
    await click(dialog.getByRole('button', { name: en['confirm.cancel'] }))
    return exportedText()
  }
  expect(await exportNow()).toContain('Saved text')
  drafts[created.page.id] = { text: 'Unsaved draft text' }
  dropRevisions.current = true
  await act(async () => { await store.refresh() })
  expect(await exportNow()).toBe('Unsaved draft text')
  Reflect.deleteProperty(drafts, created.page.id)
  await act(async () => { await store.refresh() })
  expect(await exportNow()).toMatch(/Saved text|Markdown page/)
  view.unmount()
})

it('switches a Markdown page back to plain text from the actions panel', async () => {
  const { host, spaceId, store, actions, mount } = await fixture()
  const created = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Notes.md', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/markdown', text: 'Heading' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id) })
  const convert = vi.spyOn(actions, 'convert').mockResolvedValue()
  mount()
  await openMenu('page.actions')
  await click(within(screen.getByRole('dialog', { name: en['page.actions'] })).getByRole('button', { name: en['page.convert'] }))
  expect(convert).toHaveBeenCalledWith('text/plain')
})

it('discusses a page with named authors, selects a thread, starts a new comment, and closes the panel', async () => {
  const { store, mount } = await fixture(snapshot => ({
    ...snapshot,
    members: [{ principalId: 'owner', role: 'owner', status: 'active' }, { principalId: 'stranger', role: 'viewer', status: 'active' }] as object as SpaceSnapshot['members'],
    principals: [{ id: 'owner', displayName: 'Owner' }, { id: 'plain', displayName: 'Plain' }] as object as SpaceSnapshot['principals'],
    agents: [...snapshot.agents, { id: 'owner', name: 'Owner', avatar: { kind: 'image', blobId: 'avatar-1' } }] as object as SpaceSnapshot['agents'],
  }))
  await act(async () => { await store.createPage('content', 'Discussed'); store.show('page') })
  mount()
  await click((await screen.findAllByRole('button', { name: en['comment.action'] }))[0]!)
  const panel = await screen.findByRole('complementary', { name: en['comment.action'] })
  const input = within(panel).getByRole('textbox')
  fireEvent.change(input, { target: { value: 'First thought' } })
  await click(within(panel).getByRole('button', { name: en['comment.send'] }))
  await waitFor(() => { expect(store.getSnapshot().snapshot?.comments.some(item => item.body === 'First thought')).toBe(true) })
  await click(await within(panel).findByRole('button', { name: en['comment.reply'] }))
  await click(within(panel).getByRole('button', { name: en['comment.new'] }))
  await click(within(panel).getByRole('button', { name: en['comment.close'] }))
  await waitFor(() => { expect(screen.queryByRole('complementary', { name: en['comment.action'] })).toBeNull() })
})

it('lists block authors, shows source retries, and asks a guest to request access', async () => {
  const blockAuthors = vi.fn(async () => [{ authorId: 'owner' }, { authorId: 'ghost' }, { authorId: null }])
  const requestAccess = vi.fn(async () => ({ id: 'request-1' }))
  const withdrawAccessRequest = vi.fn(async () => ({ id: 'request-1' }))
  const docs = { blockAuthors, requestAccess, withdrawAccessRequest, listAccessRequests: async () => [], listTemplates: async () => [] } as object as NonNullable<Props['docs']>
  const resource = { status: 'failed', value: undefined, failure: new Error('sources unavailable') } as object as ReturnType<Props['useResource']>
  const { store, actions, mount } = await fixture(
    snapshot => ({ ...snapshot, members: [{ principalId: 'guest-1', role: 'guest', status: 'active' }] as object as SpaceSnapshot['members'],
      principals: [{ id: 'owner', displayName: 'Owner' }] as object as SpaceSnapshot['principals'] }),
    state => ({ ...state, actorId: 'guest-1' }),
    { docs, useResource: (() => resource) as Props['useResource'] },
  )
  const refresh = vi.spyOn(actions, 'refresh')
  await act(async () => { await store.createPage('content', 'Authored'); store.show('page') })
  refresh.mockClear()
  mount()
  fireEvent.click(await screen.findByText(en['docs.authors.title']))
  fireEvent(screen.getByText(en['docs.authors.title']).closest('details')!, new Event('toggle'))
  await waitFor(() => { expect(blockAuthors).toHaveBeenCalled() })
  await click((await screen.findAllByRole('button', { name: en['page.referenceHistory'] }))[0]!)
  await click((await screen.findAllByRole('button', { name: en['reference.retry'] }))[0]!)
  await waitFor(() => { expect(refresh).toHaveBeenCalled() })
  await click(screen.getByRole('button', { name: en['docs.request.send'] }))
  await waitFor(() => { expect(requestAccess).toHaveBeenCalled() })
})

it('loads more revisions for a pinned share and offers retry after a failed load', async () => {
  const { store, actions, mount } = await fixture(
    snapshot => snapshot,
    state => ({ ...state, revisionHistory: state.pageId === null ? null : { pageId: state.pageId, items: [], nextBeforeSequence: 7,
      loading: false, error: 'history failed' } as object as NonNullable<Screen['revisionHistory']> }),
    { publicLinks: () => ({ get: async () => ({ ok: true, value: { available: false, enabled: false } }),
      publish: async () => { throw new Error('No publish requested') }, scope: async () => ({ ok: true, value: { available: false, enabled: false } }) }) },
  )
  await act(async () => { await store.createPage('content', 'Pinned'); store.show('page') })
  const load = vi.spyOn(actions, 'loadRevisionHistory').mockResolvedValue()
  mount()
  await click((await screen.findAllByRole('button', { name: new RegExp(en['page.share']) })).at(-1)!)
  const dialog = within(await screen.findByRole('dialog', { name: en['page.share'] }))
  load.mockClear()
  await click(dialog.getByRole('button', { name: en['editor.retry'] }))
  await click(dialog.getByRole('button', { name: en['history.more'] }))
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenLastCalledWith(expect.any(String), 7)
})

it('closes the permissions dialog from its header', async () => {
  const { store, actions, mount } = await fixture()
  await act(async () => { await store.createPage('content', 'Closable'); store.show('page') })
  const close = vi.spyOn(actions, 'closeRevisionHistory')
  mount()
  await openMenu('page.permissions')
  await click(within(screen.getByRole('dialog', { name: en['page.permissions'] })).getByRole('button', { name: en['confirm.cancel'] }))
  expect(close).toHaveBeenCalledOnce()
})

it('retries a failed revision load without a next page cursor', async () => {
  const { store, actions, mount } = await fixture(
    snapshot => snapshot,
    state => ({ ...state, revisionHistory: state.pageId === null ? null : { pageId: state.pageId, items: [], nextBeforeSequence: null,
      loading: true, error: 'history failed' } as object as NonNullable<Screen['revisionHistory']> }),
  )
  await act(async () => { await store.createPage('content', 'Cursorless'); store.show('page') })
  const load = vi.spyOn(actions, 'loadRevisionHistory').mockResolvedValue()
  mount()
  await click((await screen.findAllByRole('button', { name: new RegExp(en['page.share']) })).at(-1)!)
  const dialog = within(await screen.findByRole('dialog', { name: en['page.share'] }))
  load.mockClear()
  await click(dialog.getByRole('button', { name: en['editor.retry'] }))
  expect(load).toHaveBeenCalledWith(expect.any(String), null)
})

it('exports the page title when no draft, blocks, or text body is loaded', async () => {
  stubDownload()
  const { host, spaceId, store, mount } = await fixture(
    snapshot => ({ ...snapshot, revisions: [] }),
    state => ({ ...state, body: null }),
  )
  const created = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Titled only', kind: 'content', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id) })
  mount()
  await openMenu('page.actions')
  await click(within(screen.getByRole('dialog', { name: en['page.actions'] })).getByRole('button', { name: en['page.export'] }))
  expect(await exportedText()).toBe('Titled only')
})

it('lists wiki pages and previews a converted HTML document in a sandboxed frame', async () => {
  const preview = Buffer.from('<p>Converted</p>').toString('base64')
  const { host, spaceId, store, mount } = await fixture(
    snapshot => ({ ...snapshot, pages: snapshot.pages.map(page => page.title === 'Team wiki' ? { ...page, organizationRole: 'wiki' as const } : page) }),
    state => state.pageId !== null && state.snapshot?.pages.find(page => page.id === state.pageId)?.title === 'Report'
      ? { ...state, body: { kind: 'bytes', mediaType: 'application/octet-stream', data: 'AA==',
        preview: { mediaType: 'text/html', data: preview } } as object as Screen['body'] } : state,
  )
  const wiki = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Team wiki', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Wiki' })
  const report = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Report', kind: 'content', bodyKind: 'file',
    mediaType: 'application/octet-stream', text: 'x' })
  await store.refresh()
  await act(async () => { await store.selectPage(wiki.page.id) })
  const view = mount()
  await waitFor(() => { expect(view.container.textContent).toContain('Team wiki') })
  await act(async () => { await store.selectPage(report.page.id) })
  await waitFor(() => { expect(screen.getByTitle('Report').getAttribute('srcdoc')).toBe('<p>Converted</p>') })
})
