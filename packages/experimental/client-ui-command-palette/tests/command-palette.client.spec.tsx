// @vitest-environment jsdom
/** Palette service, dialog and browser entry through the production slot runtime. */

import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { RemoteError, SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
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
      ['navigate', 'Spaces'], ['navigate', 'Conversation'], ['create', 'New session'], ['commands', 'Toggle sidebar'],
    ])
    expect(rows.find(r => r.id === 'create:session')?.keys).toEqual(['⌘', 'N'])
    expect(rows.find(r => r.id === 'command:sidebar')?.keys).toEqual([])
    expect(rows[0]?.keys).toEqual([])
    service.open()
    for (const index of [0, 1, 2, 3]) {
      service.open()
      await service.selectIndex(index)
    }
    expect(calls).toEqual(['panel:spaces', 'panel:null', 'start', 'sidebar'])
  })

  it('hides built-ins the host cannot serve and reports no keys without a resolver', async () => {
    const { service } = await serviceWith({})
    expect(service.getRows()).toEqual([])
    const bare = await serviceWith({ selectPanel: () => {} })
    expect(bare.service.getRows().map(r => r.id)).toEqual(['navigate:conversation'])
    service.registerItem({ ...item('k', 'create'), shortcutId: 'x' as never })
    expect(service.getRows()[0]?.keys).toEqual([])
  })

  it('captures a typed task through the live operation and preserves the same request across a retry', async () => {
    const captureTask = vi.fn<NonNullable<PaletteHost['captureTask']>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ id: 'task-1', projectId: 'inbox-project' })
    const { service } = await serviceWith({ captureTask })
    expect(service.getRows()).toEqual([])
    service.open({ query: '#Review capture' })
    expect(service.getRows()).toEqual([])
    service.open({ query: '+Review capture' })
    expect(service.getRows()[0]?.title).toBe('Capture “Review capture” as a task')
    await service.executeCurrent()
    expect(service.getSnapshot()).toMatchObject({ open: true, query: '+Review capture', runFailed: true })
    await service.executeCurrent()
    expect(service.isOpen()).toBe(false)
    const reqId = (call: readonly unknown[] | undefined): string | undefined =>
      (call?.[0] as { readonly requestId?: string } | undefined)?.requestId
    expect(service.captureNotice.getSnapshot()).toBe(reqId(captureTask.mock.calls[0]))
    expect(captureTask.mock.calls[0]?.[0]).toMatchObject({ title: 'Review capture', requestId: expect.any(String) as string })
    expect(captureTask.mock.calls[1]?.[0]).toEqual(captureTask.mock.calls[0]?.[0])
    service.open({ query: 'Review capture' })
    await service.executeCurrent()
    expect(reqId(captureTask.mock.calls[2])).not.toBe(reqId(captureTask.mock.calls[0]))
    const notice = service.captureNotice.getSnapshot()
    expect(notice).toBe(reqId(captureTask.mock.calls[2]))
    service.dismissCaptureNotice('old-notice')
    expect(service.captureNotice.getSnapshot()).toBe(notice)
    service.dismissCaptureNotice(notice!)
    expect(service.captureNotice.getSnapshot()).toBeNull()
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
    // The palette asks the dialog to blur its own backdrop, which is the dialog's sibling.
    const backdrop = screen.getByRole('dialog').previousElementSibling
    expect(backdrop?.getAttribute('aria-hidden')).toBe('true')
    expect(backdrop?.classList).toHaveLength(2)
    const combo = screen.getByRole('combobox', { name: 'Search commands, pages and sessions' })
    expect(combo.hasAttribute('data-modal-autofocus')).toBe(true)
    expect(combo.getAttribute('aria-expanded')).toBe('true')
    const filters = screen.getByRole('group', { name: 'Filter by section' })
    expect(within(filters).getAllByRole('button').map(tab => tab.textContent)).toEqual(['All', 'Go to', 'Create', 'Commands', 'Search'])
    expect(screen.getByText('New session').closest('[role=option]')?.querySelector('kbd')?.textContent).toBe('⌘')
  })

  it('groups rows under section headings and localizes them', async () => {
    const { service } = await mounted(() => {}, 'zh')
    act(() => { service.open() })
    expect(screen.getByRole('dialog', { name: '命令面板' })).toBeTruthy()
    const list = screen.getByRole('listbox')
    for (const heading of ['页面', '操作', '命令']) expect(within(list).getByText(heading)).toBeTruthy()
    expect(screen.getByText('新建会话')).toBeTruthy()
  })

  it('moves the highlight with arrows and stops at the list edges', async () => {
    const { service } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    const selected = (): string => screen.getByRole('option', { selected: true }).textContent ?? ''
    expect(selected()).toContain('Spaces')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(selected()).toContain('Spaces')
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { selected: true }).id)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toContain('Conversation')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(selected()).toContain('New session')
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

  it('offers a clear action on the empty state that resets the query and filter', async () => {
    const { service } = await mounted()
    act(() => { service.open({ query: 'zzzz' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(service.getSnapshot()).toMatchObject({ query: '', filter: 'all' })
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

  it('switches groups with Cmd or Ctrl plus 1 to 5 and ignores other digits', async () => {
    const { service } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    fireEvent.keyDown(input, { key: '3', metaKey: true })
    expect(service.getSnapshot().filter).toBe('create')
    fireEvent.keyDown(input, { key: '5', ctrlKey: true })
    expect(service.getSnapshot().filter).toBe('search')
    fireEvent.keyDown(input, { key: '1', metaKey: true })
    expect(service.getSnapshot().filter).toBe('all')
    fireEvent.keyDown(input, { key: '9', metaKey: true })
    fireEvent.keyDown(input, { key: '2' })
    expect(service.getSnapshot().filter).toBe('all')
    expect(within(screen.getByRole('group', { name: 'Filter by section' })).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('leads an unfiltered list with recently run items and keeps them out of a filtered or typed list', async () => {
    localStorage.clear()
    const { service } = await mounted()
    act(() => { service.open() })
    await act(async () => { await service.selectItem('create:session') })
    act(() => { service.open() })
    const rows = service.getSnapshot().rows
    expect(rows[0]).toMatchObject({ id: 'create:session', recent: true })
    expect(rows.filter(row => row.id === 'create:session')).toHaveLength(1)
    expect(screen.getByText('Recent')).toBeTruthy()
    act(() => { service.setFilter('create') })
    expect(service.getSnapshot().rows.some(row => row.recent === true)).toBe(false)
    cleanup()
    localStorage.setItem('orsus.command-palette.recents', '{}')
    const stored = await mounted()
    act(() => { stored.service.open() })
    expect(stored.service.getSnapshot().rows.some(row => row.recent === true)).toBe(false)
    localStorage.clear()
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
    const filters = screen.getByRole('group', { name: 'Filter by section' })
    fireEvent.click(within(filters).getByRole('button', { name: 'Commands' }))
    expect(service.getSnapshot().filter).toBe('commands')
    expect(document.activeElement).toBe(input)
    expect(within(filters).getByRole('button', { name: 'Commands' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByText('New session')).toBeNull()
  })

  it('matches typed text and runs a visible row on click', async () => {
    const { service, calls } = await mounted()
    act(() => { service.open() })
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'side' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.change(input, { target: { value: 'space' } })
    expect(document.activeElement).toBe(input)
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: 'Spaces' })) })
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
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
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

  it('opens the registered Ask mode from its tab and keeps the query available to the mode', async () => {
    const { service } = await mounted((s) => {
      s.registerMode({
        id: 'ask', prefix: '@',
        render: ({ text, close }) => createElement('button', { type: 'button', onClick: close }, `Mode ${text}`),
      })
    })
    act(() => { service.open({ query: 'billing' }) })
    const filters = screen.getByRole('group', { name: 'Filter by section' })
    fireEvent.click(within(filters).getByRole('button', { name: 'Ask' }))
    expect(within(filters).getByRole('button', { name: 'Ask', pressed: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mode billing' })).toBeTruthy()
    expect(screen.queryByRole('listbox')).toBeNull()
    const input = screen.getByRole('textbox', { name: 'Ask anything about this Space…' })
    fireEvent.change(input, { target: { value: 'plans' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(service.getSnapshot().mode?.text).toBe('plans')
    expect(service.isOpen()).toBe(true)
    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 })
    expect(service.getSnapshot().mode?.text).toBe('plans')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(service.getSnapshot().mode?.text).toBe('')
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(within(filters).getByRole('button', { name: 'All', pressed: true })).toBeTruthy()
    expect(service.getSnapshot().query).toBe('')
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

  it('offers Ask the assistant on zero query matches and truncates long query lists at 8 with Show all', async () => {
    const { service } = await mounted((s) => {
      s.registerMode({
        id: 'ask', prefix: '@',
        render: ({ text }) => createElement('div', { 'data-testid': 'ask-view' }, text),
      })
      for (let i = 0; i < 10; i++) {
        s.registerItem({ id: `match:${String(i)}`, title: `Alpha match ${String(i)}`, section: 'commands', onSelect: () => {} })
      }
    })
    act(() => { service.open({ query: 'Alpha match' }) })
    expect(screen.getAllByRole('option')).toHaveLength(8)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 10 results' }))
    expect(screen.getAllByRole('option')).toHaveLength(10)

    act(() => { service.setQuery('zzzz-no-hit') })
    fireEvent.click(screen.getByRole('button', { name: 'Ask the assistant about “zzzz-no-hit”' }))
    expect(screen.getByTestId('ask-view').textContent).toBe('zzzz-no-hit')
  })
})

describe('Browser entry', () => {
  async function setup() {
    const { runtime } = await runtimeWithLocale('en', false)
    await runtime.declare({ 'sidebar.command': { kind: 'single', scope: 'root' }, 'shell.overlay': { kind: 'list', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' } })
    let launcher: (() => void) | undefined
    let launcherName: { readonly label: () => string; readonly tooltip: () => string } | undefined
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
      registerSearchLauncher: (launch: () => void, name: { label: () => string; tooltip: () => string }) => {
        launcher = launch
        launcherName = name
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
      fixedCatalog: { getSnapshot: () => [], subscribe: () => () => {} },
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
      runtime, handle, launcher: () => launcher, launcherName: () => launcherName, commands, layout, uiWorkspace, search, hideSession,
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
    expect(rows.map(r => r.title)).toEqual(['beta', 'alpha', 'Zeta', 'Conversation', 'New session', 'Toggle sidebar'])
    expect(rows.find(r => r.id === 'create:session')?.keys).toEqual(['⌘', 'N'])
    await service.selectItem('navigate:alpha')
    expect(layout.selectPanel).toHaveBeenCalledWith('alpha')
    service.open()
    await service.selectItem('navigate:conversation')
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

  it('counts a failed message search, and not a deployment without one', async () => {
    const { runtime, search } = await setup()
    const service = runtime.ctx.commandPalette
    search.mockResolvedValue({ ok: false, error: new RemoteError('session/search-disabled', 'no index', {}) })
    service.open({ query: 'alp' })
    await vi.waitFor(() => { expect(service.getSnapshot().searching).toBe(false) })
    expect(service.getSnapshot().failedSources).toBe(0)
    service.close()
    search.mockResolvedValue({ ok: false, error: new RemoteError('gateway/internal', 'index unavailable', {}) })
    service.open({ query: 'alp' })
    await vi.waitFor(() => { expect(service.getSnapshot().failedSources).toBe(1) })
  })

  it('opens installed creation forms in order and keeps real utilities callable from both views', async () => {
    const { runtime, layout, uiWorkspace } = await setup()
    const newTask = vi.fn(async () => true)
    const newProject = vi.fn(async () => true)
    const newAutomation = vi.fn(() => true)
    const hireAgent = vi.fn(() => true)
    const newMessage = vi.fn(() => true)
    const setTheme = vi.fn()
    runtime.ctx.provide('uiSpaceNewTask', newTask)
    runtime.ctx.provide('uiSpaceNewProject', newProject)
    runtime.ctx.provide('uiNewAutomation', newAutomation)
    runtime.ctx.provide('uiHireAgent', hireAgent)
    runtime.ctx.provide('uiNewMessage', newMessage)
    runtime.ctx.provide('theme', { getTheme: () => ({ active: { colorScheme: 'light' } }), setTheme })
    const service = runtime.ctx.commandPalette
    const actions = [
      ['create:task', newTask], ['create:project', newProject], ['create:automation', newAutomation],
      ['create:session', uiWorkspace.startSession], ['create:agent', hireAgent],
      ['command:sidebar', layout.toggleSidebar], ['command:theme', setTheme], ['create:message', newMessage],
    ] as const
    service.open({ filter: 'create' })
    await vi.waitFor(() => { expect(service.getRows().map(row => row.id)).toEqual(actions.map(([id]) => id)) })
    for (const [id, call] of actions) {
      service.open({ filter: 'create' })
      await service.selectItem(id)
      expect(call).toHaveBeenCalledOnce()
    }
    expect(setTheme).toHaveBeenLastCalledWith('dark')
    service.open({ query: '>theme' })
    expect(service.getRows().map(row => row.id)).toEqual(['command:theme'])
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
      error: Object.assign(new Error('Search failed'), { code: 'gateway/internal' as const, details: {}, isOrsusRemoteError: true as const }),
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
    const { runtime, handle, launcher, launcherName } = await setup()
    expect([launcherName()!.label(), launcherName()!.tooltip()]).toEqual(['Search or jump to', 'Search or jump to'])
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
    fireEvent.click(screen.getByRole('button', { name: 'Search or jump to' }))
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

  it('prefers uiWorkNewTask over uiSpaceNewTask when provided', async () => {
    const { runtime } = await setup()
    const spaceTask = vi.fn(() => true)
    const workTask = vi.fn(() => true)
    runtime.ctx.provide('uiSpaceNewTask', spaceTask)
    runtime.ctx.provide('uiWorkNewTask' as never, workTask as never)
    const service = runtime.ctx.commandPalette
    service.open({ filter: 'create' })
    await vi.waitFor(() => { expect(service.getRows().map(row => row.id)).toContain('create:task') })
    await service.selectItem('create:task')
    expect(workTask).toHaveBeenCalledTimes(1)
    expect(spaceTask).not.toHaveBeenCalled()
    workTask.mockReturnValueOnce(false)
    service.open({ filter: 'create' })
    await service.selectItem('create:task')
    expect(service.getSnapshot().runFailed).toBe(true)
  })
})
