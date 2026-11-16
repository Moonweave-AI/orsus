/** Compact task detail with the authorized agreement, execution history, and outputs. */
import { useCallback, useId, useRef, useState } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { Button, Input, SegmentedTabs, StateDot, Tooltip, IconCloseOutlineRegular,
  IconDeliverDocRegular, IconChevronRightOutlineRegular, IconChevronDownOutlineRegular, IconClockOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { TaskStatus } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { spaceRunLabel } from './run-outcome.ts'
import { teamTaskLabel } from './team-presentation.ts'
import { relativeTime, taskTimeline, type TimelineKey } from './team-view.ts'
import type { SpaceKey } from './locales.ts'
import { StatusChip } from './SpaceWorkVisuals.tsx'
import { SpaceAiReview } from './SpaceNativeWork.tsx'
import { SpaceTaskOutputs } from './SpaceTaskOutputs.tsx'
import { relationTargetLink } from './relation-navigation.ts'
import css from './SpaceTaskPeek.module.css'

type ResourceReader = Pick<PropsRuntime<'main'>, 'useResource'>
const TIMELINE_LABEL = { created: 'teams.timeline.created', started: 'teams.timeline.started', submitted: 'teams.submission',
  accepted: 'teams.timeline.accepted', updated: 'teams.timeline.updated' } as const satisfies Record<TimelineKey, SpaceKey>
const STATUS_DOT = { draft: 'idle', queued: 'idle', running: 'ongoing', waiting: 'warning', paused: 'idle',
  failed: 'error', rework: 'warning', review: 'warning', done: 'done', cancelled: 'idle' } as const satisfies Record<TaskStatus, string>

/**
 * Render one task without leaving its team list.
 * @param props - authorized task resource, snapshot, navigation, and lifecycle actions.
 * @returns the dismissible task detail panel.
 */
export function SpaceTaskPeek({ taskId, screen, onClose, t, openPage, openSession, openContentReference, actions, humanTask,
  requestNativeReview, useResource, embedded = false }:
ResourceReader & Pick<SpaceInjected, 't' | 'openPage' | 'openSession' | 'openContentReference' | 'actions' | 'humanTask' | 'requestNativeReview'> & {
  embedded?: boolean
  taskId: string
  screen: SpaceScreen
  onClose: () => void
}) {
  const panelId = useId()
  const [tab, setTab] = useState<'overview' | 'execution' | 'outputs'>('overview')
  const [runLimit, setRunLimit] = useState(5)
  const [basis, setBasis] = useState('')
  const [pending, setPending] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const peekFocus = useRef<HTMLElement | null>(null)
  const resource = useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'task', { pageId: taskId }))
  const denied = teamResourceDenied(resource)
  const task = !denied && resource.value?.kind === 'task' ? resource.value.value : undefined
  const status = task?.status
  const snapshot = denied || task === null ? null : screen.snapshot
  const page = snapshot?.pages.find(item => item.id === taskId)
  const owner = snapshot?.agents.find(item => item.id === task?.assigneeId)
  const person = snapshot?.principals.find(item => item.id === task?.assigneeId)
  const ownerName = owner?.name ?? person?.displayName ?? t('teams.none')
  const ownerAvatar = owner?.avatar ?? person?.avatar ?? { kind: 'monogram' as const }
  const agreement = snapshot?.taskMeta.find(item => item.pageId === taskId)
  const runs = snapshot?.runs.filter(run => run.taskPageId === taskId).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)) ?? []
  const outputs = snapshot?.taskOutputs?.filter(output => output.taskId === taskId) ?? []
  const plans = snapshot?.planItems.filter(item => item.taskPageId === taskId && item.planRevision === agreement?.planRevision) ?? []
  const linked = snapshot?.references.filter(reference => reference.fromPageId === taskId && reference.kind !== 'output') ?? []
  const projects = snapshot?.projects.filter(project => project.taskIds.includes(taskId)) ?? []
  const activeRun = runs.find(run => run.endedAt === null)
  const [now] = useState(() => Date.now())
  const canWrite = snapshot?.creatableParentPageIds.includes(taskId) === true
  const canStart = page?.status === 'draft' || page?.status === 'queued' || page?.status === 'rework'
  const humanAction = task?.humanActions.includes('submit') === true ? 'submit'
    : task?.humanActions.includes('accept') === true ? 'accept' : task?.humanActions.includes('start') === true ? 'start' : null
  const advanceHuman = (): void => {
    if (humanAction === null) return
    setPending(true); setActionError(null)
    void humanTask(taskId, humanAction, basis).then(() => {
      if (humanAction !== 'start') setBasis('')
      peekFocus.current?.focus()
    }, (error: unknown) => {
      setActionError(error instanceof Error ? error.message : String(error))
    }).finally(() => { setPending(false) })
  }
  const focusPeek = useCallback((node: HTMLElement | null): void => { peekFocus.current = node; node?.focus() }, [])
  return <section className={embedded ? css.embedded : css.peek} data-team-task-peek role={embedded ? 'region' : 'dialog'} aria-label={page?.title ?? t('task.new')} tabIndex={-1}
    ref={embedded ? peekFocus : focusPeek} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <header className={css.peekHeader}><div><span className={css.secondary}>{t('teams.tasks')}</span>
      <h2>{page?.title ?? task?.title ?? t('task.new')}</h2></div>
    {embedded ? null : <Tooltip label={t('teams.closePeek')}><Button size="sm" variant="ghost" className={css.closeButton}
      aria-label={t('teams.closePeek')} onClick={onClose}><IconCloseOutlineRegular size={18} /></Button></Tooltip>}
    </header>
    <div className={css.peekTools}>
      {status == null ? null : <StatusChip tone={STATUS_DOT[status]}>{task == null ? t(`status.${status}`) : teamTaskLabel(task, t)}</StatusChip>}
      <Button size="sm" variant="ghost" onClick={() => { openPage(taskId) }}>{t('teams.openPage')}<IconChevronRightOutlineRegular size={14} /></Button>
    </div>
    <div className={css.taskContext}>
      {task == null ? null : <div className={css.owner}>
        <span className={css.secondary}>{t('task.assignee')}</span>
        {owner === undefined && person === undefined ? null
          : <Avatar avatar={ownerAvatar} name={ownerName} src={ownerAvatar.kind === 'image' ? screen.avatars[ownerAvatar.blobId] : undefined} />}
        <strong>{ownerName}</strong>
      </div>}
      {projects.length === 0 ? null : <div className={css.projects}>
        {projects.map(project => <span className={css.projectChip} key={project.projectId}>{project.title}</span>)}</div>}
      {resource.status !== 'failed' ? null : <p className={css.notice} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}
        <Button size="sm" variant="ghost" onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></p>}
      {actionError === null ? null : <p className={css.notice} role="alert">{actionError}</p>}
      {task?.acceptanceReason == null ? null : <p className={css.notice} role="status">{teamTaskLabel(task, t)}</p>}
      {task?.human !== false || resource.status !== 'live' || runs.length === 0 ? null : <div className={css.reviewArea}>
        <SpaceAiReview taskId={taskId} screen={screen} t={t} actions={actions} useResource={useResource}
          requestNativeReview={requestNativeReview} openSession={openSession} />
      </div>}
      {task == null || resource.status !== 'live' ? null : task.human ? humanAction === null ? null : <form className={css.peekActions} onSubmit={(event) => {
        event.preventDefault(); advanceHuman()
      }}>{humanAction === 'start' ? null : <label><span>{t(humanAction === 'submit' ? 'teams.submission' : 'run.basis')}</span>
          <Input className={css.basisField ?? ''} aria-label={t(humanAction === 'submit' ? 'teams.submission' : 'run.basis')} value={basis} disabled={pending}
            onChange={(event) => { setBasis(event.target.value) }} /></label>}
        <Button size="sm" type="submit" variant="primary" disabled={pending || (humanAction !== 'start' && basis.trim() === '')}>
          {t(humanAction === 'start' ? 'teams.startHuman' : humanAction === 'submit' ? 'teams.submitHuman' : 'run.accept')}</Button></form>
        : activeRun?.phase === 'submitted' ? <details className={css.manualAcceptance}>
          <summary><IconChevronDownOutlineRegular size={14} />{t('native.manualAcceptance')}</summary><form className={css.peekActions} onSubmit={(event) => {
            event.preventDefault(); setPending(true)
            void actions.accept(basis, taskId).then((accepted) => { if (accepted) peekFocus.current?.focus() })
              .finally(() => { setPending(false) })
          }}><label><span>{t('run.basis')}</span><Input className={css.basisField ?? ''} aria-label={t('run.basis')} value={basis}
              onChange={(event) => { setBasis(event.target.value) }} /></label>
            <Button size="sm" type="submit" disabled={!canWrite || pending || basis.trim() === ''}>{t('run.accept')}</Button></form></details>
          : activeRun?.sessionId != null ? <div className={css.peekActions}><Button size="sm" variant="primary"
            onClick={() => { if (activeRun.sessionId !== null) openSession(activeRun.sessionId) }}>{t('session.open')}</Button></div>
            : !canStart ? null : <div className={css.peekActions}><Button size="sm" variant="primary" disabled={!canWrite || pending}
              onClick={() => {
                setPending(true)
                void actions.prepareRecordRun(taskId).then((handled) => { setBlocked(!handled) }).finally(() => { setPending(false) })
              }}>{t('run.start')}</Button></div>}
      {blocked ? <p role="status" className={css.notice}>{t('record.unsaved')}</p> : null}
    </div>
    <SegmentedTabs appearance="line" label={t('teams.taskViews')} className={css.tabs} value={tab} onChange={setTab}
      items={[
        { value: 'overview', label: t('teams.tab.overview'), id: `${panelId}-overview`, panelId: `${panelId}-overview-panel` },
        { value: 'execution', label: t('teams.tab.execution'), id: `${panelId}-execution`, panelId: `${panelId}-execution-panel` },
        { value: 'outputs', label: t('teams.tab.outputs'), id: `${panelId}-outputs`, panelId: `${panelId}-outputs-panel` },
      ]} />
    <div className={css.peekBody} role="tabpanel" id={`${panelId}-${tab}-panel`} aria-labelledby={`${panelId}-${tab}`}>
      {task === undefined ? <div className={css.loading}><StateDot state="ongoing" /></div> : <>
        {tab === 'overview' ? <>
          <section className={css.card}><h3 className={css.cardTitle}>{t('teams.section.summary')}</h3>
            <div className={css.field}><h4>{t('task.objective')}</h4><p>{agreement?.objective || t('teams.notSet')}</p></div>
            {runs.length === 0 ? null : <div className={css.field}><h4>{t('teams.progress')}</h4>
              <p className={css.progress}><StateDot state={status == null ? 'idle' : STATUS_DOT[status]} />
                {task === null ? t('teams.notSet') : teamTaskLabel(task, t)}</p></div>}
          </section>
          <section className={css.card}><h3 className={css.cardTitle}>{t('teams.section.evidence')}</h3>
            <div className={css.field}><h4>{t('task.criteria')}</h4><p>{agreement?.acceptanceCriteria || t('teams.notSet')}</p></div>
            {task?.humanSubmission == null ? null : <div className={css.field}><h4>{t('teams.submission')}</h4>
              <p>{task.humanSubmission.note}</p><time className={css.secondary} dateTime={task.humanSubmission.submittedAt}>
                {new Date(task.humanSubmission.submittedAt).toLocaleString()}</time></div>}
            {plans.length === 0 ? null : <div className={css.field}><h4>{t('teams.milestones')}</h4>
              <ul className={css.milestones}>
                {plans.map(item => <li key={item.id}><StateDot appearance="step" state={item.state === 'accepted' ? 'done' : 'idle'} />
                  <span>{item.title}</span><span className={css.secondary}>{t(item.state === 'accepted' ? 'teams.accepted' : 'teams.pending')}</span></li>)}
              </ul></div>}
          </section>
          {linked.length === 0 ? null : <section className={css.section}><h3>{t('teams.linked')}<span className={css.secondary}>{linked.length}</span></h3>
            <div className={css.resources}>
              {linked.map(reference => <button type="button" key={reference.id} className={css.resource}
                onClick={() => {
                  void Promise.resolve().then(() => openContentReference(relationTargetLink(reference)))
                    .catch((error: unknown) => { setActionError(error instanceof Error ? error.message : t('reference.openFailed')) })
                }}><IconDeliverDocRegular size={16} />
                <span>{snapshot?.pages.find(item => item.id === reference.toPageId)?.title ?? reference.toPageId}</span>
                <IconChevronRightOutlineRegular size={14} /></button>)}
            </div>
          </section>}
          {task == null ? null : <section className={css.card}><h3 className={css.cardTitle}>{t('teams.section.timeline')}</h3>
            <ol className={css.timeline}>
              {taskTimeline(task).map(event => <li key={event.key} data-kind={event.key}>
                <span className={css.timelineLabel}>{t(TIMELINE_LABEL[event.key])}</span>
                <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>{relativeTime(event.at, now)}</time></li>)}
            </ol></section>}
        </> : null}
        {tab === 'execution' ? <><p className={css.hint}>{t('teams.acceptanceHint')}</p>
          {runs.length === 0 ? <p className={css.secondary}>{t(task?.human === true ? 'teams.humanExecution' : 'teams.noRuns')}</p>
            : runs.slice(0, runLimit).map((run) => {
              const accepted = snapshot?.acceptances.some(item => item.runId === run.id) === true
              const label = spaceRunLabel(run, snapshot?.acceptances ?? [], t)
              return <article key={run.id} className={css.execution}>
                <div className={css.executionHeader}><strong className={css.runState}>
                  <StateDot state={accepted ? 'done' : run.phase === 'failed' ? 'error' : run.phase === 'submitted' ? 'warning' : 'idle'} />{label}</strong>
                <time dateTime={run.startedAt}><IconClockOutlineRegular size={13} />
                  {new Date(run.startedAt).toLocaleString()}</time></div>
                {run.stageLabel === '' || run.stageLabel === label || accepted ? null : <p>{run.stageLabel}</p>}
                {run.failure === null ? null : <p className={css.failure} role="alert">{run.failure.message}</p>}
                {run.sessionId === null ? null : <Button size="sm" variant="ghost"
                  onClick={() => { if (run.sessionId !== null) openSession(run.sessionId) }}>{t('session.open')}<IconChevronRightOutlineRegular size={14} /></Button>}
              </article>
            })}
          {runLimit < runs.length ? <Button size="sm" variant="ghost" onClick={() => { setRunLimit(value => value + 5) }}>{t('teams.more')}</Button> : null}
        </> : null}
        {tab === 'outputs' && screen.spaceId !== null ? <SpaceTaskOutputs onRetry={() => { void actions.refresh() }} taskId={taskId} spaceId={screen.spaceId}
          actorId={screen.actorId ?? 'owner'} outputs={outputs} t={t} openContentReference={openContentReference} useResource={useResource} /> : null}
      </>}
    </div>
  </section>
}
