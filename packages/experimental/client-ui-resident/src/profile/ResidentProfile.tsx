import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Avatar, Button, IconEllipsisOutlineRegular, Menu, MenuItemButton, PageFrame, SegmentedTabs } from '@moonweaveai/dsh-client-ui-primitives'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { LoadCapabilityOptions } from '../client/capability-options.ts'
import type { ResidentProfilePort } from '../client/port.ts'
import type { ResidentActivationPending, ResidentProfileOwnerProps } from '../client/slots.ts'
import { Activity } from './Activity.tsx'
import { CharterDraft, type CharterDraftSection } from './CharterDraft.tsx'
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
  /** Read the Host default model independently from the charter's current override. */
  readonly loadDefaultModel?: (() => Promise<string | null>) | undefined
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
  residentId, port, t, openSession, openDraft, loadCapabilities, loadDefaultModel, goBack, circleName, initialTab,
  showInOrganization, openOffboarding, lifecycle, loadActivation, extraActions,
}: ResidentProfileProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading', residentId })
  const [attempt, setAttempt] = useState(0)
  const [selection, setSelection] = useState<{ readonly residentId: string; readonly tab: ProfileTab }>()
  const tab = selection?.residentId === residentId ? selection.tab : initialTab ?? 'charter'
  const selectTab = (next: ProfileTab): void => { setSelection({ residentId, tab: next }) }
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
    openSession={openSession} openDraft={openDraft} onReload={retry} showInOrganization={showInOrganization}
    openOffboarding={openOffboarding} lifecycle={lifecycle ?? load.profile.state}
    loadActivation={loadActivation} extraActions={extraActions}
    loadCapabilities={loadCapabilities} loadDefaultModel={loadDefaultModel} goBack={goBack} circleName={circleName}
    tab={tab} setTab={selectTab} />
}

interface LoadedProps extends ResidentProfileInjected {
  readonly profile: ResidentProfileView
  readonly openSession: ResidentProfileOwnerProps['openSession']
  readonly openDraft: ResidentProfileOwnerProps['openDraft']
  readonly showInOrganization: ResidentProfileOwnerProps['showInOrganization']
  readonly openOffboarding: ResidentProfileOwnerProps['openOffboarding']
  readonly lifecycle: NonNullable<ResidentProfileOwnerProps['lifecycle']>
  readonly loadActivation: ResidentProfileOwnerProps['loadActivation']
  readonly extraActions: ResidentProfileOwnerProps['extraActions']
  readonly goBack: ResidentProfileOwnerProps['goBack']
  readonly circleName: ResidentProfileOwnerProps['circleName']
  readonly tab: ProfileTab
  readonly setTab: (tab: ProfileTab) => void
  readonly onReload: () => void
  readonly t: ProfileTranslate
}

const PROFILE_TABS = ['charter', 'config', 'duties', 'autonomy', 'memory', 'threads'] as const
type ProfileTab = typeof PROFILE_TABS[number]

function Loaded({
  profile, port, t, openSession, openDraft, onReload, loadCapabilities, loadDefaultModel, goBack, circleName, tab, setTab,
  showInOrganization, openOffboarding, lifecycle, loadActivation, extraActions,
}: LoadedProps): ReactNode {
  const { charter } = profile
  const id = useId()
  const [editing, setEditing] = useState<CharterDraftSection>()
  const [showActions, setShowActions] = useState(false)
  const [pendingActivation, setPendingActivation] = useState<ResidentActivationPending | null>(null)
  const [activationFailure, setActivationFailure] = useState<'read' | 'retry'>()
  const [activationBusy, setActivationBusy] = useState(false)
  const activating = useRef<AbortController>()
  const runtimeOnProbation = profile.state === 'probation'
  const awaitingActivation = runtimeOnProbation && (pendingActivation !== null || lifecycle === 'active')
  const visibleLifecycle = awaitingActivation ? 'probation' : lifecycle
  useEffect(() => {
    if (!runtimeOnProbation || loadActivation === undefined) return
    const controller = new AbortController()
    setActivationFailure(undefined)
    void loadActivation(controller.signal).then((value) => {
      if (!controller.signal.aborted) setPendingActivation(value)
    }, () => {
      if (!controller.signal.aborted) setActivationFailure('read')
    })
    return () => {
      controller.abort()
      activating.current?.abort()
    }
  }, [loadActivation, runtimeOnProbation])
  const retryActivation = async (): Promise<void> => {
    if (pendingActivation?.retry === undefined || activating.current !== undefined) return
    const controller = new AbortController()
    activating.current = controller
    setActivationBusy(true)
    setActivationFailure(undefined)
    try {
      const succeeded = await pendingActivation.retry(controller.signal)
      if (controller.signal.aborted) return
      if (succeeded) onReload()
      else setActivationFailure('retry')
    } catch (_error) {
      if (!controller.signal.aborted) setActivationFailure('retry')
    } finally {
      if (activating.current === controller) activating.current = undefined
      if (!controller.signal.aborted) setActivationBusy(false)
    }
  }
  const [hostModel, setHostModel] = useState<string | null>()
  const [modelAttempt, setModelAttempt] = useState(0)
  const showConfig = tab === 'config'
  useEffect(() => {
    if (!showConfig || loadDefaultModel === undefined) return
    const controller = new AbortController()
    setHostModel(undefined)
    void loadDefaultModel().then((value) => {
      if (!controller.signal.aborted) setHostModel(value)
    }, () => {
      if (!controller.signal.aborted) setHostModel(null)
    })
    return () => { controller.abort() }
  }, [showConfig, loadDefaultModel, modelAttempt])
  const stagedDraft = useRef(false)
  const closeEditor = (): void => {
    setEditing(undefined)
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
  const editor = editing === undefined ? null : <CharterDraft profile={profile} port={port} t={t}
    section={editing} openDraft={editing === 'all' ? openDraft : undefined} loadCapabilities={loadCapabilities}
    onClose={closeEditor} onStaged={() => { stagedDraft.current = true }}
    onApplied={() => { setEditing(undefined); onReload() }} />
  function openTabFromActions(value: ProfileTab): void {
    setShowActions(false)
    setTab(value)
  }
  return (
    <article aria-label={t('profile.label')}>
      <PageFrame title={profile.name} subtitle={[charter.role?.title, circleName].filter(Boolean).join(' · ')} width="full"
        breadcrumb={goBack !== undefined && <nav className={css.breadcrumb} aria-label={t('profile.breadcrumb')}>
          <Button size="sm" variant="ghost" onClick={goBack}>{t('profile.members')}</Button>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{profile.name}</span>
        </nav>}
        actions={<>
          {extraActions}
          {canMessage
            && <Button variant="accent" disabled={opening} onClick={() => { void message() }}>{t('profile.message')}</Button>}
          <Menu open={showActions} portal autoFocus onClose={() => { setShowActions(false) }} anchor={
            <Button variant="outline" icon={<IconEllipsisOutlineRegular />} aria-label={t('profile.actions')}
              aria-haspopup="menu" aria-expanded={showActions} onClick={() => { setShowActions(open => !open) }} />
          }>
            {showInOrganization !== undefined && <MenuItemButton onSelect={() => {
              setShowActions(false)
              showInOrganization()
            }}>{t('profile.inOrganization')}</MenuItemButton>}
            <MenuItemButton onSelect={() => { openTabFromActions('config') }}>{t('tab.config')}</MenuItemButton>
            <MenuItemButton onSelect={() => { openTabFromActions('autonomy') }}>{t('tab.autonomy')}</MenuItemButton>
            <MenuItemButton onSelect={() => { openTabFromActions('memory') }}>{t('tab.memory')}</MenuItemButton>
            {canPause && <MenuItemButton separatorBefore disabled={pauseBusy} onSelect={() => {
              setShowActions(false)
              void togglePause()
            }}>{t(pause ? 'profile.resume' : 'profile.pause')}</MenuItemButton>}
            {!awaitingActivation && openOffboarding !== undefined && <MenuItemButton danger separatorBefore onSelect={() => {
              setShowActions(false)
              openOffboarding(profile.name)
            }}>{t('profile.offboard')}</MenuItemButton>}
          </Menu>
        </>}
      >
        {pauseFailure !== null && <Failure t={t} message={pauseFailure} />}
        {openFailure !== null && <Failure t={t} message={openFailure} />}
        {awaitingActivation && <div className={css.notice}>
          <p role="status">{t('profile.activationPending')}</p>
          {pendingActivation?.retry !== undefined
            && <Button variant="outline" size="sm" disabled={activationBusy} onClick={() => { void retryActivation() }}>
              {t('profile.activationRetry')}
            </Button>}
        </div>}
        {activationFailure !== undefined && <p className={css.notice} role="alert">
          {t(activationFailure === 'read' ? 'profile.activationReadFailed' : 'profile.activationFailed')}
        </p>}
        <div className={css.hero}>
          <div className={css.heroBand} aria-hidden="true" />
          <div className={css.heroBody}>
            <Avatar kind="agent" size={72} name={profile.name} />
            <div className={css.heroContent}>
              <div className={css.identityLine}>
                <span className={css.stateTag} data-state={visibleLifecycle}>{t(pause ? 'profile.paused' : `profile.state.${visibleLifecycle}`)}</span>
                {capabilities !== undefined && <span className={css.stateTag}>{capabilities.model}</span>}
              </div>
              <dl className={css.heroFacts}>
                <div><dt>{t('charter.role')}</dt><dd>{charter.role?.title ?? t('charter.none')}</dd></div>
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
                  {openDraft !== undefined && <Button size="sm" variant="outline" onClick={() => {
                    openDraft(t('draft.nativePrompt', {
                      name: profile.name, role: charter.role?.title ?? t('charter.none'), purpose: charter.purpose, responsibilities: charter.accountabilities.join('\n'),
                    }), charter.presetId)
                  }}>{t('draft.native')}</Button>}
                  <button type="button" className={css.ghost} aria-expanded={editing === 'all'}
                    onClick={() => { if (editing === 'all') closeEditor(); else setEditing('all') }}>{t(editing === 'all' ? 'charter.closeEditor' : 'charter.edit')}</button>
                </div>
                <dl className={css.fields}>
                  <dt>{t('charter.role')}</dt>
                  <dd>{charter.role?.title ?? t('charter.none')}</dd>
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
                {profile.pendingCharter !== undefined && editing === undefined && <p className={css.notice} role="status">{t('draft.pending')}</p>}
              </section>
            </div>
            <div role="tabpanel" id={`${id}-panel-config`} aria-labelledby={`${id}-tab-config`} hidden={tab !== 'config'}>
              <section className={css.section} aria-labelledby={`${id}-config`}>
                <div className={css.sectionHead}>
                  <h3 id={`${id}-config`} className={css.heading}>{t('config.model')}</h3>
                  <Button size="sm" variant="outline" onClick={() => { setEditing('capabilities') }}>{t('config.editModel')}</Button>
                </div>
                <dl className={css.fields}>
                  <dt>{t('capabilities.model')}</dt><dd>{capabilities?.model ?? hostModel ?? t('config.hostModel')}</dd>
                  <dt>{t('config.modelSelection')}</dt><dd>{t(capabilities === undefined ? 'config.modelDefault' : 'config.modelOverride')}</dd>
                  {loadDefaultModel !== undefined && <><dt>{t('config.hostModel')}</dt><dd>
                    {hostModel === undefined ? t('config.modelLoading') : hostModel === null
                      ? <>{t('config.modelUnavailable')} <Button size="sm" variant="ghost" onClick={() => { setModelAttempt(value => value + 1) }}>{t('profile.retry')}</Button></>
                      : hostModel}
                  </dd></>}
                  <dt>{t('capabilities.prompt')}</dt><dd className={css.prompt}>{capabilities?.systemPrompt || t('capabilities.empty')}</dd>
                </dl>
              </section>
              <section className={css.section} aria-labelledby={`${id}-runtime`}>
                <div className={css.sectionHead}>
                  <h3 id={`${id}-runtime`} className={css.heading}>{t('config.runtime')}</h3>
                  {canPause && <Button size="sm" variant="outline" disabled={pauseBusy} onClick={() => { void togglePause() }}>
                    {t(pause ? 'profile.resume' : 'profile.pause')}
                  </Button>}
                </div>
                <dl className={css.fields}>
                  <dt>{t('charter.preset')}</dt><dd>{charter.presetId}</dd>
                  {pause !== undefined && <><dt>{t('config.admission')}</dt>
                    <dd>{t(pause ? 'config.admissionPaused' : 'config.admissionOpen')}</dd></>}
                  <dt>{t('config.quietHours')}</dt>
                  <dd>{charter.quietHours.length === 0 ? t('charter.none') : <ul className={css.list}>
                    {charter.quietHours.map((window, index) => <li key={index}>{t('config.quietWindow', {
                      cron: window.cron, duration: window.durationMinutes, timeZone: window.timeZone ?? t('config.hostTimezone'),
                    })}</li>)}
                  </ul>}</dd>
                  <dt>{t('capabilities.skills')}</dt><dd>{capabilities === undefined ? t('config.fromPreset') : capabilities.skills.join(', ') || t('capabilities.empty')}</dd>
                  <dt>{t('capabilities.mcp')}</dt><dd>{capabilities === undefined ? t('config.fromPreset') : capabilities.mcpServers.join(', ') || t('capabilities.empty')}</dd>
                  <dt>{t('capabilities.plugins')}</dt><dd>{capabilities === undefined ? t('config.fromPreset') : capabilities.plugins.join(', ') || t('capabilities.empty')}</dd>
                  <dt>{t('autonomy.class.external-send')}</dt>
                  <dd>{t(`level.${profile.autonomy['external-send']}`)}</dd>
                </dl>
                <div className={css.actions}>
                  <Button size="sm" variant="outline" onClick={() => { setEditing('runtime') }}>{t('draft.runtimeTitle')}</Button>
                  <Button size="sm" variant="outline" onClick={() => { setTab('autonomy') }}>{t('autonomy.title')}</Button>
                  <Button size="sm" variant="outline" onClick={() => { setEditing('autonomy') }}>{t('config.editAutonomy')}</Button>
                </div>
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
                <div className={css.sectionHead}>
                  <h3 id={`${id}-autonomy`} className={css.heading}>{t('autonomy.title')}</h3>
                  <Button size="sm" variant="outline" onClick={() => { setEditing('autonomy') }}>{t('config.editAutonomy')}</Button>
                </div>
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
        {editor}
      </PageFrame>
    </article>
  )
}
