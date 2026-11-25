import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject,
} from 'react'
import {
  Avatar, Button, EmptyState, Input, PageFrame, SegmentedControl, IconChevronDownOutlineRegular,
  IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  Menu, MenuItemButton, Sheet, StateDot, Tag, Toast, Tooltip, type StateDotState,
  focusWithoutRing,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { failureMessage, formatTime, transportFailureMessage, type FailureMessage, type OrgChartTranslate } from './model.ts'
import { CircleLifecycle } from './CircleLifecycle.tsx'
import { RoleSheet } from './RoleSheet.tsx'
import { pickerTarget, type OrgRoleReveal } from './navigation.ts'
import type { OrgChartPort } from './port.ts'
import type { OrgChartView, OrgCircleView, OrgHeartbeat, OrgMemberView, OrgRoleView } from './types.ts'
import css from './OrgChart.module.css'
import type { WorkforceHiringRole } from '../workforce/types.ts'

/** Port supplied by the registration owner. */
export interface OrgChartInjected {
  /** The `orgChart` Remote namespace. */
  readonly port: OrgChartPort
  /** Open the registered recruitment panel from a vacant role. */
  readonly openRequisitions?: ((role: WorkforceHiringRole) => void) | undefined
  /** Open the authenticated structured hiring form over the chart. */
  readonly renderQuickSetup?: ((circles: readonly OrgCircleView[], close: () => void) => ReactNode) | undefined
  /** Open an existing session from the resident profile. */
  readonly openSession?: ((id: string, residentId: string) => void) | undefined
  /** Open a native Draft conversation from the selected Resident. */
  readonly openDraft?: ((prompt: string, presetId: string, residentId: string) => void) | undefined
  /** Restore a detail when returning from a native conversation. */
  readonly restoreProfile?: (() => string | undefined) | undefined
  /** Read a pending request to reveal a resident's assignment. */
  readonly restoreRole?: (() => OrgRoleReveal | undefined) | undefined
}

/** Props of the organization chart: the injected port, translator, and resident profile slot. */
export interface OrgChartProps extends OrgChartInjected, PropsRenderSlots<'resident.profile' | 'org.governance' | 'org.templates'> {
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

type ChartPoint = { readonly x: number; readonly y: number }
type ChartBounds = ChartPoint & { readonly width: number; readonly height: number }
type Overview = {
  readonly frame: { readonly width: number; readonly height: number }
  readonly area: ChartBounds
  readonly nodes: readonly (ChartBounds & { readonly kind: string })[]
}

/** Running is a solid success dot. `ongoing` is the page-load spinner. */
const DOT: Readonly<Record<OrgHeartbeat, StateDotState>> = { running: 'done', idle: 'idle', warning: 'warning' }

/**
 * List circles as two-line rows and show the selected circle as one filled surface of members, roles,
 * heartbeat, and autonomy. The first load centers a spinner. A later failure keeps the column. Clicking a
 * resident opens the `resident.profile` slot.
 * @param props - the Remote port, translator, and child slot renderer.
 * @returns the column, a centered spinner, or the same column with a retry.
 */
export function OrgChart({
  port, t, renderSlot, accessSignal, openRequisitions, renderQuickSetup, openSession, openDraft, restoreProfile, restoreRole,
}: OrgChartProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [profileId, setProfileId] = useState(restoreProfile ?? (() => undefined))
  const [reveal, setReveal] = useState(restoreRole ?? (() => undefined))
  const [profileTab, setProfileTab] = useState<'autonomy'>()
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
      <Loaded load={load} t={t} reload={reload} createCircle={createCircle}
        onOpen={(residentId, tab) => { setProfileId(residentId); setProfileTab(tab) }}
        port={port} accessSignal={accessSignal} createdId={createdId} openRequisitions={openRequisitions} reveal={reveal}
        renderQuickSetup={renderQuickSetup}
        governance={profileId === undefined ? renderSlot('org.governance', {}) : null}
        templates={profileId === undefined ? renderSlot('org.templates', {}) : null}
        onCreated={(id) => { setCreatedId(id); reload() }} />
    </div>
    {profileId === undefined ? null : (
      <article aria-label={t('profile.label')}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
          if ((event.target as HTMLElement).closest('[role=dialog], input, textarea, select, [contenteditable]') !== null) return
          event.preventDefault()
          setProfileId(undefined)
        }}
      >
        {renderSlot('resident.profile', {
          residentId: profileId,
          initialTab: profileTab,
          extraActions: renderSlot('org.templates', { initialResidentId: profileId }),
          goBack: () => { setProfileId(undefined) },
          circleName: load.view.circles.find(circle => circle.members.some(member => member.id === profileId))?.name,
          openSession: openSession === undefined ? undefined : (sessionId: string) => { openSession(sessionId, profileId) },
          openDraft: openDraft === undefined ? undefined : (prompt: string, presetId: string) => { openDraft(prompt, presetId, profileId) },
          showInOrganization: () => { setReveal({ residentId: profileId }); setProfileId(undefined) },
        }, { fallback: <div className={css.column}>
          <p className={css.empty}>{t('profile.unavailable')}</p>
          <Button variant="outline" onClick={() => { setProfileId(undefined) }}>{t('page.back')}</Button>
        </div> })}
      </article>
    )}
  </>
}

function ChartSkeleton(): ReactNode {
  return <div className={css.skeleton} aria-hidden="true"><span /><span /><span /></div>
}

function Loaded({
  load, t, reload, onOpen, createCircle, accessSignal, createdId, onCreated, openRequisitions, renderQuickSetup,
  port, governance, templates, reveal,
}: {
  readonly load: Ready
  readonly port: OrgChartPort
  readonly t: OrgChartTranslate
  readonly reload: () => void
  readonly createCircle: OrgChartPort['createCircle']
  readonly accessSignal: AbortSignal | undefined
  readonly createdId: string | undefined
  readonly onCreated: (id: string) => void
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly renderQuickSetup: OrgChartInjected['renderQuickSetup']
  readonly onOpen: (residentId: string, tab?: 'autonomy') => void
  readonly governance: ReactNode
  readonly templates: ReactNode
  readonly reveal: OrgRoleReveal | undefined
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const [creatingRole, setCreatingRole] = useState(false)
  const [quickSetup, setQuickSetup] = useState(false)
  const [display, setDisplay] = useState<'list' | 'circles'>('circles')
  const { view } = load
  const activeCircles = view.circles.filter(circle => circle.archivedAt === undefined)
  const firstCircle = activeCircles[0]
  const roles = activeCircles.flatMap(circle => circle.roles)
  const filled = roles.filter(role => role.filled).length
  const occupancy = roles.length === 0 ? undefined : Math.round(100 * filled / roles.length)
  const members = [...new Map(activeCircles.flatMap(circle => circle.members).map(member => [`${member.kind}:${member.id}`, member])).values()]
  const humans = members.filter(member => member.kind === 'human').length
  const agents = members.length - humans
  const withSpend = members.filter(member => member.kind === 'agent' && member.dailySpendUsd !== undefined)
  const spend = withSpend.reduce((sum, member) => sum + (member.dailySpendUsd ?? 0), 0)
  const budget = withSpend.reduce((sum, member) => sum + (member.dailyBudgetUsd ?? 0), 0)
  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
  return (
    <article className={css.pageContainer} aria-label={t('panel')}>
      <PageFrame title={t('panel')} subtitle={t('chart.subtitle')} width="full"
        actions={<>
          <Tooltip label={t('page.refresh')}><Button size="sm" variant="ghost" className={css.iconButton}
            aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing}><IconRefreshOutlineRegular size={16} /></Button></Tooltip>
          {firstCircle !== undefined && <SegmentedControl<'circles' | 'list'> id="org-chart-view" label={t('chart.view')} value={display} onChange={setDisplay}
            options={[{ value: 'circles', label: t('chart.circles') }, { value: 'list', label: t('chart.list') }]} />}
          {firstCircle !== undefined && port.createRole !== undefined && <Button variant="ghost"
            icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setCreatingRole(true) }}>{t('role.action.create')}</Button>}
          {templates}
          {firstCircle !== undefined && renderQuickSetup !== undefined && <Button variant="outline"
            icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setQuickSetup(true) }}>{t('chart.newAgent')}</Button>}
          {createCircle !== undefined && <Button variant="accent" icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => { setCreating(true) }}>{t('circle.create')}</Button>}
        </>}
      >
        {load.failure === undefined ? null : (
          <div className={css.notice}>
            <p className={css.failure} role="alert">{t(load.failure.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        )}
        {view.circles.length === 0
          ? <EmptyState illustration="people" title={t('page.empty')}
            primary={createCircle === undefined ? undefined : <Button variant="primary" icon={<IconPlusOutlineRegular size={14} />}
              onClick={() => { setCreating(true) }}>{t('circle.create')}</Button>} />
          : <>
            <dl className={css.kpis}>
              <div><dt>{t('chart.circlesCount')}</dt><dd>{activeCircles.length}</dd><small>{t('chart.memberCounts', { humans, agents })}</small></div>
              <div><dt>{t('chart.filledCount')}</dt><dd className={css.occupancy}>
                {occupancy !== undefined && <span aria-hidden="true" className={css.occupancyRing}
                  style={{ background: `conic-gradient(var(--dsw-alias-brand-accent) ${occupancy}%, var(--dsw-alias-bg-layer-3) 0)` }}>
                  <span>{occupancy}%</span>
                </span>}
                <span>{filled} <small>{t('chart.totalCount', { roles: roles.length })}</small></span>
              </dd></div>
              <div><dt>{t('role.vacant')}</dt><dd>{roles.length - filled}</dd></div>
              <div><dt>{t('chart.spend')}</dt><dd>{withSpend.length === 0 ? '—' : currency.format(spend)}</dd>
                {budget > 0 && <>
                  <small>{t('chart.spendOf', { budget: currency.format(budget) })}</small>
                  <progress className={css.spendProgress} max={budget} value={Math.min(budget, spend)} aria-label={t('chart.spend')} />
                </>}
              </div>
            </dl>
            <ChartBody circles={view.circles} generatedAt={view.generatedAt} t={t} onOpen={onOpen} display={display} reveal={reveal}
              createdId={createdId} openRequisitions={openRequisitions} port={port} reload={reload} accessSignal={accessSignal} />
          </>}
        {display === 'circles' && governance}
        {creatingRole && firstCircle !== undefined && <RoleSheet operation="create" circle={firstCircle} circles={activeCircles}
          port={port} t={t} accessSignal={accessSignal} onClose={() => { setCreatingRole(false) }}
          onSaved={() => { setCreatingRole(false); reload() }} />}
        {creating && createCircle !== undefined && <CircleForm t={t} createCircle={createCircle} accessSignal={accessSignal}
          circles={activeCircles} onClose={() => { setCreating(false) }}
          onCreated={(id) => { setCreating(false); onCreated(id) }} />}
      </PageFrame>
      {quickSetup && renderQuickSetup?.(activeCircles, () => { setQuickSetup(false) })}
    </article>
  )
}

function CircleForm({ t, circles, createCircle, existing, accessSignal, onClose, onCreated }: {
  readonly t: OrgChartTranslate
  readonly circles: readonly OrgCircleView[]
  readonly createCircle: NonNullable<OrgChartPort['createCircle']>
  readonly existing?: OrgCircleView | undefined
  readonly accessSignal: AbortSignal | undefined
  readonly onClose: () => void
  readonly onCreated: (id: string) => void
}): ReactNode {
  const [name, setName] = useState(existing?.name ?? '')
  const [purpose, setPurpose] = useState(existing?.purpose ?? '')
  const [domains, setDomains] = useState(existing?.domains.join('\n') ?? '')
  const [parentId, setParentId] = useState(existing?.parentId ?? '')
  const creating = existing === undefined
  const purposeHintId = useId()
  const domainsHintId = useId()
  const title = t(creating ? 'circle.create' : 'circle.edit')
  const parentCandidates = circles.filter((candidate) => {
    const seen = new Set<string>()
    let current: OrgCircleView | undefined = candidate
    while (current !== undefined && !seen.has(current.id)) {
      if (current.id === existing?.id) return false
      seen.add(current.id)
      const id: string | undefined = current.parentId
      current = id === undefined ? undefined : circles.find(circle => circle.id === id)
    }
    return true
  })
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
  return <Sheet open title={title} closeLabel={t('circle.cancel')}
    {...creating && css.circleFormContent !== undefined ? { contentClassName: css.circleFormContent } : {}}
    onClose={() => { if (!busy) onClose() }}>
    <form className={creating ? `${css.form} ${css.circleForm}` : css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label>{t('circle.name')}<Input data-modal-autofocus value={name} required disabled={busy}
        placeholder={t('circle.nameExample')} onChange={(event) => { setName(event.target.value) }} /></label>
      <div className={css.circleField}>
        <label>{t('circle.purpose')}<textarea required rows={creating ? 2 : 3} value={purpose} disabled={busy}
          aria-describedby={creating ? purposeHintId : undefined} onChange={(event) => { setPurpose(event.target.value) }} /></label>
        {creating && <p id={purposeHintId}>{t('circle.purposeHint')}</p>}
      </div>
      <label>{t('circle.parentField')}<select value={parentId} disabled={busy} onChange={(event) => { setParentId(event.target.value) }}>
        <option value="">{t('circle.root')}</option>
        {parentCandidates.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
      </select></label>
      <div className={css.circleField}>
        <label>{t('circle.domains')}<textarea rows={creating ? 2 : 3} value={domains} disabled={busy}
          aria-describedby={creating ? domainsHintId : undefined} onChange={(event) => { setDomains(event.target.value) }} /></label>
        {creating && <p id={domainsHintId}>{t('circle.domainsHint')}</p>}
      </div>
      {failure === undefined ? null : <p className={css.failure} role="alert">{failure}</p>}
      <div className={css.actions}>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('circle.cancel')}</Button>
        <Button variant="primary" size="sm" type="submit" disabled={busy || name.trim() === '' || purpose.trim() === ''}>{title}</Button>
      </div>
    </form>
  </Sheet>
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
  circles, generatedAt, t, onOpen, createdId, openRequisitions, port, reload, accessSignal, display, reveal,
}: {
  readonly port: OrgChartPort
  readonly reload: () => void
  readonly accessSignal: AbortSignal | undefined
  readonly createdId: string | undefined
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly display: 'list' | 'circles'
  readonly reveal: OrgRoleReveal | undefined
  readonly circles: readonly OrgCircleView[]
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string, tab?: 'autonomy') => void
}): ReactNode {
  const [sheet, setSheet] = useState<'circle' | 'create' | 'edit' | 'assign' | 'handoff' | 'end'>()
  const roleDetails = useRef<HTMLElement>(null)
  const restoreRoleFocus = useRef(false)
  useLayoutEffect(() => {
    if (sheet !== undefined || !restoreRoleFocus.current) return
    restoreRoleFocus.current = false
    if (roleDetails.current !== null) focusWithoutRing(roleDetails.current, { preventScroll: true })
  }, [sheet])
  const updateCircle = port.updateCircle?.bind(port)
  const [filter, setFilter] = useState<'all' | 'vacant' | 'agent' | 'human'>('all')
  const [zoom, setZoom] = useState(75)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; pointer: number }>()
  const stage = useRef<HTMLDivElement>(null)
  const tree = useRef<HTMLDivElement>(null)
  const [overview, setOverview] = useState<Overview>()
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [archiveUndo, setArchiveUndo] = useState<{ id: string; revision: number; name: string }>()
  const [undoFailure, setUndoFailure] = useState<string>()
  const undo = useRef<AbortController>()
  useEffect(() => () => { undo.current?.abort() }, [])
  const [detailOpen, setDetailOpen] = useState(createdId !== undefined)
  const [selectedRole, setSelectedRole] = useState<string>()
  const activeCircles = circles.filter(circle => circle.archivedAt === undefined)
  const archivedCircles = circles.filter(circle => circle.archivedAt !== undefined)
  const { roots, order } = circleForest(activeCircles)
  const [selectedId, setSelectedId] = useState(createdId ?? order[0]?.id)
  const displayedReveal = useRef<typeof reveal>()
  useEffect(() => {
    if (createdId !== undefined) { setSelectedId(createdId); setSelectedRole(undefined); setQuery(''); setCollapsed(new Set()); setDetailOpen(true) }
  }, [createdId])
  useEffect(() => {
    if (reveal === undefined || displayedReveal.current === reveal) return
    displayedReveal.current = reveal
    for (const circle of circles) {
      if (circle.archivedAt !== undefined) continue
      const roleId = 'roleId' in reveal
        ? circle.roles.find(item => item.id === reveal.roleId)?.id
        : circle.members.find(member => member.kind === 'agent' && member.id === reveal.residentId)?.roleId
      if (roleId === undefined) continue
      setSelectedId(circle.id)
      setSelectedRole(roleId)
      setQuery('')
      setFilter('all')
      setCollapsed(new Set())
      setDetailOpen(true)
      break
    }
  }, [reveal, circles])
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const search = useRef<HTMLInputElement>(null)
  const restoreArchive = async (): Promise<void> => {
    if (archiveUndo === undefined || port.restoreCircle === undefined || undo.current !== undefined) return
    const { id, revision } = archiveUndo
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    undo.current = controller
    setArchiveUndo(undefined)
    try {
      const result = await port.restoreCircle({ circleId: id, expectedRevision: revision }, signal)
      if (signal.aborted) return
      if (result.ok) reload()
      else setUndoFailure(t(failureMessage(result.error).key))
    } catch (error) {
      if (!signal.aborted) setUndoFailure(t(transportFailureMessage(error).key))
    } finally {
      undo.current = undefined
    }
  }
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
  const listRoles = order.flatMap(circle => circle.roles.map(role => ({
    circle, role, holders: circle.members.filter(member => member.roleId === role.id),
  })))
  const visibleRoles = listRoles.filter(({ circle, role, holders }) => (
    (matches([circle.name, circle.purpose, ...circle.domains]) || matchesRole(circle, role))
    && (filter === 'all' || (filter === 'vacant' ? !role.filled : holders.some(holder => holder.kind === filter)))
  ))
  const holderCounts = {
    human: listRoles.filter(row => row.holders.some(holder => holder.kind === 'human')).length,
    agent: listRoles.filter(row => row.holders.some(holder => holder.kind === 'agent')).length,
    vacant: listRoles.filter(row => !row.role.filled).length,
  }
  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
  const circleSpend = order.flatMap((circle) => {
    const holders = [...new Map(circle.members.filter(member => member.dailySpendUsd !== undefined)
      .map(member => [member.id, member])).values()]
    return holders.length === 0 ? [] : [{ id: circle.id, name: circle.name,
      value: holders.reduce((sum, member) => sum + (member.dailySpendUsd ?? 0), 0),
    }]
  }).sort((a, b) => b.value - a.value)
  const maxSpend = circleSpend[0]?.value ?? 0
  const total = holderCounts.human + holderCounts.agent + holderCounts.vacant
  const humanPct = total === 0 ? 0 : holderCounts.human / total * 100
  const agentPct = total === 0 ? 0 : holderCounts.agent / total * 100
  const visibleCircles: OrgCircleView[] = []
  function appendVisible({ circle, children }: CircleBranch): void {
    if (!matchingCircles.has(circle.id)) return
    visibleCircles.push(circle)
    if (queryText || !collapsed.has(circle.id)) children.forEach(appendVisible)
  }
  roots.forEach(appendVisible)
  const selectableCircles = display === 'list' ? order : visibleCircles
  const awaitingCreatedCircle = createdId !== undefined && selectedId === createdId && !order.some(circle => circle.id === createdId)
  const selectedArchive = archivedCircles.find(circle => circle.id === selectedId)
  const selected = awaitingCreatedCircle ? undefined
    : selectedArchive ?? selectableCircles.find(circle => circle.id === selectedId) ?? selectableCircles[0]
  const showCanvas = display === 'circles' && selected !== undefined
  useLayoutEffect(() => {
    const element = stage.current
    const chart = tree.current
    if (!showCanvas || element === null || chart === null) return
    function measure(element: HTMLDivElement, chart: HTMLDivElement): void {
      const view = element.getBoundingClientRect()
      if (view.width === 0 || view.height === 0) return
      const origin = chart.getBoundingClientRect()
      const nodes = Array.from(chart.querySelectorAll<HTMLElement>('[data-overview-node]'), (node) => {
        const rect = node.getBoundingClientRect()
        return {
          x: rect.left - origin.left + chart.offsetLeft, y: rect.top - origin.top + chart.offsetTop,
          width: rect.width, height: rect.height,
          kind: node.dataset.overviewNode ?? 'role',
        }
      })
      const x = Math.min(0, ...nodes.map(node => node.x - 12))
      const y = Math.min(0, ...nodes.map(node => node.y - 12))
      const right = Math.max(view.width, ...nodes.map(node => node.x + node.width + 12))
      const bottom = Math.max(view.height, ...nodes.map(node => node.y + node.height + 12))
      setOverview({ frame: { width: view.width, height: view.height }, area: { x, y, width: right - x, height: bottom - y }, nodes })
    }
    measure(element, chart)
    if (typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(() => { measure(element, chart) })
    resize.observe(element)
    resize.observe(chart)
    return () => { resize.disconnect() }
  }, [showCanvas, circles, collapsed, query, zoom])
  const fit = (): void => {
    const origin = tree.current?.offsetTop ?? 0
    const height = overview?.nodes.reduce((bottom, node) => Math.max(bottom, node.y + node.height - origin), 0) ?? 0
    const available = overview === undefined ? 0 : overview.frame.height - origin - 60
    setZoom(available <= 0 || height <= 0 ? 75 : Math.min(75, Math.max(25, Math.floor(zoom * available / height))))
    setPan({ x: 0, y: 0 })
  }
  const panToOverview = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const transform = event.currentTarget.getScreenCTM()?.inverse()
    if (overview === undefined || transform === undefined) return
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform)
    setPan({ x: overview.frame.width / 2 - point.x, y: overview.frame.height / 2 - point.y })
  }
  useEffect(() => {
    const element = stage.current
    if (!showCanvas || element === null) return
    const magnify = (event: WheelEvent): void => {
      if (window.matchMedia('(pointer: coarse)').matches && !event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) {
        setZoom(value => Math.min(150, Math.max(25, value + (event.deltaY > 0 ? -5 : 5))))
      } else {
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1
        setPan(value => ({ x: value.x - event.deltaX * unit, y: value.y - event.deltaY * unit }))
      }
    }
    element.addEventListener('wheel', magnify, { passive: false })
    return () => { element.removeEventListener('wheel', magnify) }
  }, [showCanvas])
  const role = selected?.id === selectedId ? selected?.roles.find(role => role.id === selectedRole) : undefined
  const select = (circleId: string, roleId?: string): void => {
    setSelectedId(circleId)
    setSelectedRole(roleId)
    setDetailOpen(true)
  }
  const close = (): void => {
    setDetailOpen(false)
    if (selected) buttons.current.get(selected.id)?.focus()
  }
  const showProfile = (residentId: string, tab?: 'autonomy'): void => {
    setDetailOpen(false)
    onOpen(residentId, tab)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest('[role=dialog]')) return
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
    } else if (target === stage.current && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault()
      setPan(current => ({
        x: current.x + (event.key === 'ArrowLeft' ? 40 : event.key === 'ArrowRight' ? -40 : 0),
        y: current.y + (event.key === 'ArrowUp' ? 40 : event.key === 'ArrowDown' ? -40 : 0),
      }))
    } else if (display === 'circles' && ['+', '=', '-', '0'].includes(event.key)) {
      event.preventDefault()
      if (event.key === '0') fit()
      else setZoom(current => Math.min(150, Math.max(25, current + (event.key === '-' ? -10 : 10))))
    }
  }
  const onPickerKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest('button[data-role], button[data-collapse]')) return
    const target = pickerTarget(event.key, visibleCircles.findIndex(circle => circle.id === selected?.id), visibleCircles.length)
    const next = target === undefined ? undefined : visibleCircles[target]
    if (next === undefined) return
    event.preventDefault()
    setSelectedId(next.id)
    setSelectedRole(undefined)
    buttons.current.get(next.id)?.focus()
  }
  function renderBranch({ circle, children }: CircleBranch): ReactNode {
    if (!matchingCircles.has(circle.id)) return null
    const closed = queryText === '' && collapsed.has(circle.id)
    const roles = matches([circle.name, circle.purpose, ...circle.domains])
      ? circle.roles : circle.roles.filter(role => matchesRole(circle, role))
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
        <div className={css.branchHeading} data-overview-node="circle">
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
              <button className={css.roleNode} data-role data-overview-node="role" type="button" data-vacant={row.filled ? undefined : ''}
                aria-label={t('role.select', { name: row.name, holder: label })}
                aria-pressed={circle.id === selected?.id && row.id === role?.id} onClick={() => { select(circle.id, row.id) }}>
                {holder === undefined
                  ? <span className={css.avatar} aria-hidden="true">{row.filled ? Array.from(label)[0] : <IconPlusOutlineRegular size={14} />}</span>
                  : <Avatar kind={holder.kind} name={label} size={28} />}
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
    <div className={css.workspace} onKeyDown={onKeyDown}>
      <div className={css.chartCanvas}>
        {undoFailure !== undefined && <Toast text={undoFailure} onDone={() => { setUndoFailure(undefined) }} />}
        {archiveUndo !== undefined && <Toast key={archiveUndo.id} text={t('circle.archiveDone', { name: archiveUndo.name })} tone="success"
          actions={[{ label: t('circle.undo'), prefix: ' ', onClick: () => { void restoreArchive() } }]}
          onDone={() => { setArchiveUndo(undefined) }} />}
        {display === 'list' && total > 0 && <div className={css.listSummary}>
          <section className={css.listInsights} aria-label={t('chart.owners')}>
            <h2>{t('chart.owners')}</h2>
            <div className={css.donut} style={{ background: `conic-gradient(var(--dsw-alias-brand-accent) ${humanPct}%, var(--dsx-cat-violet) 0 ${humanPct + agentPct}%, var(--dsx-cat-amber) 0)` }}>
              <div><strong>{total}</strong><small>{t('role.holders')}</small></div>
            </div>
            <dl>{(['human', 'agent', 'vacant'] as const).map(kind => <div key={kind}>
              <dt data-kind={kind}>{t(`chart.filter.${kind}`)}</dt><dd>{holderCounts[kind]}</dd>
            </div>)}</dl>
          </section>
          {circleSpend.length > 0 && <section className={css.listInsights} aria-label={t('chart.spendByCircle')}>
            <h2>{t('chart.spendByCircle')}</h2>
            <ul className={css.spendByCircle}>{circleSpend.map(circle => <li key={circle.id}>
              <span>{circle.name}</span><strong>{currency.format(circle.value)}</strong>
              {maxSpend > 0 && <progress className={css.spendProgress} max={maxSpend} value={circle.value} aria-label={circle.name} />}
            </li>)}</ul>
          </section>}
        </div>}
        <div className={css.toolbar}>
          <div className={css.search}>
            <Input icon={<IconSearchOutlineRegular size={16} />} ref={search} type="search" value={query} aria-label={t('chart.search')} placeholder={t('chart.searchPlaceholder')} onChange={(event) => { setQuery(event.target.value) }} />
            {query === '' ? <kbd aria-hidden="true">/</kbd> : null}
          </div>
          {display === 'circles' ? <div className={css.legend}>
            <Heartbeat state="running" warning={undefined} t={t} />
            <Heartbeat state="idle" warning={undefined} t={t} />
            <Heartbeat state="warning" warning={undefined} t={t} />
            <span className={css.status}><IconPlusOutlineRegular size={14} />{t('role.vacant')}</span>
          </div> : <div className={css.actions}>
            {(['all', 'vacant', 'agent', 'human'] as const).map(value => <Button key={value} size="sm"
              variant={filter === value ? 'outline' : 'ghost'} aria-pressed={filter === value} onClick={() => { setFilter(value) }}>
              {t(`chart.filter.${value}`)} <span className={css.filterCount}>{value === 'all' ? listRoles.length : holderCounts[value]}</span></Button>)}
          </div>}
        </div>
        {display === 'list' ? <div className={css.tableScroll}>
          {visibleRoles.length === 0
            ? <EmptyState compact illustration="search-none" title={t('chart.noResults')}
              primary={<Button size="sm" variant="outline" onClick={() => { setQuery(''); setFilter('all'); search.current?.focus() }}>{t('chart.clear')}</Button>} />
            : <table className={css.roleTable} aria-label={t('chart.list')}>
              <thead><tr>
                <th scope="col">{t('role.name')}</th>
                <th scope="col">{t('role.holders')}</th>
                <th scope="col">{t('chart.roleState')}</th>
                <th scope="col">{t('chart.autonomy')}</th>
                <th scope="col">{t('chart.spend')}</th>
              </tr></thead>
              <tbody>{visibleRoles.map(({ circle, role, holders }) => {
                const holder = holders[0]
                return <tr key={role.id}>
                  <th scope="row">
                    <button className={css.tableRole} type="button" onClick={() => { select(circle.id, role.id) }}>
                      {role.name}<small>{circle.name}</small>
                    </button>
                  </th>
                  <td>{holder === undefined ? '—' : <span className={css.tableHolder}><Avatar kind={holder.kind} size={24} name={holder.name} />{holder.name}</span>}</td>
                  <td>{holder?.heartbeat === undefined ? t(holder?.kind === 'human' ? 'chart.filter.human' : role.filled ? 'role.unlisted' : 'role.vacant')
                    : <Heartbeat state={holder.heartbeat} warning={holder.warning} t={t} />}</td>
                  <td>{holder?.autonomyLevel === undefined ? '—' : t('autonomy.level', { level: holder.autonomyLevel })}</td>
                  <td>{holder?.dailySpendUsd === undefined ? '—' : currency.format(holder.dailySpendUsd)}</td>
                </tr>
              })}</tbody>
            </table>}
        </div> : selected === undefined
          ? <div className={css.empty}><p>{t('chart.noResults')}</p><Button size="sm" variant="outline" onClick={() => { setQuery(''); search.current?.focus() }}>{t('chart.clear')}</Button></div>
          : <div className={css.stage} ref={stage} data-chart={display === 'circles' || undefined}
            tabIndex={display === 'circles' ? 0 : undefined} role="group" aria-label={t('chart.canvas')}
            onPointerDown={(event) => {
              if (display !== 'circles' || event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return
              drag.current = { x: event.clientX - pan.x, y: event.clientY - pan.y, pointer: event.pointerId }
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              const active = drag.current
              if (active?.pointer !== event.pointerId) return
              setPan({ x: event.clientX - active.x, y: event.clientY - active.y })
            }}
            onLostPointerCapture={() => { drag.current = undefined }}>
            <div ref={tree} className={css.chartTree} style={display === 'circles' ? { '--chart-pan': `${pan.x}px ${pan.y}px` } as CSSProperties : undefined}>
              {display === 'circles' && <div className={css.rootNode} data-overview-node="root">{t('chart.root')}</div>}
              <ul className={css.picker} id={`org-chart-view-${display}-panel`} data-display={display}
                style={display === 'circles' ? { '--chart-zoom': zoom / 100 } as CSSProperties : undefined}
                aria-label={t('circle.list')} onKeyDown={onPickerKeyDown}>
                {roots.map(renderBranch)}
              </ul>
            </div>
            {display === 'circles' && <div className={css.zoom} role="group" aria-label={t('chart.zoom')}>
              <Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('chart.zoomOut')} disabled={zoom <= 25} onClick={() => { setZoom(value => Math.max(25, value - 10)) }}>−</Button>
              <output>{zoom}%</output>
              <Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('chart.zoomIn')} disabled={zoom >= 150} onClick={() => { setZoom(value => Math.min(150, value + 10)) }}>+</Button>
              <Button size="sm" variant="ghost" onClick={fit}>{t('chart.zoomReset')}</Button>
            </div>}
            {display === 'circles' && overview !== undefined && <div className={css.overview} title={t('chart.overview')} aria-hidden="true">
              <svg viewBox={`${overview.area.x} ${overview.area.y} ${overview.area.width} ${overview.area.height}`}
                onPointerDown={(event) => {
                  event.stopPropagation()
                  if (event.button !== 0) return
                  event.currentTarget.setPointerCapture(event.pointerId)
                  panToOverview(event)
                }}
                onPointerMove={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) panToOverview(event)
                }}>
                {overview.nodes.map(({ kind, ...node }, index) => <rect key={index} data-kind={kind} rx={8} {...node} />)}
                <rect className={css.overviewWindow} x={-pan.x} y={-pan.y}
                  width={overview.frame.width} height={overview.frame.height} rx={12} />
              </svg>
            </div>}
          </div>}
      </div>
      {archivedCircles.length > 0 && <section className={css.archivedCircles} aria-label={t('circle.archivedList')}>
        <h2 className={css.detailHeading}>{t('circle.archivedList')}</h2>
        {archivedCircles.map(circle => <Button key={circle.id} variant="ghost" size="sm"
          onClick={() => { select(circle.id) }}>{circle.name}</Button>)}
      </section>}
      {!detailOpen || selected === undefined ? null
        : <Sheet open title={role?.name ?? selected.name} closeLabel={t('chart.closeDetail')} onClose={close}>
          {role === undefined
            ? <><CircleFocus circle={selected} generatedAt={generatedAt} t={t} onOpen={showProfile}
              children={activeCircles.filter(circle => circle.parentId === selected.id)}
              onSelectCircle={select} onSelectRole={(roleId) => { select(selected.id, roleId) }} />
            <CircleLifecycle key={`${selected.id}:${selected.revision ?? 0}`} circle={selected} t={t} port={port} accessSignal={accessSignal}
              childCount={activeCircles.filter(circle => circle.parentId === selected.id).length}
              onArchived={(revision) => {
                if (revision !== undefined) setArchiveUndo({ id: selected.id, name: selected.name, revision })
                close()
                reload()
              }} onChanged={reload} />
            {selected.archivedAt === undefined && <div className={css.actions}>
              {port.updateCircle !== undefined && <Button size="sm" variant="outline" onClick={() => { setSheet('circle') }}>{t('circle.edit')}</Button>}
              {port.createRole !== undefined && <Button size="sm" variant="outline" onClick={() => { setSheet('create') }}>{t('role.action.create')}</Button>}
            </div>}</>
            : <><RoleFocus role={role} circle={selected} generatedAt={generatedAt} t={t} onOpen={showProfile}
              openRequisitions={openRequisitions} detailsRef={roleDetails}
              onAssign={port.assign === undefined || port.listAssignmentCandidates === undefined ? undefined : () => { setSheet('assign') }} />
            <div className={css.actions}>
              {port.updateRole !== undefined && <Button size="sm" variant="outline" onClick={() => { setSheet('edit') }}>{t('role.action.edit')}</Button>}
              {role.filled && port.handoffAssignment !== undefined && port.listAssignmentCandidates !== undefined
                  && <Button size="sm" variant="outline" onClick={() => { setSheet('handoff') }}>{t('role.action.handoff')}</Button>}
              {role.filled && port.endAssignment !== undefined
                  && <Button size="sm" variant="outline" onClick={() => { setSheet('end') }}>{t('role.action.end')}</Button>}
            </div></>}
          {sheet === 'circle' && updateCircle !== undefined && <CircleForm key={selected.id}
            t={t} circles={activeCircles} existing={selected} accessSignal={accessSignal}
            createCircle={(request, signal) => updateCircle({
              ...request, circleId: selected.id, parentId: request.parentId ?? null,
              ...(selected.revision === undefined ? {} : { expectedRevision: selected.revision }),
            }, signal)}
            onClose={() => { setSheet(undefined) }} onCreated={() => { setSheet(undefined); reload() }} />}
          {sheet !== undefined && sheet !== 'circle' && <RoleSheet
            operation={sheet} circle={selected} role={role} port={port} t={t} accessSignal={accessSignal}
            onClose={() => { setSheet(undefined) }} onSaved={() => {
              restoreRoleFocus.current = sheet === 'assign' || sheet === 'handoff'
              setSheet(undefined)
              reload()
            }} />}
        </Sheet>}
    </div>
  )
}

function RoleFocus({ role, circle, generatedAt, t, onOpen, openRequisitions, onAssign, detailsRef }: {
  readonly openRequisitions: OrgChartInjected['openRequisitions']
  readonly onAssign: (() => void) | undefined
  readonly detailsRef: RefObject<HTMLElement>
  readonly role: OrgRoleView
  readonly circle: OrgCircleView
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string, tab?: 'autonomy') => void
}): ReactNode {
  const members = circle.members.filter(member => member.roleId === role.id)
  return <section ref={detailsRef} tabIndex={-1} className={css.focus} aria-labelledby={`org-role-${role.id}`}>
    <p id={`org-role-${role.id}`} className={css.rowSub}>{t('role.details')} · {circle.name}</p>
    <h3 className={css.detailHeading}>{t('role.purpose')}</h3>
    <p className={css.rolePurpose}>{role.purpose}</p>
    {role.accountabilities !== undefined && role.accountabilities.length > 0 && <ul>
      {role.accountabilities.map(item => <li key={item}>{item}</li>)}
    </ul>}
    <h3 className={css.detailHeading}>{t('role.holders')}</h3>
    {members.length > 0
      ? <ul className={css.members} aria-label={t('circle.members', { name: role.name })}>
        {members.map(member => <MemberRow key={member.id} member={member} generatedAt={generatedAt} t={t} onOpen={onOpen}
          onAutonomy={member.kind === 'agent' ? () => { onOpen(member.id, 'autonomy') } : undefined} />)}
      </ul>
      : role.filled ? <p><Tag tone="neutral">{t('role.unlisted')}</Tag></p> : null}
    {!role.filled && <div className={css.vacancyDecision} role="group" aria-label={t('role.vacant')}>
      <Tag tone="warning">{t('role.vacant')}</Tag>
      <p>{t('role.vacancyHint')}</p>
      {(openRequisitions !== undefined || onAssign !== undefined) && <div className={css.vacancyActions}>
        {openRequisitions !== undefined && <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={() => {
          openRequisitions({
            name: role.name, purpose: role.purpose, accountabilities: role.accountabilities ?? [],
            circleId: circle.id, circleName: circle.name,
          })
        }}>{t('role.requisitions')}</Button>}
        {onAssign !== undefined && <Button size="sm" variant="outline" onClick={onAssign}>{t('role.action.assign')}</Button>}
      </div>}
    </div>}
  </section>
}

function CircleFocus({
  circle, children, generatedAt, t, onOpen, onSelectRole, onSelectCircle,
}: {
  readonly circle: OrgCircleView
  readonly children: readonly OrgCircleView[]
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
  readonly onSelectRole: (id: string) => void
  readonly onSelectCircle: (id: string) => void
}): ReactNode {
  const roleNames = circle.roles.map(role => role.name).join(' · ')
  return (
    <section className={css.focus} aria-labelledby={`org-circle-${circle.id}`}>
      <div className={css.circleHead}>
        <p id={`org-circle-${circle.id}`} className={css.rowSub}>{t('circle.details')}</p>
        <p className={css.circleMeta}>
          <Heartbeat state={circle.heartbeat} warning={undefined} t={t} />
          {circle.autonomyLevel === undefined ? null : <span>{t('autonomy.level', { level: circle.autonomyLevel })}</span>}
          {circle.parentName === undefined ? null : <span>{t('circle.parent', { name: circle.parentName })}</span>}
        </p>
      </div>
      {circle.archivedAt !== undefined && <p className={css.notice}><Tag>{t('circle.archived')}</Tag></p>}
      <h3 className={css.detailHeading}>{t('circle.purpose')}</h3>
      <p className={css.rolePurpose}>{circle.purpose}</p>
      {circle.domains.length > 0 && <>
        <h3 className={css.detailHeading}>{t('circle.domains')}</h3>
        <div className={css.legend}>{circle.domains.map(domain => <Tag key={domain}>{domain}</Tag>)}</div>
      </>}
      {roleNames !== '' && <>
        <h3 className={css.detailHeading}>{t('circle.rolesCount', { count: circle.roles.length })}</h3>
        <span className={css.srOnly}>{t('circle.roles', { names: roleNames })}</span>
        <ul className={css.members}>
          {circle.roles.map((role) => {
            const member = circle.members.find(item => item.roleId === role.id)
            return <li key={role.id}>
              <button type="button" className={css.roleNode} onClick={() => { onSelectRole(role.id) }}>
                {member === undefined
                  ? <span className={css.avatar} aria-hidden="true">{role.filled ? '—' : <IconPlusOutlineRegular size={14} />}</span>
                  : <Avatar kind={member.kind} size={28} name={member.name} />}
                <span className={css.nodeLabels}><span>{role.name}</span>
                  <small>{member?.name ?? t(role.filled ? 'role.unlisted' : 'role.vacant')}</small>
                </span>
              </button>
            </li>
          })}
        </ul>
      </>}
      {children.length > 0 && <>
        <h3 className={css.detailHeading}>{t('circle.children')}</h3>
        <ul className={css.members}>
          {children.map(child => <li key={child.id}><Button variant="ghost" onClick={() => { onSelectCircle(child.id) }}>{child.name}</Button></li>)}
        </ul>
      </>}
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
  member, generatedAt, t, onOpen, onAutonomy,
}: {
  readonly member: OrgMemberView
  readonly generatedAt: number
  readonly t: OrgChartTranslate
  readonly onOpen: (residentId: string) => void
  readonly onAutonomy?: (() => void) | undefined
}): ReactNode {
  const [showAutonomy, setShowAutonomy] = useState(false)
  const label = member.name.length === 0 ? member.role : member.name
  const body = (
    <>
      <p className={css.rowTitle}>
        <span>{label}</span>
        <span className={css.role}>{member.role}</span>
      </p>
      <p className={css.rowSub}>
        {member.coordinator ? <Tag tone="info">{t('member.coordinator')}</Tag> : member.kind === 'human' ? <span>{t('member.human')}</span> : null}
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
      {onAutonomy !== undefined && <Menu open={showAutonomy} portal autoFocus onClose={() => { setShowAutonomy(false) }}
        anchor={<Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={showAutonomy}
          icon={<IconChevronDownOutlineRegular size={14} />} onClick={() => { setShowAutonomy(open => !open) }}>
          {t('member.openAutonomy')}
        </Button>}>
        <MenuItemButton onSelect={() => { setShowAutonomy(false); onAutonomy() }}>{t('member.viewAutonomy')}</MenuItemButton>
        <MenuItemButton onSelect={() => { setShowAutonomy(false); onOpen(member.id) }}>
          {t('member.openProfile', { name: label })}
        </MenuItemButton>
      </Menu>}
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
