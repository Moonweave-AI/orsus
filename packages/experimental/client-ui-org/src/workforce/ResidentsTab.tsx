import { useState, type ReactNode } from 'react'
import { Avatar, Button, HoldToConfirm, Input, Sheet, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { useAction } from './actions.ts'
import { ProposalDecision, type TabProps } from './ArchivedTab.tsx'
import { OffboardingProgress } from './OffboardingProgress.tsx'
import { OffboardingWizard } from './OffboardingWizard.tsx'
import { OFFBOARDABLE, STATE_TONE, formatDate, splitList, type WorkforceTranslate } from './model.ts'
import type { WorkforceResidentView, WorkforceScorecardView } from './types.ts'
import css from './Workforce.module.css'

const DAY_MS = 86_400_000

/**
 * List residents with their lifecycle state. A row opens probation result, scorecard, improvement targets, and the
 * offboarding controls.
 * @param props - the port, translator, rows, and reload callback.
 * @returns the resident list.
 */
export function ResidentsTab({ port, t, rows, onChanged, initialResidentId, openApprovalSession, openOffboardingCreator }: TabProps & {
  readonly rows: readonly WorkforceResidentView[]
  readonly initialResidentId?: string | undefined
  readonly openApprovalSession?: ((sessionId: string, residentId: string) => void) | undefined
  readonly openOffboardingCreator?: ((resident: WorkforceResidentView) => void) | undefined
}): ReactNode {
  const [openId, setOpenId] = useState(initialResidentId)
  if (rows.length === 0) return <p className={css.empty}>{t('residents.empty')}</p>
  const opened = rows.find(row => row.residentId === openId)
  return (
    <>
      <ul className={css.lifecycleCards}>
        {rows.map(row => (
          <li key={row.residentId}>
            <button
              type="button"
              className={css.requisitionCard}
              aria-expanded={row.residentId === openId}
              aria-label={t('resident.open', { name: row.name })}
              onClick={() => { setOpenId(openId === row.residentId ? undefined : row.residentId) }}
            >
              <span className={css.residentIdentity}>
                <Avatar kind="agent" size={40} name={row.name} />
                <span>
                  <span className={css.rowTitle}><span>{row.name}</span><span className={css.role}>{row.role}</span></span>
                  <span className={css.rowSub}>
                    <Tag tone={STATE_TONE[row.state]}>{t(`state.${row.state}`)}</Tag>
                    <span>{row.circleName}</span>
                    <span>{t(`requisition.kind.${row.kind}`)}</span>
                    {row.expiresAt === undefined ? null : <span>{t('resident.until', { date: formatDate(row.expiresAt) })}</span>}
                  </span>
                </span>
              </span>
              {row.state === 'probation' && <ProbationWindow row={row} t={t} />}
              {row.improvement !== undefined && <span className={css.rowSub}>{row.improvement.targets.join(' · ')}</span>}
              {row.offboarding?.offboardingProgress !== undefined && (
                <OffboardingProgress progress={row.offboarding.offboardingProgress} t={t} compact />
              )}
            </button>
          </li>
        ))}
      </ul>
      {opened !== undefined && <Sheet open title={opened.name} closeLabel={t('page.close')} onClose={() => { setOpenId(undefined) }}>
        <ResidentDetail key={opened.residentId} port={port} t={t} row={opened} onChanged={onChanged}
          openApprovalSession={openApprovalSession} openOffboardingCreator={openOffboardingCreator} />
      </Sheet>}
    </>
  )
}

function ResidentDetail({ port, t, row, onChanged, openApprovalSession, openOffboardingCreator }: TabProps & {
  readonly row: WorkforceResidentView
  readonly openApprovalSession?: ((sessionId: string, residentId: string) => void) | undefined
  readonly openOffboardingCreator?: ((resident: WorkforceResidentView) => void) | undefined
}): ReactNode {
  const [offboarding, setOffboarding] = useState(false)
  const [completingProbation, setCompletingProbation] = useState(false)
  const [startingImprovement, setStartingImprovement] = useState(false)
  const [extending, setExtending] = useState(false)
  const [extendUntil, setExtendUntil] = useState('')
  const [planUntil, setPlanUntil] = useState('')
  const [ending, setEnding] = useState(false)
  const [evaluated, setEvaluated] = useState('')
  const [passRatePct, setPassRatePct] = useState('')
  const [safetyPassed, setSafetyPassed] = useState(false)
  const [targetsText, setTargetsText] = useState('')
  const resume = useAction()
  const approval = useAction()
  const openReview = port.openOffboardingApproval?.bind(port)
  const proposal = row.offboarding
  const nativeReview = proposal?.canOpenSession === true && openReview !== undefined && openApprovalSession !== undefined
  const lifecycle = useAction()
  const canOffboard = OFFBOARDABLE.includes(row.state) && row.offboarding === undefined
  const canCompleteProbation = row.canManageLifecycle === true && row.state === 'probation' && port.completeProbation !== undefined
  const canExtend = row.canManageLifecycle === true && row.state === 'probation' && row.probationDueAt !== undefined && port.extendProbation !== undefined
  const canStartImprovement = row.canManageLifecycle === true && row.improvement === undefined
    && (row.state === 'active' || row.state === 'probation') && port.startImprovement !== undefined
  const settle = port.settleLifecycle?.bind(port)

  const count = Number(evaluated)
  const rate = Number(passRatePct) / 100
  const hasVerdict = passRatePct.trim() !== '' && Number.isSafeInteger(count) && count >= 1
    && Number.isFinite(rate) && rate >= 0 && rate <= 1
  const submitProbation = (): void => {
    if (port.completeProbation === undefined || !hasVerdict) return
    const complete = port.completeProbation.bind(port)
    lifecycle.run(() => complete({
      residentId: row.residentId,
      result: { evaluated: count, passRate: rate, safetyPassed },
    }), () => { setCompletingProbation(false); onChanged() })
  }

  const until = new Date(extendUntil).getTime()
  const submitExtension = (): void => {
    const extend = port.extendProbation?.bind(port)
    const expectedAt = row.probationDueAt
    if (extend === undefined || expectedAt === undefined || !Number.isFinite(until) || until <= Math.max(expectedAt, Date.now())) return
    lifecycle.run(() => extend({ residentId: row.residentId, expectedAt, until }), () => {
      setExtending(false)
      setExtendUntil('')
      onChanged()
    })
  }
  const submitImprovement = (): void => {
    if (port.startImprovement === undefined) return
    const targets = splitList(targetsText)
    const dueAt = planUntil === '' ? undefined : new Date(planUntil).getTime()
    if (targets.length === 0 || (dueAt !== undefined && (!Number.isFinite(dueAt) || dueAt <= Date.now()))) return
    const start = port.startImprovement.bind(port)
    lifecycle.run(() => start({ residentId: row.residentId, targets, ...(dueAt === undefined ? {} : { dueAt }) }), () => {
      setStartingImprovement(false)
      setTargetsText('')
      setPlanUntil('')
      onChanged()
    })
  }

  return (
    <section className={css.card} aria-label={t('resident.detail', { name: row.name })}>
      {row.probation !== undefined || row.state === 'probation' ? <Probation t={t} row={row} /> : null}
      {canCompleteProbation && !completingProbation
        ? <div className={css.inline}><Button variant="primary" size="sm" onClick={() => { setCompletingProbation(true) }}>{t('probation.complete')}</Button></div>
        : null}
      {canExtend && !extending && <div className={css.inline}>
        <Button variant="outline" size="sm" onClick={() => { setExtending(true) }}>{t('probation.extend')}</Button>
      </div>}
      {extending && <Sheet open title={t('probation.extend')} closeLabel={t('page.cancel')} onClose={() => { if (!lifecycle.busy) setExtending(false) }}>
        <form className={css.detailSection} onSubmit={(event) => { event.preventDefault(); submitExtension() }}>
          <label className={css.field}>{t('probation.newDeadline')}
            <Input type="datetime-local" value={extendUntil} onChange={(event) => { setExtendUntil(event.target.value) }} />
          </label>
          {lifecycle.failure !== undefined && <p role="alert" className={css.failure}>{t(lifecycle.failure)}</p>}
          <div className={css.inline}>
            <Button variant="accent" type="submit"
              disabled={lifecycle.busy || !Number.isFinite(until) || until <= Math.max(row.probationDueAt ?? 0, Date.now())}>
              {t('probation.extend')}
            </Button>
          </div>
        </form>
      </Sheet>}
      {completingProbation ? (
        <Sheet open title={t('probation.complete')} closeLabel={t('page.cancel')} onClose={() => { if (!lifecycle.busy) setCompletingProbation(false) }}>
          <form className={css.detailSection} onSubmit={(event) => { event.preventDefault(); submitProbation() }}>
            <label className={css.field}>
              <span>{t('probation.evaluatedInput')}</span>
              <Input inputMode="numeric" value={evaluated} onChange={(event) => { setEvaluated(event.target.value) }} />
            </label>
            <label className={css.field}>
              <span>{t('probation.rateInput')}</span>
              <Input inputMode="decimal" value={passRatePct} onChange={(event) => { setPassRatePct(event.target.value) }} />
            </label>
            <label className={css.inline}>
              <input type="checkbox" checked={safetyPassed} onChange={(event) => { setSafetyPassed(event.target.checked) }} />
              <span>{t('probation.safetyInput')}</span>
            </label>
            <div className={css.inline}>
              <Button variant="ghost" size="sm" disabled={lifecycle.busy} onClick={() => { setCompletingProbation(false) }}>{t('page.cancel')}</Button>
              <Button variant="primary" size="sm" type="submit" disabled={lifecycle.busy || !hasVerdict}>{t('probation.submit')}</Button>
            </div>
            {lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
          </form>
        </Sheet>
      ) : null}
      {row.canManageLifecycle && row.state === 'probation' && settle !== undefined && <>
        <Button variant="outline" size="sm" onClick={() => { setEnding(true) }}>{t('probation.end')}</Button>
        {ending && <Sheet open title={t('probation.end')} closeLabel={t('page.cancel')} onClose={() => { if (!lifecycle.busy) setEnding(false) }}>
          <p className={css.body}>{t('probation.endHint', { name: row.name })}</p>
          {lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
          <HoldToConfirm label={t('probation.confirmEnd')} disabled={lifecycle.busy} onConfirm={() => {
            lifecycle.run(() => settle({ kind: 'end-probation', residentId: row.residentId, probationSince: row.since }), () => {
              setEnding(false)
              onChanged()
            })
          }} />
        </Sheet>}
      </>}
      <Scorecard t={t} card={row.scorecard} />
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
          {!startingImprovement && lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
        </div>
      )}
      {canStartImprovement && !startingImprovement
        ? <div className={css.inline}><Button variant="outline" size="sm" onClick={() => { setStartingImprovement(true) }}>{t('improvement.start')}</Button></div>
        : null}
      {startingImprovement ? (
        <Sheet open title={t('improvement.start')} closeLabel={t('page.cancel')} onClose={() => { if (!lifecycle.busy) setStartingImprovement(false) }}>
          <form className={css.detailSection} onSubmit={(event) => { event.preventDefault(); submitImprovement() }}>
            <label className={css.field}>
              <span>{t('improvement.targetsLabel')}</span>
              <textarea className={css.textarea} rows={2} value={targetsText}
                onChange={(event) => { setTargetsText(event.target.value) }} />
            </label>
            <label className={css.field}>{t('improvement.deadline')}
              <Input type="datetime-local" value={planUntil} onChange={(event) => { setPlanUntil(event.target.value) }} />
            </label>
            <div className={css.inline}>
              <Button variant="ghost" size="sm" disabled={lifecycle.busy} onClick={() => { setStartingImprovement(false) }}>{t('page.cancel')}</Button>
              <Button variant="primary" size="sm" type="submit" disabled={lifecycle.busy || splitList(targetsText).length === 0}>{t('improvement.submit')}</Button>
            </div>
            {lifecycle.failure !== undefined && <p className={css.failure} role="alert">{t(lifecycle.failure)}</p>}
          </form>
        </Sheet>
      ) : null}
      {proposal === undefined || nativeReview ? null : <ProposalDecision port={port} t={t} proposal={proposal} onChanged={onChanged} />}
      {nativeReview && <div className={css.inline}>
        <Button variant="outline" size="sm" disabled={approval.busy} onClick={() => {
          approval.run(() => openReview({ proposalId: proposal.id }), (result) => { openApprovalSession(result.sessionId, row.residentId) })
        }}>{t('offboarding.openNativeApproval')}</Button>
        {approval.failure !== undefined && <p className={css.failure} role="alert">{t(approval.failure)}</p>}
      </div>}
      {row.state === 'offboarding' && row.offboarding?.state === 'approved'
        ? (
          <div className={css.inline}>
            <Button
              variant="outline"
              size="sm"
              disabled={resume.busy}
              onClick={() => { resume.run(() => port.resumeOffboarding({ residentId: row.residentId }), onChanged) }}
            >
              {t('offboarding.resume')}
            </Button>
          </div>
        )
        : null}
      {row.offboarding?.offboardingProgress !== undefined && <OffboardingProgress progress={row.offboarding.offboardingProgress} t={t} />}
      {resume.failure === undefined ? null : <p className={css.failure} role="alert">{t(resume.failure)}</p>}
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
