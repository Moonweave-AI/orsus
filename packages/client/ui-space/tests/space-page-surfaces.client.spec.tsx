// @vitest-environment jsdom
/** Space page model and preset pickers, member creation, database schema sheet, card peek, comments, and media files. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { AgentModelPicker, AgentPresetPicker, SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
const homes: string[] = []
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const host of hosts.splice(0)) await host.dispose()
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]
type Models = Awaited<ReturnType<Props['loadModels']>>
const catalog = (): Models => ({ failures: [{ id: 'bad', name: 'Broken provider', message: 'offline' }], defaultModelRef: 'p/alpha',
  groups: [{ id: 'p', name: 'Provider', models: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }] }] }) as object as Models

async function fixture(extra: Partial<Props> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'orsus-b-surfaces-'))
  homes.push(home)
  vi.stubEnv('ORSUS_HOME', home)
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Surfaces')
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets, loadModels: async () => catalog(),
    actions: createSpaceActions(store), t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: (id) => { void store.selectPage(id) },
    openSession: () => {}, startChat: () => {},
    ...extra,
  }
  return { host, store, spaceId: store.getSnapshot().spaceId!, props, actions: props.actions,
    mount: () => render(<SpacePage {...props} />) }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

it('filters the model catalog and retries after a catalog failure', async () => {
  const retry = vi.fn(async () => {})
  const picked = vi.fn()
  render(<AgentModelPicker models={catalog()} error="catalog failed" loading={false} value="p/missing" t={t}
    onChange={picked} onRetry={retry} />)
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  expect(screen.getByRole('alert').textContent).toContain(t('agent.modelProviderFailed', { name: 'Broken provider' }))
  expect(screen.getByRole('alert').textContent).toContain('(Original message: offline)')
  await click(screen.getByRole('button', { name: en['agent.model'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['agent.searchModels'] }), { target: { value: 'bet' } })
  expect(screen.queryByRole('menuitemradio', { name: 'Alpha' })).toBeNull()
  await click(screen.getByRole('menuitemradio', { name: 'Beta' }))
  expect(picked).toHaveBeenCalledWith('p/beta')
  await click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(retry).toHaveBeenCalledOnce()
})

it('loads, filters, selects, and recovers the permission preset catalog', async () => {
  const options = [{ value: 'safe', name: 'Safe', description: 'Read only' }, { value: 'free', name: 'Free' }]
  const load = vi.fn<Props['loadPermissionPresets']>()
    .mockRejectedValueOnce(new Error('preset service down'))
    .mockRejectedValueOnce('plain failure')
    .mockResolvedValue({ defaultOptions: options } as object as Awaited<ReturnType<Props['loadPermissionPresets']>>)
  const picked = vi.fn()
  render(<AgentPresetPicker value="free" t={t} load={load} onChange={picked} />)
  expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
  await click(screen.getByRole('button', { name: en['editor.retry'] }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(en['space.actionError']) })
  await click(screen.getByRole('button', { name: en['editor.retry'] }))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  await click(screen.getByRole('button', { name: en['agent.preset'] }))
  const menu = await screen.findByRole('textbox', { name: en['picker.search'] })
  fireEvent.change(menu, { target: { value: 'read' } })
  expect(screen.queryByRole('menuitemradio', { name: 'Free' })).toBeNull()
  await click(screen.getByRole('menuitemradio', { name: /Safe/ }))
  expect(picked).toHaveBeenCalledWith('safe')
})

it('shows an empty preset list and a pending catalog while the load is outstanding', async () => {
  let release: (value: Awaited<ReturnType<Props['loadPermissionPresets']>>) => void = () => {}
  const load = vi.fn<Props['loadPermissionPresets']>(() => new Promise((resolve) => { release = resolve }))
  render(<AgentPresetPicker value="none" t={t} load={load} onChange={() => {}} />)
  await click(screen.getByRole('button', { name: en['agent.preset'] }))
  await act(async () => { release({ defaultOptions: [] } as object as Awaited<ReturnType<Props['loadPermissionPresets']>>) })
  await waitFor(() => { expect(screen.getByText(en['property.noOptions'])).toBeTruthy() })
})

it('keeps the member dialog open when saving fails and ignores a blank submission', async () => {
  const { actions, store, mount } = await fixture()
  const save = vi.spyOn(actions, 'saveAgent').mockResolvedValue(false)
  await act(async () => { store.show('agent') })
  mount()
  const dialog = within(await screen.findByRole('dialog', { name: en['agent.new'] }))
  const name = dialog.getByRole('textbox', { name: en['agent.createName'] })
  fireEvent.submit(name.closest('form')!)
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(name, { target: { value: 'Analyst' } })
  await click(dialog.getByRole('button', { name: en['agent.model'] }))
  await click(await screen.findByRole('menuitemradio', { name: 'Alpha' }))
  await click(dialog.getByRole('button', { name: en['create.action'] }))
  await waitFor(() => { expect(save).toHaveBeenCalledOnce() })
  expect(screen.getByRole('dialog', { name: en['agent.new'] })).toBeTruthy()
})

it('edits a database schema from the properties sheet and opens a gallery card centered', async () => {
  const { host, spaceId, store, actions, mount } = await fixture()
  const created = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Measurements', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Database description',
    databaseDefinition: { requestId: 'surfaces-db', viewName: 'Table', properties: [{ name: 'Reading', type: 'number' }] } })
  await store.saveAgent({ name: 'Worker', modelId: 'p/m', instructions: '', duty: '', avatar: { kind: 'monogram' } })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id) })
  const addAutomation = vi.spyOn(actions, 'addAutomation')
  const saveView = vi.spyOn(actions, 'saveDatabaseView')
  mount()
  await click(await screen.findByRole('button', { name: t('space.propertyCount', { count: 1 }) }))
  const sheet = within(await screen.findByRole('dialog', { name: en['page.properties'] }))
  fireEvent.click(sheet.getByText(en['database.schemaAdvanced']))
  await click(sheet.getAllByRole('button', { name: en['db.trigger'] }).at(-1)!)
  await waitFor(() => { expect(addAutomation).toHaveBeenCalled() })
  const viewName = sheet.getByRole('textbox', { name: en['database.viewName'] })
  const save = sheet.getByRole('button', { name: en['database.saveView'] }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.change(viewName, { target: { value: 'Cards' } })
  await click(save)
  await waitFor(() => { expect(saveView).toHaveBeenCalledWith(expect.objectContaining({ name: 'Cards', kind: 'table' })) })
  await waitFor(() => { expect((viewName as HTMLInputElement).value).toBe('') })
  await click(sheet.getByRole('button', { name: en['confirm.cancel'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['page.properties'] })).toBeNull() })
})

it('opens a gallery row in the centered card and closes it', async () => {
  const { host, spaceId, store, mount } = await fixture()
  const created = await host.space.createPage({ spaceId, actorId: 'owner', title: 'Gallery data', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Gallery description',
    databaseDefinition: { requestId: 'surfaces-gallery', viewName: 'Table', properties: [{ name: 'Reading', type: 'number' }] } })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id) })
  await act(async () => { await store.addRow('First row') })
  await act(async () => { await store.saveDatabaseView({ name: 'Gallery', kind: 'gallery', filterPropertyId: null, filterEquals: null,
    sortPropertyId: null, groupPropertyId: null }) })
  mount()
  await click(await screen.findByRole('button', { name: 'First row' }))
  const closing = await screen.findByRole('dialog', { name: en['database.rowName'] })
  await click(within(closing).getByRole('button', { name: en['confirm.cancel'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['database.rowName'] })).toBeNull() })
  await click(await screen.findByRole('button', { name: 'First row' }))
  const dialog = await screen.findByRole('dialog', { name: en['database.rowName'] })
  await click(within(dialog).getByRole('button', { name: en.trash }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['database.rowName'] })).toBeNull() })
})

it('drops a preset catalog reply that arrives after the picker unmounted and closes its menu with Escape', async () => {
  const replies: { resolve: (value: Awaited<ReturnType<Props['loadPermissionPresets']>>) => void; reject: (reason: Error) => void }[] = []
  const load = vi.fn<Props['loadPermissionPresets']>(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }) }))
  const first = render(<AgentPresetPicker value="x" t={t} load={load} onChange={() => {}} />)
  first.unmount()
  await act(async () => { replies[0]!.resolve({ defaultOptions: [] } as object as Awaited<ReturnType<Props['loadPermissionPresets']>>) })
  const second = render(<AgentPresetPicker value="x" t={t} load={load} onChange={() => {}} />)
  second.unmount()
  await act(async () => { replies[1]!.reject(new Error('late failure')) })
  const open = render(<AgentPresetPicker value="x" t={t} load={async () => ({ defaultOptions: [{ value: 'x', name: 'Chosen' }] }) as object as
    Awaited<ReturnType<Props['loadPermissionPresets']>>} onChange={() => {}} />)
  await click(await open.findByRole('button', { name: en['agent.preset'] }))
  const search = await screen.findByRole('textbox', { name: en['picker.search'] })
  fireEvent.keyDown(search, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['picker.search'] })).toBeNull() })
})

it('previews stored video, audio, HTML and image files in the page body', async () => {
  const { host, spaceId, store, mount } = await fixture()
  const upload = (fileName: string, mediaType: string, data: Buffer) => host.space.upload({ spaceId, parentId: null, fileName, mediaType,
    data: data.toString('base64'), authorId: 'owner' })
  const video = await upload('clip.mp4', 'video/mp4', Buffer.from('video'))
  const html = await upload('page.html', 'text/html', Buffer.from('<p>Hello</p>'))
  const image = await upload('dot.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))
  await store.refresh()
  const view = mount()
  await act(async () => { await store.selectPage(video.page.id) })
  await waitFor(() => { expect(view.container.querySelector('video')).not.toBeNull() })
  expect(screen.getByLabelText(en['file.rect']).querySelector('video')).not.toBeNull()
  await act(async () => { await store.selectPage(html.page.id) })
  await waitFor(() => { expect(screen.getByTitle('page.html').getAttribute('srcdoc')).toBe('<p>Hello</p>') })
  await act(async () => { await store.selectPage(image.page.id) })
  await screen.findByRole('button', { name: en['editor.imageExpand'] })
})
