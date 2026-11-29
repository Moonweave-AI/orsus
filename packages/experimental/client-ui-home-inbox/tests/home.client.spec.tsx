// @vitest-environment jsdom
/** Home page: needs-you and today from real port data, since-you-left, capture choices, and failures that keep the column. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceMemberAccess } from '@moonweaveai/dsh-client-ui-space/src/client/member-peer.ts'
import { Home } from '../src/home/Home.tsx'
import { memberPanel } from '../src/client/member-panel.ts'
import { en, zh } from '../src/home/locales.ts'
import { formatAgo, formatDay, formatDueDay, formatTime } from '../src/home/model.ts'
import type { HomePort } from '../src/home/port.ts'
import type { HomeView } from '../src/home/types.ts'
import { GENERATED_AT, due, internal, ok, port, unauthenticated, view } from './support.client.ts'

const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

// jsdom has no CSS.escape, which react-aria's popover code calls when the project and assignee lists open.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

afterEach(cleanup)

type Port = ReturnType<typeof port>

async function open(scripted: Port, locale: typeof en | typeof zh = en) {
  const rendered = render(<Home port={scripted} t={makeTranslate(locale)} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

it('keeps the page idle when member access already ended before its first load', () => {
  const scripted = port()
  const access = new AbortController()
  access.abort()
  render(<Home port={scripted} t={makeTranslate(en)} accessSignal={access.signal} />)
  expect(scripted.getToday).not.toHaveBeenCalled()
})

it('keeps the authorized Home visible and disables writes while the local owner transport is down', async () => {
  const Panel = memberPanel(Home, true)
  const scripted = port()
  const lease = new AbortController()
  let access: SpaceMemberAccess = { signal: lease.signal, revision: 1, presentationRevision: 1 }
  let changed: (() => void) | undefined
  const memberAccess = { getSnapshot: () => access, subscribe: (listener: () => void) => {
    changed = listener
    return () => { changed = undefined }
  } }
  const publish = (next: SpaceMemberAccess): void => { access = next; changed?.() }
  const newTask = vi.fn(async () => true)
  render(<Panel port={scripted} t={makeTranslate(en)} memberAccess={memberAccess} signInMessage="Sign in again" newTask={newTask} />)
  expect(await screen.findByText('Send the report')).toBeTruthy()
  const capture = screen.getByRole<HTMLInputElement>('textbox', { name: en['capture.label'] })
  fireEvent.change(capture, { target: { value: 'New task' } })

  act(() => {
    lease.abort()
    publish({ signal: undefined, revision: 2, presentationRevision: 1 })
  })
  expect(screen.getByText('Send the report')).toBeTruthy()
  expect(screen.queryByText('Sign in again')).toBeNull()
  expect(capture.disabled).toBe(true)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['capture.add'] }).disabled).toBe(true)
  fireEvent.submit(screen.getByRole('search', { name: en['capture.label'] }))
  expect(scripted.getToday).toHaveBeenCalledOnce()
  expect(newTask).not.toHaveBeenCalled()

  act(() => { publish({ signal: undefined, revision: 3 }) })
  expect(screen.queryByText('Send the report')).toBeNull()
  expect(screen.getByText('Sign in again')).toBeTruthy()
})

describe('reading', () => {
  it('shows what needs the member and what is on today from the same source as the Inbox', async () => {
    const scripted = port({ getToday: async () => ok(view({
      awaitingTotal: 4,
      attention: [{ id: 'r1', title: 'Check the draft', reason: 'review' }], attentionTotal: 1,
    })) })
    await open(scripted)
    expect(scripted.getToday).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['page.title'])
    expect(screen.getByText(formatDay(GENERATED_AT))).toBeTruthy()
    const needs = screen.getByRole('region', { name: en['needs.title'] })
    expect(needs.textContent).toContain('Approve the purchase')
    expect(needs.textContent).toContain('Check the draft')
    expect(within(needs).getByText('5')).toBeTruthy()
    expect(within(needs).getByText(fill('needs.more', { count: 3 }))).toBeTruthy()
    expect(screen.getByText(new RegExp(fill('needs.count', { count: 5 })))).toBeTruthy()
    const today = screen.getByRole('region', { name: en['today.title'] })
    expect(today.textContent).toContain('Send the report')
    expect(within(today).getByText(en['today.overdue'])).toBeTruthy()
    expect(screen.getByText(en['today.due'].replace('{time}', formatTime(GENERATED_AT + 3_600_000, GENERATED_AT)))).toBeTruthy()
    expect(screen.getByText(en['today.awaitingFrom'].replace('{from}', 'Analyst'))).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('counts one item with the singular copy and empty sections with one sentence each', async () => {
    await open(port())
    expect(screen.getByText(new RegExp(fill('needs.count.one', { count: 1 })))).toBeTruthy()
    cleanup()
    const empty = { ...view({ due: due(), awaiting: [], awaitingTotal: 0 }) }
    await open(port({ getToday: () => Promise.resolve(ok(empty)) }))
    expect(screen.getByText(new RegExp(en['today.empty']))).toBeTruthy()
    expect(screen.getByText(en['needs.empty'])).toBeTruthy()
    expect(screen.getByText(en['today.planEmpty'])).toBeTruthy()
  })

  it('formats the Home date in the active product locale as it changes', async () => {
    let active = 'en-US'
    let refresh: (() => void) | undefined
    const formatLocale = {
      getSnapshot: () => active,
      subscribe(listener: () => void) {
        refresh = listener
        return () => { refresh = undefined }
      },
    }
    render(<Home port={port()} t={makeTranslate(zh)} formatLocale={formatLocale} />)
    expect(await screen.findByText(formatDay(GENERATED_AT, 'en-US'))).toBeTruthy()
    act(() => { active = 'zh-CN'; refresh?.() })
    expect(screen.getByText(formatDay(GENERATED_AT, 'zh-CN'))).toBeTruthy()
    expect(screen.queryByText(formatDay(GENERATED_AT, 'en-US'))).toBeNull()
  })

  it('renders the section labels in Chinese', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { name: zh['needs.title'] })).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh['today.title'], level: 2 })).toBeTruthy()
  })
})

const withoutBrief = (patch: Partial<HomeView>): HomeView => {
  const { brief: _brief, ...rest } = view(patch)
  return rest
}

describe('since you left', () => {
  const hourAgo = GENERATED_AT - 3_600_000
  const visit = vi.fn(async () => ok({ at: GENERATED_AT }))
  afterEach(() => { visit.mockClear() })

  it('summarizes new decisions and the brief and records the visit when the page closes', async () => {
    const since = GENERATED_AT - 2 * 3_600_000
    const openInboxItem = vi.fn()
    const mine = port({ getToday: async () => ok(view({ lastVisitAt: since })), markVisit: visit })
    const rendered = render(<Home port={mine} t={makeTranslate(en)} openInboxItem={openInboxItem} />)
    await screen.findByText(fill('away.title', { time: formatAgo(since, GENERATED_AT) }))
    const card = screen.getByText(en['away.dismiss']).closest('section')!
    expect(within(card).getByText(fill('away.decisions.one', { count: 1 }))).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: fill('away.brief', { title: 'Monday brief' }) }))
    expect(openInboxItem).toHaveBeenCalledWith('b1')
    expect(visit).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: en['away.dismiss'] }))
    expect(screen.queryByText(en['away.dismiss'])).toBeNull()
    expect(visit).toHaveBeenCalledTimes(1)
    rendered.unmount()
    expect(visit).toHaveBeenCalledTimes(2)
  })

  it('lists the runs that ended while away and opens their task', async () => {
    const openTaskPeek = vi.fn()
    const away = {
      since: hourAgo - 3_600_000, finished: 2, failed: 1,
      items: [
        { id: 'r1', taskId: 't1', title: 'Send the report', outcome: 'finished' as const, endedAt: hourAgo },
        { id: 'r2', taskId: 't2', title: 'Review the plan', outcome: 'failed' as const, endedAt: hourAgo },
      ],
    }
    const mine = port({ getToday: async () => ok(withoutBrief({ lastVisitAt: away.since, away, awaiting: [], awaitingTotal: 0 })) })
    render(<Home port={mine} t={makeTranslate(en)} openTaskPeek={openTaskPeek} />)
    const card = (await screen.findByText(en['away.dismiss'])).closest('section')!
    expect(within(card).getByText(fill('away.runs.finished', { count: 2 }))).toBeTruthy()
    expect(within(card).getByText(fill('away.runs.failed.one', { count: 1 }))).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: fill('away.run.finished', { title: 'Send the report' }) }))
    expect(openTaskPeek).toHaveBeenCalledWith('t1')
  })

  it('shows runs as plain text without a peek', async () => {
    const away = {
      since: hourAgo - 3_600_000, finished: 1, failed: 2,
      items: [
        { id: 'r1', taskId: 't1', title: 'Send the report', outcome: 'finished' as const, endedAt: hourAgo },
        { id: 'r2', taskId: 't2', title: 'Review the plan', outcome: 'failed' as const, endedAt: hourAgo },
      ],
    }
    await open(port({ getToday: async () => ok(withoutBrief({ lastVisitAt: away.since, away, awaiting: [], awaitingTotal: 0 })) }))
    expect(screen.getByText(fill('away.run.finished', { title: 'Send the report' }))).toBeTruthy()
    expect(screen.getByText(fill('away.run.failed', { title: 'Review the plan' }))).toBeTruthy()
    expect(screen.getByText(fill('away.runs.failed', { count: 2 }))).toBeTruthy()
  })

  it('shows the brief as plain text without a peek and counts several decisions', async () => {
    const many = view({
      lastVisitAt: hourAgo - 3_600_000,
      awaiting: [1, 2].map(n => ({ id: `n${String(n)}`, kind: 'approval' as const, title: `N${String(n)}`, from: 'A', fromAgent: true, createdAt: hourAgo + n })),
      awaitingTotal: 2,
    })
    await open(port({ getToday: async () => ok(many) }))
    expect(screen.getByText(fill('away.decisions', { count: 2 }))).toBeTruthy()
    expect(screen.getByText(fill('away.brief', { title: 'Monday brief' }))).toBeTruthy()
  })

  it.each([
    ['a first visit', undefined],
    ['a short absence', GENERATED_AT - 60_000],
  ])('shows nothing after %s', async (_label, lastVisitAt) => {
    await open(port({ getToday: async () => ok(view(lastVisitAt === undefined ? {} : { lastVisitAt })) }))
    expect(screen.queryByText(en['away.dismiss'])).toBeNull()
  })

  it('records a first visit at once and the next one when the page is hidden', async () => {
    await open(port({ markVisit: visit }))
    expect(visit).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pagehide'))
    expect(visit).toHaveBeenCalledTimes(2)
  })

  it('writes no visit when the port has no write', async () => {
    const mine = port()
    await open(mine)
    window.dispatchEvent(new Event('pagehide'))
    expect(mine.getToday).toHaveBeenCalledTimes(1)
  })

  it('keeps the page when a visit write fails', async () => {
    const failing = vi.fn(async () => { throw new Error('offline') })
    await open(port({ markVisit: failing as never }))
    await waitFor(() => { expect(failing).toHaveBeenCalled() })
    expect(screen.getByRole('heading', { name: en['needs.title'] })).toBeTruthy()
  })
})

describe('away time wording', () => {
  it.each([
    [5 * 60_000, /5/],
    [3 * 3_600_000, /3/],
    [2 * 86_400_000, /2|yesterday/],
  ])('says how long ago %i ms was', (age, pattern) => {
    expect(formatAgo(GENERATED_AT - age, GENERATED_AT, 'en-US')).toMatch(pattern)
  })
})

it('creates a task draft through the quick capture shortcut and opens its editor', async () => {
  const newTask = vi.fn(async () => true)
  render(<Home port={port()} t={makeTranslate(en)} newTask={newTask} />)
  const capture = await screen.findByRole('textbox', { name: en['capture.label'] })
  fireEvent.keyDown(document.body, { key: 'j', metaKey: true })
  expect(document.activeElement).toBe(capture)
  fireEvent.change(capture, { target: { value: ' Write docs ' } })
  fireEvent.click(screen.getByRole('button', { name: en['capture.add'] }))
  await waitFor(() => { expect(newTask).toHaveBeenCalledWith('Write docs') })
  await waitFor(() => { expect((capture as HTMLInputElement).value).toBe('') })
})

it('retries the same captured title under its original request identity', async () => {
  const capture = vi.fn()
    .mockResolvedValueOnce(internal())
    .mockResolvedValueOnce(ok({ id: 'task-1', projectId: 'inbox-1' }))
  const source = { ...port(), capture }
  render(<Home port={source} t={makeTranslate(en)} />)
  const input = await screen.findByRole('textbox', { name: en['capture.label'] })
  fireEvent.change(input, { target: { value: '  Inbox follow-up  ' } })
  fireEvent.click(screen.getByRole('button', { name: en['capture.add'] }))
  await screen.findByText(en['error.create'])
  fireEvent.click(screen.getByRole('button', { name: en['capture.add'] }))
  await screen.findByText(en['capture.confirmation'].replace('{title}', 'Inbox follow-up'))
  expect(capture.mock.calls[0]?.[0]).toEqual({
    title: 'Inbox follow-up', inboxProjectTitle: 'Inbox', requestId: expect.any(String) as string,
  })
  expect(capture.mock.calls[0]?.[0]).toEqual(capture.mock.calls[1]?.[0])
  expect((input as HTMLInputElement).value).toBe('')
  expect(source.getToday).toHaveBeenCalledTimes(2)
})

it('previews a newly captured task in the side peek', async () => {
  const source = { ...port(), capture: vi.fn(async () => ok({ id: 'task-new', projectId: 'inbox', spaceId: 'current-space' })) }
  const openTaskPeek = vi.fn()
  render(<Home port={source} t={makeTranslate(en)} openTaskPeek={openTaskPeek} />)
  const input = await screen.findByRole('textbox', { name: en['capture.label'] })
  fireEvent.change(input, { target: { value: 'Follow up' } })
  fireEvent.submit(input.closest('form')!)
  fireEvent.click(await screen.findByRole('button', { name: en['capture.open'] }))
  expect(openTaskPeek).toHaveBeenCalledWith('task-new')
  expect(screen.queryByRole('button', { name: en['capture.open'] })).toBeNull()
})

it('settles an approval by calling the Inbox port and refreshes the summary', async () => {
  const source = port()
  const decide = vi.fn(async () => ({ ok: true as const, value: { settled: [view().awaiting[0]!.id], failed: [] } }))
  render(<Home port={source} t={makeTranslate(en)} inbox={{ decide, list: vi.fn() }} />)
  fireEvent.click(await screen.findByRole('button', { name: en['today.approve'] }))
  expect(decide).toHaveBeenCalledWith({ ids: [view().awaiting[0]!.id], decision: 'approved' }, expect.any(AbortSignal))
  await waitFor(() => { expect(source.getToday).toHaveBeenCalledTimes(2) })
  expect(screen.queryByRole('button', { name: en['today.approve'] })).toBeNull()
})

describe('loading and failure', () => {
  it('keeps the page title while the first load and a signed-out failure show', async () => {
    const pending = Promise.withResolvers<never>()
    const loading = render(<Home port={port({ getToday: () => pending.promise })} t={makeTranslate(en)} />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['page.title'])
    loading.unmount()
    render(<Home port={port({ getToday: () => Promise.resolve(unauthenticated()) })} t={makeTranslate(en)} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['page.title'])
  })

  it('shows quiet loading placeholders with an accessible loading label', () => {
    const pending = Promise.withResolvers<never>()
    render(<Home port={port({ getToday: () => pending.promise })} t={makeTranslate(en)} />)
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-label')).toBe(en['page.loading'])
    expect(status.textContent).toBe('')
  })

  it.each([
    ['unauthenticated', unauthenticated, en['error.unauthenticated']],
    ['internal', internal, en['error.generic']],
  ])('keeps the column for a %s failure and retries', async (_name, failure, message) => {
    let attempts = 0
    const scripted = port({ getToday: () => Promise.resolve(attempts++ === 0 ? failure() : ok(view())) })
    render(<Home port={scripted} t={makeTranslate(en)} />)
    expect(await screen.findByRole('heading', { name: message })).toBeTruthy()
    expect(screen.getByRole('article')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(en['page.title'])
    expect(scripted.getToday).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded column when a refresh fails, then retries', async () => {
    let attempts = 0
    const scripted = port({ getToday: () => Promise.resolve(attempts++ === 1 ? internal() : ok(view())) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getByText('Send the report')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(scripted.getToday).toHaveBeenCalledTimes(3)
  })

  it('withdraws previously loaded Home content when a refresh refuses member access', async () => {
    let attempts = 0
    const scripted = port({ getToday: () => Promise.resolve(attempts++ === 0 ? ok(view()) : unauthenticated()) })
    await open(scripted)
    expect(screen.getByText('Send the report')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect(await screen.findByRole('heading', { name: en['error.unauthenticated'] })).toBeTruthy()
    expect(screen.queryByText('Send the report')).toBeNull()
  })

  it('keeps the loaded column when a refresh rejects', async () => {
    let attempts = 0
    const scripted = port({ getToday: () => attempts++ === 0 ? Promise.resolve(ok(view())) : Promise.reject(new Error('down')) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getByText('Send the report')).toBeTruthy()
  })

  it('reports a rejected first read as a generic failure', async () => {
    render(<Home port={port({ getToday: () => Promise.reject(new Error('down')) })} t={makeTranslate(en)} />)
    expect(await screen.findByRole('heading', { name: en['error.generic'] })).toBeTruthy()
  })

  it('reloads on Refresh, keeps the rows, and cancels the previous read', async () => {
    const second = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof view>>>>()
    let attempts = 0
    const scripted = port({ getToday: () => {
      attempts += 1
      return attempts === 1 ? Promise.resolve(ok(view())) : second.promise
    } })
    await open(scripted)
    const first = scripted.getToday.mock.calls[0]?.[0]
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => { expect(scripted.getToday).toHaveBeenCalledTimes(2) })
    expect(first?.aborted).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.refresh'] }).disabled).toBe(true)
    expect(screen.getByText('Send the report')).toBeTruthy()
    second.resolve(ok(view()))
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.refresh'] }).disabled).toBe(false) })
  })

  it('ignores an answer that arrives after the page unmounts', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof view>>>>()
    const scripted = port({ getToday: () => pending.promise })
    const { unmount } = render(<Home port={scripted} t={makeTranslate(en)} />)
    unmount()
    pending.resolve(ok(view()))
    await pending.promise
    expect(scripted.getToday.mock.calls[0]?.[0]?.aborted).toBe(true)
  })

  it('ignores a rejection after the page unmounts', async () => {
    const pending = Promise.withResolvers<never>()
    const { unmount } = render(<Home port={port({ getToday: () => pending.promise })} t={makeTranslate(en)} />)
    unmount()
    pending.reject(new Error('aborted'))
    await expect(pending.promise).rejects.toThrow('aborted')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('keeps first use on Home with real step progress and moves the first-task action to quick capture', async () => {
  const setup = { invite: true, folder: false, project: false, agent: false, task: false }
  const scripted = port({ getToday: async () => ok(view({ setup, spaceName: 'First Space' })) })
  render(<Home port={scripted} t={makeTranslate(en)} newTask={vi.fn(async () => true)} />)
  const checklist = await screen.findByRole('region', { name: en['firstRun.setupSpace'].replace('{space}', 'First Space') })
  fireEvent.click(within(checklist).getByRole('button', { name: en['firstRun.expand'] }))
  expect(within(checklist).getByRole('progressbar').getAttribute('value')).toBe('1')
  expect(within(checklist).getByText(en['firstRun.done'])).toBeTruthy()
  fireEvent.click(within(checklist).getByRole('button', { name: en['firstRun.startStep'].replace('{step}', en['firstRun.step.task']) }))
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: en['capture.label'] }))
})

it('rereads when the Inbox changes elsewhere and stops watching on unmount', async () => {
  let changed: (() => void) | undefined
  const stop = vi.fn()
  const source = port()
  const rendered = render(<Home port={source} t={makeTranslate(en)} watchInbox={(listener) => { changed = listener; return stop }} />)
  await screen.findByRole('heading', { level: 1 })
  act(() => { changed?.() })
  await waitFor(() => { expect(source.getToday).toHaveBeenCalledTimes(2) })
  rendered.unmount()
  expect(stop).toHaveBeenCalled()
})

it('uses the Host checklist preference after remount and restores it through the same port', async () => {
  const setup = { invite: true, folder: false, project: false, agent: false, task: false }
  let checklistDismissed = false
  const setChecklistDismissed = vi.fn(async (dismissed: boolean) => {
    checklistDismissed = dismissed
    return ok({ dismissed })
  })
  const scripted = { ...port({ getToday: async () => ok(view({ setup, checklistDismissed })) }), setChecklistDismissed }
  const first = await open(scripted)
  fireEvent.click(screen.getByRole('button', { name: en['firstRun.dismiss'] }))
  await screen.findByRole('button', { name: en['firstRun.show'] })
  expect(setChecklistDismissed).toHaveBeenLastCalledWith(true, expect.any(AbortSignal))
  first.unmount()

  await open(scripted)
  expect(screen.queryByRole('region', { name: en['firstRun.title'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['firstRun.show'] }))
  expect(await screen.findByRole('region', { name: en['firstRun.title'] })).toBeTruthy()
  expect(setChecklistDismissed).toHaveBeenLastCalledWith(false, expect.any(AbortSignal))
})

it('previews a planned task and a due task from the day plan', async () => {
  const openTaskPeek = vi.fn()
  const planned = {
    id: 'block-1', title: 'Planned work', kind: 'task' as const, taskId: 'task-planned',
    start: new Date(GENERATED_AT).toISOString(), end: new Date(GENERATED_AT + 3_600_000).toISOString(),
  }
  const { taskId: _linked, ...unlinked } = planned
  const planner = { listBlocks: async () => ok([planned, { ...unlinked, id: 'block-2', title: 'Quiet hour' }]) }
  render(<Home port={port()} t={makeTranslate(en)} planner={planner as never} openTaskPeek={openTaskPeek} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Planned work' }))
  expect(screen.queryByRole('button', { name: 'Quiet hour' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Send the report' }))
  expect(openTaskPeek.mock.calls).toEqual([['task-planned'], ['t1']])
})

it('shows a date-only deadline as a day and opens the calendar from the Today heading', async () => {
  const openCalendar = vi.fn()
  const dated = view({ due: due([{ id: 'dated', title: 'File the report', due: new Date(GENERATED_AT).toISOString().slice(0, 10) + 'T00:00:00.000Z', mine: true }]) })
  render(<Home port={port({ getToday: async () => ok(dated) })} t={makeTranslate(en)} openCalendar={openCalendar} />)
  await screen.findByText('File the report')
  const [year, month, day] = new Date(GENERATED_AT).toISOString().slice(0, 10).split('-').map(Number)
  const label = formatDueDay(new Date(year!, month! - 1, day).getTime())
  expect(screen.getAllByText(en['today.due'].replace('{time}', label)).length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: new RegExp(en['today.openCalendar']) }))
  expect(openCalendar).toHaveBeenCalledOnce()
})

describe('quick capture with a project and an assignee', () => {
  const choices = {
    projects: [{ id: 'p1', title: 'Launch' }],
    people: [{ id: 'u1', name: 'Grace' }],
    agents: [{ id: 'a1', name: 'Analyst' }],
  }
  const sourceWith = (capture: NonNullable<HomePort['capture']>) =>
    ({ ...port({ getToday: async () => ok(view({ captureChoices: choices })) }), capture })

  async function pick(label: string, option: string): Promise<void> {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }))
    fireEvent.click(await screen.findByRole('option', { name: option }))
  }

  it('sends the chosen project and person, or agent, with the new task', async () => {
    const capture = vi.fn<NonNullable<HomePort['capture']>>(async () => ok({ id: 'task-1', projectId: 'p1' }))
    render(<Home port={sourceWith(capture)} t={makeTranslate(en)} />)
    const input = await screen.findByRole('textbox', { name: en['capture.label'] })
    await pick(en['capture.projectLabel'], 'Launch')
    await pick(en['capture.assigneeLabel'], 'Grace')
    fireEvent.change(input, { target: { value: 'Plan it' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(capture).toHaveBeenCalledOnce() })
    expect(capture.mock.calls[0]?.[0]).toMatchObject({ title: 'Plan it', projectId: 'p1', assignee: { kind: 'person', id: 'u1' } })
    await screen.findByText(fill('capture.confirmation', { title: 'Plan it' }))
    await pick(en['capture.assigneeLabel'], fill('capture.agent', { name: 'Analyst' }))
    fireEvent.change(input, { target: { value: 'Plan more' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(capture).toHaveBeenCalledTimes(2) })
    expect(capture.mock.calls[1]?.[0]).toMatchObject({ assignee: { kind: 'agent', id: 'a1' } })
  })

  it('labels an agent with its charter role when it has one', async () => {
    const capture = vi.fn<NonNullable<HomePort['capture']>>(async () => ok({ id: 'task-1', projectId: 'p1' }))
    const withRole = { ...choices, agents: [{ id: 'a1', name: 'Analyst', role: 'Researcher' }] }
    render(<Home port={{ ...port({ getToday: async () => ok(view({ captureChoices: withRole })) }), capture }} t={makeTranslate(en)} />)
    await screen.findByRole('textbox', { name: en['capture.label'] })
    await pick(en['capture.assigneeLabel'], fill('capture.agentRole', { name: 'Analyst', role: 'Researcher' }))
  })

  it('offers no choices when the Space has none to pick from', async () => {
    const capture = vi.fn(async () => ok({ id: 'task-1', projectId: 'p1' }))
    render(<Home port={{ ...port(), capture }} t={makeTranslate(en)} />)
    await screen.findByRole('textbox', { name: en['capture.label'] })
    expect(screen.queryByRole('button', { name: new RegExp(en['capture.projectLabel']) })).toBeNull()
  })
})
