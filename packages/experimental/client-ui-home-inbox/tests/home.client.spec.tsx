// @vitest-environment jsdom
/** The Home page: greeting, capture, waiting requests, today's timeline, away summary, and the layout dialog. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { Home } from '../src/home/Home.tsx'
import { AgendaItem, NeedRow } from '../src/home/Rows.tsx'
import { WorkingSection } from '../src/home/WorkingSection.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeOutcome, HomeView } from '../src/home/outcome.ts'
import { NOW, okOutcome, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'

afterEach(() => { cleanup() })

function mount(view: HomeView, over: Partial<React.ComponentProps<typeof Home>> = {}) {
  const run = runner()
  const props = {
    t, useView: useViewOf(view), useLocale, run, reload: vi.fn(), openItem: vi.fn(),
    activityTitle: () => 'Notice', requestTitle: () => 'Request', openInbox: vi.fn(), openCalendar: vi.fn(), ...over,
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

  it('greets by name with the written summary linking entities and inbox overflow', () => {
    const { props } = mount(ready())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Mira')
    fireEvent.click(screen.getByRole('button', { name: text('summary.needMany.link', { count: 1 }) }))
    expect(props.openInbox).toHaveBeenCalledOnce()
    expect(screen.getAllByText('Launch').length).toBeGreaterThan(0)
  })

  it('says nothing needs the member and shows the clear state', () => {
    mount(ready({ needsCount: 0, needs: [], running: 0, today: [], later: [] }))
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

  it('links to the full inbox when more than five wait, using total waiting count', () => {
    const needs = Array.from({ length: 6 }, (_, index) => ({
      id: `m${index}`, title: `Request ${index}`, kind: 'unknown-kind', from: { id: 'a1', name: 'Ada', kind: 'agent' as const }, at: NOW, snoozable: false,
    }))
    const { props } = mount(ready({ needs, needsCount: 8 }))
    expect(screen.queryByText('Request 5')).toBeNull()
    fireEvent.click(screen.getByText(text('needs.more', { count: 3 })))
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

  it('counts one and several later tasks', () => {
    const first = mount(ready())
    expect(screen.getByText('1 task')).toBeTruthy()
    first.unmount()
    const plan = { id: 't3', type: 'task', title: 'Plan the launch', dueAt: NOW + 3 * 86_400_000, running: false, done: false } as const
    mount(ready({ later: [plan, { ...plan, id: 't4', title: 'Review the launch' }] }))
    expect(screen.getByText('2 tasks')).toBeTruthy()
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

  it('counts one and several ended runs and the requests that need the member', () => {
    const first = mount(ready({ away: away.slice(0, 1), needsCount: 1 }))
    expect(screen.getByText('1 run · 1 needs you')).toBeTruthy()
    first.unmount()
    mount(ready({ away, needsCount: 2 }))
    expect(screen.getByText('2 runs · 2 need you')).toBeTruthy()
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
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('setHomeLayout', {
        order: ['working', 'needs', 'week', 'today', 'projects', 'recent', 'away'],
        hidden: [],
      })
    })
    fireEvent.click(screen.getAllByRole('button', { name: en['customize.hide'] })[0]!)
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('setHomeLayout', {
        order: ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'],
        hidden: ['needs'],
      })
    })
    fireEvent.click(screen.getByRole('button', { name: en['customize.reset'] }))
    await waitFor(() => {
      expect(props.run).toHaveBeenLastCalledWith('setHomeLayout', {
        order: ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'],
        hidden: [],
      })
    })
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
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('setHomeLayout', {
        order: ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'],
        hidden: [],
      })
    })
  })

  it('keeps the draft typed while the previous capture was still filing', async () => {
    const { props } = mount(ready())
    let filed: (value: Awaited<ReturnType<typeof props.run>>) => void = () => {}
    vi.mocked(props.run).mockImplementationOnce(() => new Promise((resolve) => { filed = resolve }))
    const input = screen.getByLabelText<HTMLInputElement>(en['capture.label'])
    fireEvent.change(input, { target: { value: 'Buy milk' } })
    fireEvent.submit(input.closest('form')!)
    fireEvent.change(input, { target: { value: 'Buy bread' } })
    await act(async () => { filed(okOutcome()) })
    expect(input.value).toBe('Buy bread')
  })

  it('files a capture through the page action and renders AgendaItem with empty or populated context menus', async () => {
    const { props } = mount(ready())
    const input = screen.getByLabelText(en['capture.label'])
    fireEvent.change(input, { target: { value: 'Buy milk' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(props.run).toHaveBeenCalledWith('capture', expect.objectContaining({ title: 'Buy milk' })) })
    cleanup()
    const row = { id: 't1', type: 'task' as const, title: 'Review PR', running: false, done: false }
    const { container: rowBox, rerender } = render(<AgendaItem t={t} row={row} now={NOW} menu={[]} />)
    expect(screen.queryByRole('button', { name: en['task.more'] })).toBeNull()
    expect(rowBox.querySelector('[data-has-menu]')).toBeNull()
    expect(rowBox.querySelector('[data-has-check]')).toBeNull()
    rerender(<AgendaItem t={t} row={row} now={NOW} onToggle={vi.fn()} menu={[{ id: 'done', label: 'Mark done', onSelect: vi.fn() }]} />)
    expect(screen.getByRole('button', { name: en['task.more'] })).toBeTruthy()
    expect(rowBox.querySelector('[data-has-menu]')).not.toBeNull()
    expect(rowBox.querySelector('[data-has-check]')).not.toBeNull()
  })

  it('toggles task completion via checkbox and runs task menu actions', async () => {
    const openTask = vi.fn()
    const { props } = mount(ready(), { openTask })
    const checkbox = screen.getByRole('checkbox', { name: en['task.reopen'] })
    fireEvent.click(checkbox)
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('updateTask', { id: 't2', patch: { status: 'todo' } })
    })
    fireEvent.click(within(screen.getByText('Old chore').closest('[role="listitem"]') as HTMLElement).getByRole('button', { name: en['task.more'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['task.openProjects'] }))
    expect(openTask).toHaveBeenCalledExactlyOnceWith('t2')
    fireEvent.click(within(screen.getByText('Old chore').closest('[role="listitem"]') as HTMLElement).getByRole('button', { name: en['task.more'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['task.delete'] }))
    await waitFor(() => {
      expect(props.run).toHaveBeenCalledWith('deleteTask', { id: 't2' })
    })
  })

  it('renders Pick up again on Home by default', () => {
    mount(ready())
    expect(document.querySelector('#hm-recent')).not.toBeNull()
  })

  it('renders NeedRow and AgendaItem agent avatars through canonical PersonAvatar honoring persisted looks', () => {
    kit.syncAgentLooks([{ id: 'ag-crown', avatar: 'crown:amber' }])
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
          title="Approve spec"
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

  it('names the agent that ran an ended run beside its portrait and localizes unnamed agents using active locale', () => {
    mount(ready({ away: [{ id: 'r1', title: 'Weekly digest', outcome: 'finished', endedAt: NOW, who: { id: 'a1', name: 'Ada', kind: 'agent' } }] }))
    fireEvent.click(screen.getByText(en['away.label']))
    expect(screen.getByText('Weekly digest').closest('button')?.textContent).toContain('Ada Weekly digest')
    cleanup()
    mount(
      ready({ away: [{ id: 'r2', title: 'Nightly sync', outcome: 'finished', endedAt: NOW, who: { id: 'a-gone', name: '', kind: 'agent' } }] }),
      { useLocale: (() => 'zh-CN') as never },
    )
    fireEvent.click(screen.getByText(en['away.label']))
    expect(screen.getByText('Nightly sync').closest('button')?.textContent).toContain('已删除的智能体')
  })

  it('renders CliMark in WorkingSection when an agent is bound to a CLI harness', () => {
    const { container } = render(
      <WorkingSection
        t={t}
        loading={false}
        fresh={false}
        now={NOW}
        workingAgents={[{
          id: 'cli-1',
          name: 'Codex',
          what: 'Running tests',
          startedAt: NOW - 10_000,
          ...({ harnessId: 'codex' } as Record<string, unknown>),
        }]}
        freeAgents={[]}
        onGiveWork={vi.fn()}
      />,
    )
    expect(container.querySelector('[data-cli-mark="codex"]')).not.toBeNull()
  })
})

describe('Pick up again', () => {
  const pages = Array.from({ length: 7 }, (_, index) => ({ to: `#/docs/${String(index)}`, label: `Page ${String(index)}` }))
  const view = () => ready({ layout: { order: ['recent', 'needs'], hidden: [] } })

  it('shows up to four cards, opens one, clears tracked pages and brings them back with Undo', () => {
    const setRecents = vi.fn()
    const openRecent = vi.fn()
    mount(view(), { useRecents: ((pick: (value: unknown) => unknown) => pick({ me: pages })) as never, setRecents, openRecent })
    expect(screen.queryByRole('button', { name: /Page 4/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Page 2/ }))
    expect(openRecent).toHaveBeenCalledWith('#/docs/2')
    fireEvent.click(screen.getByRole('button', { name: en['recent.clear'] }))
    expect(setRecents).toHaveBeenLastCalledWith('me', [])
    fireEvent.click(screen.getByRole('button', { name: en['recent.undo'] }))
    expect(setRecents).toHaveBeenLastCalledWith('me', pages)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says nothing was opened yet, and drops the cleared notice after a while', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mount(view(), { useRecents: ((pick: (value: unknown) => unknown) => pick({})) as never, setRecents: vi.fn(), openRecent: vi.fn() })
      expect(screen.getByText(en['pickup.empty'])).toBeTruthy()
      expect(screen.queryByRole('button', { name: en['recent.clear'] })).toBeNull()
      cleanup()
      mount(view(), {
        useRecents: ((pick: (value: unknown) => unknown) => pick({ me: pages })) as never,
        setRecents: vi.fn(), openRecent: vi.fn(),
      })
      fireEvent.click(screen.getByRole('button', { name: en['recent.clear'] }))
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the empty invitation when no recents or sessions exist yet', () => {
    mount(view())
    expect(screen.getByRole('heading', { name: en['pickup.title'] })).toBeTruthy()
    expect(screen.getByText(en['pickup.empty'])).toBeTruthy()
  })
})

describe('a request a Work Session asks', () => {
  it('shows the request with the agent mark and never the author id', () => {
    const { container } = mount(ready({ needs: [{
      id: 'n', title: 'Approve it', kind: 'approval', from: { id: 'session', name: 'session', kind: 'agent' }, at: NOW, snoozable: false,
    }], needsCount: 1 }))
    const region = screen.getByRole('region', { name: en['needs.title'] })
    expect(region.textContent).toContain('Approve it')
    expect(region.textContent).toContain(en.workSession)
    expect(container.textContent).not.toContain('session is waiting')
    expect(region.querySelector('[data-k="agent"]')).not.toBeNull()
  })
})

describe('what a waiting request is called, and what a viewer may do', () => {
  const from = { id: 'a1', name: 'Ada', kind: 'agent' as const }
  const base = { from, at: NOW, snoozable: true, title: 'stored title' }

  it('words notices and requests in the reader language and keeps other stored titles', () => {
    mount(ready({ needsCount: 3, needs: [
      { id: 'a', kind: 'review', ...base, activity: { verb: 'taskCreated', actor: 'Ada', title: 'Ship' } },
      { id: 'b', kind: 'approval', ...base, request: { action: 'x', text: { key: 'k' } } },
      { id: 'c', kind: 'question', ...base },
    ] }))
    const region = screen.getByRole('region', { name: en['needs.title'] })
    expect(region.textContent).toContain('Notice')
    expect(region.textContent).toContain('Request')
    expect(region.textContent).toContain('stored title')
  })

  it('answers one question here and leaves several to the Inbox form', () => {
    const question = (id: string) => ({ id, question: `${id}?`, options: [{ label: `Yes ${id}` }] })
    const shown = (questions: ReturnType<typeof question>[]): string => {
      mount(ready({ needs: [{ id: 'c', kind: 'question', ...base, questions }], needsCount: 1 }))
      const { textContent } = screen.getByRole('region', { name: en['needs.title'] })
      cleanup()
      return textContent ?? ''
    }
    expect(shown([question('a')])).toContain('Yes a')
    expect(shown([question('a'), question('b')])).not.toMatch(/Yes [ab]/u)
  })

  it('lets a viewer read a request without setting a reminder', () => {
    mount(ready({ needs: [{ id: 'c', kind: 'question', ...base }], needsCount: 1 }), { useViewer: ((pick: (value: unknown) => unknown) => pick(true)) as never })
    expect(screen.queryByRole('button', { name: en['needs.later'] })).toBeNull()
  })
})

describe('Home Undo and the next action', () => {
  it('takes the earlier notice away before the next action is answered', async () => {
    const undo = vi.fn((): Promise<HomeOutcome> => Promise.resolve(okOutcome()))
    const run = vi.fn((): Promise<HomeOutcome> => Promise.resolve(okOutcome(undo)))
    mount(ready(), { run })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    await screen.findByRole('button', { name: en.undo })
    run.mockImplementationOnce(() => new Promise<HomeOutcome>(() => undefined))
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    expect(screen.queryByRole('button', { name: en.undo })).toBeNull()
  })

  it('takes the notice away when its Undo is pressed and still says why the Undo failed', async () => {
    let answer: (outcome: HomeOutcome) => void = () => undefined
    const undo = vi.fn((): Promise<HomeOutcome> => new Promise((resolve) => { answer = resolve }))
    mount(ready(), { run: vi.fn((): Promise<HomeOutcome> => Promise.resolve(okOutcome(undo))) })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { answer({ ok: false, key: 'reason.generic' }) })
    expect(screen.getByRole('alert').textContent).toContain(en['reason.generic'])
  })

  it('takes the earlier notice away while a new project is being created', async () => {
    const run = vi.fn((): Promise<HomeOutcome> => Promise.resolve(okOutcome(() => Promise.resolve(okOutcome()))))
    mount(ready(), { run })
    fireEvent.click(screen.getByRole('button', { name: en['needs.later'] }))
    await screen.findByRole('button', { name: en.undo })
    run.mockImplementationOnce(() => new Promise<HomeOutcome>(() => undefined))
    fireEvent.click(screen.getByRole('button', { name: en['capture.project'] }))
    fireEvent.change(await screen.findByPlaceholderText(en['capture.projectSearch']), { target: { value: 'Alpha' } })
    fireEvent.click(await screen.findByRole('option', { name: text('capture.createProject', { name: 'Alpha' }) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createProject', { name: 'Alpha' }) })
    expect(screen.queryByRole('button', { name: en.undo })).toBeNull()
  })
})
