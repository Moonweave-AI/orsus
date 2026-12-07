// @vitest-environment jsdom
/** Browser registration of the Docs main panel, top-bar actions, breadcrumbs, and page opener. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/cantilune-client-test-runtime'
import { apply, inject, PANEL_ID } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import { DOCS_PANEL } from '../src/client/Topbar.tsx'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(authenticated = true, empty = false, showsPages = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const fake = fakeStore([doc('plan', { by: 'ana' }), doc('kid', { parent: 'plan' })])
  const access = { signal: authenticated ? new AbortController().signal : undefined, revision: 0 }
  let directory = { members: empty ? [] : [{ principalId: 'ana', name: 'Ana', human: true, self: true }, { principalId: 'bot', name: 'Bot', human: false, self: false }] }
  const listeners = new Set<() => void>()
  const replaceMembers = (names: readonly string[]): void => {
    directory = { members: names.map(name => ({ principalId: 'ana', name, human: true, self: true })) }
    for (const listener of listeners) listener()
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
  return { runtime, handle, fake, crumbs, selectPanel, showPage, replaceMembers }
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
    const spacesOptions: unknown = expect.objectContaining({ id: 'spaces', order: 10, priority: -1 })
    expect(runtime.slots.entries('sidebar.navigation')).toEqual(expect.arrayContaining([
      expect.objectContaining({ locale: 'docs', options: spacesOptions }),
    ]))
    expect(runtime.slots.entries('shell.topbar')).toHaveLength(1)
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await page.view.findByRole('article')
    const bar = runtime.renderSlot('shell.topbar', {})
    await bar.view.findByText(en.share)
    expect(crumbs.has(DOCS_PANEL)).toBe(true)
    expect(runtime.ctx.locale.bind('docs')('empty.title')).toBe(en['empty.title'])
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.navigation')).toHaveLength(0)
    expect(runtime.slots.entries('shell.topbar')).toHaveLength(0)
    expect(crumbs.has(DOCS_PANEL)).toBe(false)
  })

  it('renders the page and its path through the slots', async () => {
    const { runtime, crumbs } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await slot.view.findByLabelText('plan')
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
    await runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL }).view.findByLabelText('plan')
    runtime.ctx.get('uiSpaceDocsOpener')!('kid')
    expect(showPage).not.toHaveBeenCalled()
  })

  it('opens docs without a Space tree highlight when the Space panel does not offer it', async () => {
    const { runtime } = await setup(true, false, false)
    await runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL }).view.findByLabelText('plan')
    expect(runtime.ctx.get('uiSpaceDocsOpener')!('kid')).toBe(true)
  })

  it('keeps one people snapshot while the member directory is empty or unchanged', async () => {
    const { runtime } = await setup(true, true)
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
    await page.view.findByRole('article')
    const bar = runtime.renderSlot('shell.topbar', {})
    await bar.view.findByText(en.share)
  })

  it('shows a renamed member after the Space directory changes', async () => {
    const { runtime, replaceMembers } = await setup()
    const page = runtime.renderSlot('main', {}, { entryKey: DOCS_PANEL })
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
})
