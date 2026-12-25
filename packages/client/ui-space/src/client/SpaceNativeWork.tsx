/** Native project execution and independent review use the existing resource and picker surfaces. */
import { useRef, useState } from 'react'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Button, StateDot, IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import css from './SpaceNativeWork.module.css'

type Shared = Pick<SpaceInjected, 't' | 'actions' | 'openSession'> & Pick<PropsRuntime<'main'>, 'useResource'> & { screen: SpaceScreen }

/** @param props - task, live review state, and secondary review controls. @returns automatic review status and retained decisions. */
export function SpaceAiReview({ taskId, screen, t, useResource, requestNativeReview, openSession, actions }:
Shared & Pick<SpaceInjected, 'requestNativeReview'> & { taskId: string }) {
  const resource = useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'review', { taskId }))
  const data = !teamResourceDenied(resource) && resource.value?.kind === 'review' ? resource.value.value : undefined
  const [reviewer, setReviewer] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const identity = useRef({ key: '', id: '' })
  const choices = screen.snapshot?.agents.filter(agent => data?.reviewerIds.includes(agent.id)) ?? []
  const agreement = screen.snapshot?.taskMeta.find(item => item.pageId === taskId)
  const workingCopy = data === undefined ? undefined : agreement?.workingCopy
  const reviewWorking = workingCopy != null && workingCopy.outputPageIds.length > 0
  const latest = data?.items[0]
  const automatic = data?.submitted === true ? data.automatic : null
  const automaticPending = automatic != null && automatic.phase !== 'settled' && automatic.reviewId !== latest?.id
  const currentReview = automaticPending ? undefined : latest
  const recovering = currentReview?.phase === 'reviewing'
    && (currentReview.recoveryPending || (currentReview.continuationCount > 0 && currentReview.failureCode !== null))
  const ongoing = (currentReview !== undefined && ['starting', 'reviewing', 'deciding'].includes(currentReview.phase))
    || automatic?.phase === 'reviewing'
  const reviewerId = automaticPending ? automatic.reviewerAgentId : latest?.reviewerAgentId ?? automatic?.reviewerAgentId
  const reviewerName = screen.snapshot?.agents.find(agent => agent.id === reviewerId)?.name
  const selected = choices.some(agent => agent.id === reviewer) ? reviewer
    : choices.find(agent => agent.id === automatic?.reviewerAgentId)?.id ?? choices[0]?.id ?? ''
  if (resource.status === 'live' && agreement?.currentAcceptance?.current === true
    && data?.submitted === false && latest === undefined && !reviewWorking) return null
  const status = recovering ? t('native.review.recovering') : automaticPending ? t(`native.autoReview.${automatic.phase}`)
    : latest !== undefined ? t(`native.review.${latest.phase}`)
      : automatic != null ? t(`native.autoReview.${automatic.phase}`)
        : data?.submitted === true ? t('native.review.waiting') : t('native.review.awaitingSubmission')
  const state = ongoing || automatic?.phase === 'admitting' ? 'ongoing' : automaticPending ? 'idle'
    : latest?.phase === 'approved' ? 'done' : latest?.phase === 'failed' || latest?.phase === 'changes_requested' ? 'warning' : 'idle'
  return <section className={css.section} aria-label={t('native.review')}>
    <div className={css.row}><span className={css.label}>{t('native.review')}</span>
      {data === undefined ? null : <span className={css.state} role="status"><StateDot state={state} />
        {status}</span>}
      {reviewerName === undefined ? null : <span className={css.reviewer}><IconAgentPresetOutlineRegular size={14} />{reviewerName}</span>}
      {currentReview?.reviewerSessionId == null ? null : <Button size="sm" variant="ghost" className={css.openReview}
        onClick={() => { if (currentReview.reviewerSessionId !== null) openSession(currentReview.reviewerSessionId) }}>{t('native.openReview')}</Button>}
    </div>
    {resource.status !== 'failed' ? null : <p className={css.error} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}
      <Button size="sm" variant="ghost" onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></p>}
    {automatic?.reason != null ? <p className={css.secondary}>{automatic.reason}</p>
      : data?.submitted === true && choices.length === 0 ? <p className={css.secondary}>{t('native.noReviewer')}</p> : null}
    {reviewWorking ? <p className={css.secondary}>{t('teams.acceptance.workingCopy')}</p> : null}
    {ongoing || data?.submitted !== true && !reviewWorking || automatic?.phase === 'admitting' ? null : <details className={css.adjustments}>
      <summary><IconChevronDownOutlineRegular size={14} />{t('native.adjustReview')}</summary>
      <div className={css.row}>
        <SpaceValuePicker t={t} label={t('native.reviewer')} value={selected} locked={busy} options={choices.map(agent => ({
          id: agent.id, label: agent.name, icon: <IconAgentPresetOutlineRegular size={16} />,
        }))}
        onSelect={setReviewer} />
        <Button size="sm" variant="ghost" disabled={busy || selected === ''} onClick={() => {
          setBusy(true); setError(null)
          const key = JSON.stringify([selected, reviewWorking, workingCopy?.candidateId])
          if (identity.current.key !== key) identity.current = { key, id: randomUUID() }
          void requestNativeReview({ taskId, reviewerAgentId: selected, requestId: identity.current.id,
            ...(reviewWorking ? { evidence: 'working' as const, expectedCandidateId: workingCopy.candidateId } : {}) })
            .then(() => { identity.current = { key: '', id: '' } }, (cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
            .finally(() => { setBusy(false) })
        }}>{t(reviewWorking ? 'native.reviewWorkingCopy' : 'native.requestReview')}</Button>
        {choices.length > 0 ? null : <span className={css.secondary}>{t('native.noReviewer')}</span>}
      </div>
    </details>}
    {currentReview?.criterionSummary === undefined ? null : <p className={css.secondary}>
      {t('projectGraph.criteriaCoverage', currentReview.criterionSummary)}</p>}
    {currentReview?.basis == null ? null : <div className={css.decision}>
      <span className={css.label}>{t('native.review.basis')}</span><p>{currentReview.basis}</p>
      {currentReview.findings.length === 0 ? null : <div aria-label={t('native.review.findings')} className={css.findings}>
        {[...new Map(currentReview.findings.map(item => [`${item.code}:${item.message}`, item])).values()]
          .map(item => <p key={`${item.code}:${item.message}`}><span className={css.label}>{item.code}</span> {item.message}</p>)}
      </div>}
    </div>}
    {error === null ? null : <p className={css.error} role="alert">{error}</p>}
    {currentReview?.error == null ? null : <div className={css.decision} role={recovering ? undefined : 'alert'}>
      <p className={recovering ? css.secondary : css.error}>{currentReview.failureCode === null
        ? currentReview.error : t(`native.review.failure.${currentReview.failureCode}`)}</p>
      {currentReview.failureCode === null ? null : <details className={css.adjustments}>
        <summary><IconChevronDownOutlineRegular size={14} />{t('native.review.failureDetails')}</summary>
        <p className={css.secondary}>{currentReview.error}</p>
      </details>}
    </div>}
  </section>
}

/**
 * @param props - Project identity, automatic verification state, and explicit lifecycle callback.
 * @returns Live verification progress and secondary execution controls.
 */
export function SpaceProjectExecution({ projectId, screen, t, useResource, controlNativeProject, actions }:
Shared & Pick<SpaceInjected, 'controlNativeProject'> & { projectId: string }) {
  const resource = useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'project-execution', { projectId }))
  const data = !teamResourceDenied(resource) && resource.value?.kind === 'project-execution' ? resource.value.value : undefined
  const [reviewer, setReviewer] = useState(''), [delivery, setDelivery] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const identity = useRef({ key: '', id: '' })
  const agents = screen.snapshot?.agents ?? []
  const reviewers = agents.filter(agent => data?.reviewerIds.includes(agent.id))
  const selectedReviewer = reviewers.some(agent => agent.id === reviewer) ? reviewer : reviewers[0]?.id ?? ''
  const deliveries = agents.filter(agent => data?.deliveryIds.includes(agent.id) && agent.id !== selectedReviewer)
  const selectedDelivery = deliveries.some(agent => agent.id === delivery) ? delivery : deliveries[0]?.id ?? ''
  const active = data?.items.find(item => item.phase !== 'completed' && item.phase !== 'cancelled')
  const latest = active ?? data?.items[0]
  const automatic = data?.automatic
  const completed = automatic?.phase === 'completed'
  const verificationRun = data?.items.find(item => item.id === automatic?.projectRunId) ?? latest
  const awaitingAdmission = automatic?.phase === 'pending' || automatic?.phase === 'admitting'
  const status = completed ? t('native.project.completed') : awaitingAdmission ? t(`native.autoVerification.${automatic.phase}`)
    : verificationRun !== undefined ? t(`native.project.${verificationRun.phase}`)
      : automatic != null ? t(`native.autoVerification.${automatic.phase}`) : t('native.noAutomaticVerification')
  const state = completed ? 'done' : automatic?.phase === 'admitting' ? 'ongoing' : awaitingAdmission ? 'idle'
    : verificationRun?.phase === 'running' || verificationRun?.phase === 'waiting'
      || (verificationRun === undefined && automatic?.phase === 'active') ? 'ongoing'
      : verificationRun?.phase === 'completed' ? 'done' : verificationRun?.phase === 'blocked' ? 'warning' : 'idle'
  const reason = completed ? null : awaitingAdmission ? automatic.reason : automatic?.reason ?? verificationRun?.reason
  const control = (action: 'start' | 'pause' | 'resume' | 'cancel'): void => {
    if (action !== 'start' && active === undefined) return
    const key = JSON.stringify([action, selectedReviewer, selectedDelivery, active?.id, active?.revision])
    if (identity.current.key !== key) identity.current = { key, id: randomUUID() }
    setBusy(true); setError(null)
    void controlNativeProject({ projectId, action, requestId: identity.current.id,
      ...(action === 'start' ? { reviewerAgentId: selectedReviewer, deliveryAgentId: selectedDelivery }
        : active === undefined ? {} : { projectRunId: active.id, expectedRevision: active.revision }) })
      .then(() => { identity.current = { key: '', id: '' } }, (cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }
  return <section className={css.section} aria-label={t('native.automaticVerification')}>
    <div className={css.row}><h2>{t('native.automaticVerification')}</h2>
      {data === undefined ? null : <span className={css.state} role="status"><StateDot state={state} />{status}</span>}</div>
    <p className={css.secondary}>{t('native.automaticVerificationHint')}</p>
    {reason == null ? null : <p className={css.secondary}>{reason}</p>}
    {resource.status !== 'failed' ? null : <p className={css.error} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}
      <Button size="sm" variant="ghost" onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></p>}
    {data === undefined ? null : <details className={css.adjustments}>
      <summary><IconChevronDownOutlineRegular size={14} />{t('native.executionOptions')}</summary>
      {active === undefined ? <div className={css.row}>
        <span className={css.label}>{t('native.reviewer')}</span><SpaceValuePicker t={t} label={t('native.reviewer')}
          value={selectedReviewer} locked={busy}
          options={reviewers.map(agent => ({ id: agent.id, label: agent.name, icon: <IconAgentPresetOutlineRegular size={16} /> }))}
          onSelect={setReviewer} />
        <span className={css.label}>{t('native.delivery')}</span><SpaceValuePicker t={t} label={t('native.delivery')}
          value={selectedDelivery} locked={busy}
          options={deliveries.map(agent => ({ id: agent.id, label: agent.name, icon: <IconAgentPresetOutlineRegular size={16} /> }))}
          onSelect={setDelivery} />
        <Button size="sm" variant="ghost" disabled={busy || selectedReviewer === '' || selectedDelivery === ''} onClick={() => { control('start') }}>{t('native.startProject')}</Button>
      </div> : <div className={css.row}>
        {active.phase === 'running' || active.phase === 'waiting' ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { control('pause') }}>{t('native.pause')}</Button>
          : <Button size="sm" variant="secondary" disabled={busy} onClick={() => { control('resume') }}>{t('native.resume')}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { control('cancel') }}>{t('native.cancel')}</Button>
      </div>}</details>}
    {error === null ? null : <p className={css.error} role="alert">{error}</p>}
  </section>
}
