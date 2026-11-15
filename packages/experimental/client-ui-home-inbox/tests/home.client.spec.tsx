// @vitest-environment jsdom
/** Home page: one reading column, real port data, empty copy, failures that keep the column, and resident rows. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Home } from '../src/home/Home.tsx'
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

describe('reading', () => {
  it('shows the day, one list of due work and decisions, the brief as prose, and resident rows', async () => {
    const scripted = port()
    await open(scripted)
    expect(scripted.getToday).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(formatDay(GENERATED_AT))
    expect(screen.queryByRole('heading', { name: 'Home' })).toBeNull()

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
    expect(screen.queryByText(en['today.overdue'])).toBeNull()
    expect(screen.getByText(en['brief.empty'])).toBeTruthy()
    expect(screen.getByText(en['agents.empty'])).toBeTruthy()
  })

  it('renders the section labels in Chinese', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { name: zh['brief.title'] })).toBeTruthy()
    expect(screen.getByRole('heading', { name: zh['agents.title'] })).toBeTruthy()
  })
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

  it('lists the name and role without a letter avatar', async () => {
    const { container } = await open(port())
    expect(container.querySelector('[data-kind="agent"]')).toBeNull()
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
    expect(screen.getByText(formatAmount(1))).toBeTruthy()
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
    expect(alert.parentElement?.parentElement?.className).toBe(stage)
  })

  it('centers a spinner and no loading sentence', () => {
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
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.getByRole('article')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(formatDay(GENERATED_AT))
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
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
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

  it('uses rounded rows, a brief surface, and the 76px macOS entry offset', () => {
    const block = (name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? ''
    const row = block('row')
    expect(row).toContain('min-height: 56px')
    expect(row).toContain('padding: 10px 12px')
    expect(row).toContain('border: 0')
    expect(row).toContain('border-radius: var(--dsw-radius-md)')
    const brief = block('brief')
    expect(brief).toContain('padding: 16px 18px')
    expect(brief).toContain('border-radius: var(--dsw-radius-xl)')
    expect(brief).toContain('background: var(--dsw-specific-bubble)')
    expect(block('track')).toContain('width: 120px')
    const column = block('column')
    expect(column).toContain('width: min(720px, 100%)')
    expect(column).toContain('padding-inline: 40px')
    expect(stylesheet).not.toMatch(/repeat\(auto-fill/)
    expect(stylesheet).toContain('.row:hover')
    expect(stylesheet).toContain('background: var(--dsw-alias-interactive-bg-hover)')
    // 28px page inset plus the 48px frame clearance.
    expect(stylesheet).toContain('padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px))')
    expect(block('budget')).toContain('flex-flow: row nowrap')
    expect(block('amount')).toContain('white-space: nowrap')
    expect(block('person')).toContain('grid-template-columns: minmax(0, 1fr) auto auto')
    expect(block('loading')).toContain('place-items: center')
    expect(stylesheet).not.toMatch(/font-weight:\s*(?:[6-9]00|[1-9]\d{3})/)
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })

  it('shows a visible focus ring and keeps the narrow-width rule', () => {
    expect(stylesheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
    expect(stylesheet).toContain('@media (max-width')
  })
})
