import { useState, type ReactNode } from 'react'
import { Button, Pill, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { useAction } from './actions.ts'
import { ProposalDecision, type TabProps } from './ArchivedTab.tsx'
import { OffboardingWizard } from './OffboardingWizard.tsx'
import { OFFBOARDABLE, STATE_TONE, formatDate, type WorkforceTranslate } from './model.ts'
import type { WorkforceResidentView, WorkforceScorecardView } from './types.ts'
import css from './Workforce.module.css'

/**
 * List residents with their lifecycle state. A row opens probation result, scorecard, improvement targets, and the
 * offboarding controls.
 * @param props - the port, translator, rows, and reload callback.
 * @returns the resident list.
 */
export function ResidentsTab({ port, t, rows, onChanged }: TabProps & { readonly rows: readonly WorkforceResidentView[] }): ReactNode {
  const [openId, setOpenId] = useState<string>()
  const [probationOnly, setProbationOnly] = useState(false)
  const visible = probationOnly ? rows.filter(row => row.state === 'probation' || row.probation !== undefined) : rows
  if (rows.length === 0) return <p className={css.empty}>{t('residents.empty')}</p>
  return (
    <>
      <div className={css.filters} role="group" aria-label={t('resident.filters')}>
        <Pill active={!probationOnly} aria-pressed={!probationOnly} onClick={() => { setProbationOnly(false) }}>{t('filter.all')}</Pill>
        <Pill active={probationOnly} aria-pressed={probationOnly} onClick={() => { setProbationOnly(true) }}>{t('probation.title')}</Pill>
      </div>
      {visible.length === 0 ? <p className={css.empty}>{t('probation.empty')}</p> : <ul className={css.list}>
        {visible.map(row => (
          <li key={row.residentId}>
            <button
              type="button"
              className={css.row}
              aria-expanded={row.residentId === openId}
              aria-label={t('resident.open', { name: row.name })}
              onClick={() => { setOpenId(openId === row.residentId ? undefined : row.residentId) }}
            >
              <span className={css.residentIdentity}>
                <span className={css.residentAvatar} aria-hidden="true">{Array.from(row.name)[0]}</span>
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
            </button>
            {row.residentId === openId ? <ResidentDetail port={port} t={t} row={row} onChanged={onChanged} /> : null}
          </li>
        ))}
      </ul>}
    </>
  )
}

function ResidentDetail({ port, t, row, onChanged }: TabProps & { readonly row: WorkforceResidentView }): ReactNode {
  const [offboarding, setOffboarding] = useState(false)
  const resume = useAction()
  const canOffboard = OFFBOARDABLE.includes(row.state) && row.offboarding === undefined
  return (
    <section className={css.card} aria-label={t('resident.detail', { name: row.name })}>
      {row.probation !== undefined || row.state === 'probation' ? <Probation t={t} row={row} /> : null}
      <Scorecard t={t} card={row.scorecard} />
      {row.improvement === undefined ? null : (
        <div>
          <h3 className={css.subTitle}>{t('improvement.title', { date: formatDate(row.improvement.startedAt) })}</h3>
          <ul className={css.bullets}>
            {row.improvement.targets.map(target => <li key={target}>{target}</li>)}
          </ul>
        </div>
      )}
      {row.offboarding === undefined ? null : <ProposalDecision port={port} t={t} proposal={row.offboarding} onChanged={onChanged} />}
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
      {resume.failure === undefined ? null : <p className={css.failure} role="alert">{t(resume.failure)}</p>}
      {canOffboard && !offboarding
        ? (
          <div className={css.inline}>
            <Button variant="outline" size="sm" onClick={() => { setOffboarding(true) }}>{t('offboarding.start')}</Button>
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
