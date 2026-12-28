// @vitest-environment jsdom
/** Page bodies (document, Markdown file, CSV, external) raise each Space page callback through the Store. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import type { SpaceScreen } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceSourceEditorProps } from '../src/client/SpaceSourceEditor.tsx'
import type { SpaceDocumentEditorProps } from '../src/client/SpaceDocumentEditor.tsx'
import { projectLink } from '../src/client/project.ts'
import { api } from './space-api.ts'

vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: (props: SpaceSourceEditorProps) => <div>
  <button type="button" onClick={props.onRetry}>source-retry</button>
  <button type="button" onClick={() => { void props.onDiscard() }}>source-discard</button>
  <button type="button" onClick={() => { props.onRewrite?.({ text: 'const', start: 0, end: 1 }) }}>source-rewrite</button>
  <button type="button" onClick={() => { props.onSelect?.('const', 0, 1, { start: 0, end: 5 }) }}>source-select</button>
  <button type="button" onClick={() => { props.onChange('changed', props.revisionId) }}>source-change</button>
</div> }))

vi.mock('../src/client/SpaceDocumentEditor.tsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/client/SpaceDocumentEditor.tsx')>()
  return { ...original, SpaceDocumentEditor: (props: SpaceDocumentEditorProps) => <div>
    <button type="button" onClick={() => { props.onChange('text', [], props.revisionId) }}>doc-change</button>
    <button type="button" onClick={props.onRetry}>doc-retry</button>
    <button type="button" onClick={() => { void props.onDiscard() }}>doc-discard</button>
    <button type="button" onClick={() => { props.onRewrite?.({ text: 'a', start: 0, end: 1, blockId: 'b', unit: 'block' }) }}>doc-rewrite</button>
    <button type="button" onClick={() => { props.onColor('b', 'red', 'blue') }}>doc-color</button>
    <button type="button" onClick={() => { void props.onUpload?.(new File(['x'], 'x.txt')) }}>doc-upload</button>
    <button type="button" onClick={() => { void props.onCreatePage?.('page', 'Child', 'r1') }}>doc-create-page</button>
    <button type="button" onClick={() => { void props.onCreatePage?.('database', 'Registry', 'r2') }}>doc-create-database</button>
    <button type="button" onClick={() => { props.onComment('text', '', { quote: 'q', ranges: [{ blockId: 'block-1', start: 0, end: 1 }] }) }}>doc-comment</button>
    <button type="button" onClick={() => { props.onComment('text', 'block-1') }}>doc-comment-block</button>
    <button type="button" onClick={() => { props.onOpenComment?.('missing') }}>doc-open-missing</button>
    <button type="button" onClick={() => { props.onOpenComment?.('reply-id') }}>doc-open-reply</button>
    <button type="button" onClick={() => { props.onOpenComment?.('orphan-id') }}>doc-open-orphan</button>
    <button type="button" onClick={() => { props.onOpenComment?.('cycle-id') }}>doc-open-cycle</button>
    <button type="button" onClick={() => { void props.onBrowseProject?.('mount', 'src') }}>doc-browse</button>
    {props.projectReferences?.map(reference => <span key={reference.url}>{`ref:${reference.label}:${reference.url}`}</span>)}
    {props.projectDirectories === undefined ? null : <span>directories-loaded</span>}
    {props.renderEmbed({ id: 'embed-1', type: 'divider' }, () => {})}
  </div> }
})

vi.mock('../src/client/SpaceDocumentBlocks.tsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/client/SpaceDocumentBlocks.tsx')>()
  return { ...original, SpaceDocumentBlock: (props: Parameters<typeof original.SpaceDocumentBlock>[0]) => <div>
    <button type="button" onClick={() => { void props.resolveContentReference?.({ type: 'page', spaceId: 's', pageId: 'p', revisionId: 'r' }, new AbortController().signal).catch(() => {}) }}>block-resolve</button>
    <button type="button" onClick={() => { void props.onCreatePage?.('page', 'Linked', 'q1') }}>block-create-page</button>
    <button type="button" onClick={() => { void props.onCreatePage?.('database', 'Linked data', 'q2') }}>block-create-database</button>
    <button type="button" onClick={() => { void props.onUpload?.(new File(['x'], 'y.txt')) }}>block-upload</button>
    <button type="button" onClick={() => { props.onOpen('block-target') }}>block-open</button>
    <button type="button" onClick={() => { props.onRun('block-run') }}>block-run</button>
    <span>{`identities:${props.referenceIdentities?.length ?? 0}`}</span>
  </div> }
})

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]

async function fixture(override: (screen: SpaceScreen) => SpaceScreen = screen => screen, extra: Partial<Props> = {}) {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Bodies')
  const spaceId = store.getSnapshot().spaceId!
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const resolveContentReference = vi.fn(unexpected)
  const actions = createSpaceActions(store)
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions, t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(override(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  const mount = () => render(<SpacePage {...props} />)
  return { host, store, spaceId, mount, actions, props, resolveContentReference }
}
const click = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('button', { name, hidden: true })) }) }

it('raises every document editor callback through the Store and resolves embedded references', async () => {
  const { host, store, spaceId, mount, actions, resolveContentReference } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const save = vi.spyOn(actions, 'saveDocument')
  const retry = vi.spyOn(actions, 'retryDocument')
  const discard = vi.spyOn(actions, 'discardDocumentDraft')
  const rewrite = vi.spyOn(actions, 'requestRevision')
  const color = vi.spyOn(actions, 'colorBlock')
  const upload = vi.spyOn(actions, 'uploadResource').mockResolvedValue(null)
  const linked = vi.spyOn(actions, 'createLinkedPage').mockResolvedValue(null)
  const start = vi.spyOn(actions, 'startRun').mockResolvedValue(undefined)
  vi.spyOn(actions, 'browseProject').mockResolvedValue(undefined)
  mount()
  await screen.findByRole('button', { name: 'doc-change' })
  await click('doc-change')
  expect(save).toHaveBeenCalledWith(created.page.id, 'text', [], expect.any(String))
  await click('doc-retry')
  expect(retry).toHaveBeenCalledWith(created.page.id)
  await click('doc-discard')
  expect(discard).toHaveBeenCalledWith(created.page.id)
  await click('doc-rewrite')
  expect(rewrite).toHaveBeenCalledWith(created.page.id, expect.objectContaining({ blockId: 'b' }))
  await click('doc-color')
  expect(color).toHaveBeenCalledWith('b', 'red', 'blue')
  await click('doc-upload')
  expect(upload).toHaveBeenCalled()
  await click('doc-create-page')
  expect(linked).toHaveBeenLastCalledWith(created.page.id, 'Child', 'r1', undefined)
  await click('doc-create-database')
  expect(linked).toHaveBeenLastCalledWith(created.page.id, 'Registry', 'r2', expect.objectContaining({ viewName: en['view.table'] }))
  await click('doc-browse')
  await click('block-create-page')
  expect(linked).toHaveBeenLastCalledWith(created.page.id, 'Linked', 'q1', undefined)
  await click('block-create-database')
  expect(linked).toHaveBeenLastCalledWith(created.page.id, 'Linked data', 'q2', { viewName: en['view.table'], properties: [] })
  await click('block-upload')
  await click('block-run')
  expect(start).toHaveBeenCalledWith('block-run')
  await click('block-resolve')
  expect(resolveContentReference).toHaveBeenCalled()
  await click('doc-comment')
  await waitFor(() => { expect(screen.getByRole('complementary', { name: en['comment.action'] })).toBeTruthy() })
  await click('doc-comment-block')
  await click('doc-open-missing')
  await click('block-open')
})

it('opens a comment thread from its anchor through the root of its replies', async () => {
  const injected: { current?: readonly unknown[] } = {}
  const { host, store, spaceId, mount } = await fixture(screen => injected.current === undefined || screen.snapshot === null ? screen
    : { ...screen, snapshot: { ...screen.snapshot, comments: injected.current as never } })
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const base = { pageId: created.page.id, revisionId: created.revision.id, anchor: 'a', anchorUnit: 'block', selection: undefined,
    body: 'b', createdAt: '2026-01-01T00:00:00Z', authorId: 'owner', resolved: false, attachments: [] }
  injected.current = [
    { ...base, id: 'root-id', parentId: null },
    { ...base, id: 'reply-id', parentId: 'root-id' },
    { ...base, id: 'orphan-id', parentId: 'gone' },
    { ...base, id: 'cycle-id', parentId: 'cycle-id' },
  ]
  mount()
  for (const name of ['doc-open-reply', 'doc-open-orphan', 'doc-open-cycle']) await click(name)
})

it('shows a markdown file through its source editor callbacks', async () => {
  const { host, store, spaceId, mount, actions } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'read.md', kind: 'content', bodyKind: 'file', mediaType: 'text/markdown', text: '# Title' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const save = vi.spyOn(actions, 'saveDocument')
  const retry = vi.spyOn(actions, 'retryDocument')
  const discard = vi.spyOn(actions, 'discardDocumentDraft')
  const rewrite = vi.spyOn(actions, 'requestRevision')
  mount()
  await screen.findByRole('heading', { name: 'Title' })
  await click('source-change')
  expect(save).toHaveBeenCalledWith(created.page.id, 'changed', [], created.revision.id)
  await click('source-retry')
  expect(retry).toHaveBeenCalledWith(created.page.id)
  await click('source-discard')
  expect(discard).toHaveBeenCalledWith(created.page.id)
  await click('source-rewrite')
  expect(rewrite).toHaveBeenLastCalledWith(created.page.id, { text: 'const', start: 0, end: 1, unit: 'char' })
  await click('source-select')
  await waitFor(() => { expect(screen.getByRole('complementary', { name: en['comment.action'] })).toBeTruthy() })
})

it('retries and restores a failed CSV save and an HTML source edit', async () => {
  let draftFor: string | undefined
  const { host, store, spaceId, mount, actions } = await fixture(screen => draftFor === undefined ? screen
    : { ...screen, documentDrafts: { [draftFor]: { text: 'a,b', blocks: [], baseRevisionId: 'x', status: 'error', error: 'offline' } } })
  const csv = await host.space.createPage({ spaceId, title: 'data.csv', kind: 'content', bodyKind: 'file', mediaType: 'text/csv', text: 'a,b\n1,2' })
  await store.refresh()
  await act(async () => { await store.selectPage(csv.page.id); store.show('page') })
  draftFor = csv.page.id
  const retry = vi.spyOn(actions, 'retryDocument')
  const discard = vi.spyOn(actions, 'discardDocumentDraft')
  const view = mount()
  await click(en['editor.retry'])
  expect(retry).toHaveBeenCalledWith(csv.page.id)
  await click(en['editor.restoreServer'])
  expect(discard).toHaveBeenCalledWith(csv.page.id)
  view.unmount()
  const html = await host.space.createPage({ spaceId, title: 'page.html', kind: 'content', bodyKind: 'file', mediaType: 'text/html', text: '<p>x</p>' })
  await store.refresh()
  await act(async () => { await store.selectPage(html.page.id); store.show('page') })
  draftFor = undefined
  mount()
  await click(en['file.source'])
  await click('source-change')
})

it('links an external page to its source and refreshes it', async () => {
  const { host, store, spaceId, mount, actions } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Remote', kind: 'content', bodyKind: 'external',
    mediaType: 'text/html', externalUri: 'https://example.com/a' } as never)
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const refresh = vi.spyOn(actions, 'refreshExternal').mockResolvedValue(undefined)
  mount()
  await screen.findByRole('link', { name: en['external.source'] })
  await click(en['external.refresh'])
  expect(refresh).toHaveBeenCalled()
  void projectLink
})

it('lists active folders and agent identities from the Space snapshot for an embedded document', async () => {
  let tweak = (screen: SpaceScreen): SpaceScreen => screen
  const { host, store, spaceId, mount } = await fixture(screen => tweak(screen))
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  for (const name of ['One', 'Two', 'Three']) await store.saveAgent({ name, duty: '', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  tweak = screen => screen.snapshot === null ? screen : { ...screen, avatars: { blob1: 'data:image/png;base64,AA==' },
    snapshot: { ...screen.snapshot, revisions: [],
      mounts: [{ id: 'm1', status: 'active', label: 'Docs' }, { id: 'm2', status: 'active' }, { id: 'm3', status: 'closed' }] as never,
      agents: screen.snapshot.agents.map((agent, index) => ({ ...agent,
        avatar: index === 0 ? { kind: 'image', blobId: 'blob1' } : index === 1 ? { kind: 'emoji', value: '🔬' } : agent.avatar })) } }
  mount()
  expect(await screen.findByText(`ref:Docs:${projectLink(spaceId, 'm1')}`)).toBeTruthy()
  expect(screen.getByText(`ref:${en['project.root']}:${projectLink(spaceId, 'm2')}`)).toBeTruthy()
  expect(screen.getByText('identities:3')).toBeTruthy()
})

it('shows a wiki index and a mounted Markdown file, and links an external page without a revision', async () => {
  let tweak = (screen: SpaceScreen): SpaceScreen => screen
  const { host, store, spaceId, mount } = await fixture(screen => tweak(screen))
  const wiki = await host.space.createPage({ spaceId, title: 'Wiki', kind: 'organization', organizationRole: 'wiki', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const markdown = await host.space.createPage({ spaceId, title: 'mounted.md', kind: 'content', bodyKind: 'file', mediaType: 'text/markdown', text: '# Mounted' })
  const external = await host.space.createPage({ spaceId, title: 'Remote', kind: 'content', bodyKind: 'external', mediaType: 'text/html', externalUri: 'https://example.com/a' } as never)
  await store.refresh()
  await act(async () => { await store.selectPage(wiki.page.id); store.show('page') })
  const view = mount()
  expect(await screen.findByRole('textbox', { name: en['title.placeholder'] })).toBeTruthy()
  await act(async () => { await store.selectPage(markdown.page.id) })
  tweak = screen => screen.snapshot === null ? screen : { ...screen, snapshot: { ...screen.snapshot, revisions: [],
    pages: screen.snapshot.pages.map(page => page.id === markdown.page.id ? { ...page, bodyKind: 'mount-file' as const } : page) } }
  await act(async () => { await store.selectPage(markdown.page.id) })
  await screen.findByRole('heading', { name: 'Mounted' })
  await act(async () => { await store.selectPage(external.page.id) })
  expect(await screen.findByText(en['external.source'])).toBeTruthy()
  view.unmount()
})

it('reports readBody failures as a page error alert and does not mount an editable empty editor on organization pages', async () => {
  const { host, store, spaceId, mount } = await fixture()
  const orgPage = await host.space.createPage({
    spaceId,
    title: 'Handbook',
    kind: 'organization',
    organizationRole: 'wiki',
    bodyKind: 'prose',
    mediaType: 'text/plain',
    text: 'Stored prose',
  })
  const readSpy = vi.spyOn(host.api, 'readBody').mockResolvedValue({
    ok: false,
    error: { code: 'gateway/internal', message: 'Storage read failed', details: {} },
  } as never)
  await act(async () => { await store.selectPage(orgPage.page.id); store.show('page') })
  expect(store.getSnapshot()).toMatchObject({ status: 'error', error: 'Storage read failed', body: null })
  mount()
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  expect(screen.queryByRole('button', { name: 'doc-change' })).toBeNull()
  readSpy.mockRestore()
})
