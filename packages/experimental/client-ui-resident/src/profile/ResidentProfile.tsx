import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Avatar, Button, PageFrame, SegmentedTabs } from '@moonweaveai/dsh-client-ui-primitives'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { LoadCapabilityOptions } from '../client/capability-options.ts'
import type { ResidentProfilePort } from '../client/port.ts'
import type { ResidentProfileOwnerProps } from '../client/slots.ts'
import { Activity } from './Activity.tsx'
import { CharterDraft } from './CharterDraft.tsx'
import { Facts } from './Facts.tsx'
import { Failure } from './Failure.tsx'
import { failureMessage, formatTime, matrixRows, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Port supplied by the registration owner. */
export interface ResidentProfileInjected {
  /** The `residentProfile` Remote namespace. */
  readonly port: ResidentProfilePort
  /** Fetch the Host-provided choices used in the capability editor. */
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
}

/** Props of the occupant of `resident.profile`: the owner props, the injected port, and the translator. */
export interface ResidentProfileProps extends ResidentProfileOwnerProps, ResidentProfileInjected {
  /** Translate in the resident profile namespace. */
  readonly t: ProfileTranslate
}

type Load =
  | { readonly status: 'loading'; readonly residentId: string }
  | { readonly status: 'failed'; readonly residentId: string; readonly message: FailureMessage }
  | { readonly status: 'ready'; readonly residentId: string; readonly profile: ResidentProfileView }

/**
 * Show the charter, duties, autonomy matrix, threads, and current facts of one resident, and send fact corrections
 * and charter drafts through the controller.
 * @param props - the resident id, the Remote port, and the translator.
 * @returns the profile page, or an in-place loading or failure notice.
 */
export function ResidentProfile({
  residentId, port, t, openSession, openDraft, loadCapabilities, goBack, circleName,
}: ResidentProfileProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading', residentId })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: 'loading', residentId })
    void port.getProfile({ residentId }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setLoad(result.ok
        ? { status: 'ready', residentId, profile: result.value }
        : { status: 'failed', residentId, message: failureMessage(result.error) })
    }, () => {
      if (!controller.signal.aborted) setLoad({ status: 'failed', residentId, message: { key: 'error.transport' } })
    })
    return () => { controller.abort() }
  }, [port, residentId, attempt])
  const retry = useCallback(() => { setAttempt(value => value + 1) }, [])
  // A result for the previous resident is never drawn under the new prop, not even for the commit before the effect runs.
  if (load.residentId !== residentId || load.status === 'loading') return <div className={css.status} data-loading role="status" aria-label={t('profile.loading')}>
    <span className={css.srOnly}>{t('profile.loading')}</span>
    <span /><span /><span />
  </div>
  if (load.status === 'failed') {
    return (
      <div className={css.status}>
        <Failure t={t} message={load.message} />
        <button type="button" className={css.button} onClick={retry}>{t('profile.retry')}</button>
      </div>
    )
  }
  return <Loaded key={load.profile.residentId} profile={load.profile} port={port} t={t}
    openSession={openSession} openDraft={openDraft} onReload={retry}
    loadCapabilities={loadCapabilities} goBack={goBack} circleName={circleName} />
}

interface LoadedProps extends ResidentProfileInjected {
  readonly profile: ResidentProfileView
  readonly openSession: ResidentProfileOwnerProps['openSession']
  readonly openDraft: ResidentProfileOwnerProps['openDraft']
  readonly goBack: ResidentProfileOwnerProps['goBack']
  readonly circleName: ResidentProfileOwnerProps['circleName']
  readonly onReload: () => void
  readonly t: ProfileTranslate
}

const PROFILE_TABS = ['charter', 'config', 'duties', 'autonomy', 'memory', 'threads'] as const
type ProfileTab = typeof PROFILE_TABS[number]

function Loaded({ profile, port, t, openSession, openDraft, onReload, loadCapabilities, goBack, circleName }: LoadedProps): ReactNode {
  const { charter } = profile
  const [tab, setTab] = useState<ProfileTab>('charter')
  const id = useId()
  const [editing, setEditing] = useState(false)
  const stagedDraft = useRef(false)
  const closeEditor = (): void => {
    setEditing(false)
    if (stagedDraft.current) {
      stagedDraft.current = false
      onReload()
    }
  }
  const [pause, setPause] = useState(profile.paused)
  const [pauseBusy, setPauseBusy] = useState(false)
  const [pauseFailure, setPauseFailure] = useState<FailureMessage | null>(null)
  const requestedPause = useRef<AbortController>()
  const [opening, setOpening] = useState(false)
  const requestedThread = useRef<AbortController>()
  useEffect(() => () => {
    requestedThread.current?.abort()
    requestedPause.current?.abort()
  }, [])
  const [openFailure, setOpenFailure] = useState<FailureMessage | null>(null)
  const rows = matrixRows(profile.autonomy)
  const highest = rows.reduce((level, row) => row.level > level ? row.level : level, 0 as (typeof rows)[number]['level'])
  const lastActivity = profile.threads.reduce<number | undefined>((latest, thread) =>
    latest === undefined || thread.lastActivityAt > latest ? thread.lastActivityAt : latest, undefined)
  const dateTime = lastActivity === undefined ? undefined : new Date(lastActivity).toISOString()
  const usd = charter.budget.dailyCostLimitUsd
  const tokens = charter.budget.dailyTokenLimit
  const spend = profile.spend
  const activity = profile.activity
  const submitted = activity?.recentRuns.filter(run => run.phase === 'submitted').length
  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
  const budgetUse = usd === undefined || usd === 0 || spend === undefined ? undefined : Math.round(spend.dailyUsd / usd * 100)
  const main = profile.threads.find(thread => thread.kind === 'main' && thread.state === 'open')
  const message = async (): Promise<void> => {
    if (openSession === undefined || requestedThread.current !== undefined) return
    if (main !== undefined) { openSession(main.sessionId); return }
    if (port.openThread === undefined) return
    const controller = new AbortController()
    requestedThread.current = controller
    setOpenFailure(null)
    setOpening(true)
    try {
      const result = await port.openThread({ residentId: profile.residentId }, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) openSession(result.value.sessionId)
      else setOpenFailure(failureMessage(result.error))
    } catch (_error) {
      if (!controller.signal.aborted) setOpenFailure({ key: 'error.transport' })
    } finally {
      requestedThread.current = undefined
      if (!controller.signal.aborted) setOpening(false)
    }
  }
  const togglePause = async (): Promise<void> => {
    if (port.setPaused === undefined || requestedPause.current !== undefined) return
    const controller = new AbortController()
    requestedPause.current = controller
    setPauseBusy(true)
    setPauseFailure(null)
    try {
      const result = await port.setPaused({ residentId: profile.residentId, paused: !pause }, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        setPause(result.value.paused)
        if (pause && result.value.paused) setPauseFailure({ key: 'error.pauseStillActive' })
      } else setPauseFailure(failureMessage(result.error))
    } catch (_error) {
      if (!controller.signal.aborted) setPauseFailure({ key: 'error.transport' })
    } finally {
      requestedPause.current = undefined
      if (!controller.signal.aborted) setPauseBusy(false)
    }
  }
  const capabilities = charter.capabilities
  const canPause = profile.canSetPaused && port.setPaused !== undefined
  const canMessage = openSession !== undefined && (main !== undefined || port.openThread !== undefined)
  const tabItem = (value: ProfileTab) => ({
    value, label: t(`tab.${value}`), id: `${id}-tab-${value}`, panelId: `${id}-panel-${value}`,
  })
  return (
    <article aria-label={t('profile.label')}>
      <PageFrame title={profile.name} subtitle={[charter.role.title, circleName].filter(Boolean).join(' · ')} width="full"
        breadcrumb={goBack !== undefined && <nav className={css.breadcrumb} aria-label={t('profile.breadcrumb')}>
          <Button size="sm" variant="ghost" onClick={goBack}>{t('profile.members')}</Button>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{profile.name}</span>
        </nav>}
        actions={canPause || canMessage ? <>
          {canPause
            && <Button variant="ghost" disabled={pauseBusy} onClick={() => { void togglePause() }}>
              {t(pause ? 'profile.resume' : 'profile.pause')}
            </Button>}
          {canMessage
            && <Button variant="accent" disabled={opening} onClick={() => { void message() }}>{t('profile.message')}</Button>}
        </> : undefined}
      >
        {pauseFailure !== null && <Failure t={t} message={pauseFailure} />}
        {openFailure !== null && <Failure t={t} message={openFailure} />}
        <div className={css.hero}>
          <div className={css.heroBand} aria-hidden="true" />
          <div className={css.heroBody}>
            <Avatar kind="agent" size={72} name={profile.name} />
            <div className={css.heroContent}>
              <div className={css.identityLine}>
                <span className={css.stateTag} data-state={profile.state}>{t(pause ? 'profile.paused' : `profile.state.${profile.state}`)}</span>
                {capabilities !== undefined && <span className={css.stateTag}>{capabilities.model}</span>}
              </div>
              <dl className={css.heroFacts}>
                <div><dt>{t('charter.role')}</dt><dd>{charter.role.title}</dd></div>
                {circleName !== undefined && <div><dt>{t('profile.circle')}</dt><dd>{circleName}</dd></div>}
                <div><dt>{t('summary.autonomy')}</dt><dd>{t(`level.${highest}`)}</dd></div>
              </dl>
              {lastActivity !== undefined && <span className={css.secondary}>
                {t('threads.lastActivity', { time: formatTime(lastActivity) })}
              </span>}
            </div>
            {budgetUse !== undefined && spend !== undefined && usd !== undefined && <div className={css.gauge}>
              <div className={css.gaugeArc} style={{ background: `conic-gradient(var(--dsw-alias-brand-accent) ${Math.min(budgetUse, 100)}%, var(--dsw-alias-bg-layer-2) 0)` }}>
                <span>{budgetUse}% <small>{t('summary.budgetUsed')}</small></span>
              </div>
              <small>{currency.format(spend.dailyUsd)} / {currency.format(usd)}</small>
            </div>}
          </div>
        </div>
        <dl className={css.summary}>
          {submitted === undefined
            ? <div><dt>{t('summary.activity')}</dt><dd>{lastActivity === undefined
              ? t('summary.noActivity')
              : <time dateTime={dateTime}>{formatTime(lastActivity)}</time>}</dd></div>
            : <div><dt>{t('summary.submitted')}</dt><dd>{activity?.truncated === true ? t('summary.atLeast', { count: submitted }) : submitted}</dd></div>}
          <div><dt>{t('summary.budget')}</dt><dd>
            {usd === undefined ? t('summary.noCostLimit') : t('summary.cost', { usd: usd.toLocaleString() })}
            {tokens === undefined ? null : <small>{t('summary.tokens', { tokens: tokens.toLocaleString() })}</small>}
          </dd></div>
          {spend !== undefined && <div><dt>{t('summary.cost30')}</dt><dd>{currency.format(spend.last30DaysUsd)}</dd></div>}
          <div><dt>{t('summary.openThreads')}</dt><dd>{profile.threads.filter(thread => thread.state === 'open').length}</dd></div>
        </dl>
        <Activity profile={profile} t={t} id={id} />
        <div className={css.tabCard}>
          <SegmentedTabs
            items={[tabItem('charter'), ...PROFILE_TABS.slice(1).map(tabItem)]}
            value={tab}
            onChange={setTab}
            appearance="line"
            label={t('profile.label')}
            className={css.tabs}
          />
          <div className={css.tabPanels}>
            <div role="tabpanel" id={`${id}-panel-charter`} aria-labelledby={`${id}-tab-charter`} hidden={tab !== 'charter'}>
              <section className={css.section} aria-labelledby={`${id}-charter`}>
                <div className={css.sectionHead}>
                  <h3 id={`${id}-charter`} className={css.heading}>{t('charter.title')}</h3>
                  <span className={css.secondary}>{t('profile.revision', { revision: profile.revision })}</span>
                  <button type="button" className={css.ghost} aria-expanded={editing}
                    onClick={() => { if (editing) closeEditor(); else setEditing(true) }}>{t(editing ? 'charter.closeEditor' : 'charter.edit')}</button>
                </div>
                <dl className={css.fields}>
                  <dt>{t('charter.role')}</dt>
                  <dd>{charter.role.title}</dd>
                  <dt>{t('charter.purpose')}</dt>
                  <dd>{charter.purpose === '' ? t('charter.none') : charter.purpose}</dd>
                  <dt>{t('charter.accountabilities')}</dt>
                  <dd>
                    {charter.accountabilities.length === 0
                      ? t('charter.none')
                      : <ul className={css.list}>{charter.accountabilities.map((line, index) => <li key={`${index}:${line}`}>{line}</li>)}</ul>}
                  </dd>
                  <dt>{t('charter.preset')}</dt>
                  <dd>{charter.presetId === '' ? t('charter.none') : charter.presetId}</dd>
                  <dt>{t('charter.domains')}</dt>
                  <dd>{charter.domains.length === 0 ? t('charter.none') : charter.domains.join(', ')}</dd>
                  <dt>{t('charter.scopes')}</dt>
                  <dd>{charter.scopes.length === 0 ? t('charter.none') : charter.scopes.map(grant => `${grant.access} ${grant.scope.kind}:${grant.scope.id}`).join(', ')}</dd>
                </dl>
                {profile.pendingCharter !== undefined && !editing && <p className={css.notice} role="status">{t('draft.pending')}</p>}
                {editing && <CharterDraft profile={profile} port={port} t={t} openDraft={openDraft} loadCapabilities={loadCapabilities}
                  onClose={closeEditor} onStaged={() => { stagedDraft.current = true }}
                  onApplied={() => { setEditing(false); onReload() }} />}
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-config`} aria-labelledby={`${id}-tab-config`} hidden={tab !== 'config'}>
              <section className={css.section} aria-labelledby={`${id}-config`}>
                <div className={css.sectionHead}>
                  <h3 id={`${id}-config`} className={css.heading}>{t('tab.config')}</h3>
                  <Button size="sm" variant="outline" onClick={() => { setTab('charter'); setEditing(true) }}>{t('charter.edit')}</Button>
                </div>
                {capabilities === undefined ? <p className={css.empty}>{t('capabilities.empty')}</p> : <dl className={css.fields}>
                  <dt>{t('capabilities.model')}</dt><dd>{capabilities.model}</dd>
                  <dt>{t('capabilities.prompt')}</dt><dd className={css.prompt}>{capabilities.systemPrompt || t('capabilities.empty')}</dd>
                  <dt>{t('capabilities.skills')}</dt><dd>{capabilities.skills.join(', ') || t('capabilities.empty')}</dd>
                  <dt>{t('capabilities.mcp')}</dt><dd>{capabilities.mcpServers.join(', ') || t('capabilities.empty')}</dd>
                  <dt>{t('capabilities.plugins')}</dt><dd>{capabilities.plugins.join(', ') || t('capabilities.empty')}</dd>
                </dl>}
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-duties`} aria-labelledby={`${id}-tab-duties`} hidden={tab !== 'duties'}>
              <section className={css.section} aria-labelledby={`${id}-duties`}>
                <h3 id={`${id}-duties`} className={css.heading}>{t('duties.title')}</h3>
                {profile.duties.length === 0
                  ? <p className={css.empty}>{t('duties.empty')}</p>
                  : (
                    <ul className={css.list}>
                      {profile.duties.map(duty => (
                        <li key={duty.id} className={css.row}>
                          <span className={css.primary}>{duty.id}</span>
                          <span className={css.secondary}>
                            {t('duties.meta', { kind: t(`duties.kind.${duty.kind}`), output: t(`duties.output.${duty.output}`), max: duty.maxActivationsPerDay })}
                          </span>
                          <span className={css.level}>{t(`level.${duty.autonomy}`)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-autonomy`} aria-labelledby={`${id}-tab-autonomy`} hidden={tab !== 'autonomy'}>
              <section className={css.section} aria-labelledby={`${id}-autonomy`}>
                <h3 id={`${id}-autonomy`} className={css.heading}>{t('autonomy.title')}</h3>
                <div className={css.scroll} role="group" tabIndex={0} aria-labelledby={`${id}-autonomy`}>
                  <table className={css.matrix}>
                    <thead>
                      <tr>
                        <th scope="col">{t('autonomy.action')}</th>
                        <th scope="col">{t('autonomy.level')}</th>
                        <th scope="col">{t('autonomy.cap')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(row => (
                        <tr key={row.action}>
                          <th scope="row">{t(`autonomy.class.${row.action}`)}</th>
                          <td>{t(`level.${row.level}`)}</td>
                          <td>
                            {row.cap === undefined ? t('autonomy.noCap') : t(`level.${row.cap}`)}
                            {row.level === row.cap ? <span className={css.badge}>{t('autonomy.atCap')}</span> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-threads`} aria-labelledby={`${id}-tab-threads`} hidden={tab !== 'threads'}>
              <section className={css.section} aria-labelledby={`${id}-threads`}>
                <h3 id={`${id}-threads`} className={css.heading}>{t('threads.title')}</h3>
                {profile.threads.length === 0
                  ? <p className={css.empty}>{t('threads.empty')}</p>
                  : (
                    <ul className={css.list}>
                      {profile.threads.map(thread => (
                        <li key={thread.sessionId} className={css.row}>
                          <span className={css.primary}>{openSession === undefined ? thread.topicKey
                            : <Button size="sm" variant="ghost" onClick={() => { openSession(thread.sessionId) }}>{thread.topicKey}</Button>}</span>
                          <span className={css.secondary}>
                            {t(`threads.kind.${thread.kind}`)} · {t(`threads.state.${thread.state}`)}
                          </span>
                          <span className={css.secondary}>
                            {t('threads.lastActivity', { time: formatTime(thread.lastActivityAt) })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-memory`} aria-labelledby={`${id}-tab-memory`} hidden={tab !== 'memory'}>
              {tab === 'memory' && <Facts residentId={profile.residentId} port={port} t={t} />}
            </div>
          </div>
        </div>
      </PageFrame>
    </article>
  )
}
