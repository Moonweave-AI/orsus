// @vitest-environment jsdom
/** Browser registration of the Docs main panel, top-bar actions, breadcrumbs, and page opener. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { DocsController } from '../src/client/controller.ts'
import { apply, inject, PANEL_ID } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import { DOCS_PANEL } from '../src/client/Topbar.tsx'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  window.location.hash = ''
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(authenticated = true, empty = false, showsPages = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const fake = fakeStore([doc('plan', { by: 'ana' }), doc('kid', { parent: 'plan' })])
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  let directory = { members: empty ? [] : [{ principalId: 'ana', name: 'Ana', human: true, self: true }, { principalId: 'bot', name: 'Bot', human: false, self: false }] }
  const listeners = new Set<() => void>()
  const replaceDirectory = (next: object): void => {
    directory = next as typeof directory
    for (const listener of listeners) listener()
  }
  const replaceMembers = (names: readonly string[]): void => {
    replaceDirectory({ members: names.map(name => ({ principalId: 'ana', name, human: true, self: true })) })
  }
  const crumbs = new Map<string, { getSnapshot: () => readonly { id: string; label: string; select: () => void }[] }>()
  const selectPanel = vi.fn()
  const showPage = vi.fn()
  if (showsPages) runtime.ctx.provide('uiSpaceShowPage', showPage)
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
  runtime.ctx.provide('uiSpaceMembers', { getSnapshot: () => directory, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } } } as never)
  runtime.ctx.provide('workspaceStore', fake.store as never)
  runtime.ctx.provide('layout', { panelInfo: { getSnapshot: () => ({ activePanelId: DOCS_PANEL }), subscribe: () => () => undefined }, selectPanel } as never)
  runtime.ctx.provide('breadcrumbs', { register: (id: string, source: never) => { crumbs.set(id, source); return () => { crumbs.delete(id) } } } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'shell.topbar': { kind: 'list', scope: 'root' }, 'sidebar.navigation': { kind: 'list', scope: 'root' } })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, fake, crumbs, selectPanel, showPage, replaceMembers, replaceDirectory }
}

describe('Docs browser plugin', () => {
  it('registers only the docs main panel (decoupled from spaces), sidebar, top bar, path, and opener, and removes them on dispose', async () => {
    const { runtime, handle, fake, crumbs } = await setup()
    expect(PANEL_ID).toBe('docs')
    expect(fake.store.load).toHaveBeenCalledWith('doc')
    expect(fake.store.load).toHaveBeenCalledWith('comment')
    expect(runtime.slots.entries('main')).toHaveLength(1)
    const panelOptions: unknown = expect.objectContaining({ key: DOCS_PANEL })
    expect(runtime.slots.entries('main')).toEqual([
      expect.objectContaining({ locale: 'docs', options: panelOptions }),
    ])
    expect(runtime.slots.entries('main').some(entry => entry.options.key === 'spaces')).toBe(false)
    const spacesOptions: unknown = expect.objectContaining({ id: 'docs-spaces', order: 10, priority: -1 })
    expect(runtime.slots.entries('sidebar.navigation')).toEqual(expect.arrayContaining([
      expect.objectContaining({ locale: 'docs', options: spacesOptions }),
    ]))
    expect(runtime.slots.entries('shell.topbar')).toHaveLength(1)
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await page.view.findByRole('heading', { name: en['home.title'] })
    fireEvent.click(page.view.getByRole('button', { name: 'plan' }))
    await page.view.findByRole('article')
    const bar = runtime.renderSlot('shell.topbar', {})
    await bar.view.findByRole('button', { name: en.share })
    expect(crumbs.has(DOCS_PANEL)).toBe(true)
    expect(runtime.ctx.locale.bind('docs')('empty.title')).toBe(en['empty.title'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.navigation')).toHaveLength(0)
    expect(runtime.slots.entries('shell.topbar')).toHaveLength(0)
    expect(crumbs.has(DOCS_PANEL)).toBe(false)
  })

  it('asks before the window closes while typed text is unconfirmed', async () => {
    const { runtime, handle, fake } = await setup()
    const closing = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const commands = runtime.slots.entries('main')[0]!.inject!()['commands'] as DocsController
    expect(closing()).toBe(false)
    fake.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'knowledge.changed' } })
    commands.editRaw('plan', 'typed')
    expect(closing()).toBe(true)
    await commands.flush()
    expect(closing()).toBe(true)
    await handle.dispose()
    expect(closing()).toBe(false)
  })

  it('renders the page and its path through the slots', async () => {
    const { runtime, crumbs } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    fireEvent.click(await slot.view.findByRole('button', { name: 'plan' }))
    await slot.view.findByRole('article', { name: 'plan' })
    const path = crumbs.get(DOCS_PANEL)!.getSnapshot()
    expect(path.map(crumb => crumb.label)).toEqual(['plan'])
    path[0]!.select()
    expect(crumbs.get(DOCS_PANEL)!.getSnapshot()).toHaveLength(1)
  })

  it('places the page actions before the Ask launcher', async () => {
    const { runtime } = await setup()
    expect(runtime.slots.entries('shell.topbar')[0]).toMatchObject({ options: { order: -10 } })
  })

  it('does not call legacy uiSpaceShowPage when switching docs', async () => {
    const { runtime, showPage } = await setup()
    await runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL }).view.findByRole('heading', { name: en['home.title'] })
    runtime.ctx.get('uiSpaceDocsOpener')!('kid')
    expect(showPage).not.toHaveBeenCalled()
  })

  it('opens docs without a Space tree highlight when the Space panel does not offer it', async () => {
    const { runtime } = await setup(true, false, false)
    await runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL }).view.findByRole('heading', { name: en['home.title'] })
    expect(runtime.ctx.get('uiSpaceDocsOpener')!('kid')).toBe(true)
  })

  it('keeps one people snapshot while the member directory is empty or unchanged', async () => {
    const { runtime } = await setup(true, true)
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    fireEvent.click(await page.view.findByRole('button', { name: 'plan' }))
    await page.view.findByRole('article')
    const bar = runtime.renderSlot('shell.topbar', {})
    await bar.view.findByRole('button', { name: en.share })
  })

  it('shows a renamed member after the Space directory changes', async () => {
    const { runtime, replaceMembers } = await setup()
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    fireEvent.click(await page.view.findByRole('button', { name: 'plan' }))
    fireEvent.click(await page.view.findByText(en['props.add']))
    await page.view.findAllByText('Ana')
    act(() => { replaceMembers(['Anya']) })
    await page.view.findAllByText('Anya')
  })

  it('always claims uiSpaceDocsOpener, queuing unknown ids until hydrated and switching to Docs panel', async () => {
    const { runtime, selectPanel } = await setup()
    const open = runtime.ctx.get('uiSpaceDocsOpener')!
    expect(open('missing')).toBe(true)
    expect(selectPanel).toHaveBeenCalledWith(DOCS_PANEL)
    expect(open('kid')).toBe(true)
    expect(selectPanel).toHaveBeenCalledWith(DOCS_PANEL)
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await slot.view.findByText(en['error.unauthenticated'])
  })

  it('opens #/docs/<id> on initial load and follows hashchange, showing not-found for unknown ids', async () => {
    window.location.hash = '#/docs/kid'
    const { runtime, selectPanel } = await setup()
    expect(selectPanel).toHaveBeenCalledWith(DOCS_PANEL)
    const slot = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await slot.view.findByLabelText('kid')

    act(() => {
      window.location.hash = '#/docs/plan'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await slot.view.findByLabelText('plan')

    act(() => { window.history.back() })
    await slot.view.findByLabelText('kid')

    act(() => {
      window.location.hash = '#/docs/missing-doc'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(await slot.view.findByText(en['error.notFound.title'])).toBeTruthy()
    fireEvent.click(slot.view.getByRole('button', { name: en['error.notFound.back'] }))
    await waitFor(() => { expect(window.location.hash).toBe('#/docs') })
    await slot.view.findByRole('heading', { name: en['home.title'] })
  })

  it('opens the Trash for #/docs/trash, keeps the address, and closes it with the address', async () => {
    window.location.hash = '#/docs/trash'
    const { runtime, selectPanel } = await setup()
    expect(selectPanel).toHaveBeenCalledWith(DOCS_PANEL)
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    const dialog = await screen.findByRole('dialog', { name: en['trash.title'] })
    expect(window.location.hash).toBe('#/docs/trash')
    expect(page.view.queryByText(en['error.notFound.title'])).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: en.done }))
    await waitFor(() => { expect(window.location.hash).toBe('#/docs') })
    expect(screen.queryByRole('dialog', { name: en['trash.title'] })).toBeNull()

    const sidebar = runtime.renderSlot('sidebar.navigation', { wide: true, expandSidebar: () => {} })
    fireEvent.click(await sidebar.view.findByRole('button', { name: en['sidebar.trash'] }))
    await waitFor(() => { expect(window.location.hash).toBe('#/docs/trash') })
    act(() => { window.location.hash = '#/docs/plan'; window.dispatchEvent(new HashChangeEvent('hashchange')) })
    await page.view.findByLabelText('plan')
    expect(screen.queryByRole('dialog', { name: en['trash.title'] })).toBeNull()
  })

  it('opens #/docs/<dbId>/row/<rowId> on load and focuses that row', async () => {
    const dbDoc = doc('db-1', {
      kind: 'db',
      title: 'Tracker',
      db: {
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
        rows: [{ id: 'r-9', title: 'Ship v2', status: 'todo', owner: '', date: '', area: [], risk: 'low' }],
      },
    })
    window.location.hash = '#/docs/db-1/row/r-9'
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const fake = fakeStore([doc('plan', { by: 'ana' }), dbDoc])
    const access = { signal: new AbortController().signal, revision: 0 }
    const directory = { members: [{ principalId: 'ana', name: 'Ana', human: true, self: true }] }
    const panelInfo = { activePanelId: DOCS_PANEL }
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
    runtime.ctx.provide('uiSpaceMembers', { getSnapshot: () => directory, subscribe: () => () => undefined } as never)
    runtime.ctx.provide('workspaceStore', fake.store as never)
    runtime.ctx.provide('layout', { panelInfo: { getSnapshot: () => panelInfo, subscribe: () => () => undefined }, selectPanel: vi.fn() } as never)
    runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'shell.topbar': { kind: 'list', scope: 'root' }, 'sidebar.navigation': { kind: 'list', scope: 'root' } })
    await runtime.mount({ inject: [...inject], apply })
    const slot = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    expect(await slot.view.findByRole('complementary', { name: 'Ship v2' })).toBeTruthy()
  })

  it('calls workspaceStore.load and workspaceStore.view with the store instance bound as this', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const fake = fakeStore([doc('plan', { by: 'ana' })])
    const origLoad = fake.store.load
    const origView = fake.store.view
    const boundStore = Object.assign(Object.create(null) as object, fake.store, {
      load(this: unknown, kind: string) {
        if (this !== boundStore) throw new TypeError('detached load receiver')
        return (origLoad as (k: string) => Promise<void>)(kind)
      },
      view(this: unknown, kind: string) {
        if (this !== boundStore) throw new TypeError('detached view receiver')
        return (origView as (k: string) => unknown)(kind)
      },
    })
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ signal: new AbortController().signal, revision: 0 }), subscribe: () => () => undefined })
    runtime.ctx.provide('uiSpaceMembers', { getSnapshot: () => ({ members: [] }), subscribe: () => () => undefined } as never)
    runtime.ctx.provide('workspaceStore', boundStore as never)
    runtime.ctx.provide('layout', { panelInfo: { getSnapshot: () => ({ activePanelId: DOCS_PANEL }), subscribe: () => () => undefined }, selectPanel: vi.fn() } as never)
    runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ main: { kind: 'keyed', scope: 'root' }, 'shell.topbar': { kind: 'list', scope: 'root' }, 'sidebar.navigation': { kind: 'list', scope: 'root' } })
    const handle = await runtime.mount({ inject: [...inject], apply })
    expect(origLoad).toHaveBeenCalledWith('person')
    expect(origLoad).toHaveBeenCalledWith('task')
    expect(origLoad).toHaveBeenCalledWith('file')
    await handle.dispose()
  })

  it('sends an access request for a view-only page as the signed-in member of the Space', async () => {
    const { runtime, fake, replaceDirectory } = await setup()
    fake.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...fake.store.find('doc', id), access: 'view' } as never }))
    const requestPageAccess = vi.fn(async () => ({ ok: true }))
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    fireEvent.click(await page.view.findByRole('button', { name: 'plan' }))
    const request = await page.view.findByRole('button', { name: en['bar.requestEdit'] })
    fireEvent.click(request)
    await page.view.findByText(en['bar.requestFailed'], { exact: false })
    runtime.ctx.provide('remote.space' as never, { requestPageAccess } as never)
    act(() => { replaceDirectory({ spaceId: 'sp', members: [{ principalId: 'ana', name: 'Ana', human: true, self: true }] }) })
    fireEvent.click(request)
    await waitFor(() => { expect(requestPageAccess).toHaveBeenCalledWith({ spaceId: 'sp', pageId: 'plan', actorId: 'ana', level: 'write' }) })
  })

  it('shows a view-only page whose access request is still waiting', async () => {
    const { runtime, fake, replaceDirectory } = await setup()
    fake.store.read.mockImplementation(async (_kind: string, id: string) => (
      { ok: true as const, value: { ...fake.store.find('doc', id), access: 'view' } as never }))
    const accessState = vi.fn(async () => ({ ok: true, value: { pending: true } }))
    runtime.ctx.provide('remote.space' as never, { accessState, requestPageAccess: vi.fn() } as never)
    act(() => { replaceDirectory({ spaceId: 'sp', members: [{ principalId: 'ana', name: 'Ana', human: true, self: true }] }) })
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    fireEvent.click(await page.view.findByRole('button', { name: 'plan' }))
    const waiting = await page.view.findByRole('button', { name: en['bar.waiting'].replace('{name}', 'Ana') })
    expect((waiting as HTMLButtonElement).disabled).toBe(true)
    expect(accessState).toHaveBeenCalledWith({ spaceId: 'sp', kind: 'page', pageId: 'plan', actorId: 'ana' })
  })

  it('offers page creation in the sidebar to a member and not to a guest', async () => {
    const { runtime, replaceDirectory } = await setup()
    const sidebar = runtime.renderSlot('sidebar.navigation', { wide: true, expandSidebar: () => {} })
    await sidebar.view.findByRole('button', { name: en['sidebar.newPage'] })
    act(() => { replaceDirectory({ members: [{ principalId: 'ana', name: 'Ana', human: true, self: true, role: 'guest' }] }) })
    expect(sidebar.view.queryByRole('button', { name: en['sidebar.newPage'] })).toBeNull()
  })

  it('opens a task whose address names it as a page, in the view of tasks', async () => {
    const { runtime, fake } = await setup()
    const open = vi.fn()
    runtime.ctx.provide('entityRouter', { open } as never)
    act(() => { fake.offer('task', [{ id: 'task-7' }]) })
    runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    act(() => { window.location.hash = '#/docs/task-7'; window.dispatchEvent(new HashChangeEvent('hashchange')) })
    await waitFor(() => { expect(open).toHaveBeenCalledWith({ kind: 'task', id: 'task-7' }, 'main') })
  })

  it('leaves a queued page behind when the address returns to the Docs root', async () => {
    const { runtime } = await setup()
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await page.view.findByRole('heading', { name: en['home.title'] })
    const go = (hash: string): void => {
      act(() => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')) })
    }
    go('#/docs/plan')
    await page.view.findByRole('article', { name: 'plan' })
    go('#/docs')
    await page.view.findByRole('heading', { name: en['home.title'] })
    go('#/docs/nowhere')
    await page.view.findByText(en['error.notFound.title'])
    go('#/docs')
    await page.view.findByRole('heading', { name: en['home.title'] })
  })

  it('names the Space in the share dialog and reads the public link of the page', async () => {
    window.location.hash = '#/docs/plan'
    const { runtime, replaceDirectory } = await setup()
    const getPublicLink = vi.fn(async () => ({ ok: true, value: { available: true, enabled: false } }))
    runtime.ctx.provide('remote.spacePublicLinks' as never, { getPublicLink } as never)
    act(() => { replaceDirectory({ spaceTitle: 'Acme', members: [{ principalId: 'ana', name: 'Ana', human: true, self: true }] }) })
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await page.view.findByLabelText('plan')
    const bar = runtime.renderSlot('shell.topbar', {})
    fireEvent.click(await bar.view.findByRole('button', { name: en.share }))
    await screen.findByText(en['share.general.workspace'].replace('{space}', 'Acme'))
    await waitFor(() => { expect(getPublicLink).toHaveBeenCalled() })
  })
})
