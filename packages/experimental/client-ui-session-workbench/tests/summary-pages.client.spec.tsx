// @vitest-environment jsdom
/** Plan requests and background tasks of the Session summary. */
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import { ChangesPage, OutputPage, PlanPage, SourcesPage, TasksPage, TurnChangesPage, type RecordedTurn, type SummaryChanges, type TasksPageProps } from '../src/client/SummaryPages.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: keyof typeof en, params?: Record<string, unknown>) => Object.entries(params ?? {})
  .reduce<string>((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])) as TasksPageProps['t']

const PLAN: readonly TodoItem[] = [{ content: 'Reproduce', status: 'completed' }, { content: 'Add test', status: 'pending' }]

const job = (status: JobView['status'], extra: object = {}): JobView =>
  ({ id: 'j1', kind: 'shell', label: 'pnpm dev', status, startedAt: 1000, finishedAt: 4000, output: { total: 0, earliest: 0 }, ...extra }) as never

function tasks(status: JobView['status'], kill: TasksPageProps['kill']) {
  const observe = vi.fn(() => () => undefined)
  const view = render(
    <TasksPage sessionId={'s' as SessionId} jobs={[job(status)]} observed={{}} initial={'j1'} editable
      observe={observe} kill={kill} t={t} />,
  )
  return { view, observe }
}

describe('PlanPage', () => {
  it('asks the agent to add and to remove a step, and says so until the plan changes', async () => {
    const send = vi.fn(async (_text: string) => undefined)
    const view = render(<PlanPage plan={PLAN} agent="Atlas" editable send={send} t={t} />)
    const input = view.getByLabelText(en['summary.addStep']) as HTMLInputElement
    fireEvent.change(input, { target: { value: ' Ship ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe('Asked Atlas to add “Ship”') })
    expect(send).toHaveBeenLastCalledWith('Add this step to the plan, then continue on the new plan: Ship')
    expect(input.value).toBe('')
    fireEvent.click(view.getByRole('button', { name: en['summary.removeStep'] }))
    await waitFor(() => { expect(view.getByRole('status').textContent).toBe('Asked Atlas to remove “Add test”') })
    view.rerender(<PlanPage plan={[...PLAN]} agent="Atlas" editable send={send} t={t} />)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('keeps the draft and reports a message that could not be sent without raw errors', async () => {
    const view = render(<PlanPage plan={[]} agent="Atlas" editable send={async () => { throw new Error('offline') }} t={t} />)
    const input = view.getByLabelText(en['summary.addStep']) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Ship' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain('Atlas')
      expect(view.getByRole('alert').textContent).not.toContain('offline')
    })
    expect(input.value).toBe('Ship')
  })

  it('leaves the Enter that confirms an input-method candidate to the field', () => {
    const send = vi.fn(async (_text: string) => undefined)
    const view = render(<PlanPage plan={[]} agent="Atlas" editable send={send} t={t} />)
    const input = view.getByLabelText(en['summary.addStep'])
    fireEvent.change(input, { target: { value: 'ni' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('ChangesPage', () => {
  const changes = (): SummaryChanges => ({
    state: 'ready', branch: 'main', files: [{ path: 'a.ts', status: 'M', added: 1, deleted: 0, staged: false }],
  })

  it('reads an open difference again after the working tree is read again', async () => {
    let line = 'before restore'
    const fetcher = vi.fn(async () => Response.json({
      ok: true, path: 'a.ts', staged: false, raw: '',
      hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, header: '@@', lines: [{ type: 'add', newNo: 1, text: line }] }],
    }))
    const view = render(<ChangesPage sessionId={'s' as SessionId} changes={changes()} fetcher={fetcher} t={t} />)
    await view.findByText('before restore')
    line = 'after restore'
    view.rerender(<ChangesPage sessionId={'s' as SessionId} changes={changes()} fetcher={fetcher} t={t} />)
    await view.findByText('after restore')
  })

  it('says why a Turn record cannot be read and retries when Retry is pressed', async () => {
    const files = vi.fn<RecordedTurn['files']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([{ path: 'fixed.ts', added: 1, deleted: 0 }])
    const turn = { turn: 1, seq: 1, files, difference: async () => ({ kind: 'text', hunks: [] }) } as never as RecordedTurn
    const view = render(<TurnChangesPage turn={turn} t={t} />)
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain(en['summary.turnError'])
      expect(view.getByRole('alert').textContent).not.toContain('offline')
    })
    fireEvent.click(view.getByRole('button', { name: en['review.retry'] }))
    await waitFor(() => { expect(view.container.textContent).toContain('fixed.ts') })
    expect(files).toHaveBeenCalledTimes(2)
  })
})

describe('TasksPage', () => {
  it('lists a stopped job as finished, with its status and no stop command', () => {
    const { view, observe } = tasks('killed', async () => true)
    expect(view.container.textContent).toContain(en['summary.noRunningTasks'])
    expect(view.container.textContent).toContain(en['summary.job.stopped'])
    expect(view.queryByRole('button', { name: en['summary.stopTask'] })).toBeNull()
    expect(observe).toHaveBeenCalledWith('s', 'j1')
  })

  it('says how long ago a job ended, and nothing of the kind for a running one', () => {
    vi.useFakeTimers({ now: 4000 + 2 * 60_000, toFake: ['Date'] })
    try {
      expect(tasks('failed', async () => true).view.container.textContent).toContain('Failed · 2 min ago')
      cleanup()
      expect(tasks('running', async () => true).view.container.textContent).not.toContain('ago')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when the Host refuses to stop a job', async () => {
    const kill = vi.fn(async () => false)
    const { view } = tasks('running', kill)
    fireEvent.click(view.getByRole('button', { name: en['summary.stopTask'] }))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['summary.stopFailed']) })
    expect(kill).toHaveBeenCalledWith('s', 'j1')
  })
})

const many = (jobs: readonly JobView[], props: Partial<TasksPageProps> = {}) => render(
  <TasksPage sessionId={'s' as SessionId} jobs={jobs} observed={{}} initial={undefined} editable
    observe={() => () => undefined} kill={async () => true} t={t} {...props} />,
)
const heads = (view: ReturnType<typeof render>): HTMLButtonElement[] =>
  [...view.container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]

describe('TasksPage rows', () => {
  it('orders running tasks by start and finished ones by end, and opens one at a time', () => {
    vi.useFakeTimers({ now: 8_000_000 })
    try {
      const at = (id: string, status: JobView['status'], startedAt: number, extra: object = {}) =>
        job(status, { id, label: id, startedAt, finishedAt: undefined, ...extra })
      const view = many([
        at('late', 'running', 7_990_000, { progress: 'half way' }), at('early', 'stopping', 800_000, { detail: 'closing' }),
        at('quiet', 'running', 7_000_000),
        at('old', 'completed', 1000, { finishedAt: 2000 }), at('new', 'failed', 1000, { finishedAt: 5000, detail: 'exit 1' }),
        at('unstamped', 'killed', 0), at('unstamped-too', 'completed', 0),
      ])
      const rows = heads(view)
      expect(rows.map(row => row.querySelector('code')!.textContent))
        .toEqual(['early', 'quiet', 'late', 'new', 'old', 'unstamped', 'unstamped-too'])
      expect(rows[0]!.textContent).toContain('Stopping · closing')
      expect(rows[0]!.textContent).toContain('2h 0m')
      expect(rows[1]!.textContent).toBe('quiet16m')
      expect(rows[2]!.textContent).toBe('latehalf way10s')
      act(() => { vi.advanceTimersByTime(2000) })
      expect(rows[2]!.textContent).toBe('latehalf way12s')
      fireEvent.click(rows[2]!)
      expect(rows[2]!.getAttribute('aria-expanded')).toBe('true')
      fireEvent.click(rows[2]!)
      expect(rows[2]!.getAttribute('aria-expanded')).toBe('false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a task output or why it could not be read, and no stop command without access', () => {
    const observed = { j1: { text: 'listening', error: undefined }, j2: { text: '', error: 'stream closed' }, j3: { text: '' } } as never
    const view = many(['j1', 'j2', 'j3'].map(id => job('running', { id, label: id })), { observed, editable: false })
    fireEvent.click(heads(view)[0]!)
    expect(view.container.querySelector('pre')!.textContent).toBe('listening')
    expect(view.queryByRole('button', { name: en['summary.stopTask'] })).toBeNull()
    fireEvent.click(heads(view)[1]!)
    expect(view.getByRole('alert').textContent).toBe(en['summary.outputFailed'])
    expect(view.getByRole('alert').textContent).not.toContain('stream closed')
    fireEvent.click(heads(view)[2]!)
    expect(view.container.querySelector('pre')!.textContent).toBe(en['summary.noOutput'])
    view.unmount()
    expect(many([]).container.textContent).toContain(en['summary.noTasks'])
  })

  it('says that a stop request that failed to arrive did not stop the task', async () => {
    const { view } = tasks('running', async () => { throw new Error('offline') })
    fireEvent.click(view.getByRole('button', { name: en['summary.stopTask'] }))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en['summary.stopFailed']) })
  })
})

describe('OutputPage', () => {
  it('shows plain-words description, wrappable command, duration, and empty SourcesPage fallback', () => {
    const followUp = vi.fn()
    const output = { toolName: 'bash', command: 'pnpm test --filter ui-workbench', description: 'Run workbench unit tests', text: 'a.ts', failed: false, durationMs: 2500 }
    const view = render(<OutputPage output={output} editable followUp={followUp} t={t} />)
    expect(view.container.textContent).toContain(en['summary.job.completed'])
    expect(view.container.textContent).toContain('Run workbench unit tests')
    expect(view.container.textContent).toContain('pnpm test --filter ui-workbench')
    expect(view.container.textContent).toContain('2.5')
    const pres = view.container.querySelectorAll('pre')
    expect(pres[0]!.textContent).toBe('pnpm test --filter ui-workbench')
    expect(pres[1]!.textContent).toBe('a.ts')
    fireEvent.click(view.getByRole('button', { name: en['summary.followUp'] }))
    expect(followUp).toHaveBeenCalledWith(en['summary.followUpDone'].replace('{command}', 'pnpm test --filter ui-workbench'))
    view.rerender(<OutputPage output={{ ...output, durationMs: undefined }} editable={false} followUp={followUp} t={t} />)
    expect(view.container.textContent).not.toContain('2.5')
    expect(view.queryByRole('button')).toBeNull()
    cleanup()
    const emptySources = render(<SourcesPage sources={[]} openSource={vi.fn()} t={t} />)
    expect(emptySources.container.textContent).toContain(en['summary.noSources'])
  })
})

describe('PlanPage steps', () => {
  it('marks the step in progress and ignores Enter on an empty field or while a request is out', async () => {
    const sent = Promise.withResolvers<undefined>()
    const send = vi.fn(() => sent.promise)
    const view = render(<PlanPage plan={[{ content: 'Now', status: 'in_progress' }]} agent="Atlas" editable send={send} t={t} />)
    expect(view.container.querySelector('[data-status="in_progress"]')!.textContent).toBe('Now')
    const input = view.getByLabelText(en['summary.addStep']) as HTMLInputElement
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: 'Next' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.readOnly).toBe(true)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(send).toHaveBeenCalledTimes(1)
    await act(async () => { sent.resolve(undefined) })
    expect(input.readOnly).toBe(false)
  })

  it('names a send failure that is not an Error without raw string leakage', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    const view = render(<PlanPage plan={PLAN} agent="Atlas" editable send={() => Promise.reject('queue full')} t={t} />)
    fireEvent.click(view.getByRole('button', { name: en['summary.removeStep'] }))
    await waitFor(() => {
      expect(view.getByRole('alert').textContent).toContain('Atlas')
      expect(view.getByRole('alert').textContent).not.toContain('queue full')
    })
  })
})

describe('ChangesPage differences', () => {
  const two: SummaryChanges = {
    state: 'ready', branch: 'main', files: [
      { path: 'a.ts', status: 'M', added: 1, deleted: 0, staged: true }, { path: 'b.ts', status: 'M', added: 1, deleted: 0, staged: false },
    ],
  }
  const single: SummaryChanges = { ...two, files: two.state === 'ready' ? two.files.slice(0, 1) : [] }
  const open = (answer: () => Promise<Response>) =>
    render(<ChangesPage sessionId={'s' as SessionId} changes={single} fetcher={answer} t={t} />)

  it('opens the first file, and closes and opens rows on request', async () => {
    const fetcher = vi.fn(async (_url: string) => Response.json({ ok: true, hunks: [] }))
    const view = render(<ChangesPage sessionId={'s' as SessionId} changes={two} fetcher={fetcher} t={t} />)
    await view.findByText(en['review.emptyDiff'])
    expect(fetcher.mock.calls[0]![0]).toContain('staged=1')
    fireEvent.click(heads(view)[0]!)
    expect(view.queryByText(en['review.emptyDiff'])).toBeNull()
    fireEvent.click(heads(view)[1]!)
    await view.findByText(en['review.emptyDiff'])
    expect(fetcher.mock.calls.at(-1)![0]).toContain('path=b.ts')
  })

  it.each([
    ['a binary file', async () => Response.json({ ok: true, hunks: [], binary: true }), en['summary.binaryFile']],
    ['a refusal', async () => Response.json({ ok: false, error: 'bad revision' }), en['review.error.diff']],
    ['a failed request', () => Promise.reject(new Error('offline')), en['review.error.diff']],
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    ['a failure without an Error', () => Promise.reject('cut'), en['review.error.diff']],
  ])('says why there are no lines for %s', async (_case, answer, message) => {
    const view = open(answer)
    await waitFor(() => { expect(view.container.textContent).toContain(message) })
  })

  it('drops an answer and a failure that arrive after the row was closed', async () => {
    const answers: PromiseWithResolvers<Response>[] = []
    const view = open(() => { const next = Promise.withResolvers<Response>(); answers.push(next); return next.promise })
    fireEvent.click(heads(view)[0]!)
    fireEvent.click(heads(view)[0]!)
    fireEvent.click(heads(view)[0]!)
    fireEvent.click(heads(view)[0]!)
    await act(async () => {
      answers[0]!.resolve(Response.json({ ok: false, error: 'stale' }))
      answers[1]!.reject(new Error('stale'))
    })
    expect(view.getByRole('status', { name: en['review.loadingDiff'] })).toBeTruthy()
    expect(view.container.textContent).not.toContain('stale')
  })
})

describe('TurnChangesPage records', () => {
  const file = (path: string) => ({ path, added: 1, deleted: 0 })
  const record = (files: () => Promise<unknown>, difference: () => Promise<unknown> = async () => null): RecordedTurn =>
    ({ turn: 1, seq: 1, files, difference }) as never
  const page = (turn: RecordedTurn) => render(<TurnChangesPage turn={turn} t={t} />)

  it.each([
    ['a binary file', async () => ({ kind: 'binary' }), en['summary.binaryFile']],
    ['a file too large', async () => ({ kind: 'oversized' }), en['summary.oversizedFile']],
    ['an unchanged file', async () => ({ kind: 'text', hunks: [] }), en['review.emptyDiff']],
    ['an unreadable difference', () => Promise.reject(new Error('corrupt')), en['review.error.diff']],
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    ['a failure without an Error', () => Promise.reject('cut'), en['review.error.diff']],
  ])('says why there are no lines for %s', async (_case, difference, message) => {
    const view = page(record(async () => [file('a.ts')], difference))
    await waitFor(() => { expect(view.container.textContent).toContain(message) })
  })

  it('says that a Turn record is gone or could not be read', async () => {
    const gone = page(record(async () => null))
    await waitFor(() => { expect(gone.container.textContent).toContain(en['summary.turnGone']) })
    gone.unmount()
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    const cut = page(record(() => Promise.reject('cut')))
    await waitFor(() => {
      expect(cut.getByRole('alert').textContent).toContain(en['summary.turnError'])
      expect(cut.getByRole('alert').textContent).not.toContain('cut')
    })
  })

  it('ignores answers that arrive after the page closed', async () => {
    const files = Promise.withResolvers<unknown>()
    const difference = Promise.withResolvers<unknown>()
    const failing = Promise.withResolvers<unknown>()
    const waiting = page(record(() => files.promise))
    const reading = page(record(async () => [file('a.ts')], () => difference.promise))
    const refused = page(record(() => failing.promise))
    const lost = page(record(async () => [file('b.ts')], () => failing.promise))
    await reading.findByTitle('a.ts')
    await lost.findByTitle('b.ts')
    for (const view of [waiting, reading, refused, lost]) view.unmount()
    await act(async () => {
      files.resolve([])
      difference.resolve(null)
      failing.reject(new Error('late'))
    })
    expect(document.body.textContent).toBe('')
  })
})
