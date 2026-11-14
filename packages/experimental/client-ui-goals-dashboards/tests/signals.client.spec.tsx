// @vitest-environment jsdom
/** Signal radar page: loading, rows, filter, failures, stale responses, and untrusted text. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { Signals } from '../src/signals/Signals.tsx'
import { en, zh } from '../src/signals/locales.ts'
import { fail, generic, ok, port, radar, story } from './signals.support.client.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)
const pending = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

describe('rows', () => {
  it('shows a spinner, then one row per story with its components, residents, and proposal', async () => {
    const scripted = port()
    render(<Signals port={scripted} t={t} />)
    expect(screen.getByRole('status', { name: en['loading'] })).toBeTruthy()
    await screen.findByRole('heading', { level: 1, name: en['panel'] })
    expect(scripted.listStories).toHaveBeenCalledWith({}, expect.any(AbortSignal))
    const rows = screen.getAllByRole('row')
    expect(rows).toHaveLength(2)
    const row = within(rows[1]!)
    expect(row.getByText('Competitor ships feature')).toBeTruthy()
    expect(row.getByText('50%')).toBeTruthy()
    expect(row.getByText('Similarity 80%')).toBeTruthy()
    expect(row.getByText('Source credibility 90%')).toBeTruthy()
    expect(row.getByText('Novelty 70%')).toBeTruthy()
    expect(row.getByText('Matched goals: obj-1')).toBeTruthy()
    expect(row.getByText('Launch post · feed:news')).toBeTruthy()
    expect(row.getByText('Analyst (2 duties)')).toBeTruthy()
    expect(row.getByText(en['proposal.pending'])).toBeTruthy()
    expect(row.getByText('Proposal: Adjust plan')).toBeTruthy()
    expect(row.queryByText(en['story.untrusted'])).toBeNull()
    expect(row.getByRole('progressbar', { name: 'Competitor ships feature' }).getAttribute('value')).toBe('0.5')
  })

  it('shows unrouted, proposal-free, untrusted stories without optional parts', async () => {
    const quiet = story({
      id: 'story-2', title: 'Rumor', trust: 'untrusted', routes: [], matched: [], signals: [], proposal: { state: 'none' },
    })
    render(<Signals port={port(() => Promise.resolve(ok(radar({ stories: [quiet] }))))} t={t} />)
    await screen.findByText('Rumor')
    expect(screen.getByText(en['story.untrusted'])).toBeTruthy()
    expect(screen.getByText(en['route.none'])).toBeTruthy()
    expect(screen.getByText(en['proposal.none'])).toBeTruthy()
    expect(screen.queryByText(en['signalsHeading'])).toBeNull()
    expect(screen.queryByText(/Matched goals/)).toBeNull()
  })

  it('renders hostile story text as plain text, never as markup or a link', async () => {
    const hostile = story({ title: '<img src=x onerror=alert(1)>', sources: ['javascript:alert(1)'], signals: [
      { source: 'feed:x', title: '<a href="javascript:alert(1)">go</a>', publishedAt: 1 },
    ] })
    const { container } = render(<Signals port={port(() => Promise.resolve(ok(radar({ stories: [hostile] }))))} t={t} />)
    await screen.findByText('<img src=x onerror=alert(1)>')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
  })

  it('states how many stories were withheld and that the list was cut short', async () => {
    render(<Signals port={port(() => Promise.resolve(ok(radar({ withheld: 3, truncated: true }))))} t={t} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByText('3 more stories are not shown because of their source')).toBeTruthy()
    expect(screen.getByText(en['truncated'])).toBeTruthy()
  })

  it('shows an empty notice and a different one under a filter', async () => {
    const scripted = port(() => Promise.resolve(ok(radar({ stories: [] }))))
    render(<Signals port={scripted} t={t} />)
    await screen.findByText(en['empty'])
    fireEvent.change(screen.getByLabelText(en['filter']), { target: { value: '50' } })
    await screen.findByText(en['emptyFiltered'])
    expect(scripted.listStories).toHaveBeenLastCalledWith({ minRelevance: 0.5 }, expect.any(AbortSignal))
    fireEvent.change(screen.getByLabelText(en['filter']), { target: { value: 'all' } })
    await screen.findByText(en['empty'])
    expect(scripted.listStories).toHaveBeenLastCalledWith({}, expect.any(AbortSignal))
  })

  it('renders Chinese copy and treats an unlisted filter value as all stories', async () => {
    const scripted = port()
    render(<Signals port={scripted} t={makeTranslate(zh)} />)
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(zh['panel'])
    fireEvent.change(screen.getByLabelText(zh['filter']), { target: { value: '75' } })
    await waitFor(() => { expect(scripted.listStories).toHaveBeenLastCalledWith({ minRelevance: 0.75 }, expect.any(AbortSignal)) })
    fireEvent.change(screen.getByLabelText(zh['filter']), { target: { value: 'unlisted' } })
    await waitFor(() => { expect(scripted.listStories).toHaveBeenCalledTimes(3) })
    expect(scripted.listStories).toHaveBeenLastCalledWith({}, expect.any(AbortSignal))
  })
})

describe('failures and requests', () => {
  it.each([
    [fail(new RemoteError('signalsPage/unauthenticated', 'x', { reason: 'r' })), 'error.unauthenticated'],
    [fail(new RemoteError('signalsPage/forbidden', 'x', { reason: 'r' })), 'error.forbidden'],
    [generic(), 'error.generic'],
  ] as const)('reports a failed first load with a retry (%#)', async (result, key) => {
    const scripted = port(() => Promise.resolve(result))
    render(<Signals port={scripted} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en[key])
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    scripted.listStories.mockImplementation(() => Promise.resolve(ok(radar())))
    fireEvent.click(screen.getByRole('button', { name: en['retry'] }))
    await screen.findByRole('heading', { level: 1 })
  })

  it('reports a rejected first load as a generic failure', async () => {
    render(<Signals port={port(() => Promise.reject(new Error('down')))} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('keeps the previous rows and offers a retry when a refresh fails', async () => {
    const scripted = port()
    render(<Signals port={scripted} t={t} />)
    await screen.findByText('Competitor ships feature')
    scripted.listStories.mockImplementation(() => Promise.resolve(fail(new RemoteError('gateway/bad-request', 'x', {}))))
    fireEvent.click(screen.getByRole('button', { name: en['refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.invalid'])
    expect(screen.getByText('Competitor ships feature')).toBeTruthy()
    scripted.listStories.mockImplementation(() => Promise.reject(new Error('down')))
    fireEvent.click(screen.getByRole('button', { name: en['retry'] }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.generic']) })
    scripted.listStories.mockImplementation(() => Promise.resolve(ok(radar())))
    fireEvent.click(screen.getByRole('button', { name: en['retry'] }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it.each(['resolves', 'rejects'] as const)('aborts a superseded request and ignores its late answer that %s', async (late) => {
    type Answer = Awaited<ReturnType<ReturnType<typeof port>['listStories']>>
    const queue: { signal: AbortSignal | undefined; done: ReturnType<typeof pending<Answer>> }[] = []
    const scripted = port((_request, abort) => {
      const done = pending<Answer>()
      queue.push({ signal: abort, done })
      return done.promise
    })
    render(<Signals port={scripted} t={t} />)
    await waitFor(() => { expect(queue).toHaveLength(1) })
    queue[0]!.done.resolve(ok(radar()))
    await screen.findByText('Competitor ships feature')
    fireEvent.click(screen.getByRole('button', { name: en['refresh'] }))
    await waitFor(() => { expect(queue).toHaveLength(2) })
    fireEvent.change(screen.getByLabelText(en['filter']), { target: { value: '25' } })
    await waitFor(() => { expect(queue).toHaveLength(3) })
    expect(queue[1]!.signal!.aborted).toBe(true)
    expect(queue[2]!.signal!.aborted).toBe(false)
    queue[2]!.done.resolve(ok(radar({ stories: [story({ title: 'Newest' })] })))
    await screen.findByText('Newest')
    if (late === 'resolves') queue[1]!.done.resolve(ok(radar({ stories: [story({ title: 'Obsolete' })] })))
    else queue[1]!.done.reject(new Error('late'))
    await Promise.resolve()
    expect(screen.queryByText('Obsolete')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Newest')).toBeTruthy()
  })

  it.each(['resolves', 'rejects'] as const)('ignores an answer that %s after unmount', async (late) => {
    const done = pending<Awaited<ReturnType<ReturnType<typeof port>['listStories']>>>()
    const { unmount } = render(<Signals port={port(() => done.promise)} t={t} />)
    unmount()
    if (late === 'resolves') done.resolve(ok(radar()))
    else done.reject(new Error('late'))
    await Promise.resolve()
    expect(screen.queryByRole('heading')).toBeNull()
  })
})
