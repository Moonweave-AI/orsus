import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  Button, Input, SegmentedControl, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  Modal, StateDot, Tag, Tooltip, type StateDotState,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { failureMessage, formatTime, transportFailureMessage, type FailureMessage, type OrgChartTranslate } from './model.ts'
import { pickerTarget } from './navigation.ts'
import type { OrgChartPort } from './port.ts'
import type { OrgChartView, OrgCircleView, OrgHeartbeat, OrgMemberView, OrgRoleView } from './types.ts'
import css from './OrgChart.module.css'

/** Port supplied by the registration owner. */
export interface OrgChartInjected {
  /** The `orgChart` Remote namespace. */
  readonly port: OrgChartPort
  /** Open the registered recruitment panel from a vacant role. */
  readonly openRequisitions?: (() => void) | undefined
  /** Open an existing session from the resident profile. */
  readonly openSession?: ((id: string) => void) | undefined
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
export function OrgChart({ port, t, renderSlot, accessSignal, openRequisitions, openSession }: OrgChartProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [profileId, setProfileId] = useState<string>()
  const [createdId, setCreatedId] = useState<string>()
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
          <ChartSkeleton />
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
  const createCircle = port.createCircle?.bind(port)
  return <>
    <div hidden={profileId !== undefined}>
      <Loaded load={load} t={t} reload={reload} onOpen={setProfileId} createCircle={createCircle}
        accessSignal={accessSignal} createdId={createdId} openRequisitions={openRequisitions}
        onCreated={(id) => { setCreatedId(id); reload() }} />
    </div>
    {profileId === undefined ? null : (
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
          {renderSlot('resident.profile', { residentId: profileId, ...(openSession === undefined ? {} : { openSession }) }, { fallback: <p className={css.empty}>{t('profile.unavailable')}</p> })}
        </div>
      </article>
    )}
  </>
}

function ChartSkeleton(): ReactNode {
  return <div className={css.skeleton} aria-hidden="true"><span /><span /><span /></div>
}

function Loaded({
  load, t, reload, onOpen, createCircle, accessSignal, createdId, onCreated, openRequisitions,
}: {
  readonly load: Ready
  readonly t: OrgChartTranslate
  readonly reload: () => void
  readonly createCircle: OrgChartPort['createCircle']
  readonly accessSignal: AbortSignal | undefined
  readonly createdId: string | undefined
  readonly onCreated: (id: string) => void
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const { view } = load
  return (
    <article className={css.column} aria-labelledby="org-chart-title">
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="org-chart-title" className={css.title}>{t('panel')}</h1>
        <div className={css.actions}>
          <Tooltip label={t('page.refresh')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing}>
              <IconRefreshOutlineRegular size={16} />
            </Button>
          </Tooltip>
          {createCircle === undefined ? null
            : <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setCreating(true) }}>{t('circle.create')}</Button>}
        </div>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      )}
      {view.circles.length === 0
        ? <div className={css.emptyStage}>
          <p className={css.empty}>{t('page.empty')}</p>
          {createCircle === undefined ? null : <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setCreating(true) }}>{t('circle.create')}</Button>}
        </div>
        : <ChartBody circles={view.circles} generatedAt={view.generatedAt} t={t} onOpen={onOpen}
          createdId={createdId} openRequisitions={openRequisitions} />}
      {creating && createCircle !== undefined && <CircleForm t={t} createCircle={createCircle} accessSignal={accessSignal}
        circles={view.circles} onClose={() => { setCreating(false) }}
        onCreated={(id) => { setCreating(false); onCreated(id) }} />}
    </article>
  )
}

function CircleForm({ t, circles, createCircle, accessSignal, onClose, onCreated }: {
  readonly t: OrgChartTranslate
  readonly circles: readonly OrgCircleView[]
  readonly createCircle: NonNullable<OrgChartPort['createCircle']>
  readonly accessSignal: AbortSignal | undefined
  readonly onClose: () => void
  readonly onCreated: (id: string) => void
}): ReactNode {
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState('')
  const [domains, setDomains] = useState('')
  const [parentId, setParentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const pending = useRef<AbortController>()
  useEffect(() => () => { pending.current?.abort() }, [])

  async function submit(): Promise<void> {
    if (pending.current !== undefined || name.trim() === '' || purpose.trim() === '') return
    const labels = domains.split(/\r?\n/).map(label => label.trim()).filter(Boolean)
    if (new Set(labels).size !== labels.length) { setFailure(t('circle.invalid')); return }
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    pending.current = controller
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await createCircle({
        name: name.trim(), purpose: purpose.trim(), domains: labels,
        ...(parentId === '' ? {} : { parentId }),
      }, signal)
      if (signal.aborted) return
      if (result.ok) { onCreated(result.value.id); return }
      setFailure(t(result.error.code === 'org-chart/invalid-circle' ? 'circle.invalid' : failureMessage(result.error).key))
    } catch (error: unknown) {
      if (!signal.aborted) setFailure(t(transportFailureMessage(error).key))
    } finally {
      pending.current = undefined
      if (!signal.aborted) setBusy(false)
    }
  }
  return <Modal open title={t('circle.create')} closeLabel={t('circle.cancel')} onClose={() => { if (!busy) onClose() }}>
    <form className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label>{t('circle.name')}<Input data-modal-autofocus value={name} required disabled={busy} onChange={(event) => { setName(event.target.value) }} /></label>
      <label>{t('circle.purpose')}<textarea required rows={3} value={purpose} disabled={busy} onChange={(event) => { setPurpose(event.target.value) }} /></label>
      <label>{t('circle.parentField')}<select value={parentId} disabled={busy} onChange={(event) => { setParentId(event.target.value) }}>
        <option value="">{t('circle.root')}</option>
        {circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
      </select></label>
      <label>{t('circle.domains')}<textarea rows={3} value={domains} disabled={busy} onChange={(event) => { setDomains(event.target.value) }} /></label>
      {failure === undefined ? null : <p className={css.failure} role="alert">{failure}</p>}
      <div className={css.actions}>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('circle.cancel')}</Button>
        <Button variant="primary" size="sm" type="submit" disabled={busy || name.trim() === '' || purpose.trim() === ''}>{t('circle.create')}</Button>
      </div>
    </form>
  </Modal>
}

interface CircleBranch {
  circle: OrgCircleView
  children: CircleBranch[]
}

/** Preserve registry order among siblings. Older snapshots without parent ids stay readable. */
function circleForest(circles: readonly OrgCircleView[]) {
  const children = new Map<string | undefined, OrgCircleView[]>()
  const ids = new Set(circles.map(circle => circle.id))
  for (const circle of circles) {
    const parent = circle.parentId && ids.has(circle.parentId) ? circle.parentId : undefined
    const siblings = children.get(parent) ?? []
    siblings.push(circle)
    children.set(parent, siblings)
  }
  const seen = new Set<string>()
  const order: OrgCircleView[] = []
  function branches(rows: readonly OrgCircleView[]): CircleBranch[] {
    const result: CircleBranch[] = []
    for (const circle of rows) {
      if (seen.has(circle.id)) continue
      seen.add(circle.id)
      order.push(circle)
      result.push({ circle, children: branches(children.get(circle.id) ?? []) })
    }
    return result
  }
  const roots = branches(children.get(undefined) ?? [])
  roots.push(...branches(circles))
  return { roots, order }
}

function ChartBody({
  circles, generatedAt, t, onOpen, createdId, openRequisitions,
}: {
  readonly createdId: string | undefined
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly circles: readonly OrgCircleView[]
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const [display, setDisplay] = useState<'list' | 'circles'>('circles')
  const [zoom, setZoom] = useState(100)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [detailOpen, setDetailOpen] = useState(true)
  const [selectedRole, setSelectedRole] = useState<string>()
  const { roots, order } = circleForest(circles)
  const [selectedId, setSelectedId] = useState(createdId ?? order[0]?.id)
  useEffect(() => {
    if (createdId !== undefined) { setSelectedId(createdId); setSelectedRole(undefined); setQuery(''); setCollapsed(new Set()); setDetailOpen(true) }
  }, [createdId])
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const search = useRef<HTMLInputElement>(null)
  const queryText = query.trim().toLocaleLowerCase()
  const matches = (fields: readonly string[]): boolean => queryText === '' || fields.some(field => field.toLocaleLowerCase().includes(queryText))
  const matchesRole = (circle: OrgCircleView, role: OrgRoleView): boolean =>
    matches([role.name, role.purpose, ...circle.members.filter(member => member.roleId === role.id).map(member => member.name)])
  const matchingCircles = new Set<string>()
  function isVisible({ circle, children }: CircleBranch): boolean {
    const visibleChildren = children.map(isVisible)
    const visible = matches([circle.name, circle.purpose, ...circle.domains])
      || circle.roles.some(role => matchesRole(circle, role)) || visibleChildren.includes(true)
    if (visible) matchingCircles.add(circle.id)
    return visible
  }
  roots.forEach(isVisible)
  const visibleCircles: OrgCircleView[] = []
  function appendVisible({ circle, children }: CircleBranch): void {
    if (!matchingCircles.has(circle.id)) return
    visibleCircles.push(circle)
    if (queryText || !collapsed.has(circle.id)) children.forEach(appendVisible)
  }
  roots.forEach(appendVisible)
  const selected = visibleCircles.find(circle => circle.id === selectedId) ?? visibleCircles[0]
  const role = selected?.id === selectedId ? selected?.roles.find(role => role.id === selectedRole) : undefined
  const members = [...new Map(circles.flatMap(circle => circle.members).map(member => [`${member.kind}:${member.id}`, member])).values()]
  const roleCount = circles.reduce((count, circle) => count + circle.roles.length, 0)
  const agentCount = members.filter(member => member.kind === 'agent').length
  const select = (circleId: string, roleId?: string): void => {
    setSelectedId(circleId)
    setSelectedRole(roleId)
    setDetailOpen(true)
  }
  const close = (): void => {
    setDetailOpen(false)
    if (selected) buttons.current.get(selected.id)?.focus()
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable]')) {
      if (event.key === 'Escape' && target === search.current && query !== '') {
        event.preventDefault()
        setQuery('')
      }
      if (event.key === 'ArrowDown' && target === search.current && visibleCircles[0]) {
        event.preventDefault()
        buttons.current.get(visibleCircles[0].id)?.focus()
      }
      return
    }
    if (event.key === '/') {
      event.preventDefault()
      search.current?.focus()
    } else if (event.key === 'Escape' && detailOpen) {
      event.preventDefault()
      close()
    } else if (display === 'circles' && ['+', '=', '-', '0'].includes(event.key)) {
      event.preventDefault()
      setZoom(current => event.key === '0' ? 100 : Math.min(150, Math.max(50, current + (event.key === '-' ? -10 : 10))))
    }
  }
  const onPickerKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('button[data-role], button[data-collapse]')) return
    const target = pickerTarget(event.key, visibleCircles.findIndex(circle => circle.id === selected?.id), visibleCircles.length)
    const next = target === undefined ? undefined : visibleCircles[target]
    if (next === undefined) return
    event.preventDefault()
    select(next.id)
    buttons.current.get(next.id)?.focus()
  }
  function renderBranch({ circle, children }: CircleBranch): ReactNode {
    if (!matchingCircles.has(circle.id)) return null
    const closed = queryText === '' && collapsed.has(circle.id)
    const roles = matches([circle.name, circle.purpose, ...circle.domains])
      ? circle.roles
      : circle.roles.filter(role => matchesRole(circle, role))
    function toggle(): void {
      setCollapsed((previous) => {
        const next = new Set(previous)
        if (closed) next.delete(circle.id)
        else next.add(circle.id)
        return next
      })
    }
    return (
      <li key={circle.id} className={css.branch}>
        <div className={css.branchHeading}>
          {queryText === '' && (circle.roles.length > 0 || children.length > 0)
            ? <Button className={css.iconButton} size="sm" variant="ghost" data-collapse aria-expanded={!closed} aria-label={t('circle.toggle', { name: circle.name })} onClick={toggle}><IconChevronDownOutlineRegular size={14} /></Button>
            : null}
          <button
            type="button"
            className={css.circleRow}
            data-circle
            aria-current={circle.id === selected?.id && role === undefined ? 'true' : undefined}
            tabIndex={circle.id === selected?.id ? 0 : -1}
            ref={(node) => { if (node === null) buttons.current.delete(circle.id); else buttons.current.set(circle.id, node) }}
            aria-label={t('circle.select', { name: circle.name })}
            onClick={() => { select(circle.id) }}
          >
            <span className={css.rowTitle} title={circle.name}>{circle.name}</span>
            <span className={css.rowSub}>{circle.purpose}</span>
          </button>
        </div>
        {!closed && roles.length > 0 && <ul className={css.roles}>
          {roles.map((row) => {
            const holder = circle.members.find(member => member.roleId === row.id)
            const label = holder === undefined ? t(row.filled ? 'role.unlisted' : 'role.vacant') : holder.name || holder.role
            return <li key={row.id}>
              <button className={css.roleNode} data-role type="button" data-vacant={row.filled ? undefined : ''}
                aria-label={t('role.select', { name: row.name, holder: label })}
                aria-pressed={circle.id === selected?.id && row.id === role?.id} onClick={() => { select(circle.id, row.id) }}>
                <span className={css.avatar} data-agent={holder?.kind === 'agent' ? '' : undefined} aria-hidden="true">{row.filled ? Array.from(label)[0] : <IconPlusOutlineRegular size={14} />}</span>
                <span className={css.nodeLabels}><span>{row.name}</span><small>{label}</small></span>
                {holder?.autonomyLevel === undefined ? null : <span className={css.roleLevel}>{t('autonomy.level', { level: holder.autonomyLevel })}</span>}
                {holder?.heartbeat === undefined ? null : <StateDot state={DOT[holder.heartbeat]} />}
              </button>
            </li>
          })}
        </ul>}
        {!closed && children.length > 0 && <ul className={css.children}>{children.map(renderBranch)}</ul>}
      </li>
    )
  }
  return (
    <div className={css.workspace} data-detail={detailOpen && selected !== undefined ? '' : undefined} onKeyDown={onKeyDown}>
      <div className={css.chartCanvas}>
        <div className={css.toolbar}>
          <div className={css.search}>
            <Input icon={<IconSearchOutlineRegular size={16} />} ref={search} type="search" value={query} aria-label={t('chart.search')} placeholder={t('chart.searchPlaceholder')} onChange={(event) => { setQuery(event.target.value) }} />
            {query === '' ? <kbd aria-hidden="true">/</kbd> : null}
          </div>
          <SegmentedControl<'circles' | 'list'> id="org-chart-view" label={t('chart.view')} value={display} onChange={setDisplay}
            options={[{ value: 'circles', label: t('chart.circles') }, { value: 'list', label: t('chart.list') }]} />
          {display === 'circles' && <div className={css.zoom} role="group" aria-label={t('chart.zoom')}>
            <Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('chart.zoomOut')} disabled={zoom <= 50} onClick={() => { setZoom(value => value - 10) }}>−</Button>
            <Button size="sm" variant="ghost" aria-label={t('chart.zoomReset')} onClick={() => { setZoom(100) }}><output>{zoom}%</output></Button>
            <Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('chart.zoomIn')} disabled={zoom >= 150} onClick={() => { setZoom(value => value + 10) }}>+</Button>
          </div>}
          {!detailOpen && selected !== undefined && <Button size="sm" variant="outline" onClick={() => { setDetailOpen(true) }}>{t('chart.details')}</Button>}
        </div>
        <p className={css.summary}>{t('chart.summary', { circles: circles.length, roles: roleCount, members: members.length, agents: agentCount })}</p>
        {selected === undefined
          ? <div className={css.empty}><p>{t('chart.noResults')}</p><Button size="sm" variant="outline" onClick={() => { setQuery(''); search.current?.focus() }}>{t('chart.clear')}</Button></div>
          : <div className={css.stage}>
            <ul className={css.picker} id={`org-chart-view-${display}-panel`} data-display={display}
              style={{ '--chart-zoom': zoom / 100 } as CSSProperties} aria-label={t('circle.list')} onKeyDown={onPickerKeyDown}>
              {roots.map(renderBranch)}
            </ul>
          </div>}
      </div>
      {!detailOpen || selected === undefined ? null
        : <aside className={css.detail} aria-label={t('chart.details')}>
          <Tooltip label={t('chart.closeDetail')}>
            <Button size="sm" variant="ghost" className={css.closeDetail} aria-label={t('chart.closeDetail')} onClick={close}><IconCloseOutlineRegular size={14} /></Button>
          </Tooltip>
          {role === undefined
            ? <CircleFocus circle={selected} generatedAt={generatedAt} t={t} onOpen={onOpen} />
            : <RoleFocus role={role} circle={selected} generatedAt={generatedAt} t={t} onOpen={onOpen}
              openRequisitions={openRequisitions} />}
        </aside>}
    </div>
  )
}

function RoleFocus({ role, circle, generatedAt, t, onOpen, openRequisitions }: {
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly role: OrgRoleView
  readonly circle: OrgCircleView
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
}): ReactNode {
  const members = circle.members.filter(member => member.roleId === role.id)
  return <section className={css.focus} aria-labelledby={`org-role-${role.id}`}>
    <h2 id={`org-role-${role.id}`} className={css.circleName}>{role.name}</h2>
    <p className={css.rowSub}>{circle.name}</p>
    <h3 className={css.detailHeading}>{t('role.purpose')}</h3>
    <p className={css.rolePurpose}>{role.purpose}</p>
    <h3 className={css.detailHeading}>{t('role.holders')}</h3>
    {members.length === 0
      ? <p><Tag tone={role.filled ? 'neutral' : 'warning'}>{t(role.filled ? 'role.unlisted' : 'role.vacant')}</Tag></p>
      : <ul className={css.members} aria-label={t('circle.members', { name: role.name })}>
        {members.map(member => <MemberRow key={member.id} member={member} generatedAt={generatedAt} t={t} onOpen={onOpen} />)}
      </ul>}
    {!role.filled && openRequisitions !== undefined && <div>
      <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={openRequisitions}>{t('role.requisitions')}</Button>
    </div>}
  </section>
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
