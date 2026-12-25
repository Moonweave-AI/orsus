// @vitest-environment jsdom
/** Session summary button and sheet: following the active Session, empty and failed states, access and dismissal. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useSyncExternalStore, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobsSnapshot, JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import { OverviewLauncher, type OverviewLauncherProps, type SummaryChangesOwnerProps } from '../src/client/OverviewLauncher.tsx'
import type { SummaryLocation } from '../src/client/SummaryPages.tsx'
import { EMPTY_FACTS, type SummaryFacts } from '../src/client/summary-facts.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const FIRST = 's-first' as SessionId
const SECOND = 's-second' as SessionId
const unused = (): never => { throw new Error('Unused hook in OverviewLauncher test') }

const SESSIONS = {
  phase: 'ready',
  ids: [FIRST, SECOND],
  byId: { [FIRST]: { id: FIRST, cwd: '/work/web/' }, [SECOND]: { id: SECOND, cwd: '/work/api' } },
  error: null,
} as never as SessionListState

interface Options {
  readonly sessionId?: SessionId | undefined
  readonly editable?: boolean
  readonly activePanelId?: MainPanelId | null
  readonly location?: SummaryLocation
  readonly gitStatus?: unknown
  readonly plan?: readonly TodoItem[]
  readonly facts?: SummaryFacts
  readonly jobs?: JobsSnapshot
  readonly fetcher?: (input: string) => Promise<Response>
  readonly agentName?: string | undefined
  /** Entry of the changes slot; without one the launcher's fallback is rendered. */
  readonly changesEntry?: (owner: SummaryChangesOwnerProps) => ReactNode
}

const NOT_A_REPOSITORY = { ok: true, isRepo: false }

function renderLauncher(options: Options = {}) {
  const location = createSnapshotStore<SummaryLocation>(options.location ?? null)
  const session = createSnapshotStore<SessionId | undefined>('sessionId' in options ? options.sessionId : FIRST)
  const jobs = createSnapshotStore<JobsSnapshot>(options.jobs ?? { rows: {}, observed: {} })
  const plan = createSnapshotStore<readonly TodoItem[]>(options.plan ?? [])
  const facts = createSnapshotStore<SummaryFacts>(options.facts ?? EMPTY_FACTS)
  const commands = {
    openFile: vi.fn(), addFiles: vi.fn(), send: vi.fn(async () => undefined), draft: vi.fn(),
    observeJob: vi.fn(() => () => undefined), killJob: vi.fn(async () => true),
  }
  const stopWatching = vi.fn()
  const watchJobs = vi.fn(() => stopWatching)
  const fetcher = vi.fn(options.fetcher ?? (async (input: string) => new Response(
    JSON.stringify(input.includes('snapshot') ? { ok: true, matches: true }
      : input.includes('git.diff') ? { ok: true, hunks: [] } : options.gitStatus ?? NOT_A_REPOSITORY), { status: 200 })))
  const renderSlot = ((_slot: string, owner: SummaryChangesOwnerProps, extra?: { fallback?: ReactNode }) =>
    options.changesEntry?.(owner) ?? extra?.fallback) as OverviewLauncherProps['renderSlot']

  const standard: GlobalStandardProps = {
    usePanelInfo: selector => selector({ activePanelId: options.activePanelId ?? null }),
    useSessions: selector => selector(SESSIONS),
    useSessionStatus: unused,
    useSessionRetainInfo: unused,
    useResource: unused,
    useWorkspaces: unused,
    ...allowAllAccess,
    useSessionAccess: () => options.editable ?? true,
  }
  const hook = <T,>(store: { subscribe: (listener: () => void) => () => void; getSnapshot: () => T }) =>
    <S,>(selector: (value: T) => S): S =>
      selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))
  const t: OverviewLauncherProps['t'] = (key, params) => Object.entries(params ?? {})
    .reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), (en as Record<string, string>)[key] ?? key)

  const view = render(
    <OverviewLauncher
      {...standard}
      useLocation={hook(location)}
      useActiveSessionId={hook(session)}
      useJobs={hook(jobs)}
      usePlan={hook(plan)}
      useFacts={hook(facts)}
      useAgentName={selector => selector('agentName' in options ? options.agentName : 'Atlas')}
      useShortcuts={selector => selector([])}
      show={(next) => { location.set(next) }}
      {...commands}
      watchJobs={watchJobs}
      fetcher={fetcher}
      renderSlot={renderSlot}
      t={t}
    />,
  )
  const trigger = (): HTMLButtonElement => view.container.querySelector<HTMLButtonElement>('[data-workbench-overview-toggle]')!
  const sheet = (): HTMLElement | null => document.querySelector('[data-session-summary]')
  return { view, trigger, sheet, location, session, watchJobs, stopWatching, fetcher, ...commands }
}

const byText = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find(button => button.textContent?.includes(text))!

describe('OverviewLauncher', () => {
  it('toggles a named dialog that states what an untouched Session lacks', async () => {
    const { trigger, sheet } = renderLauncher()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger())
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(sheet()!.getAttribute('aria-label')).toBe(en['summary.title'])
    expect(sheet()!.textContent).toContain(en['summary.addStep'])
    expect(sheet()!.textContent).toContain(en['summary.noSources'])
    expect(sheet()!.textContent).toContain('—')
    await waitFor(() => { expect(sheet()!.querySelector('[data-summary-section="changes"]')).toBeNull() })
    fireEvent.click(trigger())
    expect(sheet()).toBeNull()
  })

  it('is disabled without an active Session', () => {
    const { trigger } = renderLauncher({ sessionId: undefined })
    expect(trigger().disabled).toBe(true)
  })

  it('reports a failed Git status in the list and on the change page', async () => {
    const { sheet, fetcher } = renderLauncher({ location: { page: 'summary' }, gitStatus: { ok: false, error: 'index.lock exists' } })
    await waitFor(() => {
      expect(sheet()!.querySelector('[data-summary-section="changes"]')?.textContent).toContain(en['review.error.load'])
    })
    fireEvent.click(byText(en['review.error.load']))
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toContain('index.lock exists') })
    const reads = fetcher.mock.calls.length
    fireEvent.click(byText(en['review.retry']))
    await waitFor(() => { expect(fetcher.mock.calls.length).toBeGreaterThan(reads) })
  })

  it('follows another Session when it becomes active', async () => {
    const gitStatus = {
      ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0,
      staged: [{ path: 'a.ts', status: 'M', added: 2, deleted: 1 }], unstaged: [], untracked: [],
    }
    const { sheet, session, watchJobs, stopWatching, fetcher } = renderLauncher({ location: { page: 'summary' }, gitStatus })
    await waitFor(() => { expect(sheet()!.textContent).toContain('web · main') })
    act(() => { session.set(SECOND) })
    await waitFor(() => { expect(sheet()!.textContent).toContain('api · main') })
    expect(stopWatching).toHaveBeenCalledTimes(1)
    expect(watchJobs).toHaveBeenLastCalledWith(SECOND)
    expect(fetcher.mock.calls.at(-1)![0]).toContain(`sessionId=${SECOND}`)
  })

  const changedStatus = {
    ok: true, isRepo: true, branch: 'main', upstream: null, ahead: 0, behind: 0,
    staged: [{ path: 'a.ts', status: 'M', added: 2, deleted: 1 }], unstaged: [], untracked: [],
  }

  it('shows the plain differences when nothing is registered for the changes page', async () => {
    const { sheet } = renderLauncher({ location: { page: 'changes' }, gitStatus: changedStatus })
    await waitFor(() => { expect(sheet()!.querySelector('[data-summary-page="changes"]')?.textContent).toContain('a.ts') })
  })

  it('shows one Turn\'s recorded changes, and the working tree for another Session', async () => {
    const difference = vi.fn(async (index: number) => index === 0
      ? { kind: 'text' as const, hunks: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' same', '-before', '+after'] }] }
      : null)
    const changes = {
      seq: 5, turn: 2, difference,
      files: async () => [{ path: 'src/turn.ts', added: 1, deleted: 1 }, { path: 'gone.ts', added: 1, deleted: 0 }],
    }
    const { sheet, session, fetcher } = renderLauncher({
      location: { page: 'changes', turn: { sessionId: FIRST, changes } }, gitStatus: changedStatus,
    })
    await waitFor(() => { expect(sheet()!.textContent).toContain('after') })
    expect(sheet()!.querySelector('strong')?.textContent).toBe('Turn 2 changes')
    expect(sheet()!.textContent).toContain('@@ -3,2 +3,2 @@')
    expect([...sheet()!.querySelectorAll('[data-kind]')].map(line => line.getAttribute('data-kind'))).toEqual(['hunk', 'ctx', 'del', 'add'])
    expect(sheet()!.textContent).not.toContain('a.ts')
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(byText('gone.ts'))
    await waitFor(() => { expect(sheet()!.textContent).toContain(en['summary.turnGone']) })
    act(() => { session.set(SECOND) })
    await waitFor(() => { expect(sheet()!.textContent).toContain('a.ts') })
    expect(sheet()!.querySelector('strong')?.textContent).toBe(en['summary.changes'])
  })

  it('hands a changes entry the files, access, snapshot comparison and a reload of the Git status', async () => {
    let owner: SummaryChangesOwnerProps | undefined
    const { fetcher } = renderLauncher({
      location: { page: 'changes' },
      gitStatus: changedStatus,
      changesEntry: (props) => {
        owner = props
        // An entry that draws something: a null return would show the plain differences, whose reads this stub does not answer.
        return <span data-changes-entry />
      },
    })
    await waitFor(() => { expect(owner?.files.map(file => file.path)).toEqual(['a.ts']) })
    expect(owner!.editable).toBe(true)
    expect(await owner!.matches('snap-1')).toBe(true)
    const reads = (): number => fetcher.mock.calls.filter(([input]) => input.includes('git.status')).length
    const before = reads()
    act(() => { owner!.reload() })
    await waitFor(() => { expect(reads()).toBe(before + 1) })
  })

  it('offers no edit control without prompt access', () => {
    const { sheet, location } = renderLauncher({ location: { page: 'summary' }, editable: false })
    expect(sheet()!.querySelector(`[aria-label="${en['summary.addSource']}"]`)).toBeNull()
    expect(sheet()!.textContent).toContain(en['summary.planEmpty'])
    act(() => { location.set({ page: 'plan' }) })
    expect(sheet()!.querySelector('input')).toBeNull()
  })

  it('dismisses on Escape with focus back on the button, and on a press outside', () => {
    const { trigger, sheet } = renderLauncher()
    fireEvent.click(trigger())
    expect(document.activeElement).toBe(sheet())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(sheet()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    fireEvent.click(trigger())
    fireEvent.pointerDown(document.body)
    expect(sheet()).toBeNull()
  })

  it('renders nothing outside the Conversation and closes an open sheet', () => {
    const { view, sheet, location } = renderLauncher({ activePanelId: 'docs' as MainPanelId, location: { page: 'summary' } })
    expect(view.container.querySelector('[data-workbench-overview-toggle]')).toBeNull()
    expect(sheet()).toBeNull()
    expect(location.getSnapshot()).toBeNull()
  })

  const job = (id: string, status: JobView['status'], startedAt: number, extra: Partial<JobView> = {}): JobView =>
    ({ id, kind: 'shell', label: `run ${id}`, status, startedAt, output: { total: 0, earliest: 0 }, ...extra }) as never
  const section = (name: string): HTMLElement => document.querySelector(`[data-summary-section="${name}"]`)!
  const back = (): void => { fireEvent.click(document.querySelector(`[aria-label="${en['summary.back']}"]`)!) }
  const source = (path: string): HTMLElement => [...document.querySelectorAll<HTMLElement>(`[title="${path}"]`)][0]!.parentElement!

  it('walks from the list into the plan, tasks, output and sources, and back', async () => {
    const changed = (path: string) => ({ path, status: 'M', added: 1, deleted: 0 })
    const { sheet, location, openFile, addFiles, draft, send, observeJob } = renderLauncher({
      location: { page: 'summary' },
      plan: [{ content: 'Reproduce', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }],
      facts: { attachments: ['a.ts', 'brief.pdf'], output: { command: 'pnpm test', text: '', failed: true, durationMs: 1500 } },
      jobs: { rows: { [FIRST]: [job('j1', 'running', Date.now() - 5000)] }, observed: {} },
      gitStatus: { ...changedStatus, branch: null, unstaged: [changed('b.ts'), changed('a.ts')], untracked: [changed('c.ts')] },
    })
    await waitFor(() => { expect(section('changes').textContent).toContain('web') })
    expect(section('changes').textContent).not.toContain('·')
    expect(section('plan').textContent).toContain('Fix it')
    expect(section('plan').textContent).toContain('1 of 2')
    expect(section('tasks').textContent).toContain('run j1')
    expect(section('tasks').textContent).toContain('5s')

    fireEvent.click(section('plan').querySelector('button')!)
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${en['summary.addStep']}"]`)!
    fireEvent.change(field, { target: { value: 'Ship' } })
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
    expect(send).toHaveBeenCalledWith(FIRST, 'Add this step to the plan, then continue on the new plan: Ship')
    back()

    fireEvent.click(byText(en['summary.tasks']))
    expect(sheet()!.querySelector('strong')!.textContent).toBe(en['summary.tasks'])
    expect(observeJob).not.toHaveBeenCalled()
    back()
    fireEvent.click(byText('run j1'))
    expect(location.getSnapshot()).toEqual({ page: 'tasks', job: 'j1' })
    expect(observeJob).toHaveBeenCalledWith(FIRST, 'j1')
    back()

    fireEvent.click(byText(en['summary.latestOutput']))
    expect(sheet()!.textContent).toContain(en['summary.noOutput'])
    fireEvent.click(byText(en['summary.followUp']))
    expect(draft).toHaveBeenCalledWith(FIRST, 'Review why this command failed, then run it again: pnpm test')
    expect(sheet()).toBeNull()

    act(() => { location.set({ page: 'summary' }) })
    await waitFor(() => { expect(byText('View all')).toBeDefined() })
    expect(section('sources').querySelectorAll('[title]')).toHaveLength(3)
    fireEvent.click(byText('View all'))
    await waitFor(() => { expect(sheet()!.querySelectorAll('[title]')).toHaveLength(4) })
    expect(source('brief.pdf').tagName).toBe('DIV')
    fireEvent.click(source('b.ts'))
    expect(openFile).toHaveBeenCalledWith(FIRST, 'b.ts')
    expect(sheet()).toBeNull()

    act(() => { location.set({ page: 'summary' }) })
    await waitFor(() => { expect(section('sources').textContent).toContain('a.ts') })
    fireEvent.click(source('a.ts'))
    expect(openFile).toHaveBeenLastCalledWith(FIRST, 'a.ts')
    act(() => { location.set({ page: 'summary' }) })
    fireEvent.click(sheet()!.querySelector(`[aria-label="${en['summary.addSource']}"]`)!)
    expect(addFiles).toHaveBeenCalledWith(FIRST)
    expect(sheet()).toBeNull()
  })

  it('lists an attachment that cannot be opened, finished tasks and a finished plan', () => {
    const { sheet, location } = renderLauncher({
      location: { page: 'summary' },
      plan: [{ content: 'Reproduce', status: 'completed' }],
      facts: { attachments: ['brief.pdf'], output: undefined },
      jobs: { rows: { [FIRST]: [job('j1', 'completed', 0, { finishedAt: 1 })] }, observed: {} },
      agentName: undefined,
    })
    expect(section('plan').textContent).toContain(en['summary.planDone'])
    expect(source('brief.pdf').tagName).toBe('DIV')
    fireEvent.click(byText(en['summary.finishedTasks']))
    expect(location.getSnapshot()).toEqual({ page: 'tasks' })
    act(() => { location.set({ page: 'plan' }) })
    expect(sheet()!.querySelector('input')!.getAttribute('placeholder')).toContain(en['summary.agent'])
    act(() => { location.set({ page: 'output' }) })
    expect(sheet()!.textContent).toContain(en['summary.noCommands'])
  })

  it('shows a pending step first, names a Session without a folder and the change page in every state', async () => {
    let answer = (): Promise<Response> => new Promise(() => undefined)
    const { sheet, location, session } = renderLauncher({
      location: { page: 'changes' }, plan: [{ content: 'Later', status: 'pending' }], fetcher: () => answer(),
    })
    const page = (): string => sheet()!.querySelector('[data-summary-page="changes"]')!.textContent
    expect(sheet()!.querySelector('[data-summary-page="changes"] [role="status"]')?.getAttribute('aria-label')).toBe(en['review.loading'])
    const reread = async (next: () => Promise<Response>): Promise<void> => {
      answer = next
      act(() => { location.set({ page: 'plan' }) })
      await act(async () => { location.set({ page: 'changes' }) })
    }
    await reread(async () => new Response(JSON.stringify(NOT_A_REPOSITORY)))
    expect(page()).toContain(en['review.notRepo'])
    await reread(async () => new Response(JSON.stringify({ ...changedStatus, staged: [] })))
    expect(page()).toContain(en['review.clean'])
    await reread(() => Promise.reject(new Error('offline')))
    expect(page()).toContain('offline')
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    await reread(() => Promise.reject('cut'))
    expect(page()).toContain('cut')

    answer = async () => new Response(JSON.stringify(changedStatus))
    act(() => { session.set('s-unknown' as SessionId) })
    act(() => { location.set({ page: 'summary' }) })
    expect(section('plan').textContent).toContain('Later')
    await waitFor(() => { expect(section('changes').textContent).toContain(' · main') })
  })

  it('ignores a Git answer or failure that arrives after the Session changed', async () => {
    const answers: PromiseWithResolvers<Response>[] = []
    const { sheet, session } = renderLauncher({
      location: { page: 'summary' },
      fetcher: () => { const next = Promise.withResolvers<Response>(); answers.push(next); return next.promise },
    })
    act(() => { session.set(SECOND) })
    act(() => { session.set(FIRST) })
    await act(async () => {
      answers[0]!.resolve(new Response(JSON.stringify(changedStatus)))
      answers[1]!.reject(new Error('late'))
    })
    expect(sheet()!.querySelector('[data-summary-section="changes"]')).toBeNull()
  })

  it('keeps the sheet on tokens with weights of at most 550', () => {
    const css = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-session-workbench/src/client/Summary.module.css'), 'utf8')
    expect(css).toMatch(/\.sheet \{[^}]*width: 326px/u)
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/iu)
    expect(css).not.toMatch(/font-weight:\s*(?:600|700|800|bold)\b/u)
  })
})
