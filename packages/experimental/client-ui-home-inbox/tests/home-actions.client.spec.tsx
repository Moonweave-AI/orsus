// @vitest-environment jsdom
/** Home commands: capture, decisions, navigation, the setup checklist, and the refusal and cancellation paths. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Home, type HomeProps } from '../src/home/Home.tsx'
import { en } from '../src/home/locales.ts'
import { formatUsd } from '../src/home/model.ts'
import type { HomeAwaitingItem, HomeCaptureResult, HomeView } from '../src/home/types.ts'
import type { HomePort } from '../src/home/port.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { PlannerBlock } from '../src/planner/types.ts'
import { PlannerBlockId } from '../src/planner/types.ts'
import { GENERATED_AT, due, fail, internal, ok, resident, unauthenticated, view } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const DAY = 86_400_000
const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

async function settle<T>(gate: ReturnType<typeof deferred<T>>, outcome: { value: T } | { error: unknown }): Promise<void> {
  await act(async () => {
    if ('value' in outcome) gate.resolve(outcome.value)
    else gate.reject(outcome.error)
    await Promise.allSettled([gate.promise])
  })
}

const approval = (patch: Partial<HomeAwaitingItem> = {}): HomeAwaitingItem => ({
  id: 'i1', kind: 'approval', title: 'Approve the purchase', from: 'Analyst', fromAgent: true,
  createdAt: GENERATED_AT - 1000, ...patch,
})

function homePort(data: HomeView = view(), patch: Partial<HomePort> = {}) {
  return {
    ...patch,
    getToday: vi.fn<HomePort['getToday']>(patch.getToday ?? (() => Promise.resolve(ok(data)))),
  }
}

async function open(props: Partial<HomeProps> = {}) {
  const all: HomeProps = { port: homePort(), t, ...props }
  const rendered = render(<Home {...all} />)
  await screen.findByRole('heading', { level: 1 })
  return { rendered, props: all }
}

describe('navigation', () => {
  function block(patch: Partial<PlannerBlock>): PlannerBlock {
    return {
      id: PlannerBlockId('b1'), title: 'Focus', kind: 'focus', revision: 1,
      start: new Date(GENERATED_AT - 600_000).toISOString(), end: new Date(GENERATED_AT + 600_000).toISOString(), ...patch,
    }
  }

  it('opens each owning panel, the brief, and linked tasks from the cards', async () => {
    const openPanel = vi.fn()
    const openInboxItem = vi.fn()
    const openTaskPeek = vi.fn()
    const data = view({
      viewerName: '  Ada Lovelace ', spaceName: 'Space One',
      awaiting: [approval({ runsToolCall: true, authority: { canApprove: true, canReject: true } })], awaitingTotal: 6,
      residents: [resident({ heartbeat: 'running' }), resident({ id: 'res-2', name: 'Writer', heartbeat: 'warning', warning: 'paused' })],
      activityTrend: { truncated: true, days: [{ dayStart: GENERATED_AT - DAY, activations: 1, recordedSpendUsd: 2 },
        { dayStart: GENERATED_AT, activations: 1, recordedSpendUsd: 1.5 }, { dayStart: GENERATED_AT, activations: 0 }] },
      awaitingToday: 2,
    })
    await open({
      port: homePort(data), openPanel, openInboxItem: undefined, openTaskPeek,
      planner: { listBlocks: () => Promise.resolve(ok([
        block({ taskId: 'task-9' }), block({ id: PlannerBlockId('b2'), kind: 'proposal' }),
      ])) },
      goals: { getTree: () => Promise.resolve(ok({ roots: [] })) },
      automations: { rules: { list: () => Promise.resolve(ok({ rules: [] })) } },
    })
    await screen.findByText('Focus')
    await screen.findByRole('heading', { name: en['automations.title'] })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Ada')
    const click = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }
    const metrics = within(screen.getByLabelText(en['today.metrics']))
    fireEvent.click(metrics.getByRole('button', { name: en['today.decisions'] }))
    fireEvent.click(metrics.getByRole('button', { name: en['today.tasks'] }))
    fireEvent.click(metrics.getByRole('button', { name: en['today.activeAgents'] }))
    fireEvent.click(metrics.getByRole('button', { name: en['automations.active'] }))
    click(en['today.replan'])
    click(en['page.openInbox'])
    click(en['today.reviewCall'])
    click(en['today.openPlan'])
    fireEvent.click(screen.getByRole('button', { name: en['today.proposals.one'].replace('{count}', '1') }))
    click(en['goals.open'])
    click(en['automations.open'])
    click(en['cost.open'])
    expect(openPanel.mock.calls.map(call => call[0] as string)).toEqual([
      'inbox', 'planner', 'org-chart', 'schedules', 'planner', 'inbox', 'inbox', 'planner', 'planner', 'goals',
      'schedules', 'dashboards',
    ])
    click('Focus')
    expect(openTaskPeek).toHaveBeenLastCalledWith('task-9')
    click('Send the report')
    expect(openTaskPeek).toHaveBeenLastCalledWith('t1')
    expect(openInboxItem).not.toHaveBeenCalled()
    expect(screen.getByText(formatUsd(3.5))).toBeTruthy()
    expect(screen.getByText(fill('today.awaitingMore', { count: 5 }))).toBeTruthy()
  })

  it('opens the brief and an awaiting item in the peek, with the limit the viewer has', async () => {
    const openInboxItem = vi.fn()
    await open({
      port: homePort(view({
        awaiting: [approval({ fromAgent: false, authority: { canApprove: false, canReject: true, limit: 'authorizer' } })],
      })),
      openInboxItem,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Monday brief' }))
    fireEvent.click(screen.getByRole('button', { name: 'Approve the purchase' }))
    fireEvent.click(screen.getByRole('button', { name: fill('today.detailsFor', { title: 'Approve the purchase' }) }))
    expect(openInboxItem.mock.calls.map(call => call[0] as string)).toEqual(['b1', 'i1', 'i1'])
    expect(screen.getByText(en['authority.authorizerReject'])).toBeTruthy()
  })

  it.each([
    [9, 'today.morning'], [14, 'today.afternoon'], [20, 'today.evening'],
  ] as const)('greets the viewer at %i:00 local time', async (hour, key) => {
    const at = new Date(GENERATED_AT)
    at.setHours(hour, 0, 0, 0)
    await open({ port: homePort(view({ generatedAt: at.getTime(), viewerName: 'Ada' })) })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(fill(key, { name: 'Ada' }))
  })

  it('titles an empty Space and points a first-run member at capture', async () => {
    const newTask = vi.fn(async () => true)
    const { brief: _brief, ...quiet } = view({ due: due([]), awaiting: [], awaitingTotal: 0, residents: [] })
    await open({
      newTask,
      port: homePort({ ...quiet, spaceName: 'Space One', setup: { invite: false, folder: false, project: false, agent: false, task: false } }),
    })
    expect(screen.getByRole('heading', { name: fill('first.title', { space: 'Space One' }) })).toBeTruthy()
    cleanup()
    await open({ port: homePort(quiet) })
    expect(screen.getByRole('heading', { name: en['first.titleBare'] })).toBeTruthy()
  })
})

describe('plural notices', () => {
  it('counts several overdue tasks and proposals, and leaves a refused Planner read out', async () => {
    const overdue = view({ due: due([1, 2].map(hours => ({
      id: `late-${String(hours)}`, title: `Late ${String(hours)}`, mine: true,
      due: new Date(GENERATED_AT - hours * 3_600_000).toISOString(),
    }))) })
    const proposal = (id: string) => ({
      id, title: id, kind: 'proposal', revision: 1, start: new Date(GENERATED_AT).toISOString(),
      end: new Date(GENERATED_AT + 1000).toISOString(),
    } as PlannerBlock)
    await open({
      port: homePort(overdue), openPanel: vi.fn(),
      planner: { listBlocks: () => Promise.resolve(ok([proposal('p1'), proposal('p2')])) },
    })
    expect(screen.getByText(fill('today.overdueNotice', { count: 2 }))).toBeTruthy()
    expect(await screen.findByRole('button', { name: fill('today.proposals', { count: 2 }) })).toBeTruthy()
    cleanup()
    const listBlocks = vi.fn(() => Promise.resolve(internal()))
    await open({ openPanel: vi.fn(), planner: { listBlocks } })
    await act(async () => { await Promise.resolve() })
    expect(listBlocks).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: /proposal/i })).toBeNull()
  })
})

describe('capture', () => {
  const input = () => screen.getByRole<HTMLInputElement>('textbox', { name: en['capture.label'] })
  const submit = () => { fireEvent.submit(screen.getByRole('search', { name: en['capture.label'] })) }
  const type = (value: string) => { fireEvent.change(input(), { target: { value } }) }

  it('focuses the field from the shortcut, flags an empty title, and opens the question mode', async () => {
    const ask = vi.fn()
    await open({ newTask: async () => true, ask })
    fireEvent.keyDown(document, { key: 'x', metaKey: true })
    fireEvent.keyDown(document, { key: 'j', metaKey: true, shiftKey: true })
    expect(document.activeElement).not.toBe(input())
    fireEvent.keyDown(document, { key: 'j', ctrlKey: true })
    expect(document.activeElement).toBe(input())
    input().blur()
    submit()
    expect(screen.getByRole('alert').textContent).toBe(en['capture.empty'])
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input())
    type('x')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['capture.askLabel'] }))
    expect(ask).toHaveBeenCalledOnce()
  })

  it('ignores the shortcut when nothing can capture', async () => {
    await open()
    const event = new KeyboardEvent('keydown', { key: 'j', metaKey: true, cancelable: true })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('files a task, reuses the request id on retry, and offers to open it from the confirmation', async () => {
    const answers: (() => Promise<RemoteResult<HomeCaptureResult>>)[] = [
      () => Promise.resolve(internal()),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(ok({ id: 'task-1', projectId: 'p', spaceId: 's' })),
    ]
    const requests: string[] = []
    const capture = vi.fn<NonNullable<HomePort['capture']>>((request) => {
      requests.push(request.requestId)
      return answers.shift()!()
    })
    const openTaskPeek = vi.fn()
    const port = homePort(view(), { capture })
    await open({ port, openTaskPeek })
    type('Ship it')
    submit()
    expect(await screen.findByText(en['error.create'])).toBeTruthy()
    submit()
    await waitFor(() => { expect(capture).toHaveBeenCalledTimes(2) })
    expect(await screen.findByText(en['error.create'])).toBeTruthy()
    submit()
    await screen.findByText(fill('capture.confirmation', { title: 'Ship it' }))
    expect(new Set(requests).size).toBe(1)
    expect(input().value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: en['capture.open'] }))
    expect(openTaskPeek).toHaveBeenCalledExactlyOnceWith('task-1')
    expect(screen.queryByText(fill('capture.confirmation', { title: 'Ship it' }))).toBeNull()
    await waitFor(() => { expect(port.getToday).toHaveBeenCalledTimes(2) })
  })

  it('dismisses the confirmation by itself and runs one capture at a time', async () => {
    const gate = deferred<RemoteResult<HomeCaptureResult>>()
    const capture = vi.fn(() => gate.promise)
    const confirmation = fill('capture.confirmation', { title: 'Once' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await open({ port: homePort(view(), { capture }), accessSignal: new AbortController().signal })
      type('Once')
      act(() => { submit(); submit() })
      expect(capture).toHaveBeenCalledOnce()
      await settle(gate, { value: ok({ id: 'task-1', projectId: 'p' }) })
      expect(screen.getByText(confirmation)).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(screen.queryByText(confirmation)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the typed title when the task draft is refused, and reports a refused draft', async () => {
    const newTask = vi.fn(async () => false)
    await open({ newTask })
    type('Draft')
    submit()
    expect(await screen.findByText(en['error.create'])).toBeTruthy()
    expect(input().value).toBe('Draft')
    newTask.mockResolvedValueOnce(true)
    submit()
    await waitFor(() => { expect(input().value).toBe('') })
  })

  it.each([
    ['a late draft', { value: true as boolean }],
    ['a late refusal', { value: false as boolean }],
    ['a late failure', { error: new Error('late') }],
  ])('ignores %s once the page has closed', async (_label, outcome) => {
    const gate = deferred<boolean>()
    const { rendered } = await open({ newTask: () => gate.promise })
    type('Draft')
    submit()
    rendered.unmount()
    await settle(gate, outcome)
    expect(screen.queryByText(en['error.create'])).toBeNull()
  })

  it('ignores a late capture answer once the page has closed', async () => {
    const gate = deferred<RemoteResult<HomeCaptureResult>>()
    const port = homePort(view(), { capture: () => gate.promise })
    const { rendered } = await open({ port })
    type('Draft')
    submit()
    rendered.unmount()
    await settle(gate, { value: ok({ id: 'task-1', projectId: 'p' }) })
    expect(port.getToday).toHaveBeenCalledOnce()
  })
})

describe('inline decisions', () => {
  const decisions = () => view({ awaiting: [approval({ authority: { canApprove: true, canReject: true } })] })

  function inbox(decide: InboxPort['decide']) {
    return { decide: vi.fn(decide) } as unknown as InboxPort & { decide: ReturnType<typeof vi.fn> }
  }

  const button = (name: string) => screen.getByRole('button', { name })

  it('reports a refused, an unsettled, and a failed decision, then removes a settled item', async () => {
    const answers: (() => ReturnType<InboxPort['decide']>)[] = [
      () => Promise.resolve(internal()),
      () => Promise.resolve(ok({ settled: [], failed: [] })),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(ok({ settled: ['i1'], failed: [] })),
    ]
    const port = inbox(() => answers.shift()!())
    const onInboxChanged = vi.fn()
    const data = decisions()
    await open({ port: homePort({ ...data, awaitingToday: 1 }), inbox: port, onInboxChanged })
    for (let round = 1; round <= 3; round += 1) {
      fireEvent.click(button(en['today.reject']))
      await waitFor(() => { expect(port.decide).toHaveBeenCalledTimes(round) })
      expect(await screen.findByText(en['error.decide'])).toBeTruthy()
      await waitFor(() => { expect(button(en['today.reject'])).toHaveProperty('disabled', false) })
    }
    fireEvent.click(button(en['today.approve']))
    await waitFor(() => { expect(onInboxChanged).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(screen.queryByText('Approve the purchase')).toBeNull() })
    expect(port.decide.mock.lastCall?.[0]).toEqual({ ids: ['i1'], decision: 'approved' })
  })

  it('sends one decision at a time', async () => {
    const gate = deferred<Awaited<ReturnType<InboxPort['decide']>>>()
    const port = inbox(() => gate.promise)
    await open({ port: homePort(decisions()), inbox: port })
    const reject = button(en['today.reject'])
    act(() => { reject.click(); reject.click() })
    expect(port.decide).toHaveBeenCalledOnce()
    await settle(gate, { value: ok({ settled: ['i1'], failed: [] }) })
  })

  it.each([
    ['answer', { value: ok({ settled: ['i1'], failed: [] }) }],
    ['failure', { error: new Error('late') }],
  ])('ignores a late %s once the page has closed', async (_label, outcome) => {
    const gate = deferred<Awaited<ReturnType<InboxPort['decide']>>>()
    const onInboxChanged = vi.fn()
    const { rendered } = await open({ port: homePort(decisions()), inbox: inbox(() => gate.promise), onInboxChanged })
    fireEvent.click(button(en['today.reject']))
    rendered.unmount()
    await settle(gate, outcome)
    expect(onInboxChanged).not.toHaveBeenCalled()
  })
})

describe('setup checklist', () => {
  const setup = { invite: false, folder: true, project: false, agent: false, task: false }
  const withSetup = (patch: Partial<HomeView> = {}) => view({ setup, ...patch })

  it('hides and shows the checklist with the stored preference', async () => {
    const stored = vi.fn(async (dismissed: boolean) => ok({ dismissed }))
    const port = homePort(withSetup(), { setChecklistDismissed: stored })
    await open({ port })
    port.getToday.mockResolvedValue(ok(withSetup({ checklistDismissed: true })))
    fireEvent.click(screen.getByRole('button', { name: en['firstRun.dismiss'] }))
    const show = await screen.findByRole('button', { name: en['firstRun.show'] })
    expect(stored.mock.calls[0]?.[0]).toBe(true)
    port.getToday.mockResolvedValue(ok(withSetup()))
    fireEvent.click(show)
    await screen.findByRole('button', { name: en['firstRun.dismiss'] })
    expect(stored.mock.lastCall?.[0]).toBe(false)
  })

  it('reports a refused or failed preference write and runs one at a time', async () => {
    const gate = deferred<RemoteResult<{ readonly dismissed: boolean }>>()
    const stored = vi.fn(() => gate.promise)
    await open({ port: homePort(withSetup(), { setChecklistDismissed: stored }) })
    const dismiss = screen.getByRole('button', { name: en['firstRun.dismiss'] })
    act(() => { dismiss.click(); dismiss.click() })
    expect(stored).toHaveBeenCalledOnce()
    await settle(gate, { value: internal() })
    expect(await screen.findByText(en['firstRun.saveFailed'])).toBeTruthy()
    stored.mockImplementationOnce(() => Promise.reject(new Error('offline')))
    fireEvent.click(screen.getByRole('button', { name: en['firstRun.dismiss'] }))
    expect(await screen.findByText(en['firstRun.saveFailed'])).toBeTruthy()
  })

  it.each([
    ['answer', { value: ok({ dismissed: true }) }],
    ['failure', { error: new Error('late') }],
  ])('ignores a late preference %s once the page has closed', async (_label, outcome) => {
    const gate = deferred<RemoteResult<{ readonly dismissed: boolean }>>()
    const port = homePort(withSetup(), { setChecklistDismissed: () => gate.promise })
    const { rendered } = await open({ port })
    fireEvent.click(screen.getByRole('button', { name: en['firstRun.dismiss'] }))
    rendered.unmount()
    await settle(gate, outcome)
    expect(port.getToday).toHaveBeenCalledOnce()
  })

  it('writes nothing once member access has ended', async () => {
    const access = new AbortController()
    const stored = vi.fn(async () => ok({ dismissed: true }))
    await open({ port: homePort(withSetup(), { setChecklistDismissed: stored }), accessSignal: access.signal })
    const dismiss = screen.getByRole('button', { name: en['firstRun.dismiss'] })
    access.abort()
    fireEvent.click(dismiss)
    await act(async () => { await Promise.resolve() })
    expect(stored).not.toHaveBeenCalled()
  })
})

describe('reloading', () => {
  it('rereads when another surface changes the Inbox, but not after member access ends', async () => {
    let changed: (() => void) | undefined
    const stop = vi.fn()
    const watchInbox = (listener: () => void) => { changed = listener; return stop }
    const access = new AbortController()
    const port = homePort()
    await open({ port, watchInbox, accessSignal: access.signal })
    act(() => { changed!() })
    await waitFor(() => { expect(port.getToday).toHaveBeenCalledTimes(2) })
    access.abort()
    act(() => { changed!() })
    expect(port.getToday).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed first read visible while retrying it', async () => {
    const gate = deferred<RemoteResult<HomeView>>()
    const port = homePort()
    port.getToday.mockResolvedValueOnce(unauthenticated())
    port.getToday.mockImplementationOnce(() => gate.promise)
    render(<Home port={port} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['page.retry'] }))
    expect(screen.getByRole('button', { name: en['page.retry'] })).toHaveProperty('disabled', true)
    await settle(gate, { value: fail(new RemoteError('gateway/internal', 'boom', {})) })
    expect(screen.getByRole('button', { name: en['page.retry'] })).toHaveProperty('disabled', false)
  })
})
