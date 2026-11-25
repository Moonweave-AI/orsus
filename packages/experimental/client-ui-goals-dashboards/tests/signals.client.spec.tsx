// @vitest-environment jsdom
/** Signal radar page: loading, rows, filter, failures, stale responses, and untrusted text. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { Signals } from '../src/signals/Signals.tsx'
import { en, zh } from '../src/signals/locales.ts'
import type { SignalsPort } from '../src/signals/port.ts'
import type { SignalsDispatchView } from '../src/signals/types.ts'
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

describe('story actions', () => {
  it('passes the selected project and owner to the authenticated task conversion', async () => {
    const triage = vi.fn(async () => ok({ taskId: 'task-1' }))
    const destinations = vi.fn(async () => ok({
      projects: [{ id: 'project-1', label: 'Research' }], owners: [{ id: 'person-1', label: 'Ada' }],
      agents: [], goals: [],
    }))
    render(<Signals port={{ ...port(), triage, destinations }} t={t} />)
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Competitor ships feature' }))
    const sheet = screen.getByRole('dialog', { name: 'Competitor ships feature' })
    fireEvent.change(await within(sheet).findByRole('combobox', { name: en['triage.project'] }), { target: { value: 'project-1' } })
    fireEvent.change(within(sheet).getByRole('combobox', { name: en['triage.owner'] }), { target: { value: 'person-1' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['task.create'] }))
    await screen.findByText(en['triage.done.task'])
    expect(triage).toHaveBeenCalledWith({
      kind: 'task', storyId: 'story-1', projectId: 'project-1', ownerId: 'person-1',
    }, expect.any(AbortSignal))
  })

  it('keeps task, agent, and goal selections available without switching modes', async () => {
    const triage = vi.fn(async () => ok({ taskId: 'task-1' }))
    const destinations = vi.fn(async () => ok({
      projects: [{ id: 'project', label: 'Research' }], owners: [{ id: 'owner', label: 'Ada' }],
      agents: [{ id: 'agent', label: 'Planner' }], goals: [{ id: 'goal', label: 'Ship' }],
    }))
    render(<Signals port={{ ...port(), triage, destinations }} t={t} />)
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Competitor ships feature' }))
    const sheet = within(screen.getByRole('dialog', { name: 'Competitor ships feature' }))
    const project = await sheet.findByRole('combobox', { name: en['triage.project'] })
    fireEvent.change(project, { target: { value: 'project' } })
    fireEvent.change(sheet.getByRole('combobox', { name: en['triage.agentLabel'] }), { target: { value: 'agent' } })
    fireEvent.change(sheet.getByRole('combobox', { name: en['triage.goal'] }), { target: { value: 'goal' } })
    expect(project).toHaveProperty('value', 'project')
    expect(sheet.getByRole('button', { name: en['task.create'] })).toHaveProperty('disabled', true)
    fireEvent.click(sheet.getByRole('button', { name: en['triage.ignore'] }))
    expect(sheet.getByRole('status').textContent).toBe(en['triage.ignoreHint'])
    fireEvent.click(sheet.getByRole('button', { name: en['triage.cancelIgnore'] }))
    expect(sheet.getByRole('combobox', { name: en['triage.goal'] })).toHaveProperty('value', 'goal')
    expect(triage).not.toHaveBeenCalled()
    fireEvent.click(sheet.getByRole('button', { name: en['triage.risk'] }))
    await screen.findByText(en['triage.done.risk'])
    expect(triage).toHaveBeenCalledWith({ kind: 'risk', storyId: 'story-1', goalId: 'goal' }, expect.any(AbortSignal))
  })

  it('refreshes dispatch receipts, reports model failure separately, and offers another recipient', async () => {
    let refreshDispatches: (() => void) | undefined
    const subscribeDispatches = (refresh: () => void) => {
      refreshDispatches = refresh
      return () => { refreshDispatches = undefined }
    }
    const first: SignalsDispatchView = { id: 'receipt', agentId: 'first', agentLabel: 'Planner', state: 'starting' }
    let dispatch: SignalsDispatchView = first
    const scripted = port(async () => ok(radar({ stories: [story({ dispatches: [dispatch] })] })))
    const triage = vi.fn(async () => ok({ taskId: 'task-2' }))
    const destinations = vi.fn(async () => ok({ projects: [], owners: [], goals: [],
      agents: [{ id: 'first', label: 'Planner' }, { id: 'second', label: 'Analyst' }],
    }))
    render(<Signals port={{ ...scripted, triage, destinations }} t={t} subscribeDispatches={subscribeDispatches} />)
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Competitor ships feature' }))
    const sheet = screen.getByRole('dialog', { name: 'Competitor ships feature' })
    expect(within(sheet).getByText(en['dispatch.state.starting'])).toBeTruthy()
    dispatch = { ...first, state: 'sent', execution: { phase: 'failed', failureCode: 'CONTEXT_WINDOW_EXCEEDED' } }
    act(() => { refreshDispatches?.() })
    expect(await within(sheet).findByText(en['dispatch.state.sent'])).toBeTruthy()
    expect(within(sheet).getByText(/Run failed.*CONTEXT_WINDOW_EXCEEDED/)).toBeTruthy()

    const select = await within(sheet).findByRole('combobox', { name: en['triage.agentLabel'] })
    expect(within(select).queryByRole('option', { name: 'Planner' })).toBeNull()
    fireEvent.change(select, { target: { value: 'second' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['triage.agent'] }))
    await screen.findByText(en['triage.done.agent'])
    expect(triage).toHaveBeenCalledWith({ kind: 'agent', storyId: 'story-1', agentId: 'second' }, expect.any(AbortSignal))
  })
})

describe('source management', () => {
  it('opens a persisted linked task using the Space and page identities returned by the radar', async () => {
    const task = { spaceId: 'converted-task-space', pageId: 'canonical-page' }
    const linked = story({ task })
    const openTask = vi.fn<NonNullable<Parameters<typeof Signals>[0]['openTask']>>()
      .mockRejectedValueOnce(new Error('Task no longer readable'))
    const navigation = pending<boolean>()
    openTask.mockReturnValueOnce(navigation.promise)
    render(<Signals port={port(async () => ok(radar({ stories: [linked] })))} t={t} openTask={openTask} />)
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: linked.title }))
    const sheet = screen.getByRole('dialog', { name: linked.title })
    const button = within(sheet).getByRole('button', { name: en['task.open'] })

    fireEvent.click(button)
    expect((await within(sheet).findByRole('alert')).textContent).toBe(en['task.unavailable'])
    expect(button.hasAttribute('disabled')).toBe(false)
    fireEvent.click(button)
    expect(openTask).toHaveBeenLastCalledWith(task, linked.title, expect.any(AbortSignal))
    expect(button.hasAttribute('disabled')).toBe(true)

    await act(async () => { navigation.resolve(true) })
    expect(screen.queryByRole('dialog', { name: linked.title })).toBeNull()
  })

  it('cancels a linked task navigation when the story sheet closes', async () => {
    const linked = story({ task: { spaceId: 'space-1', pageId: 'page-1' } })
    const openTask = vi.fn<NonNullable<Parameters<typeof Signals>[0]['openTask']>>()
    const navigation = pending<boolean>()
    openTask.mockReturnValueOnce(navigation.promise)
    render(<Signals port={port(async () => ok(radar({ stories: [linked] })))} t={t} openTask={openTask} />)
    const table = await screen.findByRole('table')
    const row = within(table).getByRole('button', { name: linked.title })
    fireEvent.click(row)
    const sheet = screen.getByRole('dialog', { name: linked.title })
    fireEvent.click(within(sheet).getByRole('button', { name: en['task.open'] }))
    const signal = openTask.mock.calls[0]?.[2]
    fireEvent.click(within(sheet).getByRole('button', { name: en.cancel }))
    expect(signal?.aborted).toBe(true)

    fireEvent.click(row)
    await act(async () => { navigation.resolve(true) })
    expect(screen.getByRole('dialog', { name: linked.title })).toBeTruthy()
  })

  it('loads once through a volatile Remote proxy and permits muting the newly added source', async () => {
    type ListAnswer = Awaited<ReturnType<NonNullable<SignalsPort['listSources']>>>
    type AddAnswer = Awaited<ReturnType<NonNullable<SignalsPort['addSource']>>>
    const reads: ReturnType<typeof pending<ListAnswer>>[] = []
    const listSources = vi.fn<NonNullable<SignalsPort['listSources']>>(() => {
      const read = pending<ListAnswer>()
      reads.push(read)
      return read.promise
    })
    const added = pending<AddAnswer>()
    const addSource = vi.fn<NonNullable<SignalsPort['addSource']>>(() => added.promise)
    const entry = { id: 'feed:engineering', muted: false, custom: true }
    const setSourceMuted = vi.fn<NonNullable<SignalsPort['setSourceMuted']>>(async () => ok({ ...entry, muted: true }))
    const remote = new Proxy<SignalsPort>({ ...port(), listSources, addSource, setSourceMuted }, {
      get(target, key, receiver) {
        const method: unknown = Reflect.get(target, key, receiver)
        return typeof method === 'function' ? (...args: unknown[]) => Reflect.apply(method, target, args) : method
      },
    })
    expect(remote.listSources).not.toBe(remote.listSources)
    const view = render(<Signals port={remote} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['source.manage'] }))
    const sheet = screen.getByRole('dialog', { name: en['source.manage'] })
    const field = within(sheet).getByRole('textbox', { name: en['source.id'] })
    expect(reads).toHaveLength(1)
    await act(async () => { reads[0]?.resolve(ok([])) })
    expect(within(sheet).getByText(en['source.empty'])).toBeTruthy()
    fireEvent.change(field, { target: { value: entry.id } })
    expect(reads).toHaveLength(1)

    const add = within(sheet).getByRole('button', { name: en['source.add'] })
    fireEvent.click(add)
    expect(add).toHaveProperty('disabled', true)
    view.rerender(<Signals port={remote} t={t} />)
    expect(addSource.mock.calls[0]?.[1]?.aborted).toBe(false)
    expect(reads).toHaveLength(1)
    await act(async () => { added.resolve(ok(entry)) })
    expect(reads).toHaveLength(2)
    await act(async () => { reads[1]?.resolve(ok([entry])) })

    const mute = within(sheet).getByRole('switch', { name: en['source.mute'] })
    expect(mute).toHaveProperty('disabled', false)
    fireEvent.click(mute)
    await waitFor(() => { expect(reads).toHaveLength(3) })
    expect(setSourceMuted).toHaveBeenCalledExactlyOnceWith({ sourceId: entry.id, muted: true }, expect.any(AbortSignal))
    expect(setSourceMuted.mock.calls[0]?.[1]?.aborted).toBe(false)
    await act(async () => { reads[2]?.resolve(ok([{ ...entry, muted: true }])) })
    expect(within(sheet).getByRole('switch', { name: en['source.unmute'] })).toHaveProperty('disabled', false)
  })

  it('aborts a pending source write when the sheet closes and allows a fresh write after reopening', async () => {
    type AddAnswer = Awaited<ReturnType<NonNullable<SignalsPort['addSource']>>>
    const added = pending<AddAnswer>()
    const addSource = vi.fn<NonNullable<SignalsPort['addSource']>>(() => added.promise)
    const listSources = vi.fn<NonNullable<SignalsPort['listSources']>>(async () => ok([]))
    render(<Signals port={{ ...port(), addSource, listSources }} t={t} />)
    const manage = await screen.findByRole('button', { name: en['source.manage'] })
    fireEvent.click(manage)
    const first = screen.getByRole('dialog', { name: en['source.manage'] })
    fireEvent.change(within(first).getByRole('textbox', { name: en['source.id'] }), { target: { value: 'feed:old' } })
    fireEvent.click(within(first).getByRole('button', { name: en['source.add'] }))
    const oldSignal = addSource.mock.calls[0]?.[1]
    fireEvent.click(within(first).getByRole('button', { name: en.cancel }))
    expect(oldSignal?.aborted).toBe(true)
    fireEvent.click(manage)
    const second = screen.getByRole('dialog', { name: en['source.manage'] })
    await within(second).findByText(en['source.empty'])
    await act(async () => { added.resolve(ok({ id: 'feed:old', muted: false, custom: true })) })
    expect(listSources).toHaveBeenCalledTimes(2)
    fireEvent.change(within(second).getByRole('textbox', { name: en['source.id'] }), { target: { value: 'feed:new' } })
    expect(within(second).getByRole('button', { name: en['source.add'] })).toHaveProperty('disabled', false)
  })
})
