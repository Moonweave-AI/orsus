// @vitest-environment jsdom
/** The Home page: greeting, capture, waiting requests, today's timeline, away summary, and the layout dialog. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { Home } from '../src/home/Home.tsx'
import { AgendaItem, NeedRow } from '../src/home/Rows.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeOutcome, HomeView } from '../src/home/outcome.ts'
import { NOW, okOutcome, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'

afterEach(() => { cleanup() })

function mount(view: HomeView, over: Partial<React.ComponentProps<typeof Home>> = {}) {
  const run = runner()
  const props = {
    t, useView: useViewOf(view), useLocale, run, reload: vi.fn(), openItem: vi.fn(), openInbox: vi.fn(), openCalendar: vi.fn(), ...over,
  }
  return { ...render(<Home {...props} />), props }
}

const text = (key: keyof typeof en, params?: Record<string, unknown>) => t(key, params)

describe('Home page states', () => {
  it('shows skeletons while loading', () => {
    mount({ status: 'loading' })
    expect(screen.getAllByLabelText(en.loading).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: en.customize }).hasAttribute('disabled')).toBe(true)
  })

  it('offers a retry when the read failed', () => {
    const { props } = mount({ status: 'error' })
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(props.reload).toHaveBeenCalledOnce()
    expect(screen.getByText(en['today.error'])).toBeTruthy()
  })

  it('greets by name with the count that needs the member', () => {
    mount(ready())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Mira')
    fireEvent.click(screen.getByRole('button', { name: text('needYou', { count: 2 }) }))
    expect(screen.getByText(text('running', { count: 1 }))).toBeTruthy()
  })

  it('says nothing needs the member and shows the clear state', () => {
    mount(ready({ needsCount: 0, needs: [], running: 0, today: [], later: [] }))
    expect(screen.getByText(en.nothingNeedsYou)).toBeTruthy()
    expect(screen.getByText(en['needs.clear'])).toBeTruthy()
    expect(screen.getByText(en['today.empty'])).toBeTruthy()
  })

  it('renders the evening and afternoon greetings from the reading time', () => {
    mount(ready({ now: new Date(2026, 10, 30, 19).getTime() }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(text('greeting.evening', { name: 'Mira' }))
    cleanup()
    mount(ready({ now: new Date(2026, 10, 30, 14).getTime() }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(text('greeting.afternoon', { name: 'Mira' }))
  })
})

describe('Waiting on you and Today', () => {
  it('lists requests with risk, opens one, and snoozes only what can be snoozed', async () => {
    const { props } = mount(ready())
    expect(screen.getByText(en['risk.high'])).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en['needs.later'] })).toHaveLength(1)
    fireEvent.click(screen.getByText('Pick a headline'))
    expect(props.openItem).toHaveBeenCalledWith('n2')
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('remindLater', { id: 'n2' }) })
  })

  it('links to the full inbox when more than four wait, using listed count', () => {
    const needs = Array.from({ length: 6 }, (_, index) => ({
      id: `m${index}`, title: `Request ${index}`, kind: 'unknown-kind', from: { id: 'a1', name: 'Ada', kind: 'agent' as const }, at: NOW, snoozable: false,
    }))
    const { props } = mount(ready({ needs, needsCount: 8 }))
    expect(screen.queryByText('Request 5')).toBeNull()
    fireEvent.click(screen.getByText(text('needs.more', { count: 2 })))
    expect(props.openInbox).toHaveBeenCalledOnce()
  })

  it('omits the links when the Host has no Inbox or calendar page', () => {
    mount(ready(), { openInbox: undefined, openCalendar: undefined })
    expect(screen.queryByRole('button', { name: new RegExp(en['needs.openInbox']) })).toBeNull()
    expect(screen.queryByRole('button', { name: new RegExp(en['today.openCalendar']) })).toBeNull()
  })

  it('opens the inbox and calendar from the section headers', () => {
    const { props } = mount(ready())
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['needs.openInbox']) }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['today.openCalendar']) }))
    expect(props.openInbox).toHaveBeenCalled()
    expect(props.openCalendar).toHaveBeenCalled()
  })

  it('shows blocks, tasks, a running mark, and the later group', () => {
    mount(ready())
    expect(screen.getByText('Planning')).toBeTruthy()
    expect(screen.getByText(en['today.running'])).toBeTruthy()
    expect(screen.getByText(en['today.overdue'])).toBeTruthy()
    fireEvent.click(screen.getByText(en['today.later']))
    expect(screen.getByText('Plan the launch')).toBeTruthy()
  })
})

describe('Away summary', () => {
  const away = [
    { id: 'r1', title: 'Weekly digest', outcome: 'finished' as const, endedAt: NOW },
    { id: 'r2', title: 'Sync CRM', outcome: 'failed' as const, endedAt: NOW },
  ]

  it('summarizes finished and failed runs and marks them seen', async () => {
    const { props } = mount(ready({ away }))
    fireEvent.click(screen.getByText(en['away.label']))
    expect(screen.getByText(en['away.failed'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['away.seen'] }))
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('markAwaySeen', { at: NOW }) })
  })

  it('stays out of the page when nothing ended', () => {
    mount(ready({ away: [] }))
    expect(screen.queryByText(en['away.label'])).toBeNull()
  })
})

describe('Actions and outcomes', () => {
  it('shows the failure reason of a refused action and no undo', async () => {
    const refused: HomeOutcome = { ok: false, key: 'reason.generic' }
    const { props } = mount(ready(), { run: runner(refused) })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    expect(await screen.findByText(en['reason.generic'])).toBeTruthy()
    expect(props.run).toHaveBeenCalledOnce()
  })

  it('shows the success text with an undo that runs the inverse', async () => {
    const undo = vi.fn((): Promise<HomeOutcome> => Promise.resolve(okOutcome()))
    mount(ready(), { run: runner(okOutcome(undo)) })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(undo).toHaveBeenCalledOnce() })
  })

  it('clears the confirmation when it times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mount(ready(), { run: runner(okOutcome()) })
      fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText(/Snoozed/)).toBeTruthy()
      act(() => { vi.advanceTimersByTime(9000) })
      expect(screen.queryByText(/Snoozed/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports an undo that fails', async () => {
    const undo = vi.fn((): Promise<HomeOutcome> => Promise.resolve({ ok: false, key: 'reason.undo.changed-since' }))
    mount(ready(), { run: runner(okOutcome(undo)) })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    expect(await screen.findByText(en['reason.undo.changed-since'])).toBeTruthy()
  })

  it('ignores a second action while one is running', async () => {
    let finish!: (value: HomeOutcome) => void
    const run = vi.fn(() => new Promise<HomeOutcome>((resolve) => { finish = resolve }))
    mount(ready(), { run })
    const later = screen.getByRole('button', { name: en['needs.later'] })
    fireEvent.click(later)
    fireEvent.click(later)
    expect(run).toHaveBeenCalledOnce()
    await act(async () => { finish(okOutcome()) })
  })
})

describe('Customize Home', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: en.customize }))

  it('reorders, hides, resets, and closes', async () => {
    const { props } = mount(ready())
    open()
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['customize.down'] })[0]!)
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('setHomeLayout', { order: ['today', 'needs', 'away'], hidden: [] }) })
    fireEvent.click(screen.getAllByRole('button', { name: en['customize.hide'] })[0]!)
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: ['needs'] }) })
    fireEvent.click(screen.getByRole('button', { name: en['customize.reset'] }))
    await waitFor(() => { expect(props.run).toHaveBeenLastCalledWith('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }) })
    fireEvent.click(screen.getByRole('button', { name: en['customize.done'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('does not move the first section up or the last down, and shows a hidden section again', async () => {
    const { props } = mount(ready({ layout: { order: ['needs', 'today', 'away'], hidden: ['today'] } }))
    open()
    await screen.findByRole('dialog')
    fireEvent.click(screen.getAllByRole('button', { name: en['customize.up'] })[0]!)
    fireEvent.click(screen.getAllByRole('button', { name: en['customize.down'] })[2]!)
    expect(props.run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['customize.show'] }))
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }) })
  })

  it('offers to show everything when every section is hidden', async () => {
    const { props } = mount(ready({ layout: { order: ['needs', 'today', 'away'], hidden: ['needs', 'today', 'away'] } }))
    expect(screen.getByText(en['hidden.title'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['hidden.showAll'] }))
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('setHomeLayout', { order: ['needs', 'today', 'away'], hidden: [] }) })
  })

  it('files a capture through the page action and renders AgendaItem with empty or populated context menus', async () => {
    const { props } = mount(ready())
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.change(input, { target: { value: 'Buy milk' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('capture', expect.objectContaining({ title: 'Buy milk' })) })
    cleanup()
    const row = { id: 't1', type: 'task' as const, title: 'Review PR', running: false, done: false }
    const { rerender } = render(<AgendaItem t={t} row={row} now={NOW} menu={[]} />)
    expect(screen.queryByRole('button', { name: 'Review PR' })).toBeNull()
    rerender(<AgendaItem t={t} row={row} now={NOW} menu={[{ id: 'done', label: 'Mark done', onSelect: vi.fn() }]} />)
    expect(screen.getByRole('button', { name: 'Review PR' })).toBeTruthy()
  })

  it('toggles task completion via checkbox and runs task menu actions', async () => {
    const openProjects = vi.fn()
    const { props } = mount(ready(), { openProjects })
    const checkbox = screen.getByRole('checkbox', { name: en['task.reopen'] })
    fireEvent.click(checkbox)
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('updateTask', { id: 't2', patch: { status: 'todo' } })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Old chore' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['task.openProjects'] }))
    expect(openProjects).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Old chore' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['task.delete'] }))
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('deleteTask', { id: 't2' })
    })
  })

  it('does not render a Recently opened section on Home', () => {
    mount(ready())
    expect(document.querySelector('#home-recent')).toBeNull()
  })

  it('renders NeedRow and AgendaItem agent avatars through canonical PersonAvatar honoring persisted looks', () => {
    lab.syncAgentLooks([{ id: 'ag-crown', avatar: 'crown:amber' }])
    const { container } = render(
      <>
        <NeedRow
          t={t}
          need={{
            id: 'need-1',
            title: 'Approve spec',
            kind: 'review',
            from: { id: 'ag-crown', name: 'Atlas', kind: 'agent' },
            at: NOW,
            snoozable: true,
          }}
          now={NOW}
          onOpen={vi.fn()}
          onLater={vi.fn()}
        />
        <AgendaItem
          t={t}
          row={{
            id: 'ag-task',
            type: 'task',
            title: 'Ship milestone',
            who: { id: 'ag-crown', name: 'Atlas', kind: 'agent' },
            running: false,
            done: false,
          }}
          now={NOW}
        />
      </>,
    )
    expect(container.querySelectorAll('[data-tinted="true"]').length).toBe(2)
  })
})
