// @vitest-environment jsdom
/** Home commands: capture, decisions, navigation, the setup checklist, and the refusal and cancellation paths. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Home, type HomeProps } from '../src/home/Home.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeAwaitingItem, HomeCaptureResult, HomeView } from '../src/home/types.ts'
import type { HomePort } from '../src/home/port.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { PlannerBlock } from '../src/planner/types.ts'
import { PlannerBlockId } from '../src/planner/types.ts'
import { GENERATED_AT, due, fail, internal, ok, unauthenticated, view } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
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

  it('opens the inbox, the calendar, linked tasks, and what needs the member from their rows', async () => {
    const openInbox = vi.fn()
    const openCalendar = vi.fn()
    const openInboxItem = vi.fn()
    const openTaskPeek = vi.fn()
    const data = view({
      viewerName: '  Ada Lovelace ', spaceName: 'Space One',
      awaiting: [approval({ runsToolCall: true, authority: { canApprove: true, canReject: true } })], awaitingTotal: 6,
      attention: [{ id: 'r1', title: 'Check the draft', reason: 'review' }, { id: 'r2', title: 'Stuck run', reason: 'blocked' }, { id: 'r3', title: 'Broken run', reason: 'failed' }],
      attentionTotal: 3,
    })
    await open({
      port: homePort(data), openInbox, openCalendar, openInboxItem, openTaskPeek,
      planner: { listBlocks: () => Promise.resolve(ok([
        block({ taskId: 'task-9' }), block({ id: PlannerBlockId('b2'), kind: 'proposal' }), block({ id: PlannerBlockId('b3'), title: 'Solo' }),
      ])) },
    })
    await screen.findByText('Focus')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Ada')
    const click = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }
    click(en['page.openInbox'])
    click(en['today.reviewCall'])
    click('Approve the purchase')
    click(fill('today.detailsFor', { title: 'Approve the purchase' }))
    fireEvent.click(screen.getByText('Check the draft'))
    click(en['today.openCalendar'])
    click('Focus')
    click('Send the report')
    expect(screen.getByText('Solo')).toBeTruthy()
    expect(openInbox).toHaveBeenCalledOnce()
    expect(openCalendar).toHaveBeenCalledOnce()
    expect(openInboxItem.mock.calls.map(call => call[0] as string)).toEqual(['i1', 'i1', 'i1'])
    expect(openTaskPeek.mock.calls.map(call => call[0] as string)).toEqual(['r1', 'task-9', 't1'])
    expect(screen.getByText(fill('needs.more', { count: 5 }))).toBeTruthy()
    expect(screen.getByText(en['needs.blocked'])).toBeTruthy()
    expect(screen.getByText(en['needs.failed'])).toBeTruthy()
  })

  it('sends a tool-call decision to the Inbox page when it cannot open the item itself', async () => {
    const openInbox = vi.fn()
    await open({ port: homePort(view({ awaiting: [approval({ runsToolCall: true })] })), openInbox })
    fireEvent.click(screen.getByRole('button', { name: en['today.reviewCall'] }))
    expect(openInbox).toHaveBeenCalledOnce()
    cleanup()
    await open({ port: homePort(view({ awaiting: [approval({ runsToolCall: true })] })) })
    expect(screen.getByText(en['today.reviewInInbox'])).toBeTruthy()
  })

  it('words an autonomy draft as a sentence with the agent name instead of its stored title', async () => {
    const draft = approval({
      kind: 'draft', title: 'Draft: bash', runsToolCall: true,
      plain: { call: { kind: 'command', target: 'echo probe' }, toolName: 'bash', autonomy: true },
    })
    await open({ port: homePort(view({ awaiting: [draft] })), openInbox: vi.fn() })
    expect(screen.getByText(en['plain.command'].replace('{from}', 'Analyst').replace('{target}', 'echo probe'))).toBeTruthy()
    expect(screen.queryByText('Draft: bash')).toBeNull()
    cleanup()
    await open({ port: homePort(view({ awaiting: [{ ...draft, plain: { call: { kind: 'generic' }, toolName: 'grep', autonomy: true } }] })) })
    expect(screen.getByText(en['plain.generic'].replace('{from}', 'Analyst').replace('{tool}', 'grep'))).toBeTruthy()
  })

  it('shows the Host risk class on a waiting decision', async () => {
    await open({ port: homePort(view({ awaiting: [approval({ risk: 'high' })] })) })
    expect(screen.getByText(en['risk.high'])).toBeTruthy()
  })

  it('opens an awaiting item in the peek, with the limit the viewer has', async () => {
    const openInboxItem = vi.fn()
    await open({
      port: homePort(view({
        awaiting: [approval({ fromAgent: false, authority: { canApprove: false, canReject: true, limit: 'authorizer' } })],
      })),
      openInboxItem,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Approve the purchase' }))
    fireEvent.click(screen.getByRole('button', { name: fill('today.detailsFor', { title: 'Approve the purchase' }) }))
    expect(openInboxItem.mock.calls.map(call => call[0] as string)).toEqual(['i1', 'i1'])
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

  it('shows empty copy and a collapsed or open checklist by progress', async () => {
    const { brief: _brief, ...quiet } = view({ due: due([]), awaiting: [], awaitingTotal: 0 })
    const none = { invite: false, folder: false, project: false, agent: false, task: false }
    await open({ newTask: async () => true, port: homePort({ ...quiet, spaceName: 'Space One', setup: none }) })
    expect(screen.getByText(en['needs.empty'])).toBeTruthy()
    expect(screen.getByText(en['today.planEmpty'])).toBeTruthy()
    expect(screen.getByRole('heading', { name: fill('firstRun.setupSpace', { space: 'Space One' }) })).toBeTruthy()
    expect(screen.getByText(en['firstRun.description.invite'])).toBeTruthy()
    cleanup()
    await open({ port: homePort({ ...quiet, setup: { ...none, folder: true } }) })
    expect(screen.getByRole('heading', { name: en['firstRun.title'] })).toBeTruthy()
    expect(screen.queryByText(en['firstRun.description.invite'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['firstRun.expand'] }))
    expect(screen.getByText(en['firstRun.description.invite'])).toBeTruthy()
    cleanup()
    await open({ port: homePort({ ...quiet, setup: { invite: true, folder: true, project: true, agent: true, task: true } }) })
    expect(screen.queryByTestId('first-run-checklist')).toBeNull()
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

  it('sends the chosen due date as a UTC date', async () => {
    const capture = vi.fn<NonNullable<HomePort['capture']>>(() => Promise.resolve(ok({ id: 'task-1', projectId: 'p' })))
    await open({ port: homePort(view(), { capture }) })
    fireEvent.change(screen.getByLabelText(en['capture.dueLabel']), { target: { value: '2026-12-01' } })
    type('Dated')
    submit()
    await waitFor(() => { expect(capture).toHaveBeenCalledOnce() })
    expect(capture.mock.calls[0]?.[0]).toMatchObject({ due: '2026-12-01T00:00:00.000Z' })
    expect((screen.getByLabelText(en['capture.dueLabel']) as HTMLInputElement).value).toBe('')
  })

  it('undoes a capture while the task is unchanged and says so when it changed or the call failed', async () => {
    const answers = [ok({ outcome: 'undone' as const }), ok({ outcome: 'changed' as const }), internal(), 'throw' as const]
    const undoCapture = vi.fn<NonNullable<HomePort['undoCapture']>>(() => {
      const next = answers.shift()
      return next === 'throw' ? Promise.reject(new Error('offline')) : Promise.resolve(next as never)
    })
    const capture = vi.fn<NonNullable<HomePort['capture']>>(() => Promise.resolve(ok({ id: 'task-1', projectId: 'p', revision: 'r1' })))
    const port = homePort(view(), { capture, undoCapture })
    await open({ port })
    const run = async (expected: string) => {
      type('Take back')
      submit()
      fireEvent.click(await screen.findByRole('button', { name: en['capture.undo'] }))
      await screen.findByText(expected)
    }
    await run(fill('capture.undone', { title: 'Take back' }))
    expect(undoCapture).toHaveBeenCalledWith({ id: 'task-1', revision: 'r1' }, undefined)
    expect(screen.queryByRole('button', { name: en['capture.undo'] })).toBeNull()
    await run(fill('capture.undoChanged', { title: 'Take back' }))
    type('Again')
    submit()
    fireEvent.click(await screen.findByRole('button', { name: en['capture.undo'] }))
    expect((await screen.findByText(en['capture.undoFailed'])).textContent).toBe(en['capture.undoFailed'])
    type('Last')
    submit()
    fireEvent.click(await screen.findByRole('button', { name: en['capture.undo'] }))
    await screen.findByText(en['capture.undoFailed'])
  })

  it('offers no undo without a revision or without the Remote', async () => {
    const capture = vi.fn<NonNullable<HomePort['capture']>>(() => Promise.resolve(ok({ id: 'task-1', projectId: 'p' })))
    await open({ port: homePort(view(), { capture, undoCapture: vi.fn() }) })
    type('Plain')
    submit()
    await screen.findByText(fill('capture.confirmation', { title: 'Plain' }))
    expect(screen.queryByRole('button', { name: en['capture.undo'] })).toBeNull()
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
    const spy = vi.fn(decide)
    const port: InboxPort & { decide: typeof spy } = { list: () => Promise.resolve(internal()), decide: spy }
    return port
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
