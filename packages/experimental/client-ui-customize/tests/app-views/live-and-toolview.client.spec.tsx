// @vitest-environment jsdom
/**
 * Unit tests for `LiveViews` (tabbed visibility loading, abort on tab change, refresh, show more, error/offline/auth
 * states, and `LiveView.action` success/refusal/failure/unknown flows) and `connectorToolView` (slot registration,
 * single cached directory read, read/draft expansion, and unknown outcome warning).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import type { AppView, DirectoryView, ReadView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import {
  appViewsEn, connectorToolView, LIVE_MESSAGING_REFRESH_MS, LiveViews, type ConnectorToolRowProps, type LiveViewsRemote,
} from '../../src/client/app-views/index.ts'
import { parseConnectorSlice } from '../../src/client/app-views/connector-model.ts'
import { appendMoreData } from '../../src/client/app-views/live-remote.ts'

vi.mock('@moonweaveai/orsus-experimental-integrations/remote', () => ({ default: { namespace: 'integrations' } }))

const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const txt = (en: string, zh = en) => ({ en, zh })

function makeVikunjaApp(): AppView {
  return {
    id: 'vikunja',
    name: 'Vikunja',
    summary: txt('Tasks and projects'),
    family: 'tasks',
    cost: 'free',
    mark: 'vikunja',
    server: { kind: 'typed', placeholder: 'https://tasks.acme.lan' },
    auth: [],
    operations: [
      { id: 'tasks.list', title: txt('List tasks', '列出任务'), effect: 'read', input: {} },
      { id: 'projects.list', title: txt('List projects', '列出项目'), effect: 'read', input: {} },
      { id: 'tasks.update', title: txt('Complete task', '完成任务'), effect: 'write', input: {} },
    ],
    triggers: [],
    polls: true,
    examples: [],
    tested: 'API v2',
    presentation: {
      accent: '#2563eb',
      views: [
        {
          id: 'today',
          title: txt('Today', '今天'),
          operation: 'tasks.list',
          input: { page: 1 },
          empty: txt('Nothing due today', '今天没有到期任务'),
          action: {
            operation: 'tasks.update',
            label: txt('Mark done', '标为完成'),
            input: { taskId: '{{id}}', note: 'Completed {{title}}', done: true },
          },
        },
        {
          id: 'projects',
          title: txt('Projects', '项目'),
          operation: 'projects.list',
          input: {},
          empty: txt('No projects yet', '暂无项目'),
        },
      ],
      results: {
        'tasks.list': {
          kind: 'items',
          title: 'title',
          state: {
            field: 'done',
            values: {
              true: { label: txt('Done'), tone: 'good' },
              false: { label: txt('Todo'), tone: 'neutral' },
            },
          },
        },
        'projects.list': { kind: 'items', title: 'title' },
      },
      drafts: {
        'tasks.update': { kind: 'entry', title: 'note' },
      },
    },
  }
}

function makeConnection(patch: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id: 'c-vik' as ConnectionView['id'],
    app: 'vikunja' as ConnectionView['app'],
    label: 'tasks.acme.lan',
    account: 'chika',
    baseUrl: 'https://tasks.acme.lan',
    spaceId: 's1',
    ownerId: 'u1',
    access: 'member',
    method: 'token',
    status: 'ready',
    rules: {},
    watching: false,
    editable: true,
    createdAt: 1,
    ...patch,
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason?: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('LiveViews', () => {
  it('loads only when visible and aborts an in-flight read on tab switch', async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    const firstTabRead = deferred<ReadView>()
    const signals: AbortSignal[] = []
    const read = vi.fn((req: { readonly operation: string; readonly input: unknown }, signal: AbortSignal) => {
      signals.push(signal)
      if (req.operation === 'tasks.list') return firstTabRead.promise
      return Promise.resolve({ data: [{ id: 9, title: 'Launch roadmap' }], more: false, at: Date.now() })
    })

    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={{ read }} />)
    expect(read).not.toHaveBeenCalled()

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText(appViewsEn['view.loading'])).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Projects' }))
    })
    expect(signals[0]?.aborted).toBe(true)
    expect(await screen.findByText('Launch roadmap')).toBeTruthy()

    await act(async () => {
      firstTabRead.resolve({ data: [{ id: 1, title: 'Stale task', done: false }], more: false, at: 1 })
    })
    expect(screen.queryByText('Stale task')).toBeNull()
  })

  it('offers no further rows when the view input names neither a page nor a limit', async () => {
    const app = makeVikunjaApp()
    const [view] = app.presentation?.views ?? []
    if (app.presentation === undefined || view === undefined) throw new Error('Missing view')
    const unpaged = { ...app, presentation: { ...app.presentation, views: [{ ...view, input: {} }] } }
    const read = vi.fn(async () => ({ data: [{ id: 1, title: 'Only task', done: false }], more: true, at: 1 }))
    render(<LiveViews app={unpaged} connection={makeConnection()} remote={{ read }} />)
    expect(await screen.findByText('Only task')).toBeTruthy()
    expect(screen.queryByText(appViewsEn['live.showMore'])).toBeNull()
  })

  it('replaces the rows when a higher limit repeats them, and appends the rows of a further page', () => {
    expect(appendMoreData([1, 2], [1, 2, 3], { limit: 2 }, undefined)).toEqual([1, 2, 3])
    expect(appendMoreData([1, 2], [1, 2], { limit: 2 }, undefined)).toEqual([1, 2])
    expect(appendMoreData([1, 2], [3, 4, 5], { page: 1 }, undefined)).toEqual([1, 2, 3, 4, 5])
    expect(appendMoreData({ rows: [1], total: 2 }, { rows: [2], total: 2 }, { page: 1 }, 'rows')).toEqual({ rows: [1, 2], total: 2 })
  })

  it('supports Show more pagination and refresh to the view empty state', async () => {
    let pageCalls = 0
    const read = vi.fn(async (req: { readonly input: unknown }) => {
      pageCalls += 1
      if (pageCalls === 1) {
        return { data: [{ id: 1, title: 'First task', done: false }], more: true, url: 'https://tasks.acme.lan/all', at: Date.now() }
      }
      if (pageCalls === 2) {
        expect(req.input).toEqual({ page: 2 })
        return { data: [{ id: 2, title: 'Second task', done: false }], more: false, at: Date.now() }
      }
      return { data: [], more: false, at: Date.now() }
    })

    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={{ read }} />)
    expect(await screen.findByText('First task')).toBeTruthy()
    expect(screen.getByText('Open in Vikunja')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByText(appViewsEn['live.showMore']))
    })
    expect(await screen.findByText('Second task')).toBeTruthy()
    expect(screen.queryByText(appViewsEn['live.showMore'])).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByLabelText(appViewsEn['live.refresh']))
    })
    expect(await screen.findByText('Nothing due today')).toBeTruthy()
  })

  it('drops row outcomes and further pages when the window becomes visible again', async () => {
    const task = (id: number, title: string) => ({ id, title, done: false })
    let rows = [task(1, 'First task'), task(2, 'Second task')]
    const read = vi.fn(async (req: { readonly input: unknown }) => {
      const page = (req.input as { readonly page: number }).page
      return { data: page === 1 ? rows : [task(30 + page, `Page ${page} task`)], more: true, at: 1 }
    })
    const prepare = vi.fn(async () => ({ preview: 'Mark task done', digest: 'd' }))
    const run = vi.fn(async () => ({ data: { ...task(1, 'First task'), done: true }, more: false, at: 2 }))
    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={{ read, prepare, run }} />)
    await screen.findByText('First task')
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0] as HTMLElement) })
    const confirm = screen.getByRole('region', { name: 'Mark done' })
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Mark done' })) })
    expect(screen.getByText(appViewsEn['live.applied'])).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.showMore'] })) })

    rows = [task(2, 'Second task')]
    for (const state of ['hidden', 'visible']) {
      await act(async () => {
        Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    expect(screen.queryByText(appViewsEn['live.applied'])).toBeNull()
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.showMore'] })) })
    expect(read.mock.lastCall?.[0].input).toEqual({ page: 2 })
  })

  it('shows how a change ended although the window was hidden meanwhile', async () => {
    const read = vi.fn(async () => ({ data: [{ id: 1, title: 'First task', done: false }], more: false, at: 1 }))
    const applied = deferred<ReadView>()
    const run = vi.fn((_request: unknown, _signal?: AbortSignal) => applied.promise)
    const remote = { read, prepare: vi.fn(async () => ({ preview: 'Mark task done', digest: 'd' })), run }
    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={remote} />)
    await screen.findByText('First task')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Mark done' })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('region', { name: 'Mark done' })).getByRole('button', { name: 'Mark done' })) })
    for (const state of ['hidden', 'visible']) {
      await act(async () => {
        Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
        document.dispatchEvent(new Event('visibilitychange'))
      })
    }
    expect(read).toHaveBeenCalledOnce()
    expect(run.mock.calls[0]?.[1]?.aborted).toBe(false)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: appViewsEn['live.refresh'] }).disabled).toBe(true)
    await act(async () => { applied.resolve({ data: { id: 1, title: 'First task', done: true }, more: false, at: 2 }) })
    expect(screen.getByText(appViewsEn['live.applied'])).toBeTruthy()
  })

  it('offers Show more again after Refresh abandons a page still loading', async () => {
    const answer = { data: [{ id: 1, title: 'First task', done: false }], more: true, at: 1 }
    const read = vi.fn(async (req: { readonly input: unknown }) =>
      (req.input as { readonly page: number }).page === 1 ? answer : new Promise<typeof answer>(() => {}))
    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={{ read }} />)
    await screen.findByText('First task')
    const showMore = () => screen.getByRole<HTMLButtonElement>('button', { name: appViewsEn['live.showMore'] })
    await act(async () => { fireEvent.click(showMore()) })
    expect(showMore().disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByLabelText(appViewsEn['live.refresh'])) })
    expect(showMore().disabled).toBe(false)
  })

  it('handles offline, signed-out, and no-permission states with retry', async () => {
    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection({ status: 'signed-out' })} />)
    expect(screen.getByRole('alert').textContent).toContain(appViewsEn['live.signedOut'])
    cleanup()

    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    let attempt = 0
    const remote: LiveViewsRemote = {
      read: vi.fn(async () => {
        attempt += 1
        if (attempt === 1) return { ok: false as const, error: { code: 'integrations/failed', message: 'net' } } as never
        if (attempt === 2) {
          Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
          return { ok: false as const, error: { code: 'integrations/not-allowed', message: 'denied' } } as never
        }
        return { data: [{ id: 1, title: 'Recovered task', done: false }], more: false, at: Date.now() }
      }),
    }
    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={remote} />)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(appViewsEn['live.offline'])
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.retry'] }))
    })
    expect(screen.getByRole('alert').textContent).toContain(appViewsEn['live.noPermission'])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.retry'] }))
    })
    expect(await screen.findByText('Recovered task')).toBeTruthy()
  })

  it('runs row actions through prepare -> confirmation -> run with success, refusal, and uncertain failure', async () => {
    const prepare = vi.fn(async (req: { readonly input: unknown }) => ({
      preview: `Mark task done: ${JSON.stringify(req.input)}`,
      digest: 'sha256-abc',
    }))
    const run = vi.fn(async () => ({
      data: { id: 42, title: 'Write release note', done: true },
      more: false,
      at: Date.now(),
    }))
    const remote: LiveViewsRemote = {
      read: vi.fn(async () => ({
        data: [
          { id: 42, title: 'Write release note', done: false },
          { id: 43, title: 'Refused task', done: false },
          { id: 44, title: 'Uncertain task', done: false },
        ],
        more: false,
        at: Date.now(),
      })),
      prepare,
      run,
    }

    render(<LiveViews app={makeVikunjaApp()} connection={makeConnection()} remote={remote} />)
    expect(await screen.findByText('Write release note')).toBeTruthy()

    const actionButtons = screen.getAllByRole('button', { name: 'Mark done' })
    await act(async () => {
      fireEvent.click(actionButtons[0] as HTMLElement)
    })
    // Verify numeric id was preserved rather than stringified.
    expect(prepare).toHaveBeenCalledWith(
      {
        id: 'c-vik',
        operation: 'tasks.update',
        input: { taskId: 42, note: 'Completed Write release note', done: true },
      },
      expect.any(AbortSignal),
    )

    const confirmRegion = screen.getByRole('region', { name: 'Mark done' })
    expect(confirmRegion.textContent).toContain('Mark task done:')
    await act(async () => {
      fireEvent.click(within(confirmRegion).getByRole('button', { name: 'Mark done' }))
    })
    expect(run).toHaveBeenCalledWith(
      {
        id: 'c-vik',
        operation: 'tasks.update',
        input: { taskId: 42, note: 'Completed Write release note', done: true },
        digest: 'sha256-abc',
      },
      expect.any(AbortSignal),
    )
    expect(screen.getByText(appViewsEn['live.applied'])).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()

    // Refusal on prepare for row 2.
    prepare.mockRejectedValueOnce({ code: 'integrations/not-allowed', message: 'Blocked by rule' })
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0] as HTMLElement)
    })
    expect(screen.getByRole('alert').textContent).toContain(appViewsEn['live.noPermission'])

    // Uncertain failure on run for row 3.
    run.mockRejectedValueOnce({ code: 'integrations/failed', message: 'timeout', uncertain: true })
    const remainingButtons = screen.getAllByRole('button', { name: 'Mark done' })
    await act(async () => {
      fireEvent.click(remainingButtons[1] as HTMLElement)
    })
    const confirm3 = screen.getByRole('region', { name: 'Mark done' })
    await act(async () => {
      fireEvent.click(within(confirm3).getByRole('button', { name: 'Mark done' }))
    })
    expect(screen.getAllByRole('alert').some(el =>
      el.textContent?.includes('It is not known whether this arrived. Look in Vikunja before you try again.'))).toBe(true)
  })
})

describe('connectorToolView', () => {
  const forgejoApp: AppView = {
    id: 'forgejo',
    name: 'Forgejo',
    summary: txt('Code hosting'),
    family: 'code',
    cost: 'free',
    mark: 'forgejo',
    server: { kind: 'typed', placeholder: 'https://git.acme.lan' },
    auth: [],
    operations: [
      { id: 'pulls.list', title: txt('List pull requests', '列出合并请求'), effect: 'read', input: {} },
      { id: 'issues.comment', title: txt('Comment on issue', '评论议题'), effect: 'send', input: {} },
    ],
    triggers: [],
    polls: true,
    examples: [],
    tested: '11',
    presentation: {
      accent: '#fb923c',
      views: [],
      results: { 'pulls.list': { kind: 'items', title: 'title' } },
      drafts: { 'issues.comment': { kind: 'message', to: ['repo', 'issue'], text: 'body' } },
    },
  }

  const directoryData: DirectoryView = {
    apps: [forgejoApp],
    catalogue: [],
    connections: [
      makeConnection({
        id: 'c-fg' as ConnectionView['id'],
        app: 'forgejo' as ConnectionView['app'],
        label: 'git.acme.lan',
        baseUrl: 'http://git.acme.lan',
      }),
    ],
    settings: { freeOnly: true, pollSeconds: 300, receiptDays: 90 },
  }

  it('registers connector_call, caches directory() once when visible, expands ResultBlock and DraftBlock, and explains unknown outcomes', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')

    const directory = vi.fn(async () => directoryData)
    runtime.remote.provideNamespaces({ integrations: { directory } })
    await runtime.declare({
      'tool.call.toolview': { kind: 'keyed', scope: 'root' } as never,
    })

    const handle = await runtime.mount(connectorToolView)
    // No directory call before a card renders.
    expect(directory).not.toHaveBeenCalled()

    // 1. Settled read card -> opens ResultBlock.
    const readArgs = JSON.stringify({ connection: 'c-fg', operation: 'pulls.list', input: {} })
    const readOut = JSON.stringify({ app: 'forgejo', operation: 'pulls.list', connection: 'c-fg', data: [{ title: 'Fix login timeout' }] })
    const readPayload: ConnectorToolRowProps = {
      phase: 'result',
      block: {
        callId: 'call-1',
        kind: 'result',
        call: { name: 'connector_call', argsRaw: readArgs },
        meta: { app: 'forgejo', operation: 'pulls.list', connection: 'c-fg' },
        content: [{ type: 'text', text: readOut }],
      },
    }
    const readCard = runtime.renderSlot('tool.call.toolview', readPayload as never, { entryKey: 'connector_call' })

    await waitFor(() => { expect(readCard.view.getByText(/Forgejo · List pull requests/)).toBeTruthy() })
    expect(directory).toHaveBeenCalledTimes(1)
    fireEvent.click(readCard.view.getByRole('button', { name: /Forgejo · List pull requests/ }))
    expect(readCard.view.getByText('Fix login timeout')).toBeTruthy()

    // 2. Waiting approval card -> reuses cached directory() without calling it a second time, opens DraftBlock.
    const draftArgs = JSON.stringify({ connection: 'c-fg', operation: 'issues.comment', input: { repo: 'acme/web', issue: '#38', body: 'Fixed in 0.3.' } })
    const draftPayload: ConnectorToolRowProps = {
      phase: 'start',
      block: { callId: 'call-2', phase: 'start', awaitingApproval: true, argsRaw: draftArgs },
    }
    const draftCard = runtime.renderSlot('tool.call.toolview', draftPayload as never, { entryKey: 'connector_call' })
    expect(directory).toHaveBeenCalledTimes(1)
    expect(draftCard.view.getAllByText(appViewsEn['tool.waiting']).length).toBeGreaterThan(0)
    fireEvent.click(draftCard.view.getByRole('button', { name: /Forgejo · Comment on issue/ }))
    expect(draftCard.view.getByText('Fixed in 0.3.')).toBeTruthy()

    // 3. Unknown outcome card -> auto-opens with exact warning text.
    const unkArgs = JSON.stringify({ connection: 'c-fg', operation: 'issues.comment', input: { repo: 'acme/web', issue: '#38', body: 'Ping' } })
    const unkOut = JSON.stringify({ app: 'forgejo', operation: 'issues.comment', connection: 'c-fg', data: {}, receipt: { id: 'r-1', status: 'unknown' } })
    const unknownPayload: ConnectorToolRowProps = {
      phase: 'result',
      block: {
        callId: 'call-3',
        kind: 'result',
        call: { name: 'connector_call', argsRaw: unkArgs },
        meta: { app: 'forgejo', operation: 'issues.comment', connection: 'c-fg' },
        content: [{ type: 'text', text: unkOut }],
      },
    }
    const unknownCard = runtime.renderSlot('tool.call.toolview', unknownPayload as never, { entryKey: 'connector_call' })

    expect(unknownCard.view.getByRole('alert').textContent).toBe(
      'It is not known whether this arrived. Look in Forgejo before you try again.',
    )

    // The same words in what a successful call read are the app's text.
    const quoted = JSON.stringify({ app: 'forgejo', operation: 'issues.comment', connection: 'c-fg', data: { body: 'No answer arrived yet' } })
    const block = { callId: 'c', kind: 'result', call: { name: 'connector_call', argsRaw: unkArgs }, content: [{ type: 'text', text: quoted }] }
    expect(parseConnectorSlice('result', block).state).toBe('ok')
    expect(parseConnectorSlice('result', { ...block, isError: true }).state).toBe('unknown')

    await handle.dispose()
    expect(runtime.slots.entries('tool.call.toolview')).toHaveLength(0)
  })

  it('silently refreshes live messaging views every 5s without flashing a loading skeleton', async () => {
    vi.useFakeTimers()
    try {
      let tick = 0
      const read = vi.fn(async (): Promise<ReadView> => {
        tick += 1
        return { data: [{ id: String(tick), title: tick === 1 ? 'Old message' : 'Fresh message' }], more: false, at: Date.now() }
      })
      const messagingApp: AppView = { ...makeVikunjaApp(), id: 'wechat', name: 'WeChat', family: 'messages' }
      render(<LiveViews app={messagingApp} connection={makeConnection({ app: 'wechat' as ConnectionView['app'] })} remote={{ read }} />)
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText('Old message')).toBeTruthy()
      expect(read).toHaveBeenCalledTimes(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_MESSAGING_REFRESH_MS) })
      expect(read).toHaveBeenCalledTimes(2)
      expect(screen.getByText('Fresh message')).toBeTruthy()
      expect(screen.queryByLabelText(appViewsEn['view.loading'])).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
