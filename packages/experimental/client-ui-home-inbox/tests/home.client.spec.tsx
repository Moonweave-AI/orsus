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
import { formatAmount, formatDay, formatDueDay, formatTime } from '../src/home/model.ts'
import type { HomeResident } from '../src/home/types.ts'
import { GENERATED_AT, due, internal, ok, port, resident, unauthenticated, view } from './support.client.ts'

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
  it('shows all three metrics and their observed trends in a populated Space', async () => {
    const active = view({
      awaiting: [], awaitingTotal: 0, due: due([1, 1, 1, 2, 5].map((days, index) => ({
        id: `due-${String(index)}`, title: 'Later', due: new Date(GENERATED_AT + days * 86_400_000).toISOString(), mine: true,
      }))), residents: [resident({ heartbeat: 'idle' })],
      activityTrend: {
        days: [0, 3, 1, 4, 2, 4, 0].map((activations, index) => ({
          dayStart: GENERATED_AT + (index - 6) * 86_400_000, activations,
        })),
        truncated: false,
      },
    })
    render(<Home port={port({ getToday: async () => ok(active) })} t={makeTranslate(en)} />)
    const metrics = await screen.findByLabelText(en['today.metrics'])
    expect([...metrics.querySelectorAll('dt')].map(label => label.textContent)).toEqual([
      en['today.decisions'], en['today.tasks'], en['today.activeAgents'],
    ])
    await waitFor(() => { expect([...metrics.querySelectorAll('dt + dd')].map(value => value.textContent)).toEqual(['0', '5', '0']) })
    expect(within(metrics).getByText(en['today.dueWeek'])).toBeTruthy()
    expect(metrics.querySelectorAll('dd svg')).toHaveLength(3)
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
    const empty = { generatedAt: GENERATED_AT, due: due(), awaiting: [], awaitingTotal: 0, residents: [] }
    await open(port({ getToday: () => Promise.resolve(ok(empty)) }))
    expect(screen.getByText(en['today.empty'])).toBeTruthy()
    expect(screen.queryByLabelText(en['today.metrics'])).toBeNull()
    expect(screen.queryByText(en['today.overdue'])).toBeNull()
    expect(screen.queryByRole('region', { name: en['brief.title'] })).toBeNull()
    expect(screen.getByText(en['agents.empty'])).toBeTruthy()
  })

  it('shows the metrics when finished setup is the only activity', async () => {
    const setup = { invite: false, folder: false, project: false, agent: false, task: true }
    const { brief: _brief, ...rest } = view({ due: due(), awaiting: [], awaitingTotal: 0, residents: [] })
    const data = { ...rest, setup }
    render(<Home port={port({ getToday: async () => ok(data) })} t={makeTranslate(en)} />)
    expect(await screen.findByLabelText(en['today.metrics'])).toBeTruthy()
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

it('keeps first use on Home with real step progress and moves the first-task action to quick capture', async () => {
  const setup = { invite: true, folder: false, project: false, agent: false, task: false }
  const scripted = port({ getToday: async () => ok(view({ setup, spaceName: 'First Space' })) })
  render(<Home port={scripted} t={makeTranslate(en)} newTask={vi.fn(async () => true)} />)
  const checklist = await screen.findByRole('region', { name: en['firstRun.setupSpace'].replace('{space}', 'First Space') })
  expect(within(checklist).getByRole('progressbar').getAttribute('value')).toBe('1')
  expect(within(checklist).getByText(en['firstRun.done'])).toBeTruthy()
  fireEvent.click(within(checklist).getByRole('button', { name: en['firstRun.startStep'].replace('{step}', en['firstRun.step.task']) }))
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: en['capture.label'] }))
})

it('shows a welcome card instead of zero metrics in a blank Space', async () => {
  const { brief: _brief, ...blank } = view({ awaiting: [], awaitingTotal: 0, due: due(), residents: [] })
  await open(port({ getToday: async () => ok(blank) }))
  expect(screen.getByRole('region', { name: en['first.titleBare'] })).toBeTruthy()
  expect(screen.queryByLabelText(en['today.metrics'])).toBeNull()
})

describe('automations', () => {
  const rules = (list: readonly object[]) => ({ list: vi.fn(async () => ok({ rules: list })) })
  const catalog = (list: readonly object[]) => ({ catalog: vi.fn(async () => ok(list)) })
  const scheduled = { id: 's1', title: 'Weekly digest', status: 'active', scheduledAt: new Date(GENERATED_AT + 3_600_000).toISOString(),
    recentDeliveries: [{ deliveredAt: new Date(GENERATED_AT - 1000).toISOString() }] }

  it('counts rules and schedules together and says when each runs', async () => {
    const openPanel = vi.fn()
    const sources = {
      rules: rules([
        { id: 'r0', name: 'Off rule', enabled: false },
        { id: 'r1', name: 'Fresh rule', enabled: true },
        { id: 'r2', name: 'Triage', enabled: true, latest: { startedAt: GENERATED_AT - 1000 }, recentRuns: [{ startedAt: GENERATED_AT - 1000 }] },
      ]),
      schedules: catalog([
        scheduled,
        { ...scheduled, id: 's2', title: 'Paused one', paused: true as const },
        { ...scheduled, id: 's3', title: 'Ended one', status: 'inactive' },
        { id: 's5', title: 'Never delivered', status: 'inactive', scheduledAt: scheduled.scheduledAt },
        { ...scheduled, id: 's4', title: 'Proposed one', reviewRequired: true as const },
      ]),
    }
    render(<Home port={port()} t={makeTranslate(en)} automations={sources as never} openPanel={openPanel} />)
    const card = await screen.findByRole('region', { name: en['automations.title'] })
    const items = within(card).getAllByRole('listitem').map(item => item.textContent)
    expect(items).toHaveLength(4)
    expect(items[0]).toBe('Fresh rule' + en['automations.when.never'])
    expect(items[1]).toContain('Triage' + en['automations.when.ran'].replace(' {time}', ''))
    expect(items[2]).toContain('Weekly digest' + en['automations.when.next'].replace(' {time}', ''))
    expect(items[3]).toBe('Off rule' + en['automations.when.off'])
    const metrics = screen.getByLabelText(en['today.metrics'])
    expect(within(metrics).getByText(en['automations.total'].replace('{count}', '8'))).toBeTruthy()
    fireEvent.click(within(metrics).getByRole('button', { name: en['automations.active'] }))
    fireEvent.click(within(card).getByRole('button', { name: en['automations.open'] }))
    expect(openPanel.mock.calls).toEqual([['schedules'], ['schedules']])
  })

  it('names paused, ended and unapproved schedules', async () => {
    const sources = { schedules: catalog([
      { ...scheduled, id: 's2', title: 'Paused one', paused: true as const },
      { ...scheduled, id: 's3', title: 'Ended one', status: 'inactive' },
      { ...scheduled, id: 's4', title: 'Proposed one', reviewRequired: true as const },
    ]) }
    render(<Home port={port()} t={makeTranslate(en)} automations={sources as never} />)
    const card = await screen.findByRole('region', { name: en['automations.title'] })
    expect(within(card).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Paused one' + en['automations.when.paused'], 'Ended one' + en['automations.when.off'],
      'Proposed one' + en['automations.when.review'],
    ])
  })

  it('shows an empty card for mounted sources with nothing configured', async () => {
    render(<Home port={port()} t={makeTranslate(en)} automations={{ rules: rules([]) } as never} />)
    expect(await screen.findByText(en['automations.empty'])).toBeTruthy()
  })

  it.each([
    ['no source is mounted', {}],
    ['one source refuses', { rules: rules([]), schedules: { catalog: async () => ({ ok: false, error: new Error('no') }) } }],
  ])('hides automation figures when %s', async (_case, sources) => {
    await open(port())
    cleanup()
    render(<Home port={port()} t={makeTranslate(en)} automations={sources as never} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByText(en['automations.title'])).toBeNull()
    expect(screen.queryByText(en['automations.active'])).toBeNull()
  })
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

it('names the Space on the welcome card before anything has happened', async () => {
  const { brief: _brief, ...rest } = view({ due: due(), awaiting: [], awaitingTotal: 0, residents: [], spaceName: 'First Space' })
  render(<Home port={port({ getToday: async () => ok(rest) })} t={makeTranslate(en)} />)
  expect(await screen.findByRole('region', { name: en['first.title'].replace('{space}', 'First Space') })).toBeTruthy()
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

it('shows a date-only deadline as a day and opens the Planner from the task count', async () => {
  const openPanel = vi.fn()
  const dated = view({ due: due([{ id: 'dated', title: 'File the report', due: new Date(GENERATED_AT).toISOString().slice(0, 10) + 'T00:00:00.000Z', mine: true }]) })
  render(<Home port={port({ getToday: async () => ok(dated) })} t={makeTranslate(en)} openPanel={openPanel} />)
  await screen.findByText('File the report')
  const [year, month, day] = new Date(GENERATED_AT).toISOString().slice(0, 10).split('-').map(Number)
  const label = formatDueDay(new Date(year!, month! - 1, day).getTime())
  expect(screen.getByText(en['today.due'].replace('{time}', label))).toBeTruthy()
  fireEvent.click(within(screen.getByLabelText(en['today.metrics'])).getByRole('button', { name: new RegExp(en['today.tasks']) }))
  expect(openPanel).toHaveBeenCalledWith('planner')
})
