// @vitest-environment jsdom
/** Space page destinations and source files send their commands through the SQLite-backed Store. */
import { StrictMode, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceSourceEditorProps } from '../src/client/SpaceSourceEditor.tsx'
import { projectLink } from '../src/client/project.ts'
import { api } from './space-api.ts'

// The Lexical source editor has its own suite; this stand-in raises each page-level callback.
vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: (props: SpaceSourceEditorProps) => <div>
  <textarea aria-label={`source ${props.title}`} value={props.draft?.text ?? props.text}
    onChange={(event) => { props.onChange(event.target.value, props.revisionId) }} />
  <button type="button" onClick={props.onRetry}>source-retry</button>
  <button type="button" onClick={() => { void props.onDiscard() }}>source-discard</button>
  <button type="button" onClick={() => { props.onRewrite?.({ text: 'const', start: 0, end: 1 }) }}>source-rewrite</button>
  <button type="button" onClick={() => { props.onSelect?.('const', 0, 1, { start: 0, end: 5 }) }}>source-select</button>
  <button type="button" onClick={() => { props.onRun?.() }}>source-run</button>
</div> }))

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]

async function fixture(extra: Partial<Props> = {}) {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Destinations')
  const spaceId = store.getSnapshot().spaceId!
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const openFiles = vi.fn()
  const release = vi.fn()
  const docks: (() => boolean)[] = []
  const props: Props = {
    claimDock: (requestClose) => { docks.push(requestClose); return release }, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {}, openFiles,
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions: createSpaceActions(store), t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  const mount = () => render(<SpacePage {...props} />)
  return { host, store, spaceId, mount, props, actions: props.actions, openFiles, release, docks }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

it('opens each destination offered by the Space home menu', async () => {
  const { store, mount, openFiles } = await fixture()
  await act(async () => { store.navigate('home') })
  mount()
  const more = async (label: SpaceKey): Promise<void> => {
    await click(screen.getByRole('button', { name: en['space.more'] }))
    await click(screen.getByRole('menuitem', { name: en[label] }))
  }
  await more('space.browseFiles')
  expect(openFiles).toHaveBeenCalledOnce()
  await more('help.entry')
  const help = screen.getByRole('dialog', { name: en['help.entry'] })
  expect(help.textContent).toContain(en.help)
  await click(within(help).getByRole('button', { name: en['confirm.cancel'] }))
  await more('external.new')
  const external = within(screen.getByRole('dialog', { name: en['external.new'] }))
  fireEvent.change(external.getByRole('textbox', { name: en['external.title'] }), { target: { value: 'Reference site' } })
  fireEvent.change(external.getByRole('textbox', { name: en['external.uri'] }), { target: { value: 'https://example.com/a' } })
  await click(external.getByRole('button', { name: en['create.action'] }))
  await waitFor(() => { expect(store.getSnapshot().snapshot?.pages.map(page => page.title)).toContain('Reference site') })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await act(async () => { store.navigate('home') })
  await more('shell.templates')
  expect(screen.getByRole('heading', { name: en['shell.templates'] })).toBeTruthy()
})

it('opens a page of the Space home in Docs where that page exists, and here otherwise', async () => {
  const openDocument = vi.fn(() => true)
  const { store, mount } = await fixture({ openDocument })
  await act(async () => { await store.createPage('content', 'Release plan') })
  await act(async () => { store.navigate('home') })
  mount()
  await click(screen.getByRole('button', { name: /^Release plan/ }))
  expect(openDocument).toHaveBeenCalledWith(store.getSnapshot().snapshot?.pages.find(page => page.title === 'Release plan')?.id)
  expect(store.getSnapshot().surface).toBe('home')
  openDocument.mockReturnValue(false)
  await click(screen.getByRole('button', { name: /^Release plan/ }))
  expect(store.getSnapshot().surface).toBe('page')
})

it('seeds meeting and plan pages from the Space home', async () => {
  const { host, store, spaceId, mount } = await fixture()
  await act(async () => { store.navigate('home') })
  mount()
  for (const [button, title, heading] of [['space.meetingPage', 'space.meetingPage', 'space.meetingAgenda'],
    ['space.planPage', 'space.planPage', 'space.planGoals']] as const) {
    await act(async () => { store.navigate('home') })
    await click(screen.getByRole('button', { name: new RegExp(`^${en[button]}`) }))
    await waitFor(() => {
      const snapshot = host.space.snapshot(spaceId)
      const page = snapshot.pages.find(item => item.title === en[title])
      expect(snapshot.revisions.find(revision => revision.id === page?.headRevisionId)?.text).toContain(`## ${en[heading]}`)
    })
  }
})

it('saves, discards, rewrites, and discusses a code page through its source editor', async () => {
  const { host, store, spaceId, mount, actions, release, docks } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'app.ts', kind: 'content', bodyKind: 'file',
    mediaType: 'text/typescript', text: 'const ready = true' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const save = vi.spyOn(actions, 'saveDocument')
  const retry = vi.spyOn(actions, 'retryDocument')
  const discard = vi.spyOn(actions, 'discardDocumentDraft')
  const rewrite = vi.spyOn(actions, 'requestRevision')
  const view = mount()
  const source = await screen.findByRole('textbox', { name: 'source app.ts' })
  await act(async () => { fireEvent.change(source, { target: { value: 'const ready = false' } }) })
  expect(save).toHaveBeenCalledWith(created.page.id, 'const ready = false', [], created.revision.id)
  await click(screen.getByRole('button', { name: 'source-retry' }))
  expect(retry).toHaveBeenCalledWith(created.page.id)
  await click(screen.getByRole('button', { name: 'source-discard' }))
  expect(discard).toHaveBeenCalledWith(created.page.id)
  await click(screen.getByRole('button', { name: 'source-rewrite' }))
  expect(rewrite).toHaveBeenLastCalledWith(created.page.id, { text: 'const', start: 0, end: 1, unit: 'line' })
  await click(screen.getByRole('button', { name: 'source-run' }))
  expect(rewrite).toHaveBeenLastCalledWith(created.page.id, expect.objectContaining({ text: 'app.ts', allowWrite: false }))
  await click(screen.getByRole('button', { name: 'source-select' }))
  await waitFor(() => { expect(docks).toHaveLength(1) })
  expect(screen.getByRole('complementary', { name: en['comment.action'] })).toBeTruthy()
  await act(async () => { docks[0]!() })
  await waitFor(() => { expect(release).toHaveBeenCalled() })
  expect(screen.queryByRole('complementary', { name: en['comment.action'] })).toBeNull()
  view.unmount()
})

it('changes a page audience and access rule from its permissions panel', async () => {
  const { host, store, spaceId, mount } = await fixture()
  await act(async () => { await store.createPage('content', 'Access notes'); store.show('page') })
  mount()
  await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
  await click(screen.getByRole('menuitem', { name: en['page.permissions'] }))
  const dialog = within(screen.getByRole('dialog', { name: en['page.permissions'] }))
  const choose = async (label: string, option: string): Promise<void> => {
    await click(dialog.getByRole('button', { name: new RegExp(`^${label}`) }))
    await click(screen.getByRole('menuitem', { name: option }))
  }
  await choose(en['shell.audience'], en['audience.private'])
  await choose(en.acl, en['acl.restrict'])
  await waitFor(() => {
    const snapshot = host.space.snapshot(spaceId)
    const page = snapshot.pages.find(item => item.title === 'Access notes')!
    expect(page.aclMode).toBe('restrict')
    expect(snapshot.pageMeta.find(item => item.pageId === page.id)?.audience).toBe('private')
  })
})

it('counts loaded revisions in the history drawer', async () => {
  const { store, mount } = await fixture()
  await act(async () => { await store.createPage('content', 'History notes'); store.show('page') })
  mount()
  await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
  await click(screen.getByRole('menuitem', { name: en.revisions }))
  await waitFor(() => {
    expect(screen.getByRole('dialog', { name: en.revisions }).textContent).toContain(t('space.revisionCount.one', { count: 1 }))
  })
})

it('creates a member with a listed model from the new member form', async () => {
  const { actions, store, mount } = await fixture({ loadModels: async () => ({ failures: [], defaultModelRef: 'provider/model',
    groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model' }] }] }) as object as
    Awaited<ReturnType<Props['loadModels']>> })
  const save = vi.spyOn(actions, 'saveAgent')
  await act(async () => { store.show('agent') })
  mount()
  const dialog = within(await screen.findByRole('dialog', { name: en['agent.new'] }))
  fireEvent.change(dialog.getByRole('textbox', { name: en['agent.createName'] }), { target: { value: ' Analyst ' } })
  fireEvent.change(dialog.getByRole('textbox', { name: en['agent.instructions'] }), { target: { value: 'Cite sources.' } })
  await click(dialog.getByRole('button', { name: en['agent.model'] }))
  await click(screen.getByRole('menuitemradio', { name: 'Model' }))
  await click(dialog.getByRole('button', { name: en['create.action'] }))
  await waitFor(() => {
    expect(store.getSnapshot().snapshot?.agents.map(agent => agent.name)).toContain('Analyst')
  })
  expect(save).toHaveBeenCalledWith({ name: 'Analyst', modelId: 'provider/model', instructions: 'Cite sources.', duty: '',
    avatar: { kind: 'monogram' } })
})

it('returns home from the trash and reaches settings from the Space directory', async () => {
  const { store, mount, openFiles } = await fixture()
  await act(async () => { store.show('trash') })
  mount()
  await click(await screen.findByRole('button', { name: en['space.returnHome'] }))
  expect(screen.getByRole('button', { name: en['space.more'] })).toBeTruthy()
  await act(async () => { store.show('all') })
  await click(screen.getAllByRole('button', { name: new RegExp(en['settings.heading']) })[0]!)
  await waitFor(() => { expect(screen.getByRole('tab', { name: en['space.general'] })).toBeTruthy() })
  expect(openFiles).not.toHaveBeenCalled()
})

it('adds a mounted folder from the folder settings by browsing and by an unlinked directory', async () => {
  const pick = vi.fn<Props['pickDirectory']>(async () => null)
  const { actions, store, mount } = await fixture({ pickDirectory: pick, loadDirectories: async () => [
    { id: 'unlinked-directory', title: 'Field data', path: '/data/field' },
  ] as object as Awaited<ReturnType<Props['loadDirectories']>> })
  const attach = vi.fn(async () => false)
  vi.spyOn(actions, 'mountDirectory').mockImplementation(attach)
  await act(async () => { store.show('settings-folders') })
  mount()
  await click(await screen.findByRole('button', { name: en['mount.browse'] }))
  expect(pick).toHaveBeenCalled()
  await click(await screen.findByRole('button', { name: new RegExp(`^${en['mount.existing']}`) }))
  await click(screen.getByRole('menuitem', { name: 'Field data · /data/field' }))
  expect(attach).toHaveBeenCalledWith('unlinked-directory', 'Field data')
})

it('opens, configures, and adds Spaces from the Space directory', async () => {
  const { store, spaceId, mount } = await fixture()
  await store.createSpace('Second space')
  await act(async () => { store.show('all') })
  mount()
  expect(screen.getByText(t('space.allCount', { count: 2 }))).toBeTruthy()
  await click(screen.getByRole('button', { name: /^Destinations/ }))
  await waitFor(() => { expect(store.getSnapshot().spaceId).toBe(spaceId) })
  await act(async () => { store.show('all') })
  await click(screen.getAllByRole('button', { name: en['settings.heading'] })[0]!)
  expect(await screen.findByRole('heading', { name: en['settings.heading'] })).toBeTruthy()
  await act(async () => { store.show('all') })
  await click(screen.getByRole('button', { name: en['create.title'] }))
  expect(screen.queryByRole('searchbox', { name: en['space.search'] })).toBeNull()
})

it('offers member management and a files shortcut from the Space settings', async () => {
  const { store, mount, openFiles } = await fixture()
  const real = store.getSnapshot.bind(store)
  let cached: { readonly source: ReturnType<typeof real>; readonly shown: ReturnType<typeof real> } | undefined
  vi.spyOn(store, 'getSnapshot').mockImplementation(() => {
    const screen = real()
    if (cached?.source !== screen) {
      cached = { source: screen, shown: screen.snapshot === null ? screen
        : { ...screen, snapshot: { ...screen.snapshot, mounts: [{ status: 'active' }] } } as typeof screen }
    }
    return cached.shown
  })
  await act(async () => { store.show('settings') })
  mount()
  await click(await screen.findByRole('button', { name: en['space.membersEntryAction'] }))
  expect(await screen.findByRole('columnheader', { name: en['page.members'] })).toBeTruthy()
  await act(async () => { store.show('settings-folders') })
  await click(await screen.findByRole('button', { name: en['space.browseFiles'] }))
  expect(openFiles).toHaveBeenCalledOnce()
})

it('saves the sharing level chosen for an agent', async () => {
  const { host, store, mount } = await fixture()
  await store.saveAgent({ name: 'Sharer', duty: '', instructions: '', modelId: 'provider/model', avatar: { kind: 'monogram' } })
  const agent = store.getSnapshot().snapshot!.agents[0]!
  mount()
  await click(screen.getByRole('tab', { name: en['agent.settings'] }))
  await click(screen.getByRole('button', { name: new RegExp(en['agent.share']) }))
  await click(screen.getByRole('menuitem', { name: new RegExp(en['share.full']) }))
  await waitFor(async () => {
    const persisted = await host.api.snapshot({ spaceId: agent.spaceId, actorId: 'owner' })
    if (!persisted.ok) throw new Error(persisted.error.message)
    expect(persisted.value.agents.find(item => item.id === agent.id)?.shareLevel).toBe('full')
  })
})

it('keeps another panel open when a stale dock request closes the discussion, and claims once under double-invoked effects', async () => {
  const { host, store, spaceId, props, docks, release } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'app.ts', kind: 'content', bodyKind: 'file',
    mediaType: 'text/typescript', text: 'const ready = true' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  render(<StrictMode><SpacePage {...props} /></StrictMode>)
  await click(await screen.findByRole('button', { name: 'source-select' }))
  await waitFor(() => { expect(docks.length).toBeGreaterThan(0) })
  await click(screen.getByRole('button', { name: new RegExp(en['page.share']) }))
  await waitFor(() => { expect(release).toHaveBeenCalled() })
  await act(async () => { docks.at(-1)!() })
  expect(screen.queryByRole('complementary', { name: en['comment.action'] })).toBeNull()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('does not claim the dock when the page unmounts before the claim runs', async () => {
  const { host, store, spaceId, props, docks } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'app.ts', kind: 'content', bodyKind: 'file',
    mediaType: 'text/typescript', text: 'const ready = true' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const view = render(<SpacePage {...props} />)
  const select = await screen.findByRole('button', { name: 'source-select' })
  // Hold only the dock claim; React's own microtasks keep running.
  const held: (() => void)[] = []
  const original = globalThis.queueMicrotask.bind(globalThis)
  const spy = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((task) => {
    if (task.toString().includes('claimDock')) held.push(task)
    else original(task)
  })
  try {
    await click(select)
    await waitFor(() => { expect(held).toHaveLength(1) })
    view.unmount()
    held[0]!()
  } finally { spy.mockRestore() }
  expect(docks).toHaveLength(0)
})

it('opens project management when the content navigation asks for it', async () => {
  const { store, mount } = await fixture()
  mount()
  await act(async () => { store.navigate('project-management') })
  expect(await screen.findByRole('dialog', { name: en['project.references'] })).toBeTruthy()
})

it('offers the public link controls for a prose page when the slot provides them', async () => {
  const get = vi.fn(async () => ({ ok: true as const, value: { available: true, enabled: false } }))
  const { host, store, spaceId, mount } = await fixture({
    publicLinks: () => ({ get, publish: vi.fn(), scope: vi.fn() }),
  })
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Hello' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  mount()
  await click(await screen.findByRole('button', { name: new RegExp(en['page.share']) }))
  expect(await screen.findByRole('radio', { name: /Anyone with the link/ })).toBeTruthy()
  expect(get).toHaveBeenCalled()
})

it.each([
  ['paused', 'run.directoryAgent.paused', false],
  ['active', 'run.directoryAgent.scope', true],
] as const)('shows the %s directory agent state beside the task instructions', async (status, copy, runnable) => {
  const { host, store, spaceId, props } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Directory task', kind: 'task', status: 'queued', bodyKind: 'prose',
    mediaType: 'text/plain', text: '' })
  await store.refresh()
  store.navigate('tasks')
  function Shown() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const snapshot = state.snapshot!
    const shown: typeof state = { ...state, snapshot: { ...snapshot, directoryAgents: [{ id: 'dir', name: 'Directory runner', pageId: created.page.id, status, runnable }],
      pages: snapshot.pages.map(page => page.id === created.page.id ? { ...page, assigneeAgentId: 'dir' } : page) } }
    return <SpacePage {...props} useSpace={selector => selector(shown)} />
  }
  render(<Shown />)
  const detail = within(await screen.findByRole('region', { name: en['home.taskInstructions'] }))
  const start = detail.getByRole<HTMLButtonElement>('button', { name: en['run.start'] })
  expect(start.disabled).toBe(!runnable)
  if (runnable) {
    expect(detail.queryByText(en['run.directoryAgent.paused'])).toBeNull()
    const prepare = vi.spyOn(props.actions, 'prepareRecordRun').mockResolvedValue(false)
    await click(start)
    expect(prepare).toHaveBeenCalledWith(created.page.id)
    expect(detail.getByText(en['record.unsaved']).getAttribute('role')).toBe('status')
  } else expect(detail.getByText(en[copy]).getAttribute('role')).toBe('status')
})

it('browses the Files page for project links written in a document', async () => {
  const { host, store, spaceId, mount, openFiles, actions } = await fixture()
  const file = projectLink(spaceId, 'mount', 'src/deep/main.ts', 'file')
  const folder = projectLink(spaceId, 'mount', 'src', 'directory')
  const foreign = projectLink('another-space', 'mount', 'src/main.ts', 'file')
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    text: `[source file](${file}) [source folder](${folder}) [other space](${foreign})` })
  await store.refresh()
  const browse = vi.spyOn(actions, 'browseProject').mockResolvedValue(undefined)
  const open = vi.spyOn(actions, 'openProjectFile').mockResolvedValue(undefined)
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  mount()
  await click(await screen.findByRole('link', { name: 'source file' }))
  expect(browse).toHaveBeenLastCalledWith('mount', 'src/deep')
  expect(open).toHaveBeenCalledWith('mount', 'src/deep/main.ts')
  await click(screen.getByRole('link', { name: 'source folder' }))
  expect(browse).toHaveBeenLastCalledWith('mount', 'src')
  await click(screen.getByRole('link', { name: 'other space' }))
  expect(browse).toHaveBeenCalledTimes(2)
  expect(openFiles).toHaveBeenCalledTimes(2)
})

it.each([['the draft is based on the open revision', true], ['the page has a newer revision', false]])(
  'names an unexplained save failure when %s', async (_name, current) => {
    const { host, store, spaceId, mount } = await fixture()
    const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
    await store.refresh()
    await act(async () => { await store.selectPage(created.page.id); store.show('page') })
    const real = store.getSnapshot.bind(store)
    let cached: { readonly source: ReturnType<typeof real>; readonly shown: ReturnType<typeof real> } | undefined
    vi.spyOn(store, 'getSnapshot').mockImplementation(() => {
      const screen = real()
      if (cached?.source !== screen) {
        const draft = { text: 'Mine', blocks: [], baseRevisionId: current ? created.page.headRevisionId : 'older', status: 'error', error: null }
        cached = { source: screen, shown: { ...screen, documentDrafts: { [created.page.id]: draft } } as typeof screen }
      }
      return cached.shown
    })
    mount()
    expect((await screen.findAllByText(en['space.actionError'])).length).toBeGreaterThan(0)
  })

it('opens the found page on Enter but not while an input method is composing', async () => {
  const { store, mount } = await fixture()
  await act(async () => { await store.createPage('content', 'Telescope log') })
  const target = store.getSnapshot().pageId
  await act(async () => { await store.createPage('content', 'Another page'); store.navigate('search') })
  const other = store.getSnapshot().pageId
  mount()
  const dialog = within(await screen.findByRole('dialog', { name: en.search }))
  const input = dialog.getByRole('textbox', { name: en.search })
  await act(async () => { fireEvent.change(input, { target: { value: 'Telescope' } }) })
  await dialog.findByRole('button', { name: /Telescope log/ })
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  })
  expect(store.getSnapshot().pageId).toBe(other)
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  await waitFor(() => { expect(store.getSnapshot().pageId).toBe(target) })
})

it('opens another Space after archiving the current one, and offers the archived Spaces when none is left', async () => {
  const { store, mount } = await fixture()
  const first = store.getSnapshot().spaceId!
  await store.createSpace('Second')
  const second = store.getSnapshot().spaceId!
  await store.setArchived(second, true)
  expect(store.getSnapshot().spaceId).toBe(first)
  await store.setArchived(first, true)
  expect(store.getSnapshot()).toMatchObject({ spaceId: null, noneOpen: true, status: 'ready' })
  mount()
  const listShown = () => screen.getByRole('tab', { name: new RegExp(`^${en['space.archivedSpaces']}`) }).getAttribute('aria-selected')
  expect(listShown()).toBe('true')
  // The list stays after another read of the Spaces, whichever surface was chosen before.
  for (const surface of ['home', 'settings', 'page'] as const) {
    await act(async () => { store.show(surface); await store.refresh() })
    expect(store.getSnapshot().surface).toBe(surface)
    expect(listShown()).toBe('true')
  }
  await click(screen.getAllByRole('button', { name: en.restore })[0]!)
  await waitFor(() => { expect(store.getSnapshot().spaceId).not.toBeNull() })
})

it('restores an archived Space from the Space directory and reports a restore that fails', async () => {
  const { store, actions, mount } = await fixture()
  await store.createSpace('Old research')
  const archivedId = store.getSnapshot().spaceId!
  await store.setArchived(archivedId, true)
  await act(async () => { store.show('all') })
  const restore = vi.spyOn(actions, 'setArchived')
  restore.mockResolvedValueOnce(false)
  mount()
  await click(screen.getByRole('tab', { name: new RegExp(`^${en['space.archivedSpaces']}`) }))
  await click(screen.getByRole('button', { name: en.restore }))
  expect(screen.getByRole('alert').textContent).toBe(t('space.restoreError', { name: 'Old research' }))
  await click(screen.getByRole('button', { name: en.restore }))
  await waitFor(() => { expect(store.getSnapshot().spaces.find(space => space.id === archivedId)?.archived).toBe(false) })
  expect(restore).toHaveBeenLastCalledWith(archivedId, false)
})
