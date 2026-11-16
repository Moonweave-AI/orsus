import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconRefreshOutlineRegular, StateDot, Tooltip, type StateDotState,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { failureMessage, formatTime, transportFailureMessage, type FailureMessage, type OrgChartTranslate } from './model.ts'
import { pickerTarget } from './navigation.ts'
import type { OrgChartPort } from './port.ts'
import type { OrgChartView, OrgCircleView, OrgHeartbeat, OrgMemberView } from './types.ts'
import css from './OrgChart.module.css'

/** Port supplied by the registration owner. */
export interface OrgChartInjected {
  /** The `orgChart` Remote namespace. */
  readonly port: OrgChartPort
}

/** Props of the organization chart: the injected port, translator, and resident profile slot. */
export interface OrgChartProps extends OrgChartInjected, PropsRenderSlots<'resident.profile'> {
  /** Current verified Space access when mounted by the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Translate in the organization-chart namespace. */
  readonly t: OrgChartTranslate
}

type Ready = { readonly status: 'ready'; readonly view: OrgChartView; readonly refreshing: boolean; readonly failure?: FailureMessage }

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage; readonly refreshing: boolean }
  | Ready

/** Running is a solid success dot. `ongoing` is the page-load spinner. */
const DOT: Readonly<Record<OrgHeartbeat, StateDotState>> = { running: 'done', idle: 'idle', warning: 'warning' }

/**
 * List circles as two-line rows and show the selected circle as one filled surface of members, roles,
 * heartbeat, and autonomy. The first load centers a spinner. A later failure keeps the column. Clicking a
 * resident opens the `resident.profile` slot.
 * @param props - the Remote port, translator, and child slot renderer.
 * @returns the column, a centered spinner, or the same column with a retry.
 */
export function OrgChart({ port, t, renderSlot, accessSignal }: OrgChartProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [profileId, setProfileId] = useState<string>()
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setLoad((current) => {
      if (current.status === 'ready') return { status: 'ready', view: current.view, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const message = (key: FailureMessage): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', view: current.view, refreshing: false, failure: key }
        : { status: 'failed', message: key, refreshing: false })
    }
    void port.getChart(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', view: result.value, refreshing: false })
      else message(failureMessage(result.error))
    }, (error: unknown) => {
      if (signal.aborted) return
      message(transportFailureMessage(error))
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <StateDot state="ongoing" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.message.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  if (profileId !== undefined) {
    return (
      <article
        className={css.column}
        aria-labelledby="org-chart-title"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
          if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable]') !== null) return
          event.preventDefault()
          setProfileId(undefined)
        }}
      >
        <header className={`${css.heading} ${css.inset}`}>
          <h1 id="org-chart-title" className={css.title}>{t('panel')}</h1>
          <Tooltip label={t('page.back')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.back')} onClick={() => { setProfileId(undefined) }}>
              <IconChevronLeftOutlineRegular size={16} />
            </Button>
          </Tooltip>
        </header>
        <div className={css.profile}>
          {renderSlot('resident.profile', { residentId: profileId }, { fallback: <p className={css.empty}>{t('profile.unavailable')}</p> })}
        </div>
      </article>
    )
  }
  return <Loaded load={load} t={t} reload={reload} onOpen={setProfileId} />
}

function Loaded({
  load, t, reload, onOpen,
}: {
  readonly load: Ready
  readonly t: OrgChartTranslate
  readonly reload: () => void
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const { view } = load
  return (
    <article className={css.column} aria-labelledby="org-chart-title">
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="org-chart-title" className={css.title}>{t('panel')}</h1>
        <Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      )}
      <ChartBody circles={view.circles} generatedAt={view.generatedAt} t={t} onOpen={onOpen} />
    </article>
  )
}

function ChartBody({
  circles, generatedAt, t, onOpen,
}: {
  readonly circles: readonly OrgCircleView[]
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const [selectedId, setSelectedId] = useState(circles[0]?.id)
  const selected = circles.find(circle => circle.id === selectedId) ?? circles[0]
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  if (selected === undefined) return <p className={css.empty}>{t('page.empty')}</p>
  const onPickerKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = pickerTarget(event.key, circles.findIndex(circle => circle.id === selected.id), circles.length)
    const next = target === undefined ? undefined : circles[target]
    if (next === undefined) return
    event.preventDefault()
    setSelectedId(next.id)
    buttons.current.get(next.id)?.focus()
  }
  return (
    <>
      <ul className={css.picker} aria-label={t('circle.list')} onKeyDown={onPickerKeyDown}>
        {circles.map(circle => (
          <li key={circle.id}>
            <button
              type="button"
              className={css.row}
              aria-current={circle.id === selected.id ? 'true' : undefined}
              tabIndex={circle.id === selected.id ? 0 : -1}
              ref={(node) => { if (node === null) buttons.current.delete(circle.id); else buttons.current.set(circle.id, node) }}
              aria-label={t('circle.select', { name: circle.name })}
              onClick={() => { setSelectedId(circle.id) }}
            >
              <p className={css.rowTitle} title={circle.name}>{circle.name}</p>
              <p className={css.rowSub}>
                <Heartbeat state={circle.heartbeat} warning={undefined} t={t} />
                {circle.autonomyLevel === undefined ? null : <span>{t('autonomy.level', { level: circle.autonomyLevel })}</span>}
                <span>{circle.purpose}</span>
              </p>
            </button>
          </li>
        ))}
      </ul>
      <CircleFocus circle={selected} generatedAt={generatedAt} t={t} onOpen={onOpen} />
    </>
  )
}

function CircleFocus({
  circle, generatedAt, t, onOpen,
}: {
  readonly circle: OrgCircleView
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const roleNames = circle.roles.map(role => role.name).join(' · ')
  return (
    <section className={css.focus} aria-labelledby={`org-circle-${circle.id}`}>
      <div className={css.circleHead}>
        <h2 id={`org-circle-${circle.id}`} className={css.circleName}>{circle.name}</h2>
        <p className={css.circleMeta}>
          <Heartbeat state={circle.heartbeat} warning={undefined} t={t} />
          {circle.autonomyLevel === undefined ? null : <span>{t('autonomy.level', { level: circle.autonomyLevel })}</span>}
          <span>{circle.purpose}</span>
          {circle.domains.length === 0 ? null : <span>{circle.domains.join(' · ')}</span>}
          {roleNames.length === 0 ? null : <span>{t('circle.roles', { names: roleNames })}</span>}
          {circle.parentName === undefined ? null : <span>{t('circle.parent', { name: circle.parentName })}</span>}
        </p>
      </div>
      {circle.members.length === 0
        ? <p className={css.empty}>{t('circle.membersEmpty')}</p>
        : (
          <ul className={css.members} aria-label={t('circle.members', { name: circle.name })}>
            {circle.members.map(member => (
              <MemberRow key={`${member.roleId}:${member.id}`} member={member} generatedAt={generatedAt} t={t} onOpen={onOpen} />
            ))}
          </ul>
        )}
    </section>
  )
}

function MemberRow({
  member, generatedAt, t, onOpen,
}: {
  readonly member: OrgMemberView
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const label = member.name.length === 0 ? member.role : member.name
  const body = (
    <>
      <p className={css.rowTitle}>
        <span>{label}</span>
        <span className={css.role}>{member.role}</span>
      </p>
      <p className={css.rowSub}>
        {member.coordinator ? <span>{t('member.coordinator')}</span> : member.kind === 'human' ? <span>{t('member.human')}</span> : null}
        {member.heartbeat === undefined ? null : <Heartbeat state={member.heartbeat} warning={member.warning} t={t} />}
        {member.autonomyLevel === undefined ? null : <span>{t('autonomy.level', { level: member.autonomyLevel })}</span>}
        {member.lastActivityAt === undefined ? null : <span>{formatTime(member.lastActivityAt, generatedAt)}</span>}
      </p>
    </>
  )
  if (member.kind !== 'agent') return <li className={css.row}>{body}</li>
  return (
    <li>
      <button
        type="button"
        className={css.row}
        onClick={() => { onOpen(member.id) }}
        aria-label={t('member.openProfile', { name: label })}
      >
        {body}
      </button>
    </li>
  )
}

function Heartbeat({
  state, warning, t,
}: {
  readonly state: OrgHeartbeat
  readonly warning: OrgMemberView['warning']
  readonly t: OrgChartTranslate
}): ReactNode {
  const text = warning === 'paused' ? t('warning.paused')
    : warning === 'budget-exceeded' ? t('warning.budget-exceeded')
      : warning === 'budget-near' ? t('warning.budget-near')
        : state === 'running' ? t('heartbeat.running')
          : state === 'idle' ? t('heartbeat.idle')
            : t('heartbeat.warning')
  return (
    <span className={css.status} data-heartbeat={state}>
      <StateDot state={DOT[state]} />
      <span>{text}</span>
    </span>
  )
}
