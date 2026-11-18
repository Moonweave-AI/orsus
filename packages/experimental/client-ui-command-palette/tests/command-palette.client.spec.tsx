// @vitest-environment jsdom
/** Palette service, dialog and browser entry through the production slot runtime. */

import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { apply as nodeApply } from '../src/index.ts'
import { apply, inject } from '../src/client/index.ts'
import { CommandPalette } from '../src/client/CommandPalette.tsx'
import { CommandPaletteService, paletteOverlay } from '../src/client/service.ts'
import { en, NS, zh } from '../src/client/locales.ts'
import type { PaletteHost, PaletteItem } from '../src/client/types.ts'

type SessionList = ReturnType<SlotTestRuntime['sessions']['list']['getSnapshot']>
type SessionId = SessionList['ids'][number]

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function runtimeWithLocale(lang: 'en' | 'zh' = 'en', dictionaries = true) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale(lang)
  if (dictionaries) runtime.ctx.effect(() => locale.register(NS, { zh, en }), 'test dictionaries')
  return { runtime, locale }
}

async function serviceWith(host: PaletteHost, lang: 'en' | 'zh' = 'en') {
  const { runtime } = await runtimeWithLocale(lang)
  const service = new CommandPaletteService(runtime.ctx, host)
  return { runtime, service }
}

function item(id: string, section: PaletteItem['section'], onSelect: PaletteItem['onSelect'] = () => {}): PaletteItem {
  return { id, title: `Title ${id}`, section, onSelect }
}

const fullHost = (calls: string[]): PaletteHost => ({
  panels: () => [{ id: 'spaces', label: 'Spaces' }],
  selectPanel: (id) => { calls.push(`panel:${String(id)}`) },
  startSession: () => { calls.push('start') },
  toggleSidebar: () => { calls.push('sidebar') },
  sessions: () => [{ id: 's1', title: 'Quarterly plan' }, { id: 's2', title: 'Bug triage' }],
  openSession: (id) => { calls.push(`open:${id}`) },
  shortcutKeys: id => id === ('session.new' as never) ? ['⌘', 'N'] : [],
})

describe('Host entry', () => {
  it('stays inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})

describe('CommandPaletteService', () => {
  it('opens with a fresh query, closes, and reports state', async () => {
    const { service } = await serviceWith({})
    expect(service.isOpen()).toBe(false)
    service.open({ filter: 'create', query: 'x' })
    expect(service.getSnapshot()).toMatchObject({ open: true, filter: 'create', query: 'x', selectedIndex: 0 })
    service.setFilter('commands')
    service.setSelectedIndex(3)
    expect(service.getSnapshot()).toMatchObject({ filter: 'commands', selectedIndex: 3 })
    service.setSelectedIndex(-4)
    expect(service.getSnapshot().selectedIndex).toBe(0)
    service.close()
    expect(service.getSnapshot().open).toBe(false)
    service.close()
    service.open()
    expect(service.getSnapshot()).toMatchObject({ filter: 'all', query: '' })
  })

  it('notifies subscribers until they unsubscribe', async () => {
    const { service } = await serviceWith({})
    const listener = vi.fn()
    const off = service.subscribe(listener)
    service.open()
    expect(listener).toHaveBeenCalled()
    listener.mockClear()
    off()
    service.close()
    expect(listener).not.toHaveBeenCalled()
  })

  it('builds the built-in rows from the host operations that exist', async () => {
    const calls: string[] = []
    const { service } = await serviceWith(fullHost(calls))
    const rows = service.getRows()
    expect(rows.map(r => [r.section, r.title])).toEqual([
      ['navigate', 'Conversation'], ['navigate', 'Spaces'], ['create', 'New session'], ['commands', 'Toggle sidebar'],
    ])
    expect(rows.find(r => r.id === 'create:session')?.keys).toEqual(['⌘', 'N'])
    expect(rows.find(r => r.id === 'command:sidebar')?.keys).toEqual([])
    expect(rows[0]?.keys).toEqual([])
    service.open()
    for (const index of [0, 1, 2, 3]) {
      service.open()
      await service.selectIndex(index)
    }
    expect(calls).toEqual(['panel:null', 'panel:spaces', 'start', 'sidebar'])
  })

  it('hides built-ins the host cannot serve and reports no keys without a resolver', async () => {
    const { service } = await serviceWith({})
    expect(service.getRows()).toEqual([])
    const bare = await serviceWith({ selectPanel: () => {} })
    expect(bare.service.getRows().map(r => r.id)).toEqual(['navigate:conversation'])
    service.registerItem({ ...item('k', 'create'), shortcutId: 'x' as never })
    expect(service.getRows()[0]?.keys).toEqual([])
  })

  it('lets registrations replace built-ins and be disposed individually', async () => {
    const { service } = await serviceWith({ startSession: () => {} })
    const mine = { ...item('create:session', 'create'), title: 'Mine' }
    service.registerItem(mine)()
    expect(service.getRows()).toEqual([expect.objectContaining({ title: 'New session' })])
    const off = service.registerItem(mine)
    expect(service.getRows()[0]?.title).toBe('Mine')
    service.registerItem({ ...item('create:session', 'create'), title: 'Later' })
    off()
    expect(service.getRows()[0]?.title).toBe('Later')
    const offProvider = service.registerProvider(() => [item('p', 'commands')])
    expect(service.getRows().some(r => r.id === 'p')).toBe(true)
    offProvider()
    offProvider()
    expect(service.getRows().some(r => r.id === 'p')).toBe(false)
  })

  it('searches Sessions locally and registered sources asynchronously', async () => {
    const calls: string[] = []
    const { service } = await serviceWith(fullHost(calls))
    let resolve: (items: PaletteItem[]) => void = () => {}
    const seen: AbortSignal[] = []
    const off = service.registerSearchSource({
      search: (query, signal) => { seen.push(signal); return new Promise((r) => { resolve = r }).then(() => [item(`r:${query}`, 'navigate')]) },
    })
    service.open()
    service.setQuery('plan')
    expect(service.getSnapshot().searching).toBe(true)
    expect(service.getRows().map(r => [r.section, r.title])).toEqual([['search', 'Quarterly plan']])
    await act(async () => { resolve([]); await Promise.resolve() })
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(service.getRows().map(r => r.id)).toEqual(['search:session:s1', 'r:plan'])
    await service.selectIndex(0)
    expect(calls).toContain('open:s1')
    await service.selectItem('search:session:s1')
    service.setQuery('')
    expect(calls).toEqual(['open:s1'])
    off()
    off()
    service.open({ query: 'plan' })
    expect(service.getSnapshot().searching).toBe(false)
    expect(seen[0]?.aborted).toBe(true)
    service.setQuery('')
    expect(service.getRows().some(r => r.section === 'search')).toBe(false)
  })

  it('searches no Sessions without an opener', async () => {
    const { service } = await serviceWith({ sessions: () => [{ id: 's1', title: 'Plan' }] })
    service.open({ query: 'plan' })
    expect(service.getRows()).toEqual([])
    const noList = await serviceWith({ openSession: () => {} })
    noList.service.open({ query: 'plan' })
    expect(noList.service.getRows()).toEqual([])
  })

  it('drops results of a superseded query and counts failed sources', async () => {
    const { service } = await serviceWith({})
    const pending: Array<(items: PaletteItem[]) => void> = []
    service.registerSearchSource({ search: () => new Promise((r) => { pending.push(r) }) })
    service.registerSearchSource({ search: () => Promise.reject(new Error('down')) })
    service.open()
    service.setQuery('a')
    service.setQuery('ab')
    pending[0]!([item('stale', 'navigate')])
    pending[1]!([item('fresh', 'navigate')])
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(service.getSnapshot().failedSources).toBe(1)
    expect(service.getRows().map(r => r.id)).toEqual(['fresh'])
  })

  it('withdraws completed results while a replacement search is pending', async () => {
    const { service } = await serviceWith({})
    const staleAction = vi.fn()
    const pending: Array<(items: PaletteItem[]) => void> = []
    service.registerSearchSource({ search: () => new Promise((resolve) => { pending.push(resolve) }) })
    service.open({ query: 'old' })
    pending[0]!([item('old', 'search', staleAction)])
    await vi.waitFor(() => { expect(service.getSnapshot().rows[0]?.id).toBe('old') })
    service.setQuery('new')
    expect(service.getSnapshot().rows).toEqual([])
    await service.selectItem('old')
    expect(staleAction).not.toHaveBeenCalled()
    pending[1]!([])
  })

  it('keeps a new palette open when an earlier action fails', async () => {
    const { service } = await serviceWith({})
    const action = Promise.withResolvers<undefined>()
    service.registerItem(item('first', 'commands', () => action.promise))
    service.open({ filter: 'commands', query: 'first' })
    const completion = service.executeCurrent()
    service.open({ filter: 'navigate', query: 'second' })
    action.reject(new Error('first action failed'))
    await completion
    expect(service.getSnapshot()).toMatchObject({ open: true, query: 'second', filter: 'navigate', runFailed: false })
  })

  it('reopens with a notice and the previous query when an item fails', async () => {
    const { service } = await serviceWith({})
    service.registerItem(item('bad', 'commands', () => { throw new Error('boom') }))
    service.registerItem(item('async-bad', 'commands', () => Promise.reject(new Error('later'))))
    service.open({ filter: 'commands', query: 'Title' })
    await service.executeCurrent()
    expect(service.getSnapshot()).toMatchObject({ open: true, query: 'Title', filter: 'commands', runFailed: true })
    service.setQuery('Title async')
    await service.selectIndex(0)
    expect(service.getSnapshot().runFailed).toBe(true)
    service.setQuery('Title')
    expect(service.getSnapshot().runFailed).toBe(false)
    await service.selectIndex(99)
    expect(service.isOpen()).toBe(true)
  })

  it('replaces the row list with one prefix mode', async () => {
    const { service } = await serviceWith({})
    const search = vi.fn(async () => [])
    service.registerSearchSource({ search })
    expect(() => { service.registerMode({ id: 'bad', prefix: '#', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: '+', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: '>', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: '?', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: ' ', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: '', render: () => null }) }).toThrow(/reserved/)
    expect(() => { service.registerMode({ id: 'bad', prefix: '@@', render: () => null }) }).toThrow(/reserved/)
    const first = () => null
    const remove = service.registerMode({ id: 'ask', prefix: '@', render: first })
    expect(() => { service.registerMode({ id: 'clash', prefix: '@', render: () => null }) }).toThrow(/already registered/)
    service.open()
    const replacement = () => null
    service.registerMode({ id: 'ask', prefix: '@', render: replacement })
    remove()
    service.setQuery('  @  billing')
    expect(service.getSnapshot()).toMatchObject({ mode: { id: 'ask', text: 'billing' }, rows: [], searchResults: [], searching: false })
    expect(service.getSnapshot().mode?.render).toBe(replacement)
    expect(service.getRows()).toEqual([])
    service.refreshRows()
    expect(service.getSnapshot().rows).toEqual([])
    expect(search).not.toHaveBeenCalled()
    const removeOpen = service.registerMode({ id: 'mark', prefix: '!', render: () => null })
    service.setQuery('! note')
    expect(service.getSnapshot().mode).toMatchObject({ id: 'mark', text: 'note' })
    removeOpen()
    expect(service.getSnapshot().mode).toBeNull()
    service.close()
    const removeClosed = service.registerMode({ id: 'idle', prefix: '!', render: () => null })
    removeClosed()
    service.setQuery('@ billing')
    expect(service.getSnapshot().mode).toBeNull()
  })
})

describe('CommandPalette dialog', () => {
  async function mounted(extra: (service: CommandPaletteService) => void = () => {}, lang: 'en' | 'zh' = 'en') {
    const calls: string[] = []
    const { runtime, service } = await serviceWith(fullHost(calls), lang)
    extra(service)
    await runtime.declare({ 'sidebar.command': { kind: 'single', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' } })
    const overlay = paletteOverlay(service)
    runtime.slots.register({ name: 'shell.overlay', id: 'command-palette', locale: NS, inject: () => overlay }, CommandPalette)
    runtime.renderSlot('shell.overlay', {})
    return { service, calls }
  }

  it('renders nothing while closed and a labelled dialog when open', async () => {
    const { service } = await mounted()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { service.open() })
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy()
    const combo = screen.getByRole('combobox', { name: 'Search commands, pages and sessions' })
    expect(combo.hasAttribute('data-modal-autofocus')).toBe(true)
    expect(combo.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['All', 'Navigate', 'Create', 'Commands', 'Search'])
    expect(screen.getByText('New session').closest('[role=option]')?.querySelector('kbd')?.textContent).toBe('⌘')
  })

  it('groups rows under section headings and localizes them', async () => {
    const { service } = await mounted(() => {}, 'zh')
    act(() => { service.open() })
    expect(screen.getByRole('dialog', { name: '命令面板' })).toBeTruthy()
    const list = screen.getByRole('listbox')
    for (const heading of ['跳转', '新建', '命令']) expect(within(list).getByText(heading)).toBeTruthy()
    expect(screen.getByText('新建会话')).toBeTruthy()
  })

  it('moves the highlight with arrows and wraps', async () => {
    const { service } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    const selected = (): string => screen.getByRole('option', { selected: true }).textContent ?? ''
    expect(selected()).toContain('Conversation')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toContain('Toggle sidebar')
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { selected: true }).id)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toContain('Conversation')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toContain('Spaces')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toContain('Conversation')
  })

  it('renders search rows under the Search heading', async () => {
    const { service } = await mounted()
    act(() => { service.open({ query: 'plan' }) })
    expect(within(screen.getByRole('listbox')).getByText('Search')).toBeTruthy()
    expect(screen.getByRole('option', { name: /Quarterly plan/ })).toBeTruthy()
  })

  it('keeps arrows inert and Enter harmless with no rows', async () => {
    const { service } = await mounted()
    act(() => { service.open({ query: 'zzzz' }) })
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(service.getSnapshot().selectedIndex).toBe(0)
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('No matching results')).toBeTruthy()
    expect(screen.getByText('Try another query or switch to All.')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'a' })
  })

  it('runs the highlighted row on Enter but not during IME composition', async () => {
    const { service, calls } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(service.isOpen()).toBe(true)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(calls).toEqual(['start'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('cycles section filters with Tab and Shift+Tab and from the pills', async () => {
    const { service } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(service.getSnapshot().filter).toBe('navigate')
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
    expect(service.getSnapshot().filter).toBe('search')
    fireEvent.click(screen.getByRole('tab', { name: 'Commands' }))
    expect(service.getSnapshot().filter).toBe('commands')
    expect(document.activeElement).toBe(input)
    expect(screen.getByRole('tab', { name: 'Commands' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('New session')).toBeNull()
  })

  it('filters by typed text, clears it, and runs a row on click', async () => {
    const { service, calls } = await mounted()
    act(() => { service.open() })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'side' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(document.activeElement).toBe(screen.getByRole('combobox'))
    expect(service.getSnapshot().query).toBe('')
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('Spaces')) })
    expect(calls).toEqual(['panel:spaces'])
  })

  it('highlights on pointer move without redundant updates', async () => {
    const { service } = await mounted()
    act(() => { service.open() })
    const options = screen.getAllByRole('option')
    fireEvent.pointerMove(options[2]!)
    expect(service.getSnapshot().selectedIndex).toBe(2)
    const listener = vi.fn()
    service.subscribe(listener)
    fireEvent.pointerMove(screen.getAllByRole('option')[2]!)
    expect(listener).not.toHaveBeenCalled()
  })

  it('scrolls the highlighted row into view when the browser supports it', async () => {
    const scroll = vi.fn()
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scroll, configurable: true })
    try {
      const { service } = await mounted()
      act(() => { service.open() })
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    } finally {
      if (original === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
      else Object.defineProperty(Element.prototype, 'scrollIntoView', original)
    }
  })

  it('shows in-place notices for a failed item and failed search sources', async () => {
    const { service } = await mounted((s) => {
      s.registerItem(item('bad', 'commands', () => { throw new Error('x') }))
      s.registerSearchSource({ search: () => Promise.reject(new Error('down')) })
    })
    act(() => { service.open({ filter: 'commands', query: 'Title' }) })
    await act(async () => { fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' }) })
    expect(screen.getByRole('alert').textContent).toBe('That item could not run. Try again.')
    act(() => { service.setFilter('all') })
    await vi.waitFor(() => { expect(screen.getByRole('status', { name: '' }).textContent).toContain('Some search sources are unavailable') })
  })

  it('shows a searching state with and without rows', async () => {
    let resolve: (items: PaletteItem[]) => void = () => {}
    const { service } = await mounted((s) => {
      s.registerSearchSource({ search: () => new Promise((r) => { resolve = r }) })
    })
    act(() => { service.open({ query: 'zzz' }) })
    expect(screen.getAllByText('Searching…')).toHaveLength(1)
    expect(screen.queryByText('No matching results')).toBeNull()
    act(() => { service.setQuery('side') })
    expect(screen.getAllByText('Searching…')).toHaveLength(1)
    expect(screen.getAllByRole('option')).toHaveLength(1)
    await act(async () => { resolve([]); await Promise.resolve() })
  })

  it('shows a prefix mode instead of rows and leaves list keys inert', async () => {
    const { service } = await mounted((s) => {
      s.registerMode({
        id: 'ask', prefix: '@',
        render: ({ text, close }) => createElement('button', { type: 'button', onClick: close }, `Mode ${text}`),
      })
    })
    act(() => { service.open({ query: '@  billing' }) })
    expect(screen.getByRole('button', { name: 'Mode billing' })).toBeTruthy()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: 'Tab' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(service.getSnapshot().filter).toBe('all')
    expect(service.isOpen()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Mode billing' }))
    expect(service.isOpen()).toBe(false)
  })

  it('closes through Escape on the modal layer', async () => {
    const { service } = await mounted()
    const trigger = document.createElement('button')
    document.body.append(trigger)
    try {
      trigger.focus()
      act(() => { service.open() })
      expect(document.activeElement).toBe(screen.getByRole('combobox'))
      fireEvent.keyDown(document, { key: 'Escape' })
      await vi.waitFor(() => { expect(service.isOpen()).toBe(false) })
      expect(document.activeElement).toBe(trigger)
    } finally {
      trigger.remove()
    }
  })
})

describe('Browser entry', () => {
  async function setup() {
    const { runtime } = await runtimeWithLocale('en', false)
    await runtime.declare({ 'sidebar.command': { kind: 'single', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } })
    let launcher: (() => void) | undefined
    interface RecordedCommand {
      name: string
      label?: () => string
      description?: () => string
      available: () => boolean
      ui: { kind: string; run?: () => void }
    }
    const commands: RecordedCommand[] = []
    type PaletteCommand = ReturnType<SlotTestRuntime['ctx']['commandUi']['paletteCommands']>[number]
    let paletteCommands: PaletteCommand[] = []
    let refreshCommands = (): void => {}
    const runPaletteCommand = vi.fn(() => true)
    const updateCommands = (rows: PaletteCommand[]): void => { paletteCommands = rows; refreshCommands() }
    type SpacePage = ReturnType<SlotTestRuntime['ctx']['uiSpaceSearch']['pages']>[number]
    const searchSpace = vi.fn(async (_query: string, _signal: AbortSignal): Promise<readonly SpacePage[]> => [])
    let spacePages: SpacePage[] = []
    let refreshSpace = (): void => {}
    const updatePages = (pages: SpacePage[]): void => { spacePages = pages; refreshSpace() }
    const layout = { selectPanel: vi.fn(), toggleSidebar: vi.fn() }
    const hidden = new Set<SessionId>()
    let refreshHierarchy = (): void => {}
    const uiWorkspace = {
      startSession: vi.fn(), openSession: vi.fn(),
      registerSearchLauncher: (launch: () => void) => {
        launcher = launch
        return () => { launcher = undefined }
      },
      sessionHierarchy: {
        getSnapshot: () => ({ hidden }),
        subscribe: (listener: () => void) => {
          refreshHierarchy = listener
          return () => { refreshHierarchy = () => {} }
        },
      },
    }
    const hideSession = (id: SessionId): void => { hidden.add(id); refreshHierarchy() }
    const byId: SessionList['byId'] = {}
    const addSession = (value: string, fields: Partial<SessionList['byId'][SessionId]>): void => {
      const id = value as SessionId
      byId[id] = { id, displayTitle: fields.title ?? value, running: false, blank: false, updatedAt: 0, retainedBy: {}, ...fields }
    }
    addSession('a', { title: ' Alpha ' })
    addSession('b', { title: '  ', blank: true })
    addSession('c', {})
    addSession('d', { title: 'Sub', origin: 'subagent' })
    for (let index = 0; index < 9; index++) addSession(`extra-${String(index)}`, { title: 'Extra Session' })
    const ids = Object.values(byId).map(row => row.id)
    addSession('retained', { title: 'Retained fallback' })
    runtime.ctx.provide('shortcuts', {
      catalog: { getSnapshot: () => [{ id: 'session.new', keys: ['⌘', 'N'] }], subscribe: () => () => {} },
    })
    runtime.ctx.provide('layout', layout)
    vi.spyOn(runtime.sessions.list, 'getSnapshot').mockReturnValue({ ...runtime.sessions.list.getSnapshot(), byId, ids })
    const search = vi.spyOn(runtime.sessions, 'search').mockResolvedValue({ ok: true, value: { items: [], hasMore: false } })
    runtime.ctx.provide('uiWorkspace', uiWorkspace)
    runtime.ctx.provide('commandUi', {
      register: (command: RecordedCommand) => { commands.push(command); return () => {} },
      subscribeContributions: (listener: () => void) => {
        refreshCommands = listener
        return () => { refreshCommands = () => {} }
      },
      paletteCommands: () => paletteCommands,
      runPaletteCommand,
    })
    runtime.ctx.provide('uiSpaceSearch', {
      pages: () => spacePages,
      search: searchSpace,
      subscribe: (listener: () => void) => {
        refreshSpace = listener
        return () => { refreshSpace = () => {} }
      },
    })
    const handle = await runtime.mount({ inject: [...inject], apply })
    return {
      runtime, handle, launcher: () => launcher, commands, layout, uiWorkspace, search, hideSession,
      updateCommands, runPaletteCommand, updatePages, searchSpace,
    }
  }

  it('provides the service and wires built-in rows to the live host services', async () => {
    const { runtime, layout, uiWorkspace } = await setup()
    runtime.slots.register({ name: 'sidebar.panellist', id: 'zeta', order: 2, label: 'Zeta' }, () => null)
    runtime.slots.register({ name: 'sidebar.panellist', id: 'alpha', order: 1 }, () => null)
    runtime.slots.register({ name: 'sidebar.panellist', id: 'beta' }, () => null)
    const service = runtime.ctx.commandPalette
    service.open()
    const rows = service.getRows()
    expect(rows.map(r => r.title)).toEqual(['Conversation', 'beta', 'alpha', 'Zeta', 'New session', 'Toggle sidebar'])
    expect(rows.find(r => r.id === 'create:session')?.keys).toEqual(['⌘', 'N'])
    await service.selectIndex(2)
    expect(layout.selectPanel).toHaveBeenCalledWith('alpha')
    service.open()
    await service.selectIndex(0)
    expect(layout.selectPanel).toHaveBeenCalledWith(null)
    service.open()
    await service.selectIndex(4)
    expect(uiWorkspace.startSession).toHaveBeenCalled()
    service.open()
    await service.selectIndex(5)
    expect(layout.toggleSidebar).toHaveBeenCalled()
    service.open({ query: 'alp' })
    expect(service.getRows().map(r => r.id)).toContain('search:session:a')
    expect(service.getRows().map(r => r.id)).not.toContain('search:session:d')
    await service.selectItem('search:session:a')
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('a')
  })

  it('merges title and content hits and withdraws them when Session access changes', async () => {
    const { runtime, search, hideSession, uiWorkspace } = await setup()
    search.mockResolvedValue({
      ok: true,
      value: {
        items: [
          { sessionId: 'a' as SessionId, snippet: 'A matching Alpha message' },
          { sessionId: 'c' as SessionId, snippet: 'A matching untitled Session' },
          { sessionId: 'd' as SessionId, snippet: 'Hidden subagent text' },
          { sessionId: 'outside' as SessionId, snippet: 'Outside the Session catalog' },
          { sessionId: 'retained' as SessionId, snippet: 'Outside the Host Session list' },
          { sessionId: 'b' as SessionId, snippet: 'Blank Session' },
        ],
        hasMore: false,
      },
    })
    const service = runtime.ctx.commandPalette
    service.open({ query: '?Alpha' })
    expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['search:session:a'])
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(search).toHaveBeenCalledWith('Alpha', expect.any(AbortSignal))
    expect(service.getSnapshot().rows.map(row => [row.id, row.description])).toEqual([
      ['search:session:a', 'A matching Alpha message'],
      ['search:session:c', 'A matching untitled Session'],
    ])
    hideSession('a' as SessionId)
    expect(service.getSnapshot().searchResults.map(row => row.id)).toEqual(['search:session:c'])
    await service.selectItem('search:session:a')
    expect(uiWorkspace.openSession).not.toHaveBeenCalled()
    await service.selectItem('search:session:c')
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('c')
  })

  it('bounds content search and keeps title matches when the Host search fails', async () => {
    const { runtime, search, searchSpace } = await setup()
    const service = runtime.ctx.commandPalette
    service.open({ query: 'x'.repeat(501) })
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(search).not.toHaveBeenCalled()
    expect(searchSpace).not.toHaveBeenCalled()
    service.setQuery('alpha\0')
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(search).not.toHaveBeenCalled()
    expect(searchSpace).not.toHaveBeenCalled()
    expect(service.getSnapshot().failedSources).toBe(0)
    search.mockResolvedValueOnce({
      ok: false,
      error: Object.assign(new Error('Search failed'), { code: 'gateway/internal' as const, details: {}, isDSHRemoteError: true as const }),
    })
    service.setQuery('Alpha')
    await vi.waitFor(() => { expect(service.getSnapshot().failedSources).toBe(1) })
    expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['search:session:a'])
    search.mockResolvedValueOnce({
      ok: true,
      value: {
        items: Array.from({ length: 9 }, (_, index) => ({
          sessionId: `extra-${String(index)}` as SessionId, snippet: 'Matching body',
        })),
        hasMore: false,
      },
    })
    service.setQuery('body')
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(service.getSnapshot().rows).toHaveLength(8)
  })

  it('dismisses the palette and cancels the pending Host search when the connection resets', async () => {
    const { runtime, search } = await setup()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof runtime.sessions.search>>>()
    search.mockReturnValueOnce(pending.promise)
    const service = runtime.ctx.commandPalette
    service.open({ query: 'message' })
    const signal = search.mock.calls[0]![1]
    runtime.ctx.emit('connection/reset')
    expect(signal.aborted).toBe(true)
    expect(service.isOpen()).toBe(false)
    pending.resolve({ ok: true, value: { items: [], hasMore: false } })
    await pending.promise
    expect(service.getSnapshot().searchResults).toEqual([])
  })

  it('updates registered commands, excludes its own action and hidden Sessions, and reveals a selected popup', async () => {
    const { runtime, updateCommands, runPaletteCommand, hideSession, layout } = await setup()
    const service = runtime.ctx.commandPalette
    service.open({ filter: 'commands' })
    hideSession('c' as SessionId)
    updateCommands([
      { name: 'theme', label: 'Theme', description: 'Set the theme', kind: 'popupSelect', sessionId: 'a' as SessionId },
      { name: 'settings', label: 'Open settings', kind: 'action', sessionId: 'a' as SessionId },
      { name: 'palette', label: 'Command palette', kind: 'action', sessionId: 'a' as SessionId },
      { name: 'hidden', label: 'Hidden action', kind: 'action', sessionId: 'c' as SessionId },
    ])
    expect(service.getSnapshot().rows.map(row => row.title)).toEqual(['Toggle sidebar', 'Theme', 'Open settings'])
    await service.selectItem('command:client:a:settings')
    expect(runPaletteCommand).toHaveBeenCalledWith('settings', 'a')
    expect(layout.selectPanel).not.toHaveBeenCalled()
    service.open({ query: '>theme' })
    runPaletteCommand.mockReturnValueOnce(false)
    await service.executeCurrent()
    expect(service.getSnapshot().runFailed).toBe(true)
    await service.executeCurrent()
    expect(runPaletteCommand).toHaveBeenCalledWith('theme', 'a')
    expect(layout.selectPanel).toHaveBeenCalledWith(null)
  })

  it('finds Space titles and updates the visible results when the Space provider withdraws access', async () => {
    const { runtime, updatePages } = await setup()
    const open = vi.fn(() => true)
    const service = runtime.ctx.commandPalette
    updatePages([{ key: 'space:page', title: 'Project notes', open }])
    service.open()
    expect(service.getSnapshot().rows.some(row => row.id === 'search:space:page')).toBe(false)
    service.setQuery('?Project notes')
    expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['search:space:page'])
    open.mockReturnValueOnce(false)
    await service.executeCurrent()
    expect(service.getSnapshot().runFailed).toBe(true)
    updatePages([])
    expect(service.getSnapshot().rows).toEqual([])
    await service.selectItem('search:space:page')
    expect(open).toHaveBeenCalledOnce()
    updatePages([{ key: 'space:page', title: 'Project notes', open }])
    await service.executeCurrent()
    expect(open).toHaveBeenCalledTimes(2)
    expect(service.isOpen()).toBe(false)
  })

  it('shows bound body hits without duplicating titles and withdraws them with Space access', async () => {
    const { runtime, updatePages, searchSpace } = await setup()
    const open = vi.fn(() => true)
    const page = { key: 'space:page', title: 'Project notes', open }
    updatePages([page])
    searchSpace.mockResolvedValue([page])
    const service = runtime.ctx.commandPalette
    service.open({ query: '?body phrase' })
    await vi.waitFor(() => { expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['search:space:page']) })
    const renamed = { ...page, title: 'Project notes refreshed' }
    searchSpace.mockResolvedValue([renamed])
    updatePages([renamed])
    expect(service.getSnapshot().rows).toEqual([])
    await vi.waitFor(() => { expect(service.getSnapshot().rows.map(row => row.title)).toEqual(['Project notes refreshed']) })
    expect(searchSpace.mock.calls.filter(([query]) => query === 'body phrase')).toHaveLength(2)
    service.setQuery('?Project notes')
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(service.getSnapshot().rows.map(row => row.id)).toEqual(['search:space:page'])
    updatePages([])
    expect(service.getSnapshot().rows).toEqual([])
    await service.selectItem('search:space:page')
    expect(open).not.toHaveBeenCalled()
  })

  it('toggles through the Workspace launcher and disposes the handoff', async () => {
    const { runtime, handle, launcher } = await setup()
    const launch = launcher()
    if (launch === undefined) throw new Error('expected a registered search launcher')
    launch()
    expect(runtime.ctx.commandPalette.isOpen()).toBe(true)
    launch()
    expect(runtime.ctx.commandPalette.isOpen()).toBe(false)
    await handle.dispose()
    expect(launcher()).toBeUndefined()
  })

  it('opens the live palette from the sidebar command row and withdraws it on disposal', async () => {
    const { runtime, handle } = await setup()
    runtime.renderSlot('sidebar.command', { wide: true })
    fireEvent.click(screen.getByRole('button', { name: 'Search or enter a command' }))
    expect(runtime.ctx.commandPalette.isOpen()).toBe(true)
    await handle.dispose()
    expect(runtime.slots.entries('sidebar.command')).toHaveLength(0)
  })

  it('registers the /palette action and the shell overlay, and removes the overlay on dispose', async () => {
    const { runtime, handle, commands } = await setup()
    const command = commands[0]!
    expect(command.name).toBe('palette')
    expect(command.label?.()).toBe('Command palette')
    expect(command.description?.()).toBe('Jump, create, run a command, or search')
    expect(command.available()).toBe(true)
    command.ui.run?.()
    expect(runtime.ctx.commandPalette.isOpen()).toBe(true)
    runtime.renderSlot('shell.overlay', {})
    await vi.waitFor(() => { expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy() })
    expect(runtime.slots.entries('shell.overlay').some(e => e.options.id === 'command-palette')).toBe(true)
    await handle.dispose()
    expect(runtime.slots.entries('shell.overlay').some(e => e.options.id === 'command-palette')).toBe(false)
  })
})
