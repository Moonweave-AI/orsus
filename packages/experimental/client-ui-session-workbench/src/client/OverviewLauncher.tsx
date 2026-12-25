/**
 * Session summary: the header button and its sheet with the plan, changes, background tasks, output and sources.
 * Opening a page leaves the Conversation and the right sidebar as they are.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/OverviewLauncher
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronRight, List } from 'lucide-react'
import type { JobsSnapshot, JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { Button, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import { fetchGitStatus, fetchSnapshotMatch, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import type { SummaryFacts } from './summary-facts.ts'
import {
  ChangesPage, OutputPage, PlanPage, SourcesPage, summaryChanges, SummaryList, TasksPage, TurnChangesPage,
  type SummaryChanges, type SummaryLocation, type SummaryPage, type SummarySource,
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
  /** HTTP carrier for deterministic tests. */
  readonly fetcher?: WorkbenchFetch
  readonly hooks: {
    readonly location: ObservableSnapshot<SummaryLocation>
    readonly activeSessionId: ObservableSnapshot<SessionId | undefined>
    readonly jobs: ObservableSnapshot<JobsSnapshot>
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
const PAGE_COPY = {
  plan: 'summary.plan', changes: 'summary.changes', tasks: 'summary.tasks', output: 'summary.output', sources: 'summary.sources',
} as const satisfies Record<Exclude<SummaryPage, 'summary'>, string>

/** Last path segment of the Session's working directory, which names its workspace. */
function folderName(cwd: string | undefined): string {
  return cwd?.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1) ?? ''
}

function SummaryContent(props: OverviewLauncherProps & {
  readonly sessionId: SessionId
  readonly location: NonNullable<SummaryLocation>
}): ReactNode {
  const {
    sessionId, location, useSessions, useJobs, usePlan, useFacts, useAgentName, useSessionAccess,
    show, openFile, addFiles, send, draft, watchJobs, observeJob, killJob, fetcher, renderSlot, t,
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
      <SummaryList plan={plan} workspace={workspace} changes={changes} jobs={jobs} output={facts.output} sources={sources}
        editable={editable} show={show} openSource={openSource} t={t}
        addSource={() => {
          show(null)
          addFiles(sessionId)
        }} />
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
        {page === 'sources' && <SourcesPage sources={sources} openSource={openSource} />}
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
  const { useLocation, useActiveSessionId, useShortcuts, usePanelInfo, show, t } = props
  const onConversation = usePanelInfo(info => info.activePanelId === null)
  const sessionId = useActiveSessionId(value => value)
  const location = useLocation(value => value)
  const shortcut = useShortcuts(entries => entries.find(entry => entry.id === 'sidebar.overview.toggle'))
  const anchor = useRef<HTMLButtonElement>(null)
  const id = useId()
  const available = onConversation && sessionId !== undefined

  // The summary belongs to the Conversation: leaving it closes the sheet.
  useEffect(() => {
    if (!available && location !== null) show(null)
  }, [available, location, show])

  if (!onConversation) return null
  const open = available && location !== null
  return (
    <>
      <Tooltip label={t('summary.title')} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500}>
        <Button ref={anchor} size="sm" className={css.trigger} aria-label={t('summary.title')} aria-haspopup="dialog"
          aria-expanded={open} aria-controls={open ? id : undefined} aria-keyshortcuts={shortcut?.aria} disabled={sessionId === undefined}
          data-workbench-overview-toggle="" onClick={() => { show(open ? null : { page: 'summary' }) }}
          icon={<List size={16} aria-hidden="true" />} />
      </Tooltip>
      {open && (
        <SummarySheet anchor={anchor} id={id} title={t('summary.title')} view={location.page} sessionId={sessionId} close={() => { show(null) }}
          size={location.page === 'summary' || location.page === 'changes' ? location.page : 'detail'}>
          <SummaryContent key={sessionId} {...props} sessionId={sessionId} location={location} />
        </SummarySheet>
      )}
    </>
  )
}
