// @vitest-environment jsdom
/** Resident profile page: reading, paging facts, fact corrections, and charter drafts. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { ResidentFactView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import { en, zh } from '../src/client/locales.ts'
import type { ResidentProfilePort } from '../src/client/port.ts'
import { ResidentProfile } from '../src/profile/ResidentProfile.tsx'
import { CharterCreator } from '../src/profile/CharterCreator.tsx'
import { FACT_PAGE_SIZE } from '../src/profile/Facts.tsx'
import { formatTime } from '../src/profile/model.ts'
import {
  badRequest, conflict, fact, factGone, forbidden, internal, notFound, ok, port, profile, RESIDENT,
} from './support.client.ts'

const unmappedInternal = en['error.unmapped'].replace('{code}', 'gateway/internal')

afterEach(cleanup)

type Port = ReturnType<typeof port>

async function open(scripted: ResidentProfilePort, locale: typeof en | typeof zh = en, residentId = RESIDENT) {
  const view = render(<ResidentProfile residentId={residentId} port={scripted} t={makeTranslate(locale)} />)
  await screen.findByRole('article')
  return view
}

const showTab = (tab: 'charter' | 'config' | 'duties' | 'autonomy' | 'memory' | 'threads') => {
  fireEvent.click(screen.getByRole('tab', { name: en[`tab.${tab}`] }))
}
const facts = (items: ResidentFactView[], next?: string): ResidentProfilePort['listFacts'] => () => Promise.resolve(ok(next === undefined ? { items } : { items, next }))

describe('profile reading', () => {
  it('shows the charter, duties, autonomy matrix with caps, and threads', async () => {
    await open(port())
    expect(screen.getByRole('heading', { name: 'Analyst' })).toBeTruthy()
    expect(screen.getByText(en['profile.state.active'])).toBeTruthy()
    expect(screen.getByText('Charter revision 3')).toBeTruthy()
    const charter = screen.getByRole('region', { name: en['charter.title'] })
    expect(within(charter).getByText('Data analyst')).toBeTruthy()
    expect(within(charter).getByText('Summarize weekly metrics')).toBeTruthy()
    expect(within(charter).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Weekly report', 'Metric alerts'])

    showTab('duties')
    const duties = screen.getByRole('region', { name: en['duties.title'] })
    expect(within(duties).getByText('duty-daily')).toBeTruthy()
    expect(within(duties).getByText('Routine · Output: Report page · Up to 2 a day')).toBeTruthy()
    expect(within(duties).getByText(en['level.1'])).toBeTruthy()

    showTab('autonomy')
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(9)
    const external = rows.find(row => within(row).queryByText(en['autonomy.class.external-send']) !== null)!
    expect(within(external).getAllByText(en['level.2'])).toHaveLength(2)
    expect(within(external).getByText(en['autonomy.atCap'])).toBeTruthy()
    const read = rows.find(row => within(row).queryByText(en['autonomy.class.read']) !== null)!
    expect(within(read).getByText(en['autonomy.noCap'])).toBeTruthy()
    expect(within(read).queryByText(en['autonomy.atCap'])).toBeNull()

    showTab('threads')
    const threads = screen.getByRole('region', { name: en['threads.title'] })
    expect(within(threads).getByText('main')).toBeTruthy()
    expect(within(threads).getByText('Main · Open')).toBeTruthy()
    expect(within(threads).getByText(`Last active ${formatTime(1_700_000_000_000)}`)).toBeTruthy()
  })

  it('opens the existing main session and hides the action when there is no open main thread', async () => {
    const openSession = vi.fn()
    const scripted = port()
    const view = render(<ResidentProfile residentId={RESIDENT} port={scripted} t={makeTranslate(en)} openSession={openSession} />)
    fireEvent.click(await screen.findByRole('button', { name: en['profile.message'] }))
    expect(openSession).toHaveBeenCalledExactlyOnceWith('sess-1')
    const [main] = profile().threads
    assert(main !== undefined)
    const closed = port({ getProfile: () => Promise.resolve(ok(profile({ threads: [{ ...main, state: 'closed' }] }))) })
    view.rerender(<ResidentProfile residentId={RESIDENT} port={closed} t={makeTranslate(en)} openSession={openSession} />)
    await screen.findByRole('article')
    expect(screen.queryByRole('button', { name: en['profile.message'] })).toBeNull()
  })

  it('updates the pause control from the effective Duty admission response', async () => {
    const setPaused = vi.fn<NonNullable<ResidentProfilePort['setPaused']>>()
      .mockResolvedValueOnce(ok({ paused: true }))
      .mockResolvedValueOnce(ok({ paused: false }))
    await open({
      ...port({ getProfile: () => Promise.resolve(ok(profile({ paused: false, canSetPaused: true }))) }),
      setPaused,
    })
    fireEvent.click(screen.getByRole('button', { name: en['profile.actions'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['profile.pause'] }))
    fireEvent.click(screen.getByRole('tab', { name: en['tab.config'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['profile.resume'] }))
    await screen.findByRole('button', { name: en['profile.pause'] })
    expect(setPaused.mock.calls.map(([request]) => request)).toEqual([
      { residentId: RESIDENT, paused: true }, { residentId: RESIDENT, paused: false },
    ])
  })

  it('shows the saved probation pass as pending until runtime activation succeeds', async () => {
    let state: 'probation' | 'active' = 'probation'
    const retry = vi.fn(async () => {
      state = 'active'
      return true
    })
    const scripted = port({ getProfile: () => Promise.resolve(ok(profile({ state }))) })
    render(<ResidentProfile residentId={RESIDENT} lifecycle="active" port={scripted} t={makeTranslate(en)}
      loadActivation={async () => ({ retry })} />)
    await screen.findByText(en['profile.activationPending'])
    expect(screen.queryByText(en['profile.state.active'])).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: en['profile.activationRetry'] }))
    await screen.findByText(en['profile.state.active'])
    expect(screen.queryByText(en['profile.activationPending'])).toBeNull()
    expect(retry).toHaveBeenCalledOnce()
  })

  it('draws the agent avatar as a rounded square with the name monogram and tolerates an empty name', async () => {
    const { container } = await open(port({ getProfile: () => Promise.resolve(ok(profile({ name: '' }))) }))
    const avatar = container.querySelector('[data-kind="agent"]')!
    expect(avatar.getAttribute('role')).toBe('img')
    expect(avatar.getAttribute('aria-label')).toBe('')
  })

  it('names empty sections instead of leaving them blank', async () => {
    const base = profile()
    await open(port({
      getProfile: () => Promise.resolve(ok(profile({
        charter: { ...base.charter, purpose: '', accountabilities: [] }, duties: [], threads: [],
      }))),
    }))
    expect(within(screen.getByRole('tabpanel', { name: en['tab.charter'] })).getAllByText(en['charter.none'])).toHaveLength(4)
    showTab('duties')
    expect(screen.getByText(en['duties.empty'])).toBeTruthy()
    showTab('threads')
    expect(screen.getByText(en['threads.empty'])).toBeTruthy()
    showTab('memory')
    expect(await screen.findByText(en['facts.empty'])).toBeTruthy()
  })

  it('renders Chinese copy', async () => {
    await open(port(), zh)
    expect(screen.getByRole('region', { name: zh['charter.title'] })).toBeTruthy()
    expect(screen.getByText(zh['profile.state.active'])).toBeTruthy()
  })

  it('shows a loading notice, then a failure with a working retry', async () => {
    const getProfile = vi.fn<ResidentProfilePort['getProfile']>()
      .mockResolvedValueOnce(notFound())
      .mockResolvedValueOnce(ok(profile()))
    render(<ResidentProfile residentId={RESIDENT} port={port({ getProfile })} t={makeTranslate(en)} />)
    expect(screen.getByRole('status').textContent).toBe(en['profile.loading'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.notFound'])
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    await screen.findByRole('article')
    expect(getProfile).toHaveBeenCalledTimes(2)
  })

  it('ignores an answer that arrives after the page unmounts or switches resident', async () => {
    let resolveFirst: (value: ReturnType<typeof ok<ReturnType<typeof profile>>>) => void = () => {}
    const getProfile = vi.fn<ResidentProfilePort['getProfile']>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce(ok(profile({ residentId: 'res-2', name: 'Second' })))
    const scripted = port({ getProfile })
    const t = makeTranslate(en)
    const view = render(<ResidentProfile residentId={RESIDENT} port={scripted} t={t} />)
    view.rerender(<ResidentProfile residentId="res-2" port={scripted} t={t} />)
    await screen.findByRole('heading', { name: 'Second' })
    await act(async () => { resolveFirst(ok(profile({ name: 'First' }))); await Promise.resolve() })
    expect(screen.queryByRole('heading', { name: 'First' })).toBeNull()
    expect(getProfile.mock.calls[0]?.[1]?.aborted).toBe(true)
  })

  it('never draws the previous resident under the new prop, even in the first commit', async () => {
    let seen: string | null = null
    const getProfile = vi.fn<ResidentProfilePort['getProfile']>()
      .mockResolvedValueOnce(ok(profile()))
      .mockImplementationOnce(() => {
        seen = document.body.textContent
        return new Promise(() => {})
      })
    const scripted = port({ getProfile })
    const view = await open(scripted)
    view.rerender(<ResidentProfile residentId="res-2" port={scripted} t={makeTranslate(en)} />)
    expect(seen).toBe(en['profile.loading'])
  })

  it('keeps duplicate accountabilities and offers the matrix as a focusable scroll region', async () => {
    const base = profile()
    await open(port({
      getProfile: () => Promise.resolve(ok(profile({ charter: { ...base.charter, accountabilities: ['Same', 'Same'] } }))),
    }))
    const charter = screen.getByRole('region', { name: en['charter.title'] })
    expect(within(charter).getAllByText('Same')).toHaveLength(2)
    showTab('autonomy')
    const scroll = screen.getByRole('group', { name: en['autonomy.title'] })
    expect(scroll.tabIndex).toBe(0)
    expect(within(scroll).getByRole('table')).toBeTruthy()
  })

  it('does not carry facts or a draft over to another resident', async () => {
    const listFacts = vi.fn(facts([fact('f1')]))
    const getProfile = vi.fn<ResidentProfilePort['getProfile']>()
      .mockResolvedValueOnce(ok(profile()))
      .mockResolvedValueOnce(ok(profile({ residentId: 'res-2' })))
    const scripted = port({ listFacts, getProfile })
    const view = await open(scripted)
    showTab('memory')
    await screen.findByText('Statement f1')
    listFacts.mockImplementation(facts([]))
    view.rerender(<ResidentProfile residentId="res-2" port={scripted} t={makeTranslate(en)} />)
    await screen.findByRole('article')
    showTab('memory')
    await screen.findByText(en['facts.empty'])
    expect(screen.queryByText('Statement f1')).toBeNull()
  })
})

describe('current facts', () => {
  it('requests the first page, shows time, trust, and entities, and tolerates a fact without entities', async () => {
    const listFacts = vi.fn(facts([fact('f1'), fact('f2', { entities: [], trust: 'untrusted' })]))
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText('Statement f1')
    expect(listFacts.mock.calls[0]?.[0]).toEqual({ residentId: RESIDENT, limit: FACT_PAGE_SIZE })
    const first = screen.getByText('Statement f1').closest('li')!
    expect(first.textContent).toContain(`Valid since ${formatTime(1_700_000_000_000)}`)
    expect(first.textContent).toContain('Trust: verified')
    expect(first.textContent).toContain('About: Acme')
    const second = screen.getByText('Statement f2').closest('li')!
    expect(second.textContent).toContain('Trust: untrusted')
    expect(second.textContent).not.toContain('About')
  })

  it('shows a loading notice while the first page is pending', async () => {
    await open(port({ listFacts: () => new Promise(() => {}) }))
    showTab('memory')
    expect(screen.getByText(en['facts.loading'])).toBeTruthy()
    expect(screen.queryByText(en['facts.empty'])).toBeNull()
  })

  it('appends the next page after the cursor and drops the control on the last page', async () => {
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>()
      .mockResolvedValueOnce(ok({ items: [fact('f1')], next: 'f1' }))
      .mockResolvedValueOnce(ok({ items: [fact('f2')] }))
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText('Statement f1')
    fireEvent.click(screen.getByRole('button', { name: en['facts.more'] }))
    await screen.findByText('Statement f2')
    expect(listFacts.mock.calls[1]?.[0]).toEqual({ residentId: RESIDENT, limit: FACT_PAGE_SIZE, after: 'f1' })
    expect(screen.getByText('Statement f1')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['facts.more'] })).toBeNull()
  })

  it('hides the load-more control while a page is loading', async () => {
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>()
      .mockResolvedValueOnce(ok({ items: [fact('f1')], next: 'f1' }))
      .mockReturnValueOnce(new Promise(() => {}))
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText('Statement f1')
    fireEvent.click(screen.getByRole('button', { name: en['facts.more'] }))
    await screen.findByText(en['facts.loading'])
    expect(screen.queryByRole('button', { name: en['facts.more'] })).toBeNull()
  })

  it('keeps loaded facts and shows the failure when a page fails', async () => {
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>()
      .mockResolvedValueOnce(ok({ items: [fact('f1')], next: 'f1' }))
      .mockResolvedValueOnce(forbidden())
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText('Statement f1')
    fireEvent.click(screen.getByRole('button', { name: en['facts.more'] }))
    const alert = await screen.findByText(en['error.forbidden'])
    expect(alert.getAttribute('role')).toBe('alert')
    expect(screen.getByText('Statement f1')).toBeTruthy()
  })

  it('shows the failure instead of the empty notice when the first page fails', async () => {
    await open(port({ listFacts: () => Promise.resolve(internal()) }))
    showTab('memory')
    await screen.findByText(unmappedInternal)
    expect(screen.queryByText(en['facts.empty'])).toBeNull()
  })

  it('retries a failed first page', async () => {
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>()
      .mockResolvedValueOnce(internal())
      .mockResolvedValueOnce(ok({ items: [fact('f1')] }))
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText(unmappedInternal)
    fireEvent.click(screen.getByRole('button', { name: en['facts.retry'] }))
    await screen.findByText('Statement f1')
    expect(listFacts).toHaveBeenCalledTimes(2)
    expect(listFacts.mock.calls[1]?.[0]).toEqual({ residentId: RESIDENT, limit: FACT_PAGE_SIZE })
    expect(screen.queryByRole('button', { name: en['facts.retry'] })).toBeNull()
    expect(screen.queryByText(unmappedInternal)).toBeNull()
  })

  it('retries a failed second page with the same cursor, repeatedly', async () => {
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>()
      .mockResolvedValueOnce(ok({ items: [fact('f1')], next: 'f1' }))
      .mockResolvedValueOnce(internal())
      .mockResolvedValueOnce(internal())
      .mockResolvedValueOnce(ok({ items: [fact('f2')] }))
    await open(port({ listFacts }))
    showTab('memory')
    await screen.findByText('Statement f1')
    fireEvent.click(screen.getByRole('button', { name: en['facts.more'] }))
    await screen.findByText(unmappedInternal)
    fireEvent.click(screen.getByRole('button', { name: en['facts.retry'] }))
    await waitFor(() => { expect(listFacts).toHaveBeenCalledTimes(3) })
    await screen.findByText(unmappedInternal)
    fireEvent.click(screen.getByRole('button', { name: en['facts.retry'] }))
    await screen.findByText('Statement f2')
    expect(listFacts.mock.calls.slice(1).map(call => call[0].after)).toEqual(['f1', 'f1', 'f1'])
    expect(screen.getByText('Statement f1')).toBeTruthy()
  })

  it('ignores a page that arrives after unmount', async () => {
    let resolvePage: (value: Awaited<ReturnType<ResidentProfilePort['listFacts']>>) => void = () => {}
    const listFacts = vi.fn<ResidentProfilePort['listFacts']>(() => new Promise((resolve) => { resolvePage = resolve }))
    const view = await open(port({ listFacts }))
    showTab('memory')
    view.unmount()
    await act(async () => { resolvePage(ok({ items: [fact('late')] })); await Promise.resolve() })
    expect(listFacts.mock.calls[0]?.[1]?.aborted).toBe(true)
  })
})

describe('fact correction', () => {
  async function startCorrection(scripted: Port, statement = 'Statement f1') {
    await open(scripted)
    showTab('memory')
    await screen.findByText(statement)
    fireEvent.click(screen.getByRole('button', { name: en['facts.markWrongFor'].replace('{statement}', statement) }))
    return screen.getByRole('textbox', { name: en['facts.reason'] })
  }

  it('sends the trimmed reason through the controller and removes the expired fact', async () => {
    const scripted = port({ listFacts: facts([fact('f1'), fact('f2')]) })
    const reason = await startCorrection(scripted)
    const confirm = screen.getByRole('button', { name: en['facts.confirm'] })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.change(reason, { target: { value: '   ' } })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.change(reason, { target: { value: '  Outdated figure ' } })
    fireEvent.click(confirm)
    await screen.findByText(en['facts.corrected'])
    expect(scripted.correctFact).toHaveBeenCalledWith({ residentId: RESIDENT, factId: 'f1', reason: 'Outdated figure' })
    expect(screen.queryByText('Statement f1')).toBeNull()
    expect(screen.getByText('Statement f2')).toBeTruthy()
  })

  it('shows a corrected fact as expired at the Host time when the list is read again', async () => {
    const now = 1_700_000_500_000
    const stored = [fact('f1'), fact('f2')]
    const invalidAt = new Map<string, number>()
    const scripted = port({
      listFacts: () => Promise.resolve(ok({ items: stored.filter(item => (invalidAt.get(item.id) ?? Infinity) > now) })),
      correctFact: (request) => { invalidAt.set(request.factId, now); return Promise.resolve(ok({ ok: true })) },
    })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await screen.findByText(en['facts.corrected'])
    expect(invalidAt.get('f1')).toBe(now)
    cleanup()
    await open(scripted)
    showTab('memory')
    await screen.findByText('Statement f2')
    expect(screen.queryByText('Statement f1')).toBeNull()
  })

  it('disables the form while the correction is pending', async () => {
    let finish: (value: ReturnType<typeof ok<{ ok: true }>>) => void = () => {}
    const scripted = port({
      listFacts: facts([fact('f1')]),
      correctFact: () => new Promise((resolve) => { finish = resolve }),
    })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en['facts.cancel'] })).toHaveProperty('disabled', true) })
    expect(screen.getByRole('button', { name: en['facts.confirm'] })).toHaveProperty('disabled', true)
    await act(async () => { finish(ok({ ok: true })); await Promise.resolve() })
    await screen.findByText(en['facts.corrected'])
  })

  it('keeps the fact and shows the failure when the member may not write', async () => {
    const scripted = port({ listFacts: facts([fact('f1')]), correctFact: () => Promise.resolve(forbidden()) })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    const alert = await screen.findByText(en['error.forbidden'])
    expect(alert.getAttribute('role')).toBe('alert')
    expect(screen.getByText('Statement f1')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: en['facts.reason'] })).toBeTruthy()
  })

  it('removes a fact that is no longer current and says so', async () => {
    const scripted = port({ listFacts: facts([fact('f1')]), correctFact: () => Promise.resolve(factGone()) })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await screen.findByText(en['facts.gone'])
    expect(screen.queryByText('Statement f1')).toBeNull()
  })

  it('cancels, restarts with an empty reason, and clears an earlier failure', async () => {
    const scripted = port({ listFacts: facts([fact('f1'), fact('f2')]), correctFact: () => Promise.resolve(forbidden()) })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await screen.findByText(en['error.forbidden'])
    fireEvent.click(screen.getByRole('button', { name: en['facts.cancel'] }))
    expect(screen.queryByRole('textbox', { name: en['facts.reason'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['facts.markWrongFor'].replace('{statement}', 'Statement f2') }))
    expect(screen.getByRole('textbox', { name: en['facts.reason'] })).toHaveProperty('value', '')
    expect(screen.queryByText(en['error.forbidden'])).toBeNull()
    expect(scripted.correctFact).toHaveBeenCalledTimes(1)
  })

  it('moves focus to the reason field, then to the next fact or the notice, and clears the old notice', async () => {
    const scripted = port({ listFacts: facts([fact('f1'), fact('f2')]) })
    const reason = await startCorrection(scripted)
    expect(document.activeElement).toBe(reason)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await screen.findByText(en['facts.corrected'])
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: en['facts.markWrongFor'].replace('{statement}', 'Statement f2') }))
    })
    fireEvent.click(document.activeElement!)
    expect(screen.queryByText(en['facts.corrected'])).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: en['facts.reason'] }), { target: { value: 'Wrong too' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    const notice = await screen.findByRole('status')
    await waitFor(() => { expect(document.activeElement).toBe(notice) })
  })

  it('cancels with Escape and returns focus to the fact button, but not while the correction is pending', async () => {
    let finish: (value: ReturnType<typeof ok<{ ok: true }>>) => void = () => {}
    const scripted = port({
      listFacts: facts([fact('f1')]),
      correctFact: () => new Promise((resolve) => { finish = resolve }),
    })
    const reason = await startCorrection(scripted)
    const markWrong = en['facts.markWrongFor'].replace('{statement}', 'Statement f1')
    fireEvent.keyDown(reason, { key: 'a' })
    expect(screen.getByRole('textbox', { name: en['facts.reason'] })).toBeTruthy()
    fireEvent.keyDown(reason, { key: 'Escape' })
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: markWrong })) })
    expect(screen.queryByRole('textbox', { name: en['facts.reason'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: markWrong }))
    fireEvent.change(screen.getByRole('textbox', { name: en['facts.reason'] }), { target: { value: 'Wrong' } })
    fireEvent.click(screen.getByRole('button', { name: en['facts.confirm'] }))
    await waitFor(() => { expect(screen.getByRole('button', { name: en['facts.cancel'] })).toHaveProperty('disabled', true) })
    fireEvent.keyDown(screen.getByRole('textbox', { name: en['facts.reason'] }), { key: 'Escape' })
    expect(screen.getByRole('textbox', { name: en['facts.reason'] })).toBeTruthy()
    await act(async () => { finish(ok({ ok: true })); await Promise.resolve() })
  })

  it('consumes Escape in the editor so a parent dialog or page does not also close, and skips handled Escape', async () => {
    const scripted = port({ listFacts: facts([fact('f1')]) })
    const outer = vi.fn()
    render(
      <div onKeyDown={outer}><ResidentProfile residentId={RESIDENT} port={scripted} t={makeTranslate(en)} /></div>,
    )
    await screen.findByRole('article')
    showTab('memory')
    await screen.findByText('Statement f1')
    fireEvent.click(screen.getByRole('button', { name: en['facts.markWrongFor'].replace('{statement}', 'Statement f1') }))
    const reason = screen.getByRole('textbox', { name: en['facts.reason'] })
    outer.mockClear()
    expect(fireEvent.keyDown(reason, { key: 'Escape' })).toBe(false)
    expect(outer).not.toHaveBeenCalled()
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: en['facts.reason'] })).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en['facts.markWrongFor'].replace('{statement}', 'Statement f1') }))
    const again = screen.getByRole('textbox', { name: en['facts.reason'] })
    again.addEventListener('keydown', (event) => { event.preventDefault() })
    fireEvent.keyDown(again, { key: 'Escape' })
    expect(screen.getByRole('textbox', { name: en['facts.reason'] })).toBeTruthy()
  })

  it('submits from the keyboard through the form', async () => {
    const scripted = port({ listFacts: facts([fact('f1')]) })
    const reason = await startCorrection(scripted)
    fireEvent.change(reason, { target: { value: 'Wrong' } })
    fireEvent.submit(reason.closest('form')!)
    await screen.findByText(en['facts.corrected'])
  })
})

describe('a charter without a role', () => {
  it('shows no role and starts both native drafts without one', async () => {
    const base = profile()
    const { role: _role, ...charter } = base.charter
    const openDraft = vi.fn()
    render(<ResidentProfile residentId={RESIDENT} t={makeTranslate(en)} openDraft={openDraft}
      port={port({ getProfile: () => Promise.resolve(ok({ ...base, charter })) })} />)
    await screen.findByRole('article')
    expect(screen.queryByText('Data analyst')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['draft.native'] }))
    fireEvent.click(screen.getByRole('button', { name: en['charter.edit'] }))
    const buttons = screen.getAllByRole('button', { name: en['draft.native'] })
    fireEvent.click(buttons.at(-1)!)
    expect(openDraft).toHaveBeenCalledTimes(2)
    for (const [text] of openDraft.mock.calls) expect(text).toContain(`Role: ${en['charter.none']}\n`)
  })
})

describe('charter draft', () => {
  async function edit(scripted: Port) {
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['charter.edit'] }))
  }
  const submit = () => screen.getByRole('button', { name: en['draft.submit'] })
  const reason = () => screen.getByRole('textbox', { name: en['draft.reason'] })

  it('stages and approves the same Host proposal from the native Conversation', async () => {
    const access = new AbortController()
    const current = profile()
    const title = en['draft.creatorTitle'].replace('{name}', current.name)
    const proposed = { ...current.charter, purpose: 'Review release evidence' }
    const result = { proposalId: 'proposal-1', approvalId: 'approval-1', state: 'draft' as const }
    const pendingCharter = { ...result, charter: proposed, reason: 'Audit the release' }
    const base = port()
    base.getProfile.mockResolvedValueOnce(ok(current)).mockResolvedValueOnce(ok({ ...current, pendingCharter }))
    base.draftCharter.mockResolvedValue(ok(result))
    base.getProfile.mockResolvedValue(ok({ ...current, revision: 4, charter: { ...proposed, revision: 4 } }))
    const applyCharterProposal = vi.fn(() => Promise.resolve(ok({ residentId: RESIDENT, revision: 4 })))
    render(<CharterCreator residentId={RESIDENT} accessSignal={access.signal}
      port={{ ...base, applyCharterProposal }} t={makeTranslate(en)} />)
    fireEvent.click(await within(await screen.findByRole('region', { name: title })).findByRole('button', { name: en['charter.edit'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: proposed.purpose } })
    fireEvent.change(reason(), { target: { value: pendingCharter.reason } })
    fireEvent.click(submit())
    expect(base.draftCharter).toHaveBeenCalledWith({
      residentId: RESIDENT, baseRevision: 3, patch: { purpose: proposed.purpose }, reason: pendingCharter.reason,
    }, access.signal)
    const review = within(await screen.findByRole('region', { name: en['draft.review'] }))
    const inline = within(screen.getByRole('region', { name: title }))
    expect(review.getByText(current.charter.purpose)).toBeTruthy()
    expect(review.getByText(proposed.purpose)).toBeTruthy()
    const approve = inline.getByRole('button', { name: en['draft.apply'] })
    vi.useFakeTimers()
    try {
      fireEvent.keyDown(approve, { key: 'Enter' })
      act(() => { vi.advanceTimersByTime(1000) })
    } finally {
      vi.useRealTimers()
    }
    expect(applyCharterProposal).toHaveBeenCalledWith({
      residentId: RESIDENT, proposalId: result.proposalId, approvalId: result.approvalId,
    }, access.signal)
    expect(await screen.findByText('Charter revision 4')).toBeTruthy()
  })

  it('starts unchanged with submission disabled and says nothing changed', async () => {
    await edit(port())
    expect(submit()).toHaveProperty('disabled', true)
    expect(screen.getByText(en['draft.unchanged'])).toBeTruthy()
    fireEvent.change(reason(), { target: { value: 'Because' } })
    expect(submit()).toHaveProperty('disabled', true)
  })

  it('stores a draft of the changed fields against the applied revision and keeps the active charter', async () => {
    const scripted = port({
      draftCharter: async () => ok({ proposalId: 'prop-1', approvalId: 'inbox-1', state: 'draft' }),
    })
    await edit(scripted)
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: 'Summarize daily metrics' } })
    fireEvent.change(screen.getByRole('combobox', { name: en['autonomy.class.read'] }), { target: { value: '1' } })
    expect(submit()).toHaveProperty('disabled', true)
    fireEvent.change(reason(), { target: { value: ' Faster cadence ' } })
    fireEvent.click(submit())
    const saved = await screen.findByText('Draft saved (prop-1), awaiting approval. Charter revision 3 stays in effect.')
    expect(saved.getAttribute('role')).toBe('status')
    const review = within(screen.getByRole('region', { name: en['draft.review'] }))
    expect(review.getByText(profile().charter.purpose)).toBeTruthy()
    expect(review.getByText('Summarize daily metrics')).toBeTruthy()
    expect(scripted.draftCharter).toHaveBeenCalledWith({
      residentId: RESIDENT,
      baseRevision: 3,
      patch: { purpose: 'Summarize daily metrics', autonomy: { ...profile().autonomy, read: 1 } },
      reason: 'Faster cadence',
    })
    expect(screen.getByText('Charter revision 3')).toBeTruthy()
    expect(reason()).toHaveProperty('value', '')
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.accountabilities'] }), { target: { value: 'One' } })
    expect(screen.queryByText(/Draft saved/)).toBeNull()
  })

  it('blocks a duplicate submit until a charter field changes again', async () => {
    const scripted = port()
    await edit(scripted)
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: 'Changed' } })
    fireEvent.change(reason(), { target: { value: 'Because' } })
    fireEvent.click(submit())
    await screen.findByText(/Draft saved/)
    fireEvent.change(reason(), { target: { value: 'Again' } })
    expect(screen.getByText(/Draft saved/)).toBeTruthy()
    expect(submit()).toHaveProperty('disabled', true)
    fireEvent.submit(reason().closest('form')!)
    expect(scripted.draftCharter).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: 'Changed again' } })
    expect(submit()).toHaveProperty('disabled', false)
  })

  it('reopens the saved charter from the Host after closing the editor', async () => {
    const current = profile()
    const saved = { proposalId: 'proposal-1', approvalId: 'approval-1', state: 'draft' as const }
    const pendingCharter = {
      ...saved, reason: 'Change review cadence', charter: { ...current.charter, purpose: 'Review daily metrics' },
    }
    const base = port({ draftCharter: () => Promise.resolve(ok(saved)) })
    base.getProfile.mockResolvedValueOnce(ok(current)).mockResolvedValue(ok({ ...current, pendingCharter }))
    const scripted = {
      ...base,
      applyCharterProposal: vi.fn(() => Promise.resolve(ok({ residentId: RESIDENT, revision: 4 }))),
    }
    await edit(scripted)
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: pendingCharter.charter.purpose } })
    fireEvent.change(reason(), { target: { value: pendingCharter.reason } })
    fireEvent.click(submit())
    await screen.findByRole('button', { name: en['draft.apply'] })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['facts.cancel'] }))
    await screen.findByText(en['draft.pending'])
    expect(base.getProfile).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Charter revision 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['charter.edit'] }))
    expect(screen.getByRole('textbox', { name: en['draft.purpose'] })).toHaveProperty('value', pendingCharter.charter.purpose)
    expect(screen.getByRole('button', { name: en['draft.apply'] })).toBeTruthy()
  })

  it('offers only levels up to each category cap', async () => {
    await edit(port())
    const spend = screen.getByRole('combobox', { name: en['autonomy.class.spend'] })
    expect(within(spend).getAllByRole('option').map(option => option.textContent)).toEqual([en['level.0'], en['level.1'], en['level.2']])
    const read = screen.getByRole('combobox', { name: en['autonomy.class.read'] })
    expect(within(read).getAllByRole('option')).toHaveLength(5)
  })

  it('drafts a daily budget change without modifying the active limit', async () => {
    const scripted = port()
    await edit(scripted)
    fireEvent.change(screen.getByRole('spinbutton', { name: en['draft.costLimit'] }), { target: { value: '12' } })
    fireEvent.change(reason(), { target: { value: 'More routine work' } })
    fireEvent.click(submit())
    await screen.findByText(/Draft saved/)
    expect(scripted.draftCharter).toHaveBeenCalledWith(expect.objectContaining({
      patch: expect.objectContaining({ budget: expect.objectContaining({ dailyCostLimitUsd: 12 }) }),
    }))
    expect(screen.queryByText('USD 12')).toBeNull()
  })

  it('reports a stale base revision and does not claim a saved draft', async () => {
    await edit(port({ draftCharter: () => Promise.resolve(conflict()) }))
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: 'Changed' } })
    fireEvent.change(reason(), { target: { value: 'Because' } })
    fireEvent.click(submit())
    expect((await screen.findByRole('alert')).textContent).toContain('The charter is now at revision 4. Reload and submit again.')
    expect(screen.queryByText(/Draft saved/)).toBeNull()
  })

  it('shows the controller refusal and clears it on the next attempt', async () => {
    const draftCharter = vi.fn<ResidentProfilePort['draftCharter']>().mockResolvedValueOnce(badRequest()).mockResolvedValueOnce(ok({ proposalId: 'p', state: 'draft' }))
    await edit(port({ draftCharter }))
    fireEvent.change(screen.getByRole('textbox', { name: en['draft.purpose'] }), { target: { value: 'Changed' } })
    fireEvent.change(reason(), { target: { value: 'Because' } })
    fireEvent.click(submit())
    expect((await screen.findByRole('alert')).textContent).toBe('The request was refused: reason too long')
    fireEvent.submit(reason().closest('form')!)
    await screen.findByText(/Draft saved/)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a submit while nothing changed', async () => {
    const scripted = port()
    await edit(scripted)
    fireEvent.submit(reason().closest('form')!)
    expect(scripted.draftCharter).not.toHaveBeenCalled()
  })
})

describe('narrow layouts', () => {
  it('keeps the full resident name as a title and ships a narrow-width rule', async () => {
    await open(port())
    expect(screen.getByRole('heading', { name: 'Analyst', level: 1 })).toBeTruthy()
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/profile/ResidentProfile.module.css'), 'utf8')
    expect(sheet).toContain('@media (max-width: 520px)')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline/)
  })
})
