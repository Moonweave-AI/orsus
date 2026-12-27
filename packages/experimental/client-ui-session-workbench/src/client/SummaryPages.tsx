/**
 * Pages of the Session summary: the section list, then plan, changes, background tasks, output and sources.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/SummaryPages
 */

import { useEffect, useState, type ReactNode } from 'react'
import {
  Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, FileCode2, FileText, GitBranch, ListChecks, Plus,
  ScrollText, SquareTerminal, Trash2,
} from 'lucide-react'
import type { JobsSnapshot, JobView } from '@moonweaveai/orsus-api-job-controller/client'
import type { SessionChangesViews } from '@moonweaveai/orsus-client-ui-conversation/client'
import { ErrorBar,
  Button, EmptyState, ErrorState, IconButton, kit, relativeTime, isComposingKey, SkeletonRows, ProgressTrack,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TodoItem } from '@moonweaveai/orsus-tool-todo/client'
import type { WorkbenchDiffHunk, WorkbenchGitFileEntry, WorkbenchGitStatusResponse } from '../types.ts'
import { fetchGitDiff, type WorkbenchFetch } from './api.ts'
import type { NS } from './locales.ts'
import type { CommandOutput } from './summary-facts.ts'
import css from './Summary.module.css'

/** Translator of the workbench namespace. */
type T = PropsLocale<typeof NS>['t']

/** Pages of the summary sheet. */
export type SummaryPage = 'summary' | 'plan' | 'changes' | 'tasks' | 'output' | 'sources'

/** One Turn's recorded changes, as a "review changes" request hands them over. */
export type RecordedTurn = NonNullable<Parameters<SessionChangesViews['show']>[1]>

/**
 * Open page, with the job to expand on the tasks page; null while the sheet is closed. On the changes page, `turn`
 * shows that Turn's record while its Session is in view, and the current working tree is shown without it.
 */
export type SummaryLocation = {
  readonly page: SummaryPage
  readonly job?: string
  readonly turn?: { readonly sessionId: SessionId; readonly changes: RecordedTurn }
} | null

/** Working-tree state of the Session, or why it cannot be shown. */
export type SummaryChanges =
  | { readonly state: 'loading' }
  | { readonly state: 'absent' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'ready'; readonly branch: string | null; readonly files: readonly ChangedFile[] }

/** One changed file of one Git group. */
export interface ChangedFile extends WorkbenchGitFileEntry {
  readonly staged: boolean
}

/**
 * Reduce a Git status response to what the summary shows.
 * @param status - Host answer.
 * @returns changed files in staged, unstaged, untracked order.
 */
export function summaryChanges(status: WorkbenchGitStatusResponse): SummaryChanges {
  if (!status.ok) return { state: 'failed', message: status.error }
  if (!status.isRepo) return { state: 'absent' }
  return {
    state: 'ready',
    branch: status.branch,
    files: [
      ...status.staged.map(file => ({ ...file, staged: true })),
      ...[...status.unstaged, ...status.untracked].map(file => ({ ...file, staged: false })),
    ],
  }
}

function isLive(job: JobView): boolean {
  return job.status === 'running' || job.status === 'stopping'
}

/** Compact elapsed time: seconds below a minute, then minutes, then hours and minutes. */
function elapsed(milliseconds: number, t: T): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60) return t('summary.seconds', { count: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('summary.minutes', { count: minutes })
  return t('summary.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

/** How long ago a job ended. */
function ago(at: number, now: number, t: T): string {
  const { unit, n } = relativeTime(at, now)
  return t(`summary.ago.${unit}`, { n })
}

/** Current time, refreshed while a live duration is on screen. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [live])
  return now
}

function Counts({ files, t }: { readonly files: readonly Pick<ChangedFile, 'added' | 'deleted'>[]; readonly t: T }): ReactNode {
  const added = files.reduce((total, file) => total + file.added, 0)
  const deleted = files.reduce((total, file) => total + file.deleted, 0)
  return (
    <span className={css.counts} data-summary-counts="">
      <span className={css.added}>{t('review.stat.added', { count: added })}</span>{' '}
      <span className={css.deleted}>{t('review.stat.deleted', { count: deleted })}</span>
    </span>
  )
}

/** One source: a button when the file can be opened, plain text otherwise. */
function Source({ path, truncate, open }: {
  readonly path: string
  readonly truncate: boolean
  readonly open: (() => void) | undefined
}): ReactNode {
  const content = <><FileText size={16} aria-hidden="true" /><span className={truncate ? css.truncate : css.grow} title={path}>{path}</span></>
  return open === undefined
    ? <div className={css.source}>{content}</div>
    : <button type="button" className={css.source} onClick={open}>{content}</button>
}

/** What the summary knows about the sources of a Session. */
export interface SummarySource {
  readonly path: string
  /** Whether the path names a workspace file that can be opened. */
  readonly workspace: boolean
}

/** Props of {@link SummaryList}. */
export interface SummaryListProps {
  readonly plan: readonly TodoItem[]
  readonly workspace: string
  readonly changes: SummaryChanges
  readonly jobs: readonly JobView[]
  readonly output: CommandOutput | undefined
  readonly sources: readonly SummarySource[]
  readonly editable: boolean
  readonly show: (location: SummaryLocation) => void
  readonly openSource: (path: string) => void
  readonly addSource: () => void
  readonly t: T
}

/**
 * Render the section list: where the plan stands, what changed, what runs, and what the Session works from.
 * @param props - Session facts and the callbacks that open a page or a file.
 * @returns the list.
 */
export function SummaryList({
  plan, workspace, changes, jobs, output, sources, editable, show, openSource, addSource, t,
}: SummaryListProps): ReactNode {
  const completed = plan.filter(step => step.status === 'completed').length
  const current = plan.find(step => step.status === 'in_progress') ?? plan.find(step => step.status === 'pending')
  const running = jobs.filter(isLive)
  const now = useNow(running.length > 0)
  return (
    <div className={css.list}>
      <section data-summary-section="plan">
        <h3>{t('summary.plan')}</h3>
        <button type="button" className={css.row} onClick={() => { show({ page: 'plan' }) }}>
          <ListChecks size={16} aria-hidden="true" />
          <span className={`${css.grow} ${css.truncate}`}>
            {current?.content ?? (plan.length > 0 ? t('summary.planDone') : t(editable ? 'summary.addStep' : 'summary.planEmpty'))}
          </span>
          <span className={css.muted}>{t('summary.planCount', { completed, total: plan.length })}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </section>
      {(changes.state === 'ready' || changes.state === 'failed') && (
        <section data-summary-section="changes">
          <h3>{t('summary.changes')}</h3>
          <button type="button" className={css.row} onClick={() => { show({ page: 'changes' }) }}>
            <GitBranch size={16} aria-hidden="true" />
            {changes.state === 'failed'
              ? <span className={`${css.grow} ${css.error}`}>{t('review.error.load')}</span>
              : (
                <>
                  <span className={`${css.grow} ${css.truncate}`}>
                    {changes.branch === null ? workspace : t('summary.branchOf', { workspace, branch: changes.branch })}
                  </span>
                  <Counts files={changes.files} t={t} />
                </>
              )}
          </button>
        </section>
      )}
      <section data-summary-section="tasks">
        <h3>
          <button type="button" className={css.headLink} onClick={() => { show({ page: 'tasks' }) }}>
            {t('summary.tasks')}<span>{running.length}</span><ChevronRight size={14} aria-hidden="true" />
          </button>
        </h3>
        {running.map(job => (
          <button key={job.id} type="button" className={css.row} onClick={() => { show({ page: 'tasks', job: job.id }) }}>
            <SquareTerminal size={16} aria-hidden="true" />
            <span className={`${css.grow} ${css.truncate}`}>{job.label}</span>
            <span className={css.muted}>{elapsed(now - job.startedAt, t)}</span>
          </button>
        ))}
        {running.length === 0 && jobs.length > 0 && (
          <button type="button" className={css.row} onClick={() => { show({ page: 'tasks' }) }}>{t('summary.finishedTasks')}</button>
        )}
        <button type="button" className={css.row} onClick={() => { show({ page: 'output' }) }}>
          <ScrollText size={16} aria-hidden="true" />
          <span className={css.grow}>{t('summary.latestOutput')}</span>
          <span className={`${css.muted} ${css.truncate}`}>{output?.command ?? '—'}</span>
        </button>
      </section>
      <section data-summary-section="sources">
        <h3>
          {t('summary.sources')}
          {editable && (
            <Button size="xs" className={css.addSource} aria-label={t('summary.addSource')} onClick={addSource}
              icon={<Plus size={16} aria-hidden="true" />} />
          )}
        </h3>
        {sources.length === 0 && <div className={css.source}>{t('summary.noSources')}</div>}
        {sources.slice(0, 3).map(({ path, workspace: openable }) => (
          <Source key={path} path={path} truncate open={openable ? () => { openSource(path) } : undefined} />
        ))}
        {sources.length > 3 && (
          <button type="button" className={css.row} onClick={() => { show({ page: 'sources' }) }}>
            {t('summary.allSources', { count: sources.length })}<ChevronRight size={14} aria-hidden="true" />
          </button>
        )}
      </section>
    </div>
  )
}

/**
 * Render every source of the Session.
 * @param props - sources and the callback that opens a workspace file.
 * @returns the source list.
 */
export function SourcesPage({ sources, openSource }: Pick<SummaryListProps, 'sources' | 'openSource'>): ReactNode {
  return (
    <div className={css.sources}>
      {sources.map(({ path, workspace }) => (
        <Source key={path} path={path} truncate={false} open={workspace ? () => { openSource(path) } : undefined} />
      ))}
    </div>
  )
}

/** A plan edit handed to the agent, shown until the plan changes. */
interface PlanEdit {
  readonly kind: 'added' | 'removed'
  readonly step: string
  readonly plan: readonly TodoItem[]
}

/** Props of {@link PlanPage}. */
export interface PlanPageProps {
  readonly plan: readonly TodoItem[]
  readonly agent: string
  readonly editable: boolean
  /** Send a message to the Session, which owns its plan and rewrites it. */
  readonly send: (text: string) => Promise<void>
  readonly t: T
}

/**
 * Render the plan with its progress. The agent owns the plan, so adding or removing a step asks it to.
 * @param props - steps, the agent's name, edit permission and the send callback.
 * @returns the plan page.
 */
export function PlanPage({ plan, agent, editable, send, t }: PlanPageProps): ReactNode {
  const [draft, setDraft] = useState('')
  const [edit, setEdit] = useState<PlanEdit | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const completed = plan.filter(step => step.status === 'completed').length
  const percent = plan.length === 0 ? 0 : Math.round(completed * 100 / plan.length)
  const pending = edit !== null && edit.plan === plan ? edit : null

  const request = (kind: PlanEdit['kind'], step: string): void => {
    setBusy(true)
    setError(null)
    send(t(kind === 'added' ? 'summary.planAddMessage' : 'summary.planRemoveMessage', { step })).then(() => {
      setEdit({ kind, step, plan })
      if (kind === 'added') setDraft('')
    }, (reason: unknown) => {
      setError(t('summary.planEditFailed', { agent, message: reason instanceof Error ? reason.message : String(reason) }))
    }).finally(() => { setBusy(false) })
  }

  return (
    <div className={css.plan}>
      {plan.length === 0 ? (
        <EmptyState compact centered illustration="tasks" title={t('summary.planEmpty')} body={t('summary.planEmptyBody')} />
      ) : (
        <>
          <div className={css.planHead}>
            <span className={css.grow}>{t('summary.progress')}</span>
            <span className={css.muted}>{t('summary.planCount', { completed, total: plan.length })}</span>
          </div>
          <ProgressTrack className={css.planBar} value={percent / 100} label={t('summary.progress')}
            valueText={t('summary.planCount', { completed, total: plan.length })} />
        </>
      )}
      {plan.map((step, index) => (
        <div key={`${index}:${step.content}`} className={css.step} data-status={step.status}>
          <span className={css.stepIcon}>
            {step.status === 'completed'
              ? <Check size={14} className={css.done} aria-hidden="true" />
              : <span className={step.status === 'in_progress' ? css.spinner : css.circle} aria-hidden="true" />}
          </span>
          <span className={css.stepTitle}>{step.content}</span>
          {editable && step.status === 'pending' && (
            <span className={css.stepActions}>
              <IconButton icon={Trash2} size="xs" label={t('summary.removeStep')} disabled={busy}
                onClick={() => { request('removed', step.content) }} />
            </span>
          )}
        </div>
      ))}
      {pending !== null && (
        <div className={css.planLog} role="status">
          {t(pending.kind === 'added' ? 'summary.planAdded' : 'summary.planRemoved', { agent, step: pending.step })}
        </div>
      )}
      {error !== null && <ErrorBar>{error}</ErrorBar>}
      {editable && (
        <label className={css.planAdd}>
          <Plus size={14} aria-hidden="true" />
          <input value={draft} aria-label={t('summary.addStep')} placeholder={t('summary.addStepHint', { agent })} readOnly={busy}
            onChange={(event) => { setDraft(event.target.value) }}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return
              if (event.key !== 'Enter' || busy || draft.trim() === '') return
              event.preventDefault()
              request('added', draft.trim())
            }} />
        </label>
      )}
    </div>
  )
}

/** Props of {@link TasksPage}. */
export interface TasksPageProps {
  readonly sessionId: SessionId
  readonly jobs: readonly JobView[]
  readonly observed: JobsSnapshot['observed']
  readonly initial: string | undefined
  readonly editable: boolean
  readonly observe: (sessionId: SessionId, job: JobView['id']) => () => void
  /** Ask the Host to stop a job; resolves whether it admitted the request. */
  readonly kill: (sessionId: SessionId, job: JobView['id']) => Promise<boolean>
  readonly t: T
}

const STATUS_COPY = {
  running: 'summary.job.running', stopping: 'summary.job.stopping', completed: 'summary.job.completed',
  killed: 'summary.job.stopped', failed: 'summary.job.failed',
} as const

function Job({ sessionId, job, observed, expanded, toggle, now, editable, observe, kill, t }:
  Omit<TasksPageProps, 'jobs' | 'initial'> & {
    readonly job: JobView
    readonly expanded: boolean
    readonly toggle: () => void
    readonly now: number
  }): ReactNode {
  const [refused, setRefused] = useState(false)
  const live = isLive(job)
  const detail = job.progress ?? job.detail
  const log = observed[job.id]
  useEffect(() => expanded ? observe(sessionId, job.id) : undefined, [expanded, job.id, observe, sessionId])
  const stop = (): void => {
    setRefused(false)
    kill(sessionId, job.id).then((admitted) => { setRefused(!admitted) }, () => { setRefused(true) })
  }
  return (
    <div className={css.job} data-status={job.status}>
      <button type="button" className={css.jobHead} aria-expanded={expanded} onClick={toggle}>
        {live
          ? <span className={css.spinner} aria-hidden="true" />
          : job.status === 'failed' ? <CircleAlert size={16} aria-hidden="true" />
            : job.status === 'completed' ? <CircleCheck size={16} aria-hidden="true" /> : <SquareTerminal size={16} aria-hidden="true" />}
        <span className={css.jobText}>
          <code>{job.label}</code>
          {live && job.status === 'running'
            ? detail !== undefined && <span>{detail}</span>
            : (
              <span>
                <span className={css.jobStatus}>{t(STATUS_COPY[job.status])}</span>
                {detail !== undefined && ` · ${detail}`}
                {job.finishedAt !== undefined && ` · ${ago(job.finishedAt, now, t)}`}
              </span>
            )}
        </span>
        <span className={css.jobTime}>{elapsed((live ? now : job.finishedAt ?? job.startedAt) - job.startedAt, t)}</span>
        {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      </button>
      {expanded && (
        <div className={css.jobBody}>
          {log?.error === undefined
            ? <pre className={css.log}>{log === undefined || log.text === '' ? t('summary.noOutput') : log.text}</pre>
            : <p className={css.error} role="alert">{t('summary.outputFailed', { message: log.error })}</p>}
          {refused && <ErrorBar>{t('summary.stopFailed')}</ErrorBar>}
          {job.status === 'running' && editable && <Button size="xs" variant="secondary" onClick={stop}>{t('summary.stopTask')}</Button>}
        </div>
      )}
    </div>
  )
}

/**
 * Render running and finished background tasks; opening one shows its output and, while it runs, the stop command.
 * @param props - Session jobs, their observed output, the job to expand first and the job commands.
 * @returns the tasks page.
 */
export function TasksPage({ jobs, initial, ...rest }: TasksPageProps): ReactNode {
  const [selected, setSelected] = useState(initial)
  const { t } = rest
  const now = useNow(jobs.length > 0)
  if (jobs.length === 0) {
    return <EmptyState compact centered illustration="automations" title={t('summary.noTasks')} body={t('summary.noTasksBody')} />
  }
  return (
    <div className={css.jobs}>
      {[true, false].map((live) => {
        const rows = jobs.filter(job => isLive(job) === live)
          .sort((a, b) => live ? a.startedAt - b.startedAt : (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
        return (
          <section key={String(live)}>
            <h3>{t(live ? 'summary.job.running' : 'summary.job.finished')}<span>{rows.length}</span></h3>
            {rows.length === 0 && <p>{t(live ? 'summary.noRunningTasks' : 'summary.noFinishedTasks')}</p>}
            {rows.map(job => (
              <Job key={job.id} {...rest} job={job} now={now} expanded={selected === job.id}
                toggle={() => { setSelected(selected === job.id ? undefined : job.id) }} />
            ))}
          </section>
        )
      })}
    </div>
  )
}

/**
 * Render the latest command with its outcome and output.
 * @param props - the command, edit permission and the callback that starts a follow-up draft.
 * @returns the output page.
 */
export function OutputPage({ output, editable, followUp, t }: {
  readonly output: CommandOutput | undefined
  readonly editable: boolean
  readonly followUp: (text: string) => void
  readonly t: T
}): ReactNode {
  if (output === undefined) {
    return <EmptyState compact centered illustration="code" title={t('summary.noCommands')} body={t('summary.noCommandsBody')} />
  }
  return (
    <div className={css.output}>
      <div className={css.outputHead}>
        <kit.Badge v={output.failed ? 'danger' : 'success'}>{t(output.failed ? 'summary.job.failed' : 'summary.job.completed')}</kit.Badge>
        <code className={css.truncate} title={output.command}>{output.command}</code>
        {output.durationMs !== undefined && <span className={css.jobTime}>{t('summary.duration', { seconds: (output.durationMs / 1000).toFixed(1) })}</span>}
      </div>
      <pre className={css.log}>{output.text === '' ? t('summary.noOutput') : output.text}</pre>
      {editable && (
        <Button size="sm" variant="secondary" onClick={() => {
          followUp(t(output.failed ? 'summary.followUpFailed' : 'summary.followUpDone', { command: output.command }))
        }}>{t('summary.followUp')}</Button>
      )}
    </div>
  )
}

/** Placeholder rows while a change list or one file's difference is read. */
function Loading({ label }: { readonly label: string }): ReactNode {
  return <SkeletonRows rows={2} className={css.loading ?? ''} label={label} />
}

/** Text of a file's difference, loaded when its row opens. */
type DiffState = 'loading' | { readonly error: string } | { readonly hunks: readonly WorkbenchDiffHunk[]; readonly binary: boolean }

function Difference({ sessionId, file, fetcher, t }: {
  readonly sessionId: SessionId
  readonly file: ChangedFile
  readonly fetcher: WorkbenchFetch | undefined
  readonly t: T
}): ReactNode {
  const [diff, setDiff] = useState<DiffState>('loading')
  const { path, staged } = file
  // Each status answer carries new file objects, so an open row reads its difference again.
  useEffect(() => {
    const controller = new AbortController()
    setDiff('loading')
    fetchGitDiff(sessionId, path, staged, controller.signal, fetcher).then((answer) => {
      if (controller.signal.aborted) return
      setDiff(answer.ok ? { hunks: answer.hunks, binary: answer.binary === true } : { error: answer.error })
    }, (error: unknown) => {
      if (!controller.signal.aborted) setDiff({ error: error instanceof Error ? error.message : String(error) })
    })
    return () => { controller.abort() }
  }, [sessionId, file, path, staged, fetcher])
  if (diff === 'loading') return <Loading label={t('review.loadingDiff')} />
  if ('error' in diff) return <p className={css.note} role="alert">{t('review.error.diff')} {diff.error}</p>
  if (diff.binary) return <p className={css.note}>{t('summary.binaryFile')}</p>
  if (diff.hunks.length === 0) return <p className={css.note}>{t('review.emptyDiff')}</p>
  return <Hunks hunks={diff.hunks} />
}

function Hunks({ hunks }: { readonly hunks: readonly WorkbenchDiffHunk[] }): ReactNode {
  return (
    <div className={css.code}>
      {hunks.map((hunk, hunkIndex) => (
        <div key={hunkIndex}>
          <div className={css.line} data-kind="hunk"><span /><span /><span className={css.lineText}>{hunk.header}</span></div>
          {hunk.lines.map((line, index) => (
            <div key={index} className={css.line} data-kind={line.type}>
              <span className={css.lineNo}>{line.oldNo}</span>
              <span className={css.lineNo}>{line.newNo}</span>
              <span className={css.lineText}>{line.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Number the lines of a recorded hunk the way the working-tree hunks arrive from the Host. */
function numbered(hunk: Extract<RecordedDifference, { kind: 'text' }>['hunks'][number]): WorkbenchDiffHunk {
  const { oldStart, oldLines, newStart, newLines } = hunk
  let oldNo = oldStart
  let newNo = newStart
  return {
    oldStart, oldLines, newStart, newLines,
    header: `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
    lines: hunk.lines.map((line) => {
      const text = line.slice(1)
      if (line.startsWith('+')) return { type: 'add', newNo: newNo++, text }
      if (line.startsWith('-')) return { type: 'del', oldNo: oldNo++, text }
      return { type: 'ctx', oldNo: oldNo++, newNo: newNo++, text }
    }),
  }
}

type RecordedDifference = NonNullable<Awaited<ReturnType<RecordedTurn['difference']>>>

function TurnDifference({ turn, index, t }: { readonly turn: RecordedTurn; readonly index: number; readonly t: T }): ReactNode {
  const [diff, setDiff] = useState<'loading' | { readonly error: string } | { readonly record: RecordedDifference | null }>('loading')
  useEffect(() => {
    let current = true
    turn.difference(index).then((record) => {
      if (current) setDiff({ record })
    }, (error: unknown) => {
      if (current) setDiff({ error: error instanceof Error ? error.message : String(error) })
    })
    return () => { current = false }
  }, [turn, index])
  if (diff === 'loading') return <Loading label={t('review.loadingDiff')} />
  if ('error' in diff) return <p className={css.note} role="alert">{t('review.error.diff')} {diff.error}</p>
  if (diff.record === null) return <p className={css.note}>{t('summary.turnGone')}</p>
  if (diff.record.kind !== 'text') {
    return <p className={css.note}>{t(diff.record.kind === 'binary' ? 'summary.binaryFile' : 'summary.oversizedFile')}</p>
  }
  if (diff.record.hunks.length === 0) return <p className={css.note}>{t('review.emptyDiff')}</p>
  return <Hunks hunks={diff.record.hunks.map(numbered)} />
}

/** The count bar and one row per file, the first one open. */
function FileRows<F extends { readonly path: string; readonly added: number; readonly deleted: number }>({
  files, keyOf, difference, action, t,
}: {
  readonly files: readonly F[]
  readonly keyOf: (file: F) => string
  readonly difference: (file: F, index: number) => ReactNode
  readonly action?: ReactNode
  readonly t: T
}): ReactNode {
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({})
  return (
    <div>
      <div className={css.diffBar}><Counts files={files} t={t} /><span className={css.grow}>{t('summary.fileCount', { count: files.length })}</span>{action}</div>
      {files.map((file, index) => {
        const key = keyOf(file)
        const open = toggled[key] ?? index === 0
        return (
          <div key={key} className={css.file}>
            <button type="button" className={css.fileHead} aria-expanded={open} onClick={() => { setToggled({ ...toggled, [key]: !open }) }}>
              {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <FileCode2 size={14} aria-hidden="true" />
              <span className={`${css.fileName} ${css.truncate}`} title={file.path}>{file.path}</span>
              <Counts files={[file]} t={t} />
            </button>
            {open && difference(file, index)}
          </div>
        )
      })}
    </div>
  )
}

/**
 * Render one Turn's recorded changes in the layout of the changes page.
 * @param props - the Turn's record.
 * @returns the page.
 */
export function TurnChangesPage({ turn, t }: { readonly turn: RecordedTurn; readonly t: T }): ReactNode {
  const [files, setFiles] = useState<Awaited<ReturnType<RecordedTurn['files']>> | 'loading'>('loading')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    setError(null)
    turn.files().then((read) => {
      if (current) setFiles(read)
    }, (reason: unknown) => {
      if (current) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { current = false }
  }, [turn])
  if (error !== null) return <ErrorState compact centered title={t('summary.turnError')} desc={error} retryLabel={t('review.retry')} />
  if (files === 'loading') return <Loading label={t('review.loading')} />
  if (files === null) return <EmptyState compact centered illustration="history" title={t('summary.turnGone')} body={t('summary.turnGoneBody')} />
  return <FileRows files={files} keyOf={file => file.path} t={t}
    difference={(_, index) => <TurnDifference turn={turn} index={index} t={t} />} />
}

/**
 * Render the changed files; each row opens its difference in place.
 * @param props - Session, its changes, the optional HTTP carrier and the count bar's command.
 * @returns the changes page.
 */
export function ChangesPage({ sessionId, changes, fetcher, action, retry, t }: {
  readonly sessionId: SessionId
  readonly changes: SummaryChanges
  readonly fetcher: WorkbenchFetch | undefined
  /** Command at the end of the count bar. */
  readonly action?: ReactNode
  /** Reads the working tree again after a failure. */
  readonly retry?: () => void
  readonly t: T
}): ReactNode {
  const files = changes.state === 'ready' ? changes.files : []
  const keyOf = (file: ChangedFile): string => `${file.staged ? 'staged' : 'worktree'}:${file.path}`
  if (changes.state === 'loading') return <Loading label={t('review.loading')} />
  if (changes.state === 'absent') {
    return <EmptyState compact centered illustration="code" title={t('review.notRepo')} body={t('review.notRepoBody')} />
  }
  if (changes.state === 'failed') {
    return (
      <ErrorState
        compact centered title={t('review.error.title')} desc={changes.message} retryLabel={t('review.retry')}
        {...(retry === undefined ? {} : { onRetry: retry })}
      />
    )
  }
  if (files.length === 0) return <EmptyState compact centered illustration="inbox-zero" title={t('review.clean')} body={t('review.cleanBody')} />
  return <FileRows files={files} keyOf={keyOf} action={action} t={t}
    difference={file => <Difference sessionId={sessionId} file={file} fetcher={fetcher} t={t} />} />
}
