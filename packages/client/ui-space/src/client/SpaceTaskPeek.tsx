/** Compact task detail with the authorized agreement, execution history, and outputs. */
import { spaceErrorText, spaceFailureText } from './SpaceErrorBanner.tsx'
import { appLocale } from './format-locale.ts'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { ErrorBar, Button, IconButton, Input, ProgressTrack, SegmentedTabs, Skeleton, StateDot, IconCloseOutlineRegular,
  IconAgentPresetOutlineRegular, IconDeliverDocRegular, IconEditOutlineRegular, IconChevronRightOutlineRegular,
  IconChevronDownOutlineRegular, IconClockOutlineRegular,
  isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { STANDARD_TASK_PROPERTY_IDS, type PlanItemRecord, type ProjectOverview, type RunRecord, type TaskStatus } from '@moonweaveai/orsus-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { spaceRunLabel } from './run-outcome.ts'
import { teamTaskLabel } from './team-presentation.ts'
import { relativeTime, taskTimeline, type TimelineKey } from './team-view.ts'
import type { SpaceKey } from './locales.ts'
import { StatusChip } from './SpaceWorkVisuals.tsx'
import { TaskStatusField } from './SpacePage.tsx'
import { SpaceAiReview } from './SpaceNativeWork.tsx'
import { SpaceComments, type SpaceCommentContext } from './SpaceComments.tsx'
import { SpaceRevisionHistory } from './SpaceRevisionHistory.tsx'
import { SpaceTaskOutputs } from './SpaceTaskOutputs.tsx'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { taskAssigneeCandidates, workDueOptions } from './SpaceWorkTaskForm.tsx'
import { commentAgentAuthors, directoryAssignee, directoryRunRefusal } from './assignees.ts'
import { runFailureKey } from './run-failure.ts'
import { relationTargetLink } from './relation-navigation.ts'
import css from './SpaceTaskPeek.module.css'

type PeekTab = 'overview' | 'execution' | 'activity' | 'comments' | 'outputs'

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
  requestNativeReview, useResource, embedded = false, managedEscape = false, workLayout = false,
  initialTab = 'overview', detailsExtra, planExtra, onTrash, onTrashed }:
ResourceReader & Pick<SpaceInjected, 't' | 'openPage' | 'openSession' | 'openContentReference' | 'actions' | 'humanTask' | 'requestNativeReview'> & {
  embedded?: boolean
  managedEscape?: boolean
  workLayout?: boolean
  initialTab?: Extract<PeekTab, 'overview' | 'execution'>
  detailsExtra?: ReactNode
  planExtra?: ReactNode
  onTrash?: (taskId: string) => Promise<void>
  onTrashed?: () => void
  taskId: string
  screen: SpaceScreen
  onClose: () => void
}) {
  const panelId = useId()
  const [tab, setTab] = useState<PeekTab>(initialTab)
  const [runLimit, setRunLimit] = useState(5)
  const [titleDraft, setTitleDraft] = useState<{ title: string; expected: string } | null>(null)
  const [commentContext, setCommentContext] = useState<SpaceCommentContext | null>(null)
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [basis, setBasis] = useState('')
  const [pending, setPending] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const peekFocus = useRef<HTMLElement | null>(null)
  const resource = useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'task', { pageId: taskId }))
  const denied = teamResourceDenied(resource)
  const task = !denied && resource.value?.kind === 'task' ? resource.value.value : undefined
  const status = task?.status
  const workStatus = status === undefined ? null
    : status === 'review' ? t('work.page.taskStatus.review') : t(`status.${status}`)
  const snapshot = denied ? null : screen.snapshot
  const page = snapshot?.pages.find(item => item.id === taskId)
  const owner = snapshot?.agents.find(item => item.id === task?.assigneeId)
  const person = snapshot?.principals.find(item => item.id === task?.assigneeId)
  const listed = directoryAssignee(snapshot, task?.assigneeId)
  const ownerName = owner?.name ?? listed?.name ?? person?.displayName ?? t('teams.none')
  const ownerAvatar = owner?.avatar ?? person?.avatar ?? { kind: 'monogram' as const }
  const agreement = snapshot?.taskMeta.find(item => item.pageId === taskId)
  const agreementDraft = screen.agreementDrafts[taskId]
  const priority = agreementDraft?.request.priority !== undefined ? agreementDraft.request.priority : agreement?.priority ?? null
  const runs = snapshot?.runs.filter(run => run.taskPageId === taskId).toSorted((a, b) => b.startedAt.localeCompare(a.startedAt)) ?? []
  const outputs = snapshot?.taskOutputs?.filter(output => output.taskId === taskId) ?? []
  const plans = snapshot?.planItems.filter(item => item.taskPageId === taskId && item.planRevision === agreement?.planRevision) ?? []
  const linked = snapshot?.references.filter(reference => reference.fromPageId === taskId && reference.kind !== 'output') ?? []
  const acceptances = snapshot?.acceptances ?? []
  const comments = snapshot?.comments.filter(comment => comment.pageId === taskId) ?? []
  const projects = snapshot?.projects.filter(project => project.taskIds.includes(taskId)) ?? []
  const activeRun = runs.find(run => run.endedAt === null)
  const activeSessionId = activeRun?.sessionId ?? null
  const submittedRun = activeRun?.phase === 'submitted' ? activeRun : null
  const [reviewDraft, setReviewDraft] = useState<{ runId: string; basis: string } | null>(null)
  const reviewBasis = reviewDraft !== null && reviewDraft.runId === activeRun?.id ? reviewDraft.basis : ''
  const [now] = useState(() => Date.now())
  const canWrite = snapshot?.creatableParentPageIds.includes(taskId) === true && page?.locked !== true
  const assignable = page?.status !== 'review' && page?.status !== 'done' && page?.status !== 'cancelled'
    && agreement?.verificationFor == null
  const candidates = snapshot === null ? [] : taskAssigneeCandidates(snapshot)
  const canStart = page?.status === 'draft' || page?.status === 'queued' || page?.status === 'rework'
  const humanAction = task?.humanActions.includes('submit') === true ? 'submit'
    : task?.humanActions.includes('accept') === true ? 'accept' : task?.humanActions.includes('start') === true ? 'start' : null
  const humanStep = task?.human === true && resource.status === 'live' ? humanAction : null
  const showHumanActions = humanStep !== null
  const canManageRun = task?.human === false && resource.status === 'live' && canWrite
  const runRefusal = listed === undefined ? undefined : directoryRunRefusal(listed)
  const showRunUnavailable = runRefusal !== undefined && canManageRun && activeRun === undefined && (canStart || page?.status === 'failed')
  const showStartRun = runRefusal === undefined && canManageRun && activeRun === undefined && canStart
  const showRetryPreparation = runRefusal === undefined && workLayout && tab === 'execution' && canManageRun && activeRun === undefined
    && page?.status === 'failed'
  const showManualReview = canManageRun && submittedRun !== null && (!workLayout || tab === 'execution')
  const advanceHuman = (step: NonNullable<typeof humanAction>): void => {
    setPending(true); setActionError(null)
    void humanTask(taskId, step, basis).then(() => {
      if (step !== 'start') setBasis('')
      peekFocus.current?.focus()
    }, (error: unknown) => {
      setActionError(spaceFailureText(error, t))
    }).finally(() => { setPending(false) })
  }
  const startComment = async (target: NonNullable<typeof page>): Promise<void> => {
    const prepared = await actions.prepareComment(target.id, target.headRevisionId)
    if (prepared === null) return
    setCommentContext({ ...prepared, anchor: 'page', unit: 'page' })
    setActiveComment(null)
  }
  const focusPeek = useCallback((node: HTMLElement | null): void => { peekFocus.current = node; node?.focus() }, [])
  const requestRework = (): void => {
    setPending(true); setActionError(null)
    void actions.transition(taskId, 'rework').catch((cause: unknown) => {
      setActionError(cause instanceof Error ? spaceErrorText(cause.message, t) : t('teams.saveFailed'))
    }).finally(() => { setPending(false) })
  }
  const reviewForm = !showManualReview ? null : <form className={css.peekActions} onSubmit={(event) => {
    event.preventDefault()
    if (pending || reviewBasis.trim() === '') return
    setPending(true); setActionError(null)
    void actions.accept(reviewBasis, taskId, submittedRun.id).then((accepted) => {
      if (accepted) { setReviewDraft(null); peekFocus.current?.focus() }
      else setActionError(t('teams.peek.acceptanceUnavailable'))
    }, () => {
      setActionError(t('teams.peek.acceptanceUnavailable'))
    }).finally(() => { setPending(false) })
  }}>
    <label><span>{t('run.basis')}</span>
      <Input className={css.basisField ?? ''} aria-label={t('run.basis')} value={reviewBasis} disabled={pending}
        onChange={(event) => { setReviewDraft({ runId: submittedRun.id, basis: event.target.value }) }} />
    </label>
    <div className={css.reviewActions}>
      {!workLayout ? null : <Button size="sm" variant="secondary" disabled={pending} onClick={requestRework}>
        {t('work.task.requestChanges')}</Button>}
      <Button size="sm" variant={workLayout ? 'primary' : 'ghost'} type="submit" disabled={pending || reviewBasis.trim() === ''}>
        {t(workLayout ? 'work.task.acceptAndComplete' : 'run.accept')}</Button>
    </div>
  </form>
  const lifecycleActions = <>
    {humanStep === null ? null : <form className={css.peekActions} onSubmit={(event) => {
      event.preventDefault(); advanceHuman(humanStep)
    }}>{humanStep === 'start' ? null : <label><span>{t(humanStep === 'submit' ? 'teams.submission' : 'run.basis')}</span>
        <Input className={css.basisField ?? ''} aria-label={t(humanStep === 'submit' ? 'teams.submission' : 'run.basis')} value={basis} disabled={pending}
          onChange={(event) => { setBasis(event.target.value) }} /></label>}
      <Button size="sm" type="submit" variant="primary" disabled={pending || (humanStep !== 'start' && basis.trim() === '')}>
        {t(humanStep === 'start' ? 'teams.startHuman' : humanStep === 'submit' ? 'teams.submitHuman' : 'run.accept')}</Button></form>}
    {reviewForm === null || workLayout ? null : <details className={css.manualAcceptance} key={submittedRun?.id}>
      <summary><IconChevronDownOutlineRegular size={14} />{t('native.manualAcceptance')}</summary>
      {reviewForm}
    </details>}
    {showStartRun ? <div className={css.peekActions}><Button size="sm" variant="primary" disabled={pending} onClick={() => {
      setPending(true)
      void actions.prepareRecordRun(taskId).then((handled) => { setBlocked(!handled) }).finally(() => { setPending(false) })
    }}>{t('run.start')}</Button></div> : null}
    {blocked ? <p role="status" className={css.notice}>{t('record.unsaved')}</p> : null}
    {showRunUnavailable ? <p role="status" className={css.notice}>{t(runRefusal)}</p> : null}
  </>
  const runReview = task?.human !== false || resource.status !== 'live' || runs.length === 0 ? null : <div className={css.reviewArea}>
    <SpaceAiReview taskId={taskId} screen={screen} t={t} actions={actions} useResource={useResource}
      requestNativeReview={requestNativeReview} openSession={openSession} />
  </div>
  const shownError = tab === 'overview' ? screen.error : actionError ?? screen.error
  const taskContext = <div className={css.taskContext}>
    {task == null ? null : <dl className={css.properties}>
      <dt>{t('teams.peek.status')}</dt><dd>{canWrite && page !== undefined && !task.human && resource.status === 'live'
        ? <TaskStatusField page={page} hasRun={activeRun !== undefined} actions={actions} t={t} />
        : status == null ? t('teams.none') : <StatusChip tone={STATUS_DOT[status]}>{workLayout ? workStatus : teamTaskLabel(task, t)}</StatusChip>}</dd>
      <dt>{t('task.assignee')}</dt><dd>
        {!workLayout || !canWrite || !assignable || activeRun !== undefined || resource.status !== 'live'
          ? <>{owner === undefined && listed === undefined && person === undefined ? null
            : <Avatar kind={owner === undefined && listed === undefined ? 'human' : 'agent'} avatar={ownerAvatar} name={ownerName} src={ownerAvatar.kind === 'image' ? screen.avatars[ownerAvatar.blobId] : undefined} />}
          <span>{ownerName}</span></>
          : <SpaceValuePicker t={t} label={t('task.assignee')} value={task.assigneeId ?? ''} locked={pending}
            options={[{ id: '', label: t('work.page.unassigned'), icon: null },
              ...candidates.map(member => ({ id: member.id, label: member.name,
                icon: member.kind === 'ai' ? <IconAgentPresetOutlineRegular size={16} />
                  : <Avatar kind="human" avatar={member.avatar} name={member.name}
                    src={member.avatar.kind === 'image' ? screen.avatars[member.avatar.blobId] : undefined} /> })),
              ...(task.assigneeId === null || candidates.some(member => member.id === task.assigneeId) ? []
                : [{ id: task.assigneeId, label: ownerName, icon: null }])]}
            onSelect={(id) => {
              if (id === (task.assigneeId ?? '')) return
              setPending(true)
              setActionError(null)
              void actions.assignTask(taskId, id || null).catch((cause: unknown) => {
                setActionError(cause instanceof Error ? spaceErrorText(cause.message, t) : t('teams.saveFailed'))
              }).finally(() => { setPending(false) })
            }} />}</dd>
      <dt>{t('teams.peek.due')}</dt><dd>{canWrite && page !== undefined ? workLayout ? <SpaceValuePicker t={t}
        label={t('teams.peek.due')} value={page.dueAt ?? ''} options={workDueOptions(new Date(now), page.dueAt, t)}
        locked={pending} onSelect={(value) => { void actions.setDue(value || null, taskId) }} />
        : <Input className={css.propertyInput ?? ''} type="date" aria-label={t('teams.peek.due')} value={page.dueAt?.slice(0, 10) ?? ''}
          onChange={(event) => { void actions.setDue(event.target.value === '' ? null : `${event.target.value}T00:00:00.000Z`, taskId) }} />
        : page?.dueAt == null ? t('teams.none') : <time dateTime={page.dueAt}>{new Date(page.dueAt).toLocaleDateString(appLocale(), { timeZone: 'UTC' })}</time>}</dd>
      <dt>{t('task.priority')}</dt><dd>{!canWrite ? priority ?? t('teams.none') : workLayout ?
        <SpaceValuePicker t={t} label={t('task.priority')} value={String(priority ?? 0)} locked={agreementDraft?.status === 'saving'}
          options={[...([0, 1, 2, 3, 4] as const).map(id => ({ id: String(id), label: t(`work.page.priority.${id}`), icon: null })),
            ...(priority !== null && (priority < 0 || priority > 4)
              ? [{ id: String(priority), label: String(priority), icon: null }] : [])]}
          onSelect={(id) => {
            const value = id === '0' ? null : Number(id)
            if (value !== priority) {
              void actions.saveAgreement({ priority: value }, agreement?.revision ?? 1, taskId, { priority: agreement?.priority ?? null })
            }
          }} />
        : <Input className={css.propertyInput ?? ''} key={String(priority)} type="number" step={1} aria-label={t('task.priority')} defaultValue={priority ?? ''}
          disabled={agreementDraft?.status === 'saving'} onBlur={(event) => {
            const value = event.currentTarget.value === '' ? null : event.currentTarget.valueAsNumber
            if (value !== priority && (value === null || Number.isSafeInteger(value))) {
              void actions.saveAgreement({ priority: value }, agreement?.revision ?? 1, taskId, { priority: agreement?.priority ?? null })
            }
          }} />}</dd>
      <dt>{t('task.estimate')}</dt><dd><StandardTaskField taskId={taskId} propertyId={STANDARD_TASK_PROPERTY_IDS.estimate} kind="number"
        label={t('task.estimate')} unit={t('task.estimateUnit')} none={t('teams.none')} editable={canWrite} snapshot={snapshot} actions={actions} /></dd>
      <dt>{t('task.start')}</dt><dd><StandardTaskField taskId={taskId} propertyId={STANDARD_TASK_PROPERTY_IDS.start} kind="date"
        label={t('task.start')} unit="" none={t('teams.none')} editable={canWrite} snapshot={snapshot} actions={actions} /></dd>
    </dl>}
    {activeRun === undefined || resource.status !== 'live' ? null : <div className={css.liveRun}>
      <span className={css.runState} role="status"><StateDot state={activeRun.phase === 'submitted' || activeRun.phase === 'waiting'
        ? 'warning' : activeRun.phase === 'paused' ? 'idle' : 'ongoing'} />{spaceRunLabel(activeRun, acceptances, t)}</span>
      {activeSessionId === null ? null : <Button size="sm" variant="ghost" onClick={() => { openSession(activeSessionId) }}>
        {t('teams.peek.openRun')}<IconChevronRightOutlineRegular size={14} /></Button>}
    </div>}
    {resource.status !== 'failed' ? null : <ErrorBar>{resource.failure?.message ?? t('teams.loadFailed')}
      <Button size="sm" variant="ghost" onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></ErrorBar>}
    {agreementDraft?.status !== 'error' ? null : <ErrorBar>
      {t('editor.saveFailed')}{' · '}{agreementDraft.issue === 'conflict' ? t('task.agreementConflict') : agreementDraft.error ?? t('task.agreementRetry')}
      <Button size="sm" variant="ghost" onClick={() => { void actions.retryAgreement(taskId) }}>{t('editor.retry')}</Button>
    </ErrorBar>}
    {actionError === null ? null : <ErrorBar>{actionError}</ErrorBar>}
    {task?.acceptanceReason == null ? null : <p className={css.notice} role="status">{teamTaskLabel(task, t)}</p>}
    {workLayout ? null : runReview}
  </div>
  const titleEditor = titleDraft === null ? <h2>{page?.title ?? task?.title ?? t('task.new')}
    {!canWrite || page === undefined ? null : <IconButton icon={IconEditOutlineRegular} label={t('teams.peek.rename')}
      onClick={() => { setTitleDraft({ title: page.title, expected: page.title }) }} />}</h2>
    : <form className={css.rename} onSubmit={(event) => {
      event.preventDefault()
      if (pending || titleDraft.title.trim() === '') return
      setPending(true)
      void actions.renamePage(taskId, titleDraft.title.trim(), titleDraft.expected)
        .then((saved) => { if (saved) setTitleDraft(null) }).finally(() => { setPending(false) })
    }}><Input aria-label={t('teams.taskTitle')} value={titleDraft.title} autoFocus maxLength={200} disabled={pending}
        onChange={(event) => { setTitleDraft({ ...titleDraft, title: event.target.value }) }} />
      <Button size="sm" type="submit" variant="primary" disabled={pending || titleDraft.title.trim() === ''}>{t('teams.save')}</Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setTitleDraft(null) }}>{t('confirm.cancel')}</Button>
    </form>
  return <section data-work-layout={workLayout || undefined} className={embedded ? css.embedded : css.peek} data-team-task-peek role={embedded ? 'region' : 'dialog'} aria-label={page?.title ?? task?.title ?? t('task.new')} tabIndex={-1}
    ref={embedded ? peekFocus : focusPeek} onKeyDown={(event) => { if (!managedEscape && event.key === 'Escape' && !isComposingKey(event)) { event.stopPropagation(); onClose() } }}>
    <header className={css.peekHeader}>
      <div className={css.peekCrumb}>
        {workLayout ? status == null || task == null ? null : <span className={css.workState}>
          <StateDot state={STATUS_DOT[status]} />{workStatus}</span>
          : <span>{projects.map(project => project.title).join(' / ') || t('teams.tasks')}</span>}
        <IconButton icon={IconDeliverDocRegular} label={t('teams.openPage')} onClick={() => { openPage(taskId) }} />
        {!canWrite || onTrash === undefined ? null : <Button size="sm" variant="ghost" disabled={pending || activeRun !== undefined}
          onClick={() => {
            setPending(true)
            setActionError(null)
            void onTrash(taskId).then(onTrashed, (cause: unknown) => {
              setActionError(spaceFailureText(cause, t))
            }).finally(() => { setPending(false) })
          }}>{t('work.task.trash')}</Button>}
        {embedded ? null : <IconButton icon={IconCloseOutlineRegular} label={t('teams.closePeek')} onClick={onClose} />}
      </div>
      {workLayout ? null : titleEditor}
    </header>
    {workLayout ? null : taskContext}
    <SegmentedTabs appearance="line" label={t('teams.taskViews')} className={css.tabs} value={tab} onChange={(next) => {
      if (next === tab) return
      if (workLayout && next === 'activity') void actions.loadRevisionHistory(taskId)
      if (workLayout && tab === 'activity' && screen.revisionHistory?.pageId === taskId) actions.closeRevisionHistory()
      setTab(next)
    }}
    items={[
      { value: 'overview', label: t(workLayout ? 'work.page.taskDetails' : 'teams.tab.overview'), id: `${panelId}-overview`, panelId: `${panelId}-overview-panel` },
      { value: 'execution', label: t(workLayout ? 'work.page.taskPlanRun' : 'teams.tab.execution'), id: `${panelId}-execution`, panelId: `${panelId}-execution-panel` },
      { value: 'activity', label: t(workLayout ? 'work.page.taskHistory' : 'teams.peek.activity'), id: `${panelId}-activity`, panelId: `${panelId}-activity-panel` },
      ...(workLayout ? [] : [{ value: 'comments' as const, label: t('comment.action'), id: `${panelId}-comments`, panelId: `${panelId}-comments-panel` },
        { value: 'outputs' as const, label: t('teams.tab.outputs'), id: `${panelId}-outputs`, panelId: `${panelId}-outputs-panel` }]),
    ]} />
    <div className={css.peekBody} role="tabpanel" id={`${panelId}-${tab}-panel`} aria-labelledby={`${panelId}-${tab}`}>
      {workLayout && tab === 'overview' ? <div className={css.workTitle}>{titleEditor}</div> : null}
      {workLayout && tab === 'overview' ? taskContext : null}
      {!workLayout || shownError === null
        ? null : <ErrorBar onDismiss={() => { setActionError(null); actions.dismissError() }}>
          {spaceErrorText(shownError, t, screen)}
        </ErrorBar>}
      {tab === 'overview' ? detailsExtra : null}
      {tab !== 'overview' ? null : <ProjectMilestones projects={projects} taskId={taskId} t={t} />}
      {task === undefined ? resource.status === 'failed' ? null : <div className={css.loading} aria-busy="true">
        <Skeleton width="75%" /><Skeleton width="60%" /><Skeleton width="68%" />
      </div> : <>
        {tab === 'overview' ? <>
          <section className={css.card}>
            {workLayout ? null : <h3 className={css.cardTitle}>{t('teams.section.summary')}</h3>}
            {workLayout && canWrite ? <label className={css.field}>
              {t('work.page.taskDescription')}
              <textarea key={agreement?.objective ?? ''} className={css.taskDescription} rows={4} maxLength={8000}
                disabled={agreementDraft?.status === 'saving'} defaultValue={agreement?.objective ?? ''}
                onBlur={(event) => {
                  const objective = event.currentTarget.value.trim()
                  if (objective !== (agreement?.objective ?? '')) {
                    void actions.saveAgreement({ objective }, agreement?.revision ?? 1, taskId, { objective: agreement?.objective ?? '' })
                  }
                }} />
            </label> : <div className={css.field}><h4>{t('task.objective')}</h4><p>{agreement?.objective || t('teams.notSet')}</p></div>}
            {runs.length === 0 ? null : <div className={css.field}><h4>{t('teams.progress')}</h4>
              <p className={css.progress}><StateDot state={status == null ? 'idle' : STATUS_DOT[status]} />
                {task === null ? t('teams.notSet') : teamTaskLabel(task, t)}</p></div>}
          </section>
          {workLayout && !agreement?.acceptanceCriteria && task?.humanSubmission == null && plans.length === 0 && runs.length === 0
            ? null : <section className={css.card}><h3 className={css.cardTitle}>{t('teams.section.evidence')}</h3>
              <div className={css.field}><h4>{t('task.criteria')}</h4><p>{agreement?.acceptanceCriteria || t('teams.notSet')}</p></div>
              {task?.humanSubmission == null ? null : <div className={css.field}><h4>{t('teams.submission')}</h4>
                <p>{task.humanSubmission.note}</p><time className={css.secondary} dateTime={task.humanSubmission.submittedAt}>
                  {new Date(task.humanSubmission.submittedAt).toLocaleString(appLocale())}</time></div>}
              {plans.length === 0 ? null : <div className={css.field}><h4>{t('teams.milestones')}</h4>
                <ul className={css.milestones}>
                  {plans.map(item => <li key={item.id}><StateDot appearance="step" state={item.state === 'accepted' ? 'done' : 'idle'} />
                    <span>{item.title}</span><span className={css.secondary}>{t(item.state === 'accepted' ? 'teams.accepted' : 'teams.pending')}</span></li>)}
                </ul></div>}
            </section>}
          {linked.length === 0 ? null : <section className={css.section}><h3>{t('teams.linked')}<span className={css.secondary}>{linked.length}</span></h3>
            <div className={css.resources}>
              {linked.map(reference => <button type="button" key={reference.id} className={css.resource}
                onClick={() => {
                  void Promise.resolve().then(() => openContentReference(relationTargetLink(reference)))
                    .catch((error: unknown) => { setActionError(error instanceof Error ? spaceErrorText(error.message, t) : t('reference.openFailed')) })
                }}><IconDeliverDocRegular size={16} />
                <span>{snapshot?.pages.find(item => item.id === reference.toPageId)?.title ?? reference.toPageId}</span>
                <IconChevronRightOutlineRegular size={14} /></button>)}
            </div>
          </section>}
        </> : null}
        {tab === 'activity' && task != null ? <section className={css.card}><h3 className={css.cardTitle}>{t('teams.section.timeline')}</h3>
          <ol className={css.timeline}>
            {taskTimeline(task).map(event => <li key={event.key} data-kind={event.key}>
              <span className={css.timelineLabel}>{t(TIMELINE_LABEL[event.key])}</span>
              <time dateTime={event.at} title={new Date(event.at).toLocaleString(appLocale())}>{relativeTime(event.at, now)}</time></li>)}
          </ol>
          {!workLayout ? null : <SpaceRevisionHistory pageId={taskId} history={screen.revisionHistory?.pageId === taskId
            ? screen.revisionHistory : null} actions={actions} t={t} />}
        </section> : null}
        {(tab === 'comments' || workLayout && tab === 'overview') && snapshot !== null && page !== undefined ? <SpaceComments open embedded
          focusComposerOnOpen={!workLayout}
          context={commentContext ?? { pageId: taskId, revisionId: page.headRevisionId, anchor: 'page', unit: 'page' }}
          comments={comments} authors={snapshot.principals.map((principal) => {
            const avatar = snapshot.agents.find(agent => agent.id === principal.id)?.avatar ?? principal.avatar
            return { id: principal.id, name: principal.displayName, avatar,
              src: avatar?.kind === 'image' ? screen.avatars[avatar.blobId] : undefined }
          })} agentAuthors={commentAgentAuthors(snapshot, screen.avatars)} actorId={screen.actorId ?? 'owner'}
          canComment={snapshot.commentablePageIds.includes(taskId)}
          canModerate={snapshot.members.some(member => member.principalId === (screen.actorId ?? 'owner')
            && (member.role === 'owner' || member.role === 'admin'))}
          activeId={activeComment} actions={actions} pages={snapshot.pages} t={t}
          onSelect={setActiveComment} onOpenPage={openPage} onClose={() => { setTab('overview') }}
          onNew={() => { void startComment(page) }} /> : null}
        {tab === 'execution' ? <>{planExtra}
          {workLayout && plans.length > 0 ? <TaskPlanItems items={plans} editable={canWrite && resource.status === 'live'} actions={actions} t={t} /> : null}
          {workLayout ? <h3 className={css.cardTitle}>{t('work.task.runHeading')}</h3> : <p className={css.hint}>{t('teams.acceptanceHint')}</p>}
          {workLayout && task?.humanSubmission != null ? <section className={css.card}>
            <h3 className={css.cardTitle}>{t('teams.submission')}</h3><p className={css.submissionNote}>{task.humanSubmission.note}</p>
          </section> : null}
          {runs.length === 0 ? <p className={css.secondary}>{t(task?.human === true ? 'teams.humanExecution' : 'teams.noRuns')}</p>
            : runs.slice(0, runLimit).map((run, index) => {
              const acceptance = acceptances.find(item => item.runId === run.id)
              const accepted = acceptance !== undefined
              const label = spaceRunLabel(run, acceptances, t)
              const executing = run.endedAt === null && (run.phase === 'running' || run.phase === 'starting')
              const failureKey = runFailureKey(run)
              const sessionId = run.sessionId
              return <article key={run.id} className={css.execution}>
                <div className={css.executionHeader}><strong className={css.runState}>
                  <StateDot state={accepted ? 'done' : executing ? 'ongoing' : run.phase === 'failed' ? 'error' : run.phase === 'submitted' ? 'warning' : 'idle'} />{label}</strong>
                <time dateTime={run.startedAt}><IconClockOutlineRegular size={14} />
                  {new Date(run.startedAt).toLocaleString(appLocale())}</time></div>
                {!workLayout || !executing && run.phase !== 'submitted' ? null : <progress className={css.executionProgress}
                  aria-label={t('teams.progress')} max={1} value={run.phase === 'submitted' ? 1 : undefined} />}
                {!workLayout || !executing && (run.endedAt === null || run.phase === 'submitted') ? null
                  : <RunDuration start={Date.parse(run.startedAt)} end={run.endedAt === null ? null : Date.parse(run.endedAt)} t={t} />}
                {!workLayout || index !== 0 || run.sessionId === null || screen.spaceId === null ? null
                  : <WorkRunMetrics t={t} useResource={useResource} spaceId={screen.spaceId}
                    actorId={screen.actorId ?? 'owner'} taskId={taskId} run={run}
                    acceptedAt={acceptance?.acceptedAt} executing={executing} />}
                {!run.stageLabel || run.stageLabel === label || accepted ? null : <p>{run.stageLabel}</p>}
                {!workLayout || run.submissionNote === null ? null : <p>{run.submissionNote}</p>}
                {run.failure === null ? null : workLayout && run.failure.code === 'CONTEXT_WINDOW_EXCEEDED'
                  ? <div><ErrorBar>{t('work.task.contextLimit')}</ErrorBar>
                    <details><summary>{t('native.review.failureDetails')}</summary><p className={css.secondary}>{run.failure.message}</p></details>
                  </div> : failureKey === undefined ? <p className={css.failure} role="alert">{spaceErrorText(run.failure.message, t)}</p>
                    : <div><ErrorBar>{t(failureKey)}</ErrorBar>
                      <details><summary>{t('native.review.failureDetails')}</summary><p className={css.secondary}>{run.failure.message}</p></details>
                    </div>}
                {!showRetryPreparation || index !== 0 ? null : <Button size="sm" variant="secondary" disabled={pending}
                  onClick={requestRework}>{t('work.task.prepareRetry')}</Button>}
                {sessionId === null ? null : <Button size="sm" variant="ghost"
                  onClick={() => { openSession(sessionId) }}>{t('session.open')}<IconChevronRightOutlineRegular size={14} /></Button>}
              </article>
            })}
          {runLimit < runs.length ? <Button size="sm" variant="ghost" onClick={() => { setRunLimit(value => value + 5) }}>{t('teams.more')}</Button> : null}
        </> : null}
        {(tab === 'outputs' || workLayout && tab === 'execution') && screen.spaceId !== null ? <SpaceTaskOutputs onRetry={() => { void actions.refresh() }} taskId={taskId} spaceId={screen.spaceId}
          actorId={screen.actorId ?? 'owner'} outputs={outputs} t={t} openContentReference={openContentReference} useResource={useResource} /> : null}
        {workLayout && tab === 'execution' ? <>{runReview}
          {reviewForm === null ? null : <section className={css.card} aria-label={t('native.manualAcceptance')}>
            <h3 className={css.cardTitle}>{t('native.manualAcceptance')}</h3>{reviewForm}</section>}</> : null}
      </>}
    </div>
    {showHumanActions || (showManualReview && !workLayout) || showStartRun || showRunUnavailable || blocked
      ? <footer className={css.peekFooter}>{lifecycleActions}</footer> : null}
  </section>
}

function TaskPlanItems({ items, editable, actions, t }: Pick<SpaceInjected, 't' | 'actions'> & {
  items: readonly (PlanItemRecord & { readonly id: string })[]
  editable: boolean
}) {
  const [pending, setPending] = useState<string | null>(null)
  const live = items.filter(item => item.state !== 'dropped')
  const accepted = live.filter(item => item.state === 'accepted').length
  return <section className={css.card} aria-label={t('teams.milestones')}>
    <div className={css.executionHeader}><h3 className={css.cardTitle}>{t('teams.milestones')}</h3>
      <span className={css.secondary}>{t('plan.count', { done: accepted, total: live.length })}</span></div>
    {live.length === 0 ? null : <ProgressTrack value={accepted / live.length} label={t('teams.milestones')}
      valueText={t('plan.count', { done: accepted, total: live.length })} />}
    <ul className={css.planRows}>{items.toSorted((a, b) => a.orderKey.localeCompare(b.orderKey)).map(item =>
      <li key={item.id}>
        <StateDot appearance="step" state={item.state === 'accepted' ? 'done' : 'idle'} />
        <span>{item.title}</span>
        {!editable || item.state !== 'pending' ? <small className={css.secondary}>{t(`plan.${item.state}`)}</small> : <div>
          <Button size="sm" variant="ghost" disabled={pending !== null} onClick={() => {
            setPending(item.id)
            void actions.dropPlan(item.id).finally(() => { setPending(null) })
          }}>{t('plan.drop')}</Button>
          <Button size="sm" variant="ghost" disabled={pending !== null} onClick={() => {
            setPending(item.id)
            void actions.acceptPlan(item.id).finally(() => { setPending(null) })
          }}>{t('plan.accept')}</Button>
        </div>}
      </li>)}</ul>
  </section>
}

function WorkRunMetrics({ t, useResource, spaceId, actorId, taskId, run, acceptedAt, executing }:
ResourceReader & Pick<SpaceInjected, 't'> & {
  spaceId: string
  actorId: string
  taskId: string
  run: RunRecord & { readonly id: string }
  acceptedAt: string | undefined
  executing: boolean
}) {
  const resource = useResource<'team'>(teamAddress(spaceId, actorId, 'task-run-metrics',
    { taskId, runId: run.id, ...(executing ? { live: '1' } : {}) }))
  const metrics = !teamResourceDenied(resource) && resource.value?.kind === 'task-run-metrics' ? resource.value.value : null
  if (metrics === null) return null
  const latest = metrics.latestStep
  const activity = [{ kind: 'started', label: t('teams.timeline.started'), at: new Date(run.startedAt) }]
  if (latest !== null) {
    activity.push({ kind: 'step-started', label: t('work.task.runStepStarted', { step: latest.step }), at: new Date(latest.startedAt) })
    if (latest.elapsedMs !== null) activity.push({
      kind: 'step-finished', label: t('work.task.runStepFinished', { step: latest.step }), at: new Date(latest.startedAt + latest.elapsedMs),
    })
  }
  if (acceptedAt !== undefined) activity.push({ kind: 'accepted', label: t('teams.timeline.accepted'), at: new Date(acceptedAt) })
  return <>
    <div className={css.runMetrics}>
      {metrics.startedSteps === 0 ? null : <p>{t(metrics.completedSteps === 1 ? 'work.task.runSteps.one' : 'work.task.runSteps',
        { started: metrics.startedSteps, completed: metrics.completedSteps })}</p>}
      {latest === null || latest.elapsedMs === null && !executing ? null : <RunDuration t={t} step
        start={latest.startedAt} end={latest.elapsedMs === null ? null : latest.startedAt + latest.elapsedMs} />}
      {metrics.tokens === null ? null : <p>{t(metrics.tokens === 1 ? 'work.task.runTokens.one' : 'work.task.runTokens', { count: metrics.tokens.toLocaleString(appLocale()) })}</p>}
      {metrics.costUsd === null || !Number.isFinite(metrics.costUsd) || metrics.costUsd <= 0 ? null : <p>{t('work.task.runCost', { cost: new Intl.NumberFormat(appLocale(), {
        style: 'currency', currency: 'USD', maximumSignificantDigits: 6,
      }).format(metrics.costUsd) })}</p>}
    </div>
    <ol className={`${css.timeline} ${css.runActivity}`} aria-label={t('work.task.runActivity')}>
      {activity.filter(event => Number.isFinite(event.at.getTime())).map(event => <li key={event.kind} data-kind={event.kind}>
        <span className={css.timelineLabel}>{event.label}</span>
        <time dateTime={event.at.toISOString()} title={event.at.toLocaleString(appLocale())}
        >{event.at.toLocaleTimeString(appLocale())}</time>
      </li>)}
    </ol>
  </>
}

function RunDuration({ start, end, step = false, t }: { start: number; end: number | null; step?: boolean; t: SpaceInjected['t'] }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (end !== null) return
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [end])
  const seconds = Math.max(0, Math.floor(((end ?? now) - start) / 1000))
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return <p className={css.secondary}>{t(step ? 'work.task.stepElapsed' : 'work.task.runDuration', { duration })}</p>
}

function ProjectMilestones({ projects, taskId, t }: {
  readonly projects: readonly ProjectOverview[]
  readonly taskId: string
  readonly t: SpaceInjected['t']
}) {
  const withMilestones = projects.filter(project => project.milestones.length > 0)
  if (withMilestones.length === 0) return null
  return <section className={css.card} aria-label={t('work.task.projectMilestones')}>
    <h3 className={css.cardTitle}>{t('work.task.projectMilestones')}</h3>
    {withMilestones.map(project => <div className={css.projectMilestones} key={project.projectId}>
      <h4>{project.title}</h4>
      <ul>{project.milestones.map(milestone => <li key={milestone.id}>
        <StateDot state={milestone.state === 'accepted' ? 'done' : milestone.state === 'needs_attention' ? 'warning' : 'idle'} />
        <span>{milestone.title}
          {milestone.taskIds.includes(taskId) ? <small>{t('work.task.milestoneLinked')}</small> : null}</span>
        <small>{t(milestone.state === 'awaiting_acceptance' ? 'workbench.milestonePending' : `workbench.stage.${milestone.state}`)}</small>
      </li>)}</ul>
    </div>)}
  </section>
}

/**
 * Edit or show one standard task property (Estimate or Start) from its stored value.
 * @param props - task, property id, input kind, copy, whether the viewer may write, and the Space snapshot and actions.
 * @returns a one-line input, or the stored value as text.
 */
export function StandardTaskField({ taskId, propertyId, kind, label, unit, none, editable, snapshot, actions }: {
  readonly taskId: string
  readonly propertyId: string
  readonly kind: 'number' | 'date'
  readonly label: string
  readonly unit: string
  readonly none: string
  readonly editable: boolean
  readonly snapshot: Pick<NonNullable<SpaceScreen['snapshot']>, 'propertyValues'> | null
  readonly actions: Pick<SpaceInjected['actions'], 'setCell'>
}) {
  const stored = snapshot?.propertyValues.find(value => value.pageId === taskId && value.propertyId === propertyId)?.text ?? null
  const shown = (kind === 'date' ? stored?.slice(0, 10) : stored) ?? ''
  if (!editable) {
    return shown === '' ? none : <span>{shown}{unit === '' ? '' : ` ${unit}`}</span>
  }
  return <Input className={css.propertyInput ?? ''} key={shown} type={kind} aria-label={label} defaultValue={shown}
    {...(kind === 'number' ? { min: 0, step: 0.5 } : {})}
    onBlur={(event) => {
      const entered = event.currentTarget.value
      if (entered === shown) return
      const isoValue = kind === 'date' && entered !== '' ? `${entered}T00:00:00.000Z` : entered
      void actions.setCell(taskId, propertyId, isoValue, stored)
    }} />
}
