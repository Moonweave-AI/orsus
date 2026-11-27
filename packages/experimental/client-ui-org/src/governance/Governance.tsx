/** Organization map dispatcher, Agent Bus topology, and operator alert panel. */
import type {} from '@moonweaveai/dsh-api-remote-access/types'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, IconWarningOutlineRegular, Sheet, StateDot, Tag, Toast, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure, RemoteResult, TypertClientRemote } from '@moonweaveai/dsh-typert-protocol'
import { DISPATCH_OBJECTIVE_LIMIT, type GovernanceBoard, type GovernanceThread, type GovernanceThreadResult } from './types.ts'
import type { GovernanceKey } from './locales.ts'
import css from './Governance.module.css'

type Port = TypertClientRemote['orgGovernance']
type Translate = TranslateNS<'org-governance'>
type Notice = { readonly tone: 'success' | 'error'; readonly key: GovernanceKey }

function failure(error: RemoteFailure): GovernanceKey {
  return error.code === 'org-governance/refused' ? `error.${error.details.reason}` : 'error.action'
}

/**
 * Show and control the authorized Bus threads from the organization chart.
 * @param props - current optional chart scope, generated Remote, and translator.
 * @returns the direct dispatch form, recent handoffs, and watchdog sheet.
 */
export function Governance({ port, t, circleId, openNativeChat }: {
  readonly port: Port
  readonly t: Translate
  readonly circleId?: string | undefined
  readonly openNativeChat?: (() => void) | undefined
}): ReactNode {
  const titleId = useId()
  const scopeId = useId()
  const targetId = useId()
  const objectiveId = useId()
  const [view, setView] = useState<GovernanceBoard>()
  const [load, setLoad] = useState<'loading' | 'ready' | 'failed' | 'unavailable'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [scope, setScope] = useState<string>()
  const [chosen, setChosen] = useState('')
  const [objective, setObjective] = useState('')
  const [showAlerts, setShowAlerts] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const running = useRef<AbortController>()
  const requestKey = useRef<string>()
  const reload = () => { setLoad('loading'); setAttempt(value => value + 1) }

  useEffect(() => {
    const controller = new AbortController()
    void port.getBoard(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) {
        setView(result.value)
        setLoad('ready')
      } else if (result.error.code === 'gateway/method-unavailable') setLoad('unavailable')
      else {
        if (result.error.code === 'remote-access/denied' || result.error.code === 'org-governance/refused') setView(undefined)
        setLoad('failed')
      }
    }, () => { if (!controller.signal.aborted) setLoad('failed') })
    return () => { controller.abort() }
  }, [port, attempt])
  useEffect(() => () => { running.current?.abort() }, [])

  if (load === 'unavailable') return null

  function run(
    call: (signal: AbortSignal) => Promise<RemoteResult<GovernanceThreadResult>>,
    done: GovernanceKey, onSuccess?: () => void,
  ): void {
    if (running.current !== undefined) return
    const controller = new AbortController()
    running.current = controller
    setBusy(true)
    setNotice(undefined)
    void call(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) {
        setNotice({ tone: 'success', key: done })
        onSuccess?.()
      } else setNotice({ tone: 'error', key: failure(result.error) })
    }, () => {
      if (!controller.signal.aborted) setNotice({ tone: 'error', key: 'error.action' })
    }).finally(() => {
      if (controller.signal.aborted) return
      running.current = undefined
      setBusy(false)
      reload()
    })
  }

  const scopedId = scope ?? circleId ?? ''
  const selectedCircle = view?.circles.find(circle => circle.id === scopedId)
  const selectedId = selectedCircle?.id
  const selectable = (view?.targets ?? []).filter(row =>
    row.canDispatch && (selectedId === undefined || row.circleIds.includes(selectedId)))
  const selected = selectable.find(row => row.id === chosen)?.id ?? selectedCircle?.coordinatorId
  const threads = (view?.threads ?? []).filter(thread => selectedId === undefined || thread.circleIds.includes(selectedId))
  const byResident = new Map(view?.targets.map(row => [row.id, row]))
  const alerts = (view?.alerts ?? []).filter(alert =>
    selectedId === undefined || byResident.get(alert.residentId)?.circleIds.includes(selectedId))
  const open = threads.filter(thread => thread.state === 'open').length
  const frozen = threads.filter(thread => thread.state === 'frozen').length

  return <section className={css.panel} aria-labelledby={titleId}>
    <header className={css.heading}>
      <div>
        <div className={css.inline}>
          <h2 id={titleId}>{t('panel.title')}</h2>
          {view === undefined ? null : <>
            <Tag tone="success">{t('panel.openCount', { count: open })}</Tag>
            {frozen > 0 && <Tag tone="warning">{t('panel.frozenCount', { count: frozen })}</Tag>}
          </>}
        </div>
        <p>{t('panel.summary')}</p>
      </div>
      <div className={css.tools}>
        <Tooltip label={t('panel.refresh')}><Button variant="ghost" size="sm" aria-label={t('panel.refresh')}
          onClick={reload} disabled={load === 'loading' || busy}><IconRefreshOutlineRegular size={16} /></Button></Tooltip>
        {view !== undefined && <Button variant="outline" size="sm" onClick={() => { setShowAlerts(true) }}>
          {alerts.length === 0 ? t('panel.governance') : t('panel.governanceCount', { count: alerts.length })}
        </Button>}
      </div>
    </header>
    {load === 'loading' && view === undefined && <div className={css.loading} role="status" aria-label={t('panel.loading')}><StateDot state="ongoing" /></div>}
    {load === 'failed' && <p role="alert" className={css.failure}>{t('error.load')}</p>}
    {view !== undefined && <>
      <div className={css.scope}>
        <label htmlFor={scopeId}>{t('panel.scope')}</label>
        <select id={scopeId} value={selectedId ?? ''} onChange={(event) => {
          setScope(event.target.value)
          setChosen('')
          requestKey.current = undefined
        }} disabled={busy}>
          <option value="">{t('panel.all')}</option>
          {view.circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
        </select>
      </div>
      {threads.length === 0 ? <p className={css.empty}>{t('panel.empty')}</p> : <ul className={css.threads}>
        {threads.map(thread => <Thread key={thread.id} thread={thread} t={t} busy={busy || load !== 'ready'} change={(frozen) => {
          run(signal => port.setFrozen({ threadId: thread.id, frozen }, signal), frozen ? 'thread.didFreeze' : 'thread.didResume')
        }} />)}
      </ul>}
      <form className={css.dispatch} onSubmit={(event) => {
        event.preventDefault()
        if (selected === undefined || !objective.trim()) return
        const key = requestKey.current ?? secureRequestKey()
        requestKey.current = key
        run(signal => port.dispatch({ residentId: selected, objective, requestKey: key }, signal), 'dispatch.done', () => {
          setObjective('')
          requestKey.current = undefined
        })
      }}>
        <h3>{t('dispatch.title')}</h3>
        {selectable.length === 0 ? <p className={css.empty}>{t('dispatch.empty')}</p> : <div className={css.formRow}>
          <label htmlFor={targetId}><span>{t('dispatch.target')}</span>
            <select id={targetId} value={selected ?? ''} disabled={busy} onChange={(event) => {
              setChosen(event.target.value)
              requestKey.current = undefined
            }}>
              <option value="" disabled>{t('dispatch.choose')}</option>
              {selectable.map(resident => <option key={resident.id} value={resident.id}>{selectedCircle?.coordinatorId === resident.id
                ? t('dispatch.coordinator', { name: resident.name }) : resident.name}</option>)}
            </select>
          </label>
          <label htmlFor={objectiveId}><span>{t('dispatch.objective')}</span>
            <textarea id={objectiveId} value={objective} disabled={busy} rows={2} maxLength={DISPATCH_OBJECTIVE_LIMIT}
              placeholder={t('dispatch.placeholder')} onChange={(event) => {
                setObjective(event.target.value)
                requestKey.current = undefined
              }} />
          </label>
          <div className={css.tools}>
            <Button type="submit" variant="primary" disabled={busy || load !== 'ready' || selected === undefined || !objective.trim()}>{t('dispatch.submit')}</Button>
            {openNativeChat !== undefined && <Button type="button" variant="ghost" onClick={openNativeChat}>{t('dispatch.chat')}</Button>}
          </div>
        </div>}
      </form>
      {showAlerts && <Sheet open title={t('panel.governance')} closeLabel={t('close')} onClose={() => { setShowAlerts(false) }}>
        <section className={css.alerts}>
          <h3>{t('alerts.title')}</h3>
          <p className={css.empty}>{t('alerts.subtitle')}</p>
          {alerts.length === 0 ? <p className={css.empty}>{t(view.watchdogAvailable ? 'alerts.empty' : 'alerts.unavailable')}</p>
            : <ul className={css.alertList}>{alerts.map(alert => <li key={alert.id}>
              <h4>{alert.title}</h4>
              <p>{alert.body}</p>
            </li>)}</ul>}
        </section>
      </Sheet>}
    </>}
    {notice !== undefined && <Toast text={t(notice.key)} {...notice.tone === 'success' ? { tone: 'success' } : { icon: <IconWarningOutlineRegular /> }}
      onDone={() => { setNotice(undefined) }} />}
  </section>
}

function Thread({ thread, t, busy, change }: {
  readonly thread: GovernanceThread
  readonly t: Translate
  readonly busy: boolean
  readonly change: (frozen: boolean) => void
}): ReactNode {
  const { activity } = thread
  const route = activity === undefined ? thread.route.join(' · ') : `${activity.from} → ${activity.to}`
  return <li className={css.thread}>
    <div className={css.threadTitle}>
      <div className={css.inline}><strong>{route}</strong>
        {activity !== undefined && <Tag tone="neutral">{t(`act.${activity.act}`)}</Tag>}
      </div>
      <Tag tone={thread.state === 'frozen' ? 'warning' : 'neutral'}>{t(`thread.${thread.state}`)}</Tag>
    </div>
    {thread.topic !== undefined && <p className={css.topic}>{thread.topic}</p>}
    <div className={css.threadFoot}>
      <div className={css.inline}>
        {activity !== undefined && <>
          <span>{t('thread.hop', { hop: activity.hop, max: activity.maxHop })}</span>
          <span>{t(`thread.${activity.delivery}`)}</span>
        </>}
        {thread.tokens > 0 && <span>{t('thread.tokens', { count: thread.tokens })}</span>}
        {thread.state === 'frozen' && !thread.canResume && <span>{t('thread.budget')}</span>}
      </div>
      {thread.state === 'open' && <Button variant="ghost" size="sm" disabled={busy} onClick={() => { change(true) }}>{t('thread.freeze')}</Button>}
      {thread.canResume && <Button variant="ghost" size="sm" disabled={busy} onClick={() => { change(false) }}>{t('thread.resume')}</Button>}
    </div>
  </li>
}

function secureRequestKey(): string {
  // getRandomValues remains available on an HTTP Host served on a private network.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
