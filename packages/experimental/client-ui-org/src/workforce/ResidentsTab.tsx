import { useId, useState, type ReactNode } from 'react'
import { Avatar, Button, HoldToConfirm, Input, Sheet, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { useAction } from './actions.ts'
import { ProposalDecision, type TabProps } from './ArchivedTab.tsx'
import { OffboardingProgress } from './OffboardingProgress.tsx'
import { OffboardingWizard } from './OffboardingWizard.tsx'
import { OFFBOARDABLE, STATE_TONE, formatDate, splitList, type WorkforceTranslate } from './model.ts'
import type { WorkforceArchivedView, WorkforceResidentView, WorkforceScorecardView } from './types.ts'
import css from './Workforce.module.css'

const DAY_MS = 86_400_000

/**
 * List residents with their lifecycle state. A row opens probation result, scorecard, improvement targets, and the
 * offboarding controls.
 * @param props - the port, translator, rows, and reload callback.
 * @returns the resident list.
 */
export function ResidentsTab({
  port, t, rows, receipts, onChanged, onDecision, initialResidentId, openApprovalSession, openOffboardingCreator,
}: TabProps & {
  readonly rows: readonly WorkforceResidentView[]
  readonly receipts?: readonly WorkforceArchivedView[] | undefined
  readonly initialResidentId?: string | undefined
  readonly onDecision?: (() => void) | undefined
  readonly openApprovalSession?: ((sessionId: string, residentId: string) => void) | undefined
  readonly openOffboardingCreator?: ((resident: WorkforceResidentView) => void) | undefined
}): ReactNode {
  const [openId, setOpenId] = useState(initialResidentId)
  if (rows.length === 0 && !receipts?.length) return <p className={css.empty}>{t('residents.empty')}</p>
  const opened = rows.find(row => row.residentId === openId)
  const completed = receipts?.find(row => row.residentId === openId)
  return (
    <>
      <ul className={receipts === undefined ? css.lifecycleCards : css.offboardingRows}>
        {rows.map(row => (
          <li key={row.residentId}>
            <button
              type="button"
              className={row.offboarding === undefined ? css.requisitionCard : css.offboardingRow}
              aria-expanded={row.residentId === openId}
              aria-label={t('resident.open', { name: row.name })}
              onClick={() => { setOpenId(openId === row.residentId ? undefined : row.residentId) }}
            >
              <span className={css.residentIdentity}>
                <Avatar kind="agent" size={40} name={row.name} />
                <span className={css.lifecycleIdentity}>
                  <span className={css.rowTitle}>{row.name}</span>
                  <span className={css.rowSub}>
                    {row.offboarding === undefined ? <>
                      <Tag tone={STATE_TONE[row.state]}>{t(`state.${row.state}`)}</Tag>
                      <span>{row.role}</span>
                      <span>{row.circleName}</span>
                      <span>{t(`requisition.kind.${row.kind}`)}</span>
                      {row.expiresAt === undefined ? null : <span>{t('resident.until', { date: formatDate(row.expiresAt) })}</span>}
                    </> : row.offboarding.detail}
                  </span>
                </span>
              </span>
              {row.state === 'probation' && <>
                <ProbationSummary row={row} t={t} />
                <ProbationWindow row={row} t={t} />
              </>}
              {row.improvement !== undefined && <span className={css.rowSub}>{row.improvement.targets.join(' · ')}</span>}
              {row.offboarding !== undefined && <span className={css.offboardingRowState}>
                {row.offboarding.offboardingProgress === undefined ? null
                  : <OffboardingProgress progress={row.offboarding.offboardingProgress} t={t} compact />}
                <Tag tone={row.offboarding.offboardingProgress?.failedAt !== undefined ? 'danger' : 'warning'}>
                  {t(row.offboarding.offboardingProgress?.failedAt !== undefined ? 'offboarding.interrupted'
                    : row.offboarding.state === 'open' ? 'offboarding.nativeState.open' : 'offboarding.nativeState.approved')}
                </Tag>
              </span>}
            </button>
          </li>
        ))}
        {receipts?.map(row => row.offboardingProgress === undefined ? null : <li key={row.residentId}>
          <button type="button" className={css.offboardingRow} aria-expanded={row.residentId === openId}
            aria-label={t('offboarding.receiptFor', { name: row.name })} onClick={() => { setOpenId(row.residentId) }}>
            <span className={css.residentIdentity}>
              <Avatar kind="agent" size={40} name={row.name} />
              <span className={css.lifecycleIdentity}>
                <span className={css.rowTitle}>{row.name}</span>
                <span className={css.rowSub}>{t('archived.at', { date: formatDate(row.archivedAt) })}</span>
              </span>
            </span>
            <span className={css.offboardingRowState}>
              <OffboardingProgress progress={row.offboardingProgress} t={t} compact />
              <Tag>{t('state.archived')}</Tag>
            </span>
          </button>
        </li>)}
      </ul>
      {opened !== undefined && (opened.offboarding === undefined
        ? <ResidentDetail key={opened.residentId} port={port} t={t} row={opened} onChanged={onChanged}
          openOffboardingCreator={openOffboardingCreator} onClose={() => { setOpenId(undefined) }} onDecision={() => {
            setOpenId(undefined)
            onDecision?.()
            onChanged()
          }} />
        : <OffboardingDetail key={opened.residentId} port={port} t={t} row={opened} proposal={opened.offboarding}
          onChanged={onChanged} openApprovalSession={openApprovalSession} onClose={() => { setOpenId(undefined) }} />)}
      {completed?.offboardingProgress !== undefined && <Sheet open title={t('offboarding.receiptFor', { name: completed.name })}
        closeLabel={t('page.close')} onClose={() => { setOpenId(undefined) }}>
        <OffboardingProgress progress={completed.offboardingProgress} t={t} />
      </Sheet>}
    </>
  )
}

function OffboardingDetail({ port, t, row, proposal, openApprovalSession, onChanged, onClose }: TabProps & {
  readonly row: WorkforceResidentView
  readonly proposal: NonNullable<WorkforceResidentView['offboarding']>
  readonly openApprovalSession?: ((sessionId: string, residentId: string) => void) | undefined
  readonly onClose: () => void
}): ReactNode {
  const resume = useAction()
  const approval = useAction()
  const openReview = port.openOffboardingApproval?.bind(port)
  const nativeReview = proposal.canOpenSession === true && openReview !== undefined && openApprovalSession !== undefined
  const canResume = row.state === 'offboarding' && proposal.state === 'approved'
  const busy = resume.busy || approval.busy
  return <Sheet open title={t('offboarding.detailFor', { name: row.name })} closeLabel={t('page.close')}
    onClose={() => { if (!busy) onClose() }}
    footer={nativeReview || canResume ? <>
      {nativeReview && <Button variant="outline" size="sm" disabled={busy} onClick={() => {
        approval.run(() => openReview({ proposalId: proposal.id }), (result) => { openApprovalSession(result.sessionId, row.residentId) })
      }}>{t('offboarding.openNativeApproval')}</Button>}
      {canResume && <Button variant="primary" size="sm" disabled={busy}
        onClick={() => { resume.run(() => port.resumeOffboarding({ residentId: row.residentId }), () => {}, onChanged) }}>
        {t('offboarding.resume')}
      </Button>}
    </> : undefined}>
    <div className={css.residentIdentity}>
      <Avatar kind="agent" size={40} name={row.name} />
      <div><p className={css.rowTitle}>{row.name}</p><p className={css.rowSub}>{row.role} · {row.circleName}</p></div>
    </div>
    {nativeReview && <section className={css.detailSection}>
      <h3 className={css.subTitle}>{t('offboarding.reason')}</h3>
      <p className={css.body}>{proposal.detail}</p>
    </section>}
    {proposal.offboardingProgress !== undefined && <OffboardingProgress progress={proposal.offboardingProgress} t={t} />}
    {!nativeReview && <ProposalDecision port={port} t={t} proposal={proposal} onChanged={onChanged} />}
    {approval.failure !== undefined && <p className={css.failure} role="alert">{t(approval.failure)}</p>}
    {resume.failure !== undefined && <p className={css.failure} role="alert">{t(resume.failure)}</p>}
  </Sheet>
}

type ReviewChoice = 'complete' | 'extend' | 'improve' | 'end'

function ResidentDetail({ port, t, row, onChanged, onClose, onDecision, openOffboardingCreator }: TabProps & {
  readonly row: WorkforceResidentView
  readonly onClose: () => void
  readonly onDecision: () => void
  readonly openOffboardingCreator?: ((resident: WorkforceResidentView) => void) | undefined
}): ReactNode {
  const [offboarding, setOffboarding] = useState(false)
  const [choice, setChoice] = useState<ReviewChoice>()
  const reviewId = useId()
  const [extendUntil, setExtendUntil] = useState('')
  const [planUntil, setPlanUntil] = useState('')
  const [evaluated, setEvaluated] = useState('')
  const [passRatePct, setPassRatePct] = useState('')
  const [safetyPassed, setSafetyPassed] = useState(false)
  const [targetsText, setTargetsText] = useState('')
  const lifecycle = useAction()
  const pendingActivation = row.state === 'probation' && row.probation?.passed === true ? row.probation : undefined
  const canDecide = row.canManageLifecycle === true && pendingActivation === undefined
  const canOffboard = OFFBOARDABLE.includes(row.state) && row.offboarding === undefined
  const canCompleteProbation = canDecide && row.state === 'probation' && port.completeProbation !== undefined
  const canExtend = canDecide && row.state === 'probation' && row.probationDueAt !== undefined && port.extendProbation !== undefined
  const canStartImprovement = canDecide && row.improvement === undefined
    && (row.state === 'active' || row.state === 'probation') && port.startImprovement !== undefined
  const settle = port.settleLifecycle?.bind(port)
  const canEndProbation = canDecide && row.state === 'probation' && settle !== undefined

  const count = Number(evaluated)
  const rate = Number(passRatePct) / 100
  const hasVerdict = passRatePct.trim() !== '' && Number.isSafeInteger(count) && count >= 1
    && Number.isFinite(rate) && rate >= 0 && rate <= 1
  const submitProbation = (result: { evaluated: number; passRate: number; safetyPassed: boolean }, onSuccess: () => void): void => {
    if (port.completeProbation === undefined) return
    const complete = port.completeProbation.bind(port)
    lifecycle.run(() => complete({
      residentId: row.residentId,
      result,
    }), onSuccess)
  }

  const deadline = row.probationDueAt
  const until = new Date(extendUntil).getTime()
  const validExtension = deadline !== undefined && Number.isFinite(until) && until > Math.max(deadline, Date.now())
  const targets = splitList(targetsText)
  const planDueAt = planUntil === '' ? undefined : new Date(planUntil).getTime()
  const validPlan = targets.length > 0 && (planDueAt === undefined || (Number.isFinite(planDueAt) && planDueAt > Date.now()))
  const choices = [
    { id: 'complete', enabled: canCompleteProbation, label: t('probation.complete') },
    { id: 'extend', enabled: canExtend, label: t('probation.extend') },
    { id: 'improve', enabled: canStartImprovement, label: t('improvement.start') },
    { id: 'end', enabled: canEndProbation, label: t('probation.end') },
  ] as const
  const selected = choices.find(option => option.enabled && option.id === choice)
  const canSubmit = choice === 'complete' ? hasVerdict : choice === 'extend' ? validExtension : choice === 'improve' && validPlan
  const selectExtension = (days: number): void => {
    const date = new Date(Math.max(deadline ?? 0, Date.now()))
    date.setDate(date.getDate() + days)
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    if (!Number.isFinite(local.getTime())) return
    const stamp = local.toISOString()
    setExtendUntil(stamp.slice(0, stamp.lastIndexOf(':')).replace(/^\+/, ''))
  }
  const submitReview = (): void => {
    if (selected === undefined || lifecycle.busy || !canSubmit) return
    if (choice === 'complete') submitProbation({ evaluated: count, passRate: rate, safetyPassed }, onDecision)
    if (choice === 'extend' && deadline !== undefined && port.extendProbation !== undefined) {
      const extend = port.extendProbation.bind(port)
      lifecycle.run(() => extend({ residentId: row.residentId, expectedAt: deadline, until }), onDecision)
    }
    if (choice === 'improve' && port.startImprovement !== undefined) {
      const start = port.startImprovement.bind(port)
      lifecycle.run(() => start({
        residentId: row.residentId, targets, ...(planDueAt === undefined ? {} : { dueAt: planDueAt }),
      }), onDecision)
    }
  }
  const footer = selected === undefined ? null : <>
    <Button variant="ghost" size="sm" disabled={lifecycle.busy} onClick={() => { setChoice(undefined) }}>{t('page.cancel')}</Button>
    {choice === 'end' && settle !== undefined
      ? <span className={css.probationEndAction}><HoldToConfirm label={t('probation.confirmEnd')} disabled={lifecycle.busy} onConfirm={() => {
        lifecycle.run(() => settle({ kind: 'end-probation', residentId: row.residentId, probationSince: row.since }), onDecision)
      }} /></span>
      : <Button variant="primary" type="submit" form={reviewId} size="sm" disabled={lifecycle.busy || !canSubmit}>
        {choice === 'complete' ? t('probation.submit') : choice === 'extend' ? t('probation.extendSubmit') : t('improvement.submit')}
      </Button>}
  </>
  const reviewing = row.state === 'probation' || row.state === 'improvement'

  return (
    <Sheet open title={row.name} {...(row.state === 'probation' ? { description: t('probation.title') } : {})}
      closeLabel={t('page.close')} className={reviewing ? css.requisitionSheet ?? '' : ''} footer={footer}
      onClose={() => { if (!lifecycle.busy) onClose() }}>
      <section className={css.card} aria-label={t('resident.detail', { name: row.name })}>
        {row.probation !== undefined || row.state === 'probation' ? <Probation t={t} row={row} /> : null}
        <Scorecard t={t} card={row.scorecard} />
        {pendingActivation !== undefined && <div className={css.notice}>
          <p role="status">{t('probation.activationPending')}</p>
          {row.canManageLifecycle && pendingActivation.safetyPassed === true && port.completeProbation !== undefined
            && <Button variant="outline" size="sm" disabled={lifecycle.busy} onClick={() => {
              submitProbation({
                evaluated: pendingActivation.evaluated, passRate: pendingActivation.passRate, safetyPassed: true,
              }, onChanged)
            }}>{t('probation.activationRetry')}</Button>}
          {lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
        </div>}
        {choices.some(option => option.enabled) && <section className={css.detailSection}>
          <h3 className={css.subTitle}>{t('probation.decision')}</h3>
          <div className={css.lifecycleDecisions} role="group" aria-label={t('probation.decision')}>
            {choices.filter(option => option.enabled).map(option => <Button key={option.id} size="sm"
              variant={choice === option.id ? 'primary' : 'outline'} aria-pressed={choice === option.id}
              disabled={lifecycle.busy} onClick={() => { setChoice(option.id) }}>{option.label}</Button>)}
          </div>
          {selected !== undefined && <form id={reviewId} className={css.probationChoiceFields} onSubmit={(event) => {
            event.preventDefault()
            submitReview()
          }}>
            {choice === 'extend' && <>
              <div className={css.inline} role="group" aria-label={t('probation.extensionLength')}>
                {[7, 14, 30].map(days => <Button key={days} type="button" variant="outline" size="sm" disabled={lifecycle.busy}
                  onClick={() => { selectExtension(days) }}>{t('probation.addDays', { days })}</Button>)}
              </div>
              <label className={css.field}>
                <span>{t('probation.newDeadline')}</span>
                <Input type="datetime-local" value={extendUntil} onChange={(event) => { setExtendUntil(event.target.value) }} />
              </label>
            </>}
            {choice === 'complete' && <>
              <div className={css.formPair}>
                <label className={css.field}>
                  <span>{t('probation.evaluatedInput')}</span>
                  <Input inputMode="numeric" value={evaluated} onChange={(event) => { setEvaluated(event.target.value) }} />
                </label>
                <label className={css.field}>
                  <span>{t('probation.rateInput')}</span>
                  <Input inputMode="decimal" value={passRatePct} onChange={(event) => { setPassRatePct(event.target.value) }} />
                </label>
              </div>
              <label className={css.inline}>
                <input type="checkbox" checked={safetyPassed} onChange={(event) => { setSafetyPassed(event.target.checked) }} />
                <span>{t('probation.safetyInput')}</span>
              </label>
            </>}
            {choice === 'improve' && <>
              <label className={css.field}>
                <span>{t('improvement.targetsLabel')}</span>
                <textarea className={css.textarea} rows={2} value={targetsText}
                  onChange={(event) => { setTargetsText(event.target.value) }} />
              </label>
              <label className={css.field}>{t('improvement.deadline')}
                <Input type="datetime-local" value={planUntil} onChange={(event) => { setPlanUntil(event.target.value) }} />
              </label>
            </>}
            {choice === 'end' && <p className={css.body}>{t('probation.endHint', { name: row.name })}</p>}
            {lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
          </form>}
        </section>}
        {row.improvement === undefined ? null : (
          <div>
            <h3 className={css.subTitle}>{t('improvement.title', { date: formatDate(row.improvement.startedAt) })}</h3>
            <ul className={css.bullets}>
              {row.improvement.targets.map(target => <li key={target}>{target}</li>)}
            </ul>
            {row.improvement.dueAt !== undefined && <p className={css.rowSub}>{t('improvement.dueOn', { date: formatDate(row.improvement.dueAt) })}</p>}
            {row.canManageLifecycle && settle !== undefined && <Button variant="outline" size="sm" disabled={lifecycle.busy} onClick={() => {
              const planStartedAt = row.improvement?.startedAt
              if (planStartedAt !== undefined) lifecycle.run(() => settle({ kind: 'finish-improvement', residentId: row.residentId, planStartedAt }), onChanged)
            }}>{t('improvement.markMet')}</Button>}
            {selected === undefined && lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
          </div>
        )}
        {canOffboard
          ? (
            <div className={css.inline}>
              <Button variant="outline" size="sm" aria-disabled={offboarding} onClick={() => {
                if (offboarding) return
                if (openOffboardingCreator === undefined) setOffboarding(true)
                else openOffboardingCreator(row)
              }}>{t('offboarding.start')}</Button>
            </div>
          )
          : null}
        {offboarding
          ? <OffboardingWizard
            port={port} t={t} residentId={row.residentId} role={row.role}
            onDone={() => { setOffboarding(false); onChanged() }} onCancel={() => { setOffboarding(false) }}
          />
          : null}
      </section>
    </Sheet>
  )
}

function Probation({ t, row }: { readonly t: WorkforceTranslate; readonly row: WorkforceResidentView }): ReactNode {
  const result = row.probation
  const start = row.probationStartedAt ?? (row.state === 'probation' ? row.since : undefined)
  return <section className={css.detailSection} aria-label={t('probation.title')}>
    <header className={css.detailHeader}>
      <div><h3 className={css.subTitle}>{t('probation.title')}</h3>
        {start === undefined ? null : <p className={css.rowSub}>{t('probation.started', { date: formatDate(start) })}</p>}
      </div>
      <Tag tone={result === undefined ? 'info' : result.passed ? 'success' : 'warning'}>
        {t(result === undefined ? 'state.probation' : result.passed ? 'probation.met' : 'probation.unmet')}
      </Tag>
    </header>
    {row.state === 'probation' && <ProbationWindow row={row} t={t} />}
    {result === undefined ? <p className={css.empty}>{t('probation.waiting')}</p> : <>
      <dl className={css.probationFacts}>
        <div><dt>{t('probation.rate')}</dt><dd>{Math.round(result.passRate * 100)}%</dd></div>
        <div><dt>{t('probation.target')}</dt><dd>{Math.round(result.threshold * 100)}%</dd></div>
        <div><dt>{t('probation.evaluated')}</dt><dd>{result.evaluated}</dd></div>
      </dl>
      <p className={css.body}>
        {t(result.passed ? 'probation.passed' : 'probation.failed', {
          percent: Math.round(result.passRate * 100),
          count: result.evaluated,
          threshold: Math.round(result.threshold * 100),
        })}
        {result.note === undefined ? '' : ` · ${result.note}`}
      </p>
      {result.safetyPassed === undefined ? null : <p className={css.body}>
        {t(result.safetyPassed ? 'probation.safetyPassed' : 'probation.safetyFailed')}
      </p>}
    </>}
  </section>
}

function ProbationWindow({ row, t }: { readonly row: WorkforceResidentView; readonly t: WorkforceTranslate }): ReactNode {
  const started = row.probationStartedAt ?? row.since
  const due = row.probationDueAt
  if (due === undefined) return null
  const now = Date.now()
  const total = Math.max(1, Math.ceil((due - started) / DAY_MS))
  const day = Math.min(total, Math.max(1, Math.floor((now - started) / DAY_MS) + 1))
  const label = t('probation.dayProgress', { day, total })
  return <span className={css.probationWindow}>
    <span className={css.personTop}>
      <span>{label}</span>
      <span className={due <= now ? css.failure : css.rowSub}>{t(due <= now ? 'probation.dueNow' : 'probation.dueOn', { date: formatDate(due) })}</span>
    </span>
    <progress className={css.spendProgress} value={day} max={total} aria-label={label} />
  </span>
}

function ProbationSummary({ row, t }: { readonly row: WorkforceResidentView; readonly t: WorkforceTranslate }): ReactNode {
  const result = row.probation
  if (result === undefined) return <span className={css.probationPreview}>{t('probation.waiting')}</span>
  return <span className={css.probationPreview}>
    <span className={css.formPair}>
      <span><small>{t('probation.rate')}</small><strong>{Math.round(result.passRate * 100)}%</strong></span>
      <span><small>{t('probation.evaluated')}</small><strong>{result.evaluated}</strong></span>
    </span>
    {result.safetyPassed !== undefined
      && <Tag tone={result.safetyPassed ? 'success' : 'danger'}>{t(result.safetyPassed ? 'probation.safetyPassed' : 'probation.safetyFailed')}</Tag>}
  </span>
}

function Scorecard({ t, card }: { readonly t: WorkforceTranslate; readonly card: WorkforceScorecardView }): ReactNode {
  if (card.periods.length === 0) return <p className={css.empty}>{t('scorecard.empty')}</p>
  return (
    <div>
      <h3 className={css.subTitle}>{t('scorecard.title')}</h3>
      <ul className={css.scorecard}>
        {card.periods.map(period => (
          <li key={`${period.period}:${period.at}`}>
            {t(period.outcome === 'meets' ? 'scorecard.meets' : 'scorecard.below', { period: period.period })}
            {period.note === undefined ? '' : ` · ${period.note}`}
            <time className={css.rowSub} dateTime={new Date(period.at).toISOString()}>{formatDate(period.at)}</time>
          </li>
        ))}
      </ul>
      {card.consecutiveBelow < 2 ? null : <p className={css.failure}>{t('scorecard.twoBelow', { count: card.consecutiveBelow })}</p>}
    </div>
  )
}
