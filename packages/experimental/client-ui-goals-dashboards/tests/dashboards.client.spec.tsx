// @vitest-environment jsdom
/** Dashboard reading, reload retention, creation, and obsolete requests. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate, registerDomSnapshotSerializer } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { DashboardCard, Dashboards } from '../src/dashboards/Dashboards.tsx'
import { en, zh } from '../src/dashboards/locales.ts'
import { port, summary, view } from './support.client.ts'

registerDomSnapshotSerializer()
afterEach(cleanup)

async function openDashboard(name = 'Operations'): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name }))
}

function openCreate(): void {
  const back = screen.queryByRole('button', { name: en.panel })
  if (back !== null) fireEvent.click(back)
  fireEvent.click(screen.getByRole('button', { name: en.new }))
}

const failure = () => ({ ok: false as const, error: new RemoteError('gateway/internal', 'private stack', {}) })

describe('dashboard reading', () => {
  it.each([en, zh])('shows every card kind in the active locale', async (dictionary) => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(dictionary)} />)
    await screen.findByRole('heading', { level: 1, name: dictionary.panel })
    await openDashboard()
    expect(await screen.findByText('Open tasks')).toBeDefined()
    expect(screen.getAllByText(dictionary.metricMissing).length).toBeGreaterThan(1)
    expect(screen.getAllByText(dictionary.unavailable).length).toBeGreaterThan(0)
    expect(screen.getAllByText(dictionary.unassigned).length).toBeGreaterThan(1)
    expect(screen.getAllByText(dictionary.denied).length).toBeGreaterThan(1)
    expect(screen.getAllByText(dictionary.missing).length).toBeGreaterThan(1)
    expect(screen.getByText('Shown page')).toBeDefined()
    expect(screen.getAllByText('custom').length).toBeGreaterThan(1)
    expect(screen.queryByText('private stack')).toBeNull()
    expect(screen.queryByText('Secret')).toBeNull()
  })

  it('renders card and story titles as plain text', () => {
    const title = '<img src=x onerror=alert(1)> javascript:alert(2)'
    const storyTitle = '<svg onload=alert(3)>Story</svg>'
    const rendered = render(<DashboardCard card={{
      kind: 'signal-radar', id: 'radar', title, status: 'ok', truncated: false,
      stories: [{ id: 'story', title: storyTitle, relevance: 1, cosine: 1, credibility: 1, novelty: 1, routedResidents: [] }],
    }} t={makeTranslate(en)} />)
    expect(screen.getByText(title)).toBeDefined()
    expect(screen.getByText(storyTitle)).toBeDefined()
    expect(rendered.container.querySelector('img, svg, a, [onerror], [onload]')).toBeNull()
  })

  it('formats a Chinese summary byline and omits the name of a former member', () => {
    const generatedAt = '2026-01-02T03:04:05.006Z'
    const summary = { kind: 'agent-summary' as const, id: 'summary', title: 'Summary', body: 'Body',
      authorId: 'opaque-author', generatedAt, sources: [] }
    const t = makeTranslate(zh)
    const rendered = render(<DashboardCard card={{ ...summary, authorName: 'Ada' }} t={t} />)
    expect(screen.getByText('作者 Ada')).toBeDefined()
    const timestamp = rendered.container.querySelector('time')
    expect(timestamp?.dateTime).toBe(generatedAt)
    expect(timestamp?.textContent).toBe(new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      timeZone: 'UTC', timeZoneName: 'short',
    }).format(new Date(generatedAt)))
    rendered.rerender(<DashboardCard card={summary} t={t} />)
    expect(screen.queryByText('作者 Ada')).toBeNull()
    expect(screen.queryByText(/opaque-author/)).toBeNull()
  })

  it('shows an empty list and creates a dashboard from a trimmed title', async () => {
    const scripted = port()
    scripted.list.mockResolvedValueOnce({ ok: true, value: [] })
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await screen.findByText(en.empty)
    openCreate()
    const create = screen.getByRole('button', { name: en.create })
    expect(create.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText(en.newTitle), { target: { value: '  Ops  ' } })
    expect(create.hasAttribute('disabled')).toBe(false)
    const created = summary('created', 'Ops')
    scripted.create.mockResolvedValueOnce({ ok: true, value: created })
    scripted.list.mockResolvedValueOnce({ ok: true, value: [created] })
    scripted.get.mockResolvedValueOnce({ ok: true, value: view(created) })
    fireEvent.click(create)
    await screen.findByText('Open tasks')
    expect(scripted.create).toHaveBeenCalledWith({ title: 'Ops' }, expect.any(AbortSignal))
  })

  it('switches the selected dashboard', async () => {
    const scripted = port()
    const first = summary('one', 'One')
    const second = summary('two', 'Two')
    scripted.list.mockResolvedValue({ ok: true, value: [first, second] })
    scripted.get.mockImplementation(async request => ({
      ok: true, value: view(summary(request.pageId, request.pageId === 'two' ? 'Two' : 'One')),
    }))
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard('One')
    await screen.findByRole('heading', { level: 1, name: 'One' })
    fireEvent.click(screen.getByRole('button', { name: en.panel }))
    await openDashboard('Two')
    await screen.findByRole('heading', { level: 1, name: 'Two' })
    await waitFor(() => { expect(scripted.get).toHaveBeenCalledWith({ pageId: 'two' }, expect.any(AbortSignal)) })
  })

  it('keeps loaded content on a generic failure and recovers through retry', async () => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard()
    await screen.findByText('Open tasks')
    scripted.list.mockResolvedValueOnce(failure())
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.transport'])
    expect(screen.getByText('Open tasks')).toBeDefined()
    scripted.list.mockRejectedValueOnce(new Error('private stack'))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByText('private stack')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it.each(['dashboard/unauthenticated', 'dashboard/forbidden'] as const)('withdraws the page after %s', async (code) => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard()
    await screen.findByText('Open tasks')
    scripted.list.mockResolvedValueOnce({ ok: false, error: new RemoteError(code, 'private text', { reason: 'x' }) })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await screen.findByRole('alert')
    expect(screen.queryByText('Open tasks')).toBeNull()
    expect(screen.queryByText('private text')).toBeNull()
  })

  it('centers the initial spinner and retries a failed first load', async () => {
    const scripted = port()
    const pending = Promise.withResolvers<RemoteResult<readonly ReturnType<typeof summary>[]>>()
    scripted.list.mockReturnValueOnce(pending.promise)
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe(en.loading)
    await act(async () => { pending.resolve(failure()) })
    expect(screen.queryByText('Open tasks')).toBeNull()
    const retry = Promise.withResolvers<RemoteResult<readonly ReturnType<typeof summary>[]>>()
    scripted.list.mockReturnValueOnce(retry.promise)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(screen.getByRole('button', { name: en.retry }).hasAttribute('disabled')).toBe(true)
    await act(async () => { retry.resolve({ ok: true, value: [summary()] }) })
    await openDashboard()
    expect(await screen.findByText('Open tasks')).toBeDefined()
  })

  it('reports a first-load transport failure without its text', async () => {
    const scripted = port()
    scripted.list.mockRejectedValueOnce(new Error('private stack'))
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.transport'])
    expect(screen.queryByText('private stack')).toBeNull()
  })

  it.each(['success', 'failure', 'rejection'] as const)('ignores an obsolete %s after the port changes', async (outcome) => {
    const old = port()
    const pending = Promise.withResolvers<RemoteResult<readonly ReturnType<typeof summary>[]>>()
    old.list.mockReturnValueOnce(pending.promise)
    const rendered = render(<Dashboards port={old} t={makeTranslate(en)} />)
    const active = old.list.mock.calls[0]![0]!
    const current = port()
    rendered.rerender(<Dashboards port={current} t={makeTranslate(en)} />)
    await openDashboard()
    await screen.findByText('Open tasks')
    expect(active.aborted).toBe(true)
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ok: true, value: [] })
      else if (outcome === 'failure') pending.resolve(failure())
      else pending.reject(new Error('obsolete'))
    })
    expect(screen.getByText('Open tasks')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
    rendered.unmount()
    expect(current.list.mock.calls[0]![0]!.aborted).toBe(true)
  })

  it('preserves the existing view while a reload is pending', async () => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard()
    await screen.findByText('Open tasks')
    const pending = Promise.withResolvers<RemoteResult<readonly ReturnType<typeof summary>[]>>()
    scripted.list.mockReturnValueOnce(pending.promise)
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(screen.getByText('Open tasks')).toBeDefined()
    expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(true)
    await act(async () => { pending.resolve({ ok: true, value: [summary()] }) })
    expect(screen.getByText('Open tasks')).toBeDefined()
  })

  it('ignores an empty title and a submit while a reload is busy', async () => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await screen.findByRole('button', { name: 'Operations' })
    const refresh = screen.getByRole('button', { name: en.refresh })
    openCreate()
    const form = screen.getByLabelText(en.newTitle).closest('form')
    if (form === null) throw new Error('missing create form')
    fireEvent.submit(form)
    fireEvent.change(screen.getByLabelText(en.newTitle), { target: { value: '   ' } })
    fireEvent.submit(form)
    expect(scripted.create).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(en.newTitle), { target: { value: 'Ops' } })
    const pending = Promise.withResolvers<RemoteResult<readonly ReturnType<typeof summary>[]>>()
    scripted.list.mockReturnValueOnce(pending.promise)
    fireEvent.click(refresh)
    await waitFor(() => { expect(refresh.hasAttribute('disabled')).toBe(true) })
    fireEvent.submit(form)
    expect(scripted.create).not.toHaveBeenCalled()
    await act(async () => { pending.resolve({ ok: true, value: [summary()] }) })
  })

  it('keeps the list when either creation or a dashboard read fails', async () => {
    const scripted = port()
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await screen.findByRole('button', { name: 'Operations' })
    openCreate()
    fireEvent.change(screen.getByLabelText(en.newTitle), { target: { value: 'Ops' } })
    scripted.create.mockResolvedValueOnce({ ok: false, error: new RemoteError('dashboard/refused', 'private', { reason: 'write' }) })
    fireEvent.click(screen.getByRole('button', { name: en.create }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.refused'])
    fireEvent.click((await screen.findAllByRole('button', { name: en.cancel }))[0]!)
    scripted.get.mockResolvedValueOnce({ ok: false, error: new RemoteError('dashboard/not-found', 'private', { reason: 'read' }) })
    await openDashboard()
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.notFound'])
    expect(screen.getByRole('button', { name: 'Operations' })).toBeDefined()
    expect(screen.queryByText('private')).toBeNull()
  })

  it('returns to the list when the selected dashboard disappears', async () => {
    const scripted = port()
    const first = summary('one', 'One')
    const second = summary('two', 'Two')
    scripted.list.mockResolvedValue({ ok: true, value: [first, second] })
    scripted.get.mockImplementation(async request => ({ ok: true, value: view(request.pageId === 'one' ? first : second) }))
    render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard('Two')
    await screen.findByRole('heading', { level: 1, name: 'Two' })
    scripted.list.mockResolvedValue({ ok: true, value: [first] })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await screen.findByRole('button', { name: 'One' })
    expect(screen.queryByRole('button', { name: 'Two' })).toBeNull()
  })

  it('drops a create and a read that finish after the port changes', async () => {
    const old = port()
    const reading = Promise.withResolvers<RemoteResult<ReturnType<typeof view>>>()
    old.get.mockReturnValueOnce(reading.promise)
    const rendered = render(<Dashboards port={old} t={makeTranslate(en)} />)
    await openDashboard()
    await waitFor(() => { expect(old.get).toHaveBeenCalled() })
    const current = port()
    rendered.rerender(<Dashboards port={current} t={makeTranslate(en)} />)
    await screen.findByText('Open tasks')
    await act(async () => { reading.resolve({ ok: true, value: view(summary('stale', 'Stale read')) }) })
    expect(screen.queryByRole('button', { name: 'Stale read' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.panel }))
    await screen.findByRole('button', { name: 'Operations' })
    openCreate()
    fireEvent.change(screen.getByLabelText(en.newTitle), { target: { value: 'Ops' } })
    const creating = Promise.withResolvers<RemoteResult<ReturnType<typeof summary>>>()
    current.create.mockReturnValueOnce(creating.promise)
    fireEvent.click(screen.getByRole('button', { name: en.create }))
    await waitFor(() => { expect(current.create).toHaveBeenCalled() })
    const replacement = port()
    rendered.rerender(<Dashboards port={replacement} t={makeTranslate(en)} />)
    await screen.findByRole('button', { name: 'Operations' })
    await act(async () => { creating.resolve({ ok: true, value: summary('stale', 'Stale created') }) })
    expect(screen.queryByRole('button', { name: 'Stale created' })).toBeNull()
    expect(replacement.get).not.toHaveBeenCalledWith({ pageId: 'stale' }, expect.any(AbortSignal))
  })

  it('records the card layout', async () => {
    const scripted = port()
    const rendered = render(<Dashboards port={scripted} t={makeTranslate(en)} />)
    await openDashboard()
    await screen.findByText('Open tasks')
    expect(rendered.asFragment()).toMatchSnapshot()
  })

  it('explains an empty history and draws only observed samples when present', () => {
    const chart = { kind: 'line', id: 'history', title: 'History', source: 'goal-history', status: 'ok', truncated: false } as const
    const t = makeTranslate(en)
    const rendered = render(<DashboardCard card={{ ...chart, points: [] }} t={t} />)
    expect(screen.getByText(en['chart.historyEmpty'])).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    rendered.rerender(<DashboardCard card={{ ...chart, points: [
      { label: 'First', at: 10_000, value: 30 },
      { label: 'Second', at: 20_000, value: 60 },
    ] }} t={t} />)
    expect(screen.getByRole('img')).toBeTruthy()
    expect(screen.getByText('2 samples · Latest 60% of current targets')).toBeTruthy()
  })

  it('rejects an unknown card kind', () => {
    expect(() => render(<DashboardCard card={{ kind: 'nope' } as never} t={makeTranslate(en)} />)).toThrow()
  })

  it('keeps wrapping, focus, hover, grid, and platform inset rules', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/dashboards/Dashboards.module.css'), 'utf8')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).toContain('minmax(min(100%, 285px), 1fr)')
    expect(css).toContain('.dashboardTile:focus-visible')
    expect(css).toContain('@media (hover: hover)')
    expect(css).toContain("[data-platform='darwin']")
    expect(css).toContain('var(--dsh-frame-top-clearance, 0px)')
    expect(css).not.toContain('font-weight: 700')
  })
})
