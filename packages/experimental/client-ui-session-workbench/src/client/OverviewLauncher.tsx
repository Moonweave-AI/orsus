/**
 * Session summary: the header button and its sheet with the plan, changes, background tasks, output and sources.
 * Opening a page leaves the Conversation and the right sidebar as they are.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/OverviewLauncher
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronRight, List } from 'lucide-react'
import type { JobsSnapshot, JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { shallowEqual, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { Button, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { CliWorkerRun, CliWorkersSnapshot } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import { fetchGitStatus, fetchSnapshotMatch, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import type { SummaryFacts } from './summary-facts.ts'
import {
  ChangesPage, OutputPage, PlanPage, SourcesPage, summaryChanges, SummaryList, TasksPage, TurnChangesPage,
  type SummaryAgentItem, type SummaryChanges, type SummaryLocation, type SummaryPage, type SummarySource,
} from './SummaryPages.tsx'
import { SummarySheet } from './SummarySheet.tsx'
import css from './Summary.module.css'

/** Commands and reactive sources injected into {@link OverviewLauncher}. */
export interface OverviewLauncherInjected {
  /** Show a page of the sheet, or close it with null. */
  readonly show: (location: SummaryLocation) => void
  /** Open a workspace file in the right sidebar. */
  readonly openFile: (sessionId: SessionId, path: string) => void
  /** Open the composer's file dialog. */
  readonly addFiles: (sessionId: SessionId) => void
  /** Send a message to the Session. */
  readonly send: (sessionId: SessionId, text: string) => Promise<void>
  /** Put text into the Session's composer and focus it. */
  readonly draft: (sessionId: SessionId, text: string) => void
  /** Keep the job list of a Session current; returns the stop function. */
  readonly watchJobs: (sessionId: SessionId) => () => void
  /** Follow the output of one job; returns the stop function. */
  readonly observeJob: (sessionId: SessionId, job: JobView['id']) => () => void
  /** Ask the Host to stop a job; resolves whether it admitted the request. */
  readonly killJob: (sessionId: SessionId, job: JobView['id']) => Promise<boolean>
  /** Open a CLI worker transcript tab in the right sidebar. */
  readonly openWorker?: ((runId: string) => void) | undefined
  /** Request cancellation of a live CLI worker run. */
  readonly stopWorker?: ((runId: string) => Promise<boolean>) | undefined
  /** Pin or unpin a CLI worker run in the summary list. */
  readonly keepWorker?: ((runId: string, kept: boolean) => void) | undefined
  /** Dismiss finished, unpinned CLI worker runs from the summary list. */
  readonly clearFinishedWorkers?: ((runIds: readonly string[]) => void) | undefined
  /** Dismiss the current CLI worker fleet error notice. */
  readonly dismissWorkersError?: (() => void) | undefined
  /** Open an Orsus subagent conversation in the sidebar or main workspace. */
  readonly openSubagent?: ((parentSessionId: SessionId, childSessionId: SessionId, mode: 'one-shot' | 'continuable' | 'unknown') => void) | undefined
  /** Request interruption of a running Orsus subagent conversation. */
  readonly stopSubagent?: ((parentSessionId: SessionId, childSessionId: SessionId, mode: 'one-shot' | 'continuable' | 'unknown') => Promise<boolean>) | undefined
  /** HTTP carrier for deterministic tests. */
  readonly fetcher?: WorkbenchFetch
  readonly hooks: {
    readonly location: ObservableSnapshot<SummaryLocation>
    readonly activeSessionId: ObservableSnapshot<SessionId | undefined>
    readonly jobs: ObservableSnapshot<JobsSnapshot>
    readonly workers: ObservableSnapshot<CliWorkersSnapshot>
    /** Plan of the active Session; empty before the agent writes one. */
    readonly plan: ObservableSnapshot<readonly TodoItem[]>
    readonly facts: ObservableSnapshot<SummaryFacts>
    readonly agentName: ObservableSnapshot<string | undefined>
    readonly shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
  }
}

/** What the changes page hands to the component that adds checkpoints to it. */
export interface SummaryChangesOwnerProps {
  readonly sessionId: SessionId
  /** Whether the viewer may change the Session. */
  readonly editable: boolean
  /** Changed files of the working tree. */
  readonly files: readonly { readonly path: string; readonly added: number; readonly deleted: number }[]
  /** Render the changed files, with a command at the end of their count bar. */
  readonly difference: (action: ReactNode) => ReactNode
  /** Whether restoring a snapshot would change no file. */
  readonly matches: (snapshot: string) => Promise<boolean>
  /** Read the working tree again after files changed. */
  readonly reload: () => void
}

/** Full composed props of {@link OverviewLauncher}. */
export type OverviewLauncherProps =
  & PropsRuntime<'sidebar.right.chrome.leading'>
  & PropsLocale<typeof NS>
  & PropsRenderSlots<'workbench.summary.changes'>
  & InjectFace<OverviewLauncherInjected>

const NO_JOBS: readonly JobView[] = []
type SubagentCatalog = NonNullable<NonNullable<SessionListState['projectionsBySession'][SessionId]>['values']['subagentCatalog']>
type SessionSummary = SessionListState['byId'][SessionId]
const NO_CATALOG: SubagentCatalog = []
const NO_CHILDREN: readonly SessionSummary[] = []
const EMPTY_CLI_WORKERS: CliWorkersSnapshot = {
  agents: [], runs: [], approvals: [], kept: [], cleared: [], checking: false,
}
const PAGE_COPY = {
  plan: 'summary.plan', changes: 'summary.changes', tasks: 'summary.tasks', output: 'summary.output', sources: 'summary.sources',
} as const satisfies Record<Exclude<SummaryPage, 'summary'>, string>

/** Last path segment of the Session's working directory, which names its workspace. */
function folderName(cwd: string | undefined): string {
  return cwd?.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1) ?? ''
}

function isLiveCliRun(run: CliWorkerRun): boolean {
  return run.status === 'queued' || run.status === 'running' || run.status === 'paused'
}

function singleLine(text: string | undefined): string {
  return (text ?? '').replace(/\s+/gu, ' ').trim()
}

function buildCollaboratingAgents(options: {
  readonly sessionId: SessionId
  readonly catalog: SubagentCatalog
  /** Summaries of the Session's subagents. */
  readonly children: readonly SessionSummary[]
  readonly statuses: ReadonlyMap<SessionId, { readonly running: boolean | undefined; readonly pendingInteraction?: unknown }> | undefined
  readonly workers: CliWorkersSnapshot
  readonly subagentFallbackName: string
  readonly show: (location: SummaryLocation) => void
  readonly openWorker?: ((runId: string) => void) | undefined
  readonly stopWorker?: ((runId: string) => Promise<boolean>) | undefined
  readonly keepWorker?: ((runId: string, kept: boolean) => void) | undefined
  readonly openSubagent?: ((parentSessionId: SessionId, childSessionId: SessionId, mode: 'one-shot' | 'continuable' | 'unknown') => void) | undefined
  readonly stopSubagent?: ((parentSessionId: SessionId, childSessionId: SessionId, mode: 'one-shot' | 'continuable' | 'unknown') => Promise<boolean>) | undefined
}): readonly SummaryAgentItem[] {
  const {
    sessionId, catalog, children, statuses, workers, subagentFallbackName, show,
    openWorker, stopWorker, keepWorker, openSubagent, stopSubagent,
  } = options
  const summaries = new Map(children.map(summary => [summary.id, summary]))
  const askingRuns = new Set(workers.approvals.map(item => item.runId))
  const cliRuns = workers.runs.filter(run =>
    run.conversation === `session:${sessionId}`
    && run.harnessId !== 'orsus'
    && (isLiveCliRun(run) || askingRuns.has(run.runId) || workers.kept.includes(run.runId) || !workers.cleared.includes(run.runId)))

  const cliItems: SummaryAgentItem[] = cliRuns.map((run) => {
    const asking = askingRuns.has(run.runId)
    const active = asking || isLiveCliRun(run)
    const kept = workers.kept.includes(run.runId)
    const name = workers.agents.find(agent => agent.id === run.harnessId)?.displayName ?? run.harnessId
    const task = singleLine(run.label || run.prompt)
    return {
      key: `cli:${run.runId}`,
      cliRunId: run.runId,
      harnessId: run.harnessId,
      name,
      task: task === name ? '' : task,
      status: asking ? 'asking' : run.status,
      active,
      startedAt: run.startedAt ?? run.createdAt,
      endedAt: run.endedAt,
      kept,
      open: openWorker === undefined ? undefined : () => {
        show(null)
        openWorker(run.runId)
      },
      stop: active && stopWorker !== undefined ? () => stopWorker(run.runId) : undefined,
      toggleKeep: keepWorker === undefined ? undefined : () => { keepWorker(run.runId, !kept) },
    }
  })

  const seenSubagents = new Set<SessionId>()
  const subagentEntries: {
    readonly id: SessionId
    readonly mode: 'one-shot' | 'continuable' | 'unknown' | 'external'
    readonly label?: string | undefined
    readonly createdAt?: number | undefined
  }[] = []
  for (const entry of catalog) {
    seenSubagents.add(entry.id)
    subagentEntries.push(entry)
  }
  for (const summary of children) {
    if (summary.origin === 'subagent' && summary.parentId === sessionId && !seenSubagents.has(summary.id)) {
      seenSubagents.add(summary.id)
      subagentEntries.push({
        id: summary.id,
        mode: 'unknown',
        label: summary.projectionValues?.subagent?.label,
        createdAt: summary.updatedAt,
      })
    }
  }

  const subagentItems: SummaryAgentItem[] = subagentEntries.map((entry) => {
    const summary = summaries.get(entry.id)
    const liveStatus = statuses?.get(entry.id)
    const external = entry.mode === 'external'
    const running = !external && (liveStatus?.running ?? summary?.running) === true
    const asking = !external && liveStatus?.pendingInteraction !== undefined
    const active = asking || running
    const timing = summary?.projectionValues?.subagentTiming
    const completed = !active && (external || timing?.lastTurnCompleted !== false)
    const name = singleLine(entry.label ?? summary?.projectionValues?.subagent?.label) || subagentFallbackName
    const rawTask = singleLine(summary?.title ?? summary?.displayTitle)
    const navigableMode = entry.mode === 'external' ? undefined : entry.mode
    return {
      key: `subagent:${entry.id}`,
      harnessId: 'orsus',
      name,
      task: rawTask === name || rawTask === entry.id ? '' : rawTask,
      status: asking ? 'asking' : running ? 'running' : completed ? 'completed' : 'cancelled',
      active,
      ...(timing !== undefined
        ? {
          settledMs: timing.settledMs + (!active && timing.active !== undefined
            ? Math.max(0, timing.active.through - timing.active.since)
            : 0),
          activeSince: timing.active?.since,
        }
        : {
          startedAt: entry.createdAt ?? summary?.updatedAt,
          endedAt: summary?.updatedAt,
        }),
      open: navigableMode === undefined || openSubagent === undefined ? undefined : () => {
        show(null)
        openSubagent(sessionId, entry.id, navigableMode)
      },
      stop: active && navigableMode !== undefined && stopSubagent !== undefined
        ? () => stopSubagent(sessionId, entry.id, navigableMode)
        : undefined,
    }
  })

  return [...cliItems, ...subagentItems].sort((left, right) => {
    if (left.active !== right.active) return left.active ? -1 : 1
    if (left.status === 'asking' && right.status !== 'asking') return -1
    if (right.status === 'asking' && left.status !== 'asking') return 1
    return 0
  })
}

function SummaryContent(props: OverviewLauncherProps & {
  readonly sessionId: SessionId
  readonly location: NonNullable<SummaryLocation>
  readonly collaboratingAgents: readonly SummaryAgentItem[]
  readonly workersError: boolean
}): ReactNode {
  const {
    sessionId, location, collaboratingAgents, workersError,
    useSessions, useJobs, usePlan, useFacts, useAgentName, useSessionAccess,
    show, openFile, addFiles, send, draft, watchJobs, observeJob, killJob,
    clearFinishedWorkers, dismissWorkersError, fetcher, renderSlot, t,
  } = props
  const { page } = location
  // A Turn's record belongs to its Session; with another Session in view the page shows that one's working tree.
  const turn = page === 'changes' && location.turn?.sessionId === sessionId ? location.turn.changes : undefined
  const plan = usePlan(steps => steps)
  const facts = useFacts(value => value)
  const jobs = useJobs(snapshot => snapshot.rows[sessionId] ?? NO_JOBS)
  const observed = useJobs(snapshot => snapshot.observed)
  const agent = useAgentName(name => name) ?? t('summary.agent')
  const workspace = useSessions(state => folderName(state.byId[sessionId]?.cwd))
  const editable = useSessionAccess(sessionId, 'session/prompt')
  const [changes, setChanges] = useState<SummaryChanges>({ state: 'loading' })
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => { setRevision(count => count + 1) }, [])
  const matches = useCallback(
    (snapshot: string) => fetchSnapshotMatch(sessionId, snapshot, fetcher),
    [sessionId, fetcher],
  )

  useEffect(() => watchJobs(sessionId), [sessionId, watchJobs])

  // The list and the change page read the working tree when they open, so returning to either shows its current state.
  const readsChanges = turn === undefined && (page === 'summary' || page === 'changes' || page === 'sources')
  useEffect(() => {
    if (!readsChanges) return
    const controller = new AbortController()
    fetchGitStatus(sessionId, controller.signal, fetcher).then((status) => {
      if (!controller.signal.aborted) setChanges(summaryChanges(status))
    }, (error: unknown) => {
      if (!controller.signal.aborted) setChanges({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    })
    return () => { controller.abort() }
  }, [sessionId, readsChanges, page, fetcher, revision])

  const difference = (action: ReactNode): ReactNode =>
    <ChangesPage sessionId={sessionId} changes={changes} fetcher={fetcher} action={action} retry={reload} t={t} />
  const changed = changes.state === 'ready' ? [...new Set(changes.files.map(file => file.path))] : []
  const sources: readonly SummarySource[] = [
    ...changed.map(path => ({ path, workspace: true })),
    ...facts.attachments.filter(name => !changed.includes(name)).map(path => ({ path, workspace: false })),
  ]
  const openSource = (path: string): void => {
    show(null)
    openFile(sessionId, path)
  }

  if (page === 'summary') {
    return (
      <SummaryList
        plan={plan}
        workspace={workspace}
        changes={changes}
        jobs={jobs}
        output={facts.output}
        sources={sources}
        agents={collaboratingAgents}
        workersError={workersError}
        onDismissWorkersError={dismissWorkersError}
        onClearFinishedWorkers={clearFinishedWorkers}
        editable={editable}
        show={show}
        openSource={openSource}
        t={t}
        addSource={() => {
          show(null)
          addFiles(sessionId)
        }}
      />
    )
  }
  return (
    <>
      <div className={css.head}>
        <Button size="xs" aria-label={t('summary.back')} icon={<ArrowLeft size={14} aria-hidden="true" />}
          onClick={() => { show({ page: 'summary' }) }}>
          {t('summary.title')}
        </Button>
        <ChevronRight size={14} aria-hidden="true" />
        <strong>{turn === undefined ? t(PAGE_COPY[page]) : t('summary.turnChanges', { turn: String(turn.turn) })}</strong>
      </div>
      <div data-summary-page={page}>
        {page === 'plan' && <PlanPage plan={plan} agent={agent} editable={editable} t={t} send={text => send(sessionId, text)} />}
        {turn !== undefined && <TurnChangesPage key={turn.seq} turn={turn} t={t} />}
        {page === 'changes' && turn === undefined && renderSlot('workbench.summary.changes', {
          sessionId, editable, matches, reload,
          files: changes.state === 'ready' ? changes.files : [],
          difference,
        }, { fallback: difference(null) })}
        {page === 'tasks' && (
          <TasksPage key={location.job} sessionId={sessionId} jobs={jobs} observed={observed} initial={location.job}
            editable={editable} observe={observeJob} kill={killJob} t={t} />
        )}
        {page === 'output' && (
          <OutputPage output={facts.output} editable={editable} t={t}
            followUp={(text) => {
              show(null)
              draft(sessionId, text)
            }} />
        )}
        {page === 'sources' && <SourcesPage sources={sources} openSource={openSource} t={t} />}
      </div>
    </>
  )
}

/**
 * Render the summary button of the Conversation header and, while a page is open, its sheet.
 * @param props - Session sources and the commands the pages offer.
 * @returns the button and optional sheet; nothing outside the Conversation.
 */
export function OverviewLauncher(props: OverviewLauncherProps): ReactNode {
  const {
    useLocation, useActiveSessionId, useShortcuts, usePanelInfo, useSessions, useSessionStatus,
    openWorker, stopWorker, keepWorker, openSubagent, stopSubagent, show, t,
  } = props
  const useWorkers = (props as Partial<Pick<OverviewLauncherProps, 'useWorkers'>>).useWorkers
  const workers = useWorkers === undefined ? EMPTY_CLI_WORKERS : useWorkers(value => value)
  const statuses = useSessionStatus(value => value)
  const onConversation = usePanelInfo(info => info.activePanelId === null)
  const sessionId = useActiveSessionId(value => value)
  const catalog = useSessions(state => sessionId === undefined
    ? NO_CATALOG
    : state.projectionsBySession[sessionId]?.values.subagentCatalog ?? NO_CATALOG)
  // Other Sessions change all the time; only this Session's subagents redraw the button.
  const children = useSessions((state) => {
    if (sessionId === undefined) return NO_CHILDREN
    const listed = new Set(catalog.map(entry => entry.id))
    return Object.values(state.byId).filter(summary =>
      listed.has(summary.id) || (summary.origin === 'subagent' && summary.parentId === sessionId))
  }, shallowEqual)
  const location = useLocation(value => value)
  const shortcut = useShortcuts(entries => entries.find(entry => entry.id === 'sidebar.overview.toggle'))
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const available = onConversation && sessionId !== undefined
  const subagentFallbackName = t('summary.agents.subagent')

  const collaboratingAgents = useMemo(
    () => sessionId === undefined
      ? []
      : buildCollaboratingAgents({
        sessionId,
        catalog,
        children,
        statuses,
        workers,
        subagentFallbackName,
        show,
        openWorker,
        stopWorker,
        keepWorker,
        openSubagent,
        stopSubagent,
      }),
    [
      sessionId, catalog, children, statuses, workers, subagentFallbackName, show,
      openWorker, stopWorker, keepWorker, openSubagent, stopSubagent,
    ],
  )
  const hasActiveAgents = collaboratingAgents.some(agent => agent.active)
  const waiting = collaboratingAgents.filter(agent => agent.status === 'asking').length
  const label = waiting === 0 ? t('summary.title') : t('summary.titleWaiting', { count: String(waiting) })

  // The summary belongs to the Conversation: leaving it closes the sheet.
  useEffect(() => {
    if (!available && location !== null) show(null)
  }, [available, location, show])

  if (!onConversation) return null
  const open = available && location !== null
  return (
    <>
      <Tooltip label={label} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500}>
        <Button ref={anchor} size="sm" className={css.trigger} aria-label={label} aria-haspopup="dialog"
          aria-expanded={open} aria-controls={open ? id : undefined} aria-keyshortcuts={shortcut?.aria} disabled={sessionId === undefined}
          data-workbench-overview-toggle="" onClick={() => { show(open ? null : { page: 'summary' }) }}
          icon={<List size={16} aria-hidden="true" />}>
          {waiting > 0
            ? <span className={css.waitingMark} data-overview-waiting-mark="" aria-hidden="true">{waiting}</span>
            : hasActiveAgents && <span className={css.activeMark} data-overview-active-mark="" aria-hidden="true" />}
        </Button>
      </Tooltip>
      {open && (
        <SummarySheet anchor={anchor} id={id} title={t('summary.title')} view={location.page} sessionId={sessionId} close={() => { show(null) }}
          size={location.page === 'summary' || location.page === 'changes' ? location.page : 'detail'}>
          <SummaryContent
            key={sessionId}
            {...props}
            sessionId={sessionId}
            location={location}
            collaboratingAgents={collaboratingAgents}
            workersError={workers.error !== undefined && collaboratingAgents.some(agent => agent.cliRunId !== undefined)}
          />
        </SummarySheet>
      )}
    </>
  )
}
