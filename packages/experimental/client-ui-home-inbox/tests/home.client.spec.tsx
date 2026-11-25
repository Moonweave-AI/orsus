// @vitest-environment jsdom
/** Home page: one reading column, real port data, empty copy, failures that keep the column, and resident rows. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceMemberAccess } from '@moonweaveai/dsh-client-ui-space/src/client/member-peer.ts'
import { Home } from '../src/home/Home.tsx'
import { memberPanel } from '../src/client/member-panel.ts'
import { en, zh } from '../src/home/locales.ts'
import { formatAmount, formatDay, formatTime } from '../src/home/model.ts'
import type { HomeResident } from '../src/home/types.ts'
import { GENERATED_AT, internal, ok, port, resident, unauthenticated, view } from './support.client.ts'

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
  it('shows all four metrics and their observed trends in a populated Space', async () => {
    const active = view({
      awaiting: [], awaitingTotal: 0, dueTasks: [], dueWeek: { total: 5, counts: [0, 3, 1, 0, 0, 1, 0] }, residents: [resident({ heartbeat: 'idle' })],
      activityTrend: {
        days: [0, 3, 1, 4, 2, 4, 0].map((activations, index) => ({
          dayStart: GENERATED_AT + (index - 6) * 86_400_000, activations,
        })),
        truncated: false,
      },
    })
    const signals = { listStories: async () => ok({ newToday: 0, truncated: false, since: GENERATED_AT - 86_400_000 * 7,
      stories: [{ id: 'a', title: 'Yesterday', firstSeen: GENERATED_AT - 86_400_000, sources: [], score: { relevance: 0 } }] }) }
    render(<Home port={port({ getToday: async () => ok(active) })} t={makeTranslate(en)} signals={signals} />)
    const metrics = await screen.findByLabelText(en['today.metrics'])
    expect([...metrics.querySelectorAll('dt')].map(label => label.textContent)).toEqual([
      en['today.decisions'], en['today.tasks'], en['today.activeAgents'], en['today.newSignals'],
    ])
    await waitFor(() => expect([...metrics.querySelectorAll('dt + dd')].map(value => value.textContent)).toEqual(['0', '5', '0', '1']))
    expect(within(metrics).getByText(en['today.dueWeek'])).toBeTruthy()
    expect(within(metrics).getByText(en['today.signalRecent'])).toBeTruthy()
    expect(metrics.querySelectorAll('dd svg')).toHaveLength(4)
  })

  it('shows the authorized signal count and opens the radar', async () => {
    const openPanel = vi.fn()
    const signals = { listStories: vi.fn(async () => ({ ok: true as const, value: { newToday: 2 } })) }
    render(<Home port={port()} t={makeTranslate(en)} signals={signals} openPanel={openPanel} />)
    const entry = await screen.findByRole('button', { name: en['today.newSignals'] })
    expect(entry.closest('dt')?.nextElementSibling?.textContent).toBe('2')
    fireEvent.click(entry)
    expect(openPanel).toHaveBeenCalledWith('signals')
    expect(signals.listStories).toHaveBeenCalledWith({}, expect.any(AbortSignal))
  })

  it('shows the date, separates due work and decisions, and presents the brief as prose', async () => {
    const scripted = port()
    await open(scripted)
    expect(scripted.getToday).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['page.title'])
    expect(screen.getByText(formatDay(GENERATED_AT))).toBeTruthy()
    expect(screen.getByRole('region', { name: en['today.plan'] }).textContent).toContain('Send the report')
    expect(screen.getByRole('region', { name: en['today.decisions'] }).textContent).toContain('Approve the purchase')

    expect(screen.getByText('Send the report')).toBeTruthy()
    expect(screen.getByText(en['today.overdue'])).toBeTruthy()
    expect(screen.getByText(en['today.due'].replace('{time}', formatTime(GENERATED_AT - 3_600_000, GENERATED_AT)))).toBeTruthy()
    expect(screen.getAllByText(en['kind.task']).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: en['page.refresh'] }).textContent).toBe('')
    expect(screen.getByText(en['today.due'].replace('{time}', formatTime(GENERATED_AT + 3_600_000, GENERATED_AT)))).toBeTruthy()
    expect(screen.getByText('Approve the purchase')).toBeTruthy()
    expect(screen.getByText(en['kind.approval'])).toBeTruthy()
    expect(screen.getByText(en['today.awaitingFrom'].replace('{from}', 'Analyst'))).toBeTruthy()
    expect(screen.getByText(formatTime(GENERATED_AT - 1000, GENERATED_AT))).toBeTruthy()
    expect(screen.queryByText(/more in the Inbox/)).toBeNull()

    const brief = screen.getByRole('region', { name: en['brief.title'] })
    expect(brief.textContent).toContain('Monday brief')
    expect(screen.getByRole('img', { name: en['brief.unread'] })).toBeTruthy()
    expect(brief.textContent).toContain('Line one\nLine two')
    expect(brief.textContent).toContain(en['brief.posted'].replace('{time}', formatTime(GENERATED_AT - 5000, GENERATED_AT)))
    expect(brief.querySelector('[class*="badge"]')).toBeNull()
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

  it('names the items that do not fit and omits the unread dot of a read brief', async () => {
    const data = view({
      awaitingTotal: 4,
      brief: { id: 'b1', title: 'Old brief', body: 'Body', createdAt: GENERATED_AT, unread: false },
    })
    await open(port({ getToday: () => Promise.resolve(ok(data)) }))
    expect(screen.getByText('3 more in the Inbox')).toBeTruthy()
    expect(screen.queryByRole('img', { name: en['brief.unread'] })).toBeNull()
  })

  it('uses one secondary sentence when a part is empty', async () => {
    const empty = { generatedAt: GENERATED_AT, dueTasks: [], awaiting: [], awaitingTotal: 0, residents: [] }
    await open(port({ getToday: () => Promise.resolve(ok(empty)) }))
    expect(screen.getByText(en['today.empty'])).toBeTruthy()
    expect(screen.queryByLabelText(en['today.metrics'])).toBeNull()
    expect(screen.queryByText(en['today.overdue'])).toBeNull()
    expect(screen.queryByRole('region', { name: en['brief.title'] })).toBeNull()
    expect(screen.getByText(en['agents.empty'])).toBeTruthy()
  })

  it('renders the section labels in Chinese', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { name: zh['brief.title'] })).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh['agents.title'] })).toBeTruthy()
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
  await waitFor(() => expect(newTask).toHaveBeenCalledWith('Write docs'))
  await waitFor(() => expect((capture as HTMLInputElement).value).toBe(''))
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
    title: 'Inbox follow-up', inboxProjectTitle: 'Inbox', requestId: expect.any(String),
  })
  expect(capture.mock.calls[0]?.[0]).toEqual(capture.mock.calls[1]?.[0])
  expect((input as HTMLInputElement).value).toBe('')
  expect(source.getToday).toHaveBeenCalledTimes(2)
})

it('opens a newly captured task by its Space and task identity before search refreshes', async () => {
  const source = { ...port(), capture: vi.fn(async () => ok({ id: 'task-new', projectId: 'inbox', spaceId: 'current-space' })) }
  const openTask = vi.fn().mockRejectedValueOnce(new Error('open failed')).mockResolvedValueOnce(undefined)
  render(<Home port={source} t={makeTranslate(en)} openTask={openTask} taskLink={() => undefined} />)
  const input = await screen.findByRole('textbox', { name: en['capture.label'] })
  fireEvent.change(input, { target: { value: 'Follow up' } })
  fireEvent.submit(input.closest('form')!)
  const open = await screen.findByRole('button', { name: en['capture.open'] })
  fireEvent.click(open)
  expect(await screen.findByText(en['capture.openFailed'])).toBeTruthy()
  fireEvent.click(open)
  await waitFor(() => expect(screen.queryByRole('button', { name: en['capture.open'] })).toBeNull())
  expect(openTask).toHaveBeenNthCalledWith(2, 'current-space', 'task-new', expect.any(AbortSignal))
  expect(source.capture).toHaveBeenCalledTimes(1)
})

it('settles an approval by calling the Inbox port and refreshes the summary', async () => {
  const source = port()
  const decide = vi.fn(async () => ({ ok: true as const, value: { settled: [view().awaiting[0]!.id], failed: [] } }))
  render(<Home port={source} t={makeTranslate(en)} inbox={{ decide, list: vi.fn() }} />)
  fireEvent.click(await screen.findByRole('button', { name: en['today.approve'] }))
  expect(decide).toHaveBeenCalledWith({ ids: [view().awaiting[0]!.id], decision: 'approved' }, expect.any(AbortSignal))
  await waitFor(() => expect(source.getToday).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button', { name: en['today.approve'] })).toBeNull()
})

describe('resident status', () => {
  const states: readonly [string, Partial<HomeResident>][] = [
    ['running', { heartbeat: 'running' }],
    ['idle', { heartbeat: 'idle' }],
    ['warning', { heartbeat: 'warning', warning: 'paused' }],
  ]

  it.each(states)('shows the %s heartbeat state', async (state, patch) => {
    const { container } = await open(port({ getToday: () => Promise.resolve(ok(view({ residents: [resident(patch)] }))) }))
    const mark = container.querySelector(`[data-heartbeat="${state}"]`)
    expect(mark).not.toBeNull()
    if (state === 'running') {
      expect(mark?.querySelector('svg')).toBeNull()
      expect(mark?.querySelector('[data-state="done"]')).not.toBeNull()
    }
    if (patch.warning === undefined) expect(screen.getByText(en[`agents.heartbeat.${state as 'running'}`])).toBeTruthy()
    else expect(screen.getByText(en['agents.warning.paused'])).toBeTruthy()
  })

  it('lists the name and role with a decorative avatar', async () => {
    const { container } = await open(port())
    expect(container.querySelector('[data-kind="agent"][aria-label="Analyst"]')).toBeTruthy()
    expect(screen.getByText('Analyst')).toBeTruthy()
    expect(screen.getByText('Data analyst')).toBeTruthy()
    expect(screen.queryByText(/activations today/)).toBeNull()
  })

  it('tolerates an empty name', async () => {
    await open(port({ getToday: () => Promise.resolve(ok(view({
      residents: [{ id: 'r', name: '', role: 'Scout', state: 'probation', heartbeat: 'idle', activationsToday: 0, budget: { spentUsd: 0 } }],
    }))) }))
    expect(screen.getByText('Scout')).toBeTruthy()
    expect(screen.getByText(en['agents.heartbeat.idle'])).toBeTruthy()
  })

  it('draws the daily budget as a progress bar with its numbers', async () => {
    await open(port())
    const bar = screen.getByRole('progressbar', { name: en['budget.label'] })
    expect(bar.getAttribute('aria-valuenow')).toBe('25')
    const text = `${formatAmount(2.5)}/${formatAmount(10)}`
    expect(bar.getAttribute('aria-valuetext')).toBe(text)
    expect(screen.getByText(text)).toBeTruthy()
    expect((bar.firstElementChild as HTMLElement).style.getPropertyValue('--home-budget')).toBe('25%')
    expect((bar.firstElementChild as HTMLElement).dataset['over']).toBeUndefined()
  })

  it('marks an exhausted budget and a missing cost limit', async () => {
    await open(port({ getToday: () => Promise.resolve(ok(view({ residents: [
      resident({ id: 'a', budget: { limitUsd: 5, spentUsd: 9 }, heartbeat: 'warning', warning: 'budget-exceeded' }),
      resident({ id: 'b', name: 'Tokens', budget: { limitTokens: 12000, spentUsd: 0 } }),
      resident({ id: 'c', name: 'Free', budget: { spentUsd: 1 } }),
    ] }))) }))
    expect((screen.getByRole('progressbar').firstElementChild as HTMLElement).dataset['over']).toBe('true')
    expect(screen.getByText(en['agents.warning.budget-exceeded'])).toBeTruthy()
    expect(screen.getByText(formatAmount(12000))).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en['agents.title'] })).getByText(formatAmount(1))).toBeTruthy()
  })
})

describe('loading and failure', () => {
  it('centers a signed-out failure in the same stage as the first load', async () => {
    const pending = Promise.withResolvers<never>()
    const loading = render(<Home port={port({ getToday: () => pending.promise })} t={makeTranslate(en)} />)
    const stage = loading.getByRole('status').className
    loading.unmount()
    render(<Home port={port({ getToday: () => Promise.resolve(unauthenticated()) })} t={makeTranslate(en)} />)
    const alert = await screen.findByRole('alert')
    expect(alert.parentElement?.className).toBe(stage)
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
    expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Send the report')).toBeTruthy()
    second.resolve(ok(view()))
    await waitFor(() => { expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(false) })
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

describe('column stylesheet', () => {
  const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/home/Home.module.css'), 'utf8')

  it('uses a wide bento layout with responsive cards and token-owned colors', () => {
    expect(stylesheet).toContain('var(--dsx-wide-w)')
    expect(stylesheet).toContain('grid-template-columns: repeat(4, minmax(0, 1fr))')
    expect(stylesheet).toContain('grid-column: span 2')
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })

  it('shows a visible focus ring and keeps the narrow-width rule', () => {
    expect(stylesheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
    expect(stylesheet).toContain('@media (max-width')
  })
})

it('opens compact first use with real step progress and moves the first-task action to quick capture', async () => {
  const setup = { invite: true, folder: false, project: false, agent: false, task: false }
  const scripted = port({ getToday: async () => ok(view({ setup, spaceName: 'First Space' })) })
  render(<Home port={scripted} t={makeTranslate(en)} newTask={vi.fn(async () => true)} />)
  await screen.findByText(en['firstRun.subtitle'])
  const checklist = screen.getByRole('region', { name: en['firstRun.title'] })
  expect(checklist.getAttribute('data-standalone')).toBe('true')
  expect(within(checklist).getByRole('progressbar').getAttribute('value')).toBe('1')
  expect(within(checklist).getByText(en['firstRun.done'])).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: en['capture.label'] })).toBeNull()
  fireEvent.click(within(checklist).getByRole('button', { name: en['firstRun.startStep'].replace('{step}', en['firstRun.step.task']) }))
  const capture = await screen.findByRole('textbox', { name: en['capture.label'] })
  expect(document.activeElement).toBe(capture)
  fireEvent.click(screen.getByRole('button', { name: en['firstRun.show'] }))
  expect(await screen.findByText(en['firstRun.subtitle'])).toBeTruthy()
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
