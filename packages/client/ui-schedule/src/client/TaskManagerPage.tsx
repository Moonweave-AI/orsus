/** Customize > Automations tab: cross-session retained reminders with local search, run history, and selection. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import clsx from 'clsx'
import { ErrorBar,
  Button,
  IconChevronDownOutlineRegular,
  IconClockOutlineRegular,
  IconCloseOutlineRegular,
  IconListPenOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  PageFrame,
  Sheet,
  StatCard,
  StatRow,
  StateDot,
  Switch,
  Tag,
  Toast,
  EmptyState,
  ErrorState,
  conceptIcons,
  isComposingKey,
  type IllustrationVariant,
} from '@moonweaveai/orsus-client-ui-primitives'
import { formatReadableSessionTitle } from '@moonweaveai/orsus-api-session-controller/readable-names'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type { ScheduleCatalogEntry, ScheduleId } from '@moonweaveai/orsus-schedule/client'
import {
  AutomationRuleRegistry, type AutomationCatalogRun, type AutomationRuleFeed, type AutomationRuleRow, type AutomationRuleSource,
} from './automation-rules.ts'
import type { CatalogSnapshot } from './catalog-source.ts'
import { CatalogFeedback } from './CatalogFeedback.tsx'
import { TaskDetail, useTaskDetail, type TaskDetailInjected } from './TaskDetail.tsx'
import { useRelativeClock } from './relative-clock.ts'
import { formatScheduleFrequency, nextRunParts, taskName, zoneLabel } from './schedule-format.ts'
import type { FrequencyZone } from './schedule-format.ts'
import { TaskMenu } from './TaskMenu.tsx'
import { ScheduleEditor, type CreateScheduleFromEditor } from './ScheduleEditor.tsx'
import { sessionLabel, sessionLinkState } from './session-link.ts'
import { scheduleInstructionFields } from './schedule-instruction.ts'
import editorCss from './ScheduleEditor.module.css'
import css from './TaskManagerPage.module.css'

/** Injected catalog and task actions for the management page. */
export interface TaskManagerInjected extends TaskDetailInjected {
  /** Host task catalog with its query and deletion state. */
  readonly hooks: { readonly catalog: HostObservable<CatalogSnapshot<ScheduleCatalogEntry>> }
  /**
   * Start a new Session for a conversational reminder proposal.
   */
  readonly onNewTask: () => void
  /** Save a manual reminder form using the selected delivery conversation. */
  readonly onCreateSchedule?: CreateScheduleFromEditor
  /** Pause or resume one stored task and return a localized failure if its state could not be confirmed. */
  readonly onSetSchedulePaused?: (task: ScheduleCatalogEntry, paused: boolean) => Promise<string | null>
  /** Store or restore one schedule and confirm its catalog change. */
  readonly onSetScheduleTrashed?: (task: ScheduleCatalogEntry, trashed: boolean) => Promise<boolean>
  /**
   * Registry that may hold a rule provider. With a provider the page lists its
   * rules beside the tasks behind a type filter and offers both kinds in one
   * create menu; without one it lists tasks only and reports approvals as
   * unknown. Defaults to an empty registry.
   */
  readonly rules?: AutomationRuleRegistry
}

/** Root-scoped task catalog props derived from the framework and injected actions. */
export type TaskManagerPageProps = PropsRuntime<'main'>
  & InjectFace<TaskManagerInjected>
  & PropsLocale<'schedule.manager'>

type StatusFilter = 'all' | ScheduleCatalogEntry['status']
type TypeFilter = 'all' | 'tasks' | 'rules'

/** Bars each row's run history shows; the Host catalog keeps this many recent deliveries. */
const RUN_BARS = 14
/** The registry of a page mounted without one: it never holds a provider. */
const NO_RULES = new AutomationRuleRegistry()
const NO_SUBSCRIPTION = (): (() => void) => () => {}
const IDLE_FEED: AutomationRuleFeed = { status: 'ready', rows: [] }
const idleFeed = (): AutomationRuleFeed => IDLE_FEED

/**
 * Observe the rule feed of an optional provider with a fixed hook order.
 * @param source - the registered provider, if any.
 * @returns the provider's feed, or an empty ready feed without a provider.
 */
function useRuleFeed(source: AutomationRuleSource | undefined): AutomationRuleFeed {
  return useSyncExternalStore(source?.subscribe ?? NO_SUBSCRIPTION, source?.getSnapshot ?? idleFeed)
}

/**
 * Whether a rule row passes the status filter and the search text.
 * @param row - provider row.
 * @param status - selected status chip.
 * @param query - trimmed lower-case search text.
 * @returns true when the row is shown.
 */
function ruleMatches(row: AutomationRuleRow, status: StatusFilter, query: string): boolean {
  return (status === 'all' || (status === 'inactive') === row.inactive)
    && (row.title.toLowerCase().includes(query) || row.summary().toLowerCase().includes(query))
}

type CatalogTranslate = TaskManagerPageProps['t']

function RunHistory({ runs, t }: { readonly runs: readonly AutomationCatalogRun[]; readonly t: CatalogTranslate }) {
  const shown = runs.slice(0, RUN_BARS).toReversed()
  return <span className={css.historyCell} role="img" aria-label={t('catalog.observedRuns', { count: shown.length })}>
    {Array.from({ length: RUN_BARS - shown.length }, (_, index) => <span key={`none:${index}`} className={css.runTick} />)}
    {shown.map(run => <span key={run.id} className={css.runTick} data-outcome={run.outcome} />)}
  </span>
}

function ExecutionSubject({ id, text, t }: { readonly id: string; readonly text: string; readonly t: CatalogTranslate }) {
  return <span id={id} className={css.subjectCell}>
    <span className={css.subjectCaption}>{t('catalog.subject')} ·</span>{` ${text}`}
  </span>
}

function scheduleRuns(record: ScheduleCatalogEntry): readonly AutomationCatalogRun[] {
  const receipts = record.recentDeliveries ?? (record.lastDelivery === undefined ? [] : [record.lastDelivery])
  return receipts.map(receipt => ({ id: receipt.messageId, at: Date.parse(receipt.deliveredAt), outcome: 'delivered' }))
}

/**
 * Render retained tasks with authoritative deletion and timing-only edits.
 * @param props - framework catalog snapshot, localized copy, and action callbacks.
 * @returns the searchable task list beside the selected task's detail.
 */
export function TaskManagerPage(props: TaskManagerPageProps) {
  const { useCatalog, onNewTask, onCreateSchedule, onRetry, rules = NO_RULES, t } = props
  const catalog = useCatalog(snapshot => snapshot)
  const sessions = props.useSessions(snapshot => snapshot)
  const workspaces = props.useWorkspaces(snapshot => snapshot)
  const creatorReady = sessions.phase === 'ready' && workspaces.phase === 'ready'
  const { status } = catalog
  const records = useMemo(() => catalog.records.filter(record => record.reviewRequired !== true), [catalog.records])
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [selectedId, setSelectedId] = useState<ScheduleId | null>(null)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [newOpen, setNewOpen] = useState(false)
  const [scheduleEditorOpen, setScheduleEditorOpen] = useState(false)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [undoTask, setUndoTask] = useState<ScheduleCatalogEntry | null>(null)
  const [pendingRules, setPendingRules] = useState<ReadonlySet<string>>(new Set())
  const [pendingSchedules, setPendingSchedules] = useState<ReadonlySet<ScheduleId>>(new Set())
  // The open drawer reports unsaved input here; a dismissal is then refused until it saves or cancels.
  const drawerDirty = useRef(false)
  const [refused, setRefused] = useState(false)
  const reportDirty = useCallback((dirty: boolean) => {
    drawerDirty.current = dirty
    if (!dirty) setRefused(false)
  }, [])
  // `{ id: undefined }` is the open editor of a rule that does not exist yet.
  const [ruleSelection, setRuleSelection] = useState<{ readonly id: string | undefined } | null>(null)
  const source = useSyncExternalStore(rules.subscribe, rules.getSnapshot)
  const feed = useRuleFeed(source)
  // The rows state how long remains, so they read the shared ticking clock
  // rather than a value sampled at mount: a catalog refresh can move the target
  // this text describes.
  const now = useRelativeClock()
  const detail = useTaskDetail(props, catalog, selectedId ?? undefined)
  const { record: catalogRecord, task: selected, id: detailId, confirmId, setConfirmId, setTab } = detail
  const rowRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const confirming = records.find(record => record.id === confirmId)
  const query = search.trim().toLowerCase()
  const showTasks = typeFilter !== 'rules'
  const showRules = source !== undefined && typeFilter !== 'tasks'
  const ruleRows = useMemo(
    () => showRules && feed.status === 'ready' ? feed.rows.filter(row => ruleMatches(row, statusFilter, query)) : [],
    [showRules, feed, statusFilter, query],
  )
  const rows = useMemo(() => {
    if (!showTasks) return []
    return records.filter(record => (
      (statusFilter === 'all' || (record.paused === true ? statusFilter === 'inactive' : record.status === statusFilter))
      && (record.prompt.toLowerCase().includes(query)
        || record.sessionId.toLowerCase().includes(query)
        || taskName(record).toLowerCase().includes(query))
    )).toSorted((left, right) =>
      Date.parse(left.scheduledAt) - Date.parse(right.scheduledAt))
  }, [records, query, statusFilter, showTasks])
  const ruleCount = source !== undefined && feed.status === 'ready' ? feed.rows.length : 0
  const activeCount = records.filter(record => record.status === 'active' && record.paused !== true).length
    + (feed.status === 'ready' ? feed.rows.filter(row => !row.inactive).length : 0)
  const totalCount = records.length + ruleCount
  const latestRules = feed.status === 'ready' ? feed.rows.flatMap(row => row.latestRun ?? []) : []
  const storedRuns = records.flatMap(scheduleRuns)
  const ruleResults = feed.status === 'ready'
    ? feed.rows.flatMap<Pick<AutomationCatalogRun, 'at' | 'outcome'>>(
      row => row.recentRuns ?? (row.latestRun === undefined ? [] : [row.latestRun]),
    ) : []
  const visibleRuns = [...storedRuns, ...ruleResults]
  const finished = visibleRuns.filter(run => run.outcome === 'succeeded' || run.outcome === 'failed' || run.outcome === 'partial')
  const observedSuccess = finished.filter(run => run.outcome === 'succeeded').length
  const successRate = finished.length === 0 ? undefined : Math.round(observedSuccess / finished.length * 100)
  // Approvals are held by rules only, so without a read rule list their number is unknown, not zero.
  const pendingApprovals = source === undefined || feed.status !== 'ready'
    ? undefined : latestRules.filter(run => run.outcome === 'pending-approval').length
  const recent = (time: number): boolean => time >= now - 604_800_000 && time <= now
  const recentRuns = visibleRuns.filter(run => recent(run.at)).length
  const ruleNotice = showRules && (feed.status === 'failed' || feed.status === 'locked') ? feed : undefined
  const settled = (!showTasks || status === 'ready') && (!showRules || feed.status === 'ready')
  // Metrics count what is loaded; an unreadable rule list only leaves approvals unknown.
  const countable = status === 'ready' && (source === undefined || feed.status !== 'loading')
  const ruleDetailId = `${detailId}-rule`
  const setSchedulePaused = props.onSetSchedulePaused
  const canToggleTask = setSchedulePaused !== undefined
  const showEmpty = settled && ruleNotice === undefined && rows.length === 0 && ruleRows.length === 0
  // With no task or rule to show beside it, an unreadable rule list is the whole view rather than a notice.
  const rulesOnly = ruleNotice !== undefined && rows.length === 0 && ruleRows.length === 0 && (!showTasks || status === 'ready')

  // An inactive-only filter is its own empty state: no task is inactive, rather than no task matched.
  let emptyTitle: 'list.emptyInactive' | 'list.emptyRules' | 'list.empty' | 'list.noMatches' = 'list.noMatches'
  if (statusFilter === 'inactive' && query === '') emptyTitle = 'list.emptyInactive'
  else if (typeFilter === 'rules' && ruleCount === 0) emptyTitle = 'list.emptyRules'
  else if (records.length === 0 && ruleCount === 0) emptyTitle = 'list.empty'
  const clearFilters = (): void => {
    setSearch('')
    setStatusFilter('all')
    setTypeFilter('all')
  }
  const newTaskButton = <Button
    variant="primary"
    size="md"
    disabled={typeFilter !== 'rules' && !creatorReady}
    onClick={typeFilter === 'rules' ? () => { openRule(undefined) } : onNewTask}
  >
    {typeFilter === 'rules' && source !== undefined ? source.newLabel() : t('empty.action')}
  </Button>
  const emptyViews = {
    'list.empty': {
      illustration: 'automations', action: newTaskButton,
      secondary: onCreateSchedule === undefined ? undefined
        : <Button variant="ghost" size="md" onClick={() => { setScheduleEditorOpen(true) }}>{t('empty.schedule')}</Button>,
    },
    'list.emptyRules': { illustration: 'signals', body: 'list.emptyRulesBody', action: newTaskButton },
    'list.emptyInactive': {
      illustration: 'history', body: 'list.emptyInactiveBody', action: newTaskButton,
      secondary: <Button variant="ghost" size="md" onClick={clearFilters}>{t('list.showAll')}</Button>,
    },
    'list.noMatches': {
      illustration: 'search-none', body: 'list.noMatchesBody', action: newTaskButton,
      secondary: <Button variant="ghost" size="md" onClick={clearFilters}>{t('list.clearFilters')}</Button>,
    },
  } as const
  const emptyView: {
    readonly illustration: IllustrationVariant
    readonly body?: 'list.emptyRulesBody' | 'list.emptyInactiveBody' | 'list.noMatchesBody'
    readonly action: ReactNode
    readonly secondary?: ReactNode
  } = emptyViews[emptyTitle]
  // The list's frequency line omits a rule zone equal to the host's and otherwise
  // names it, the same way the detail's Repeat row does.
  const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const frequencyZone: FrequencyZone = { system: systemZone, label: zone => zoneLabel(zone, t) }
  const frequency = (record: ScheduleCatalogEntry): string => formatScheduleFrequency(record, t, frequencyZone)

  useEffect(() => {
    // The detail focuses its own panel; with nothing selected, focus returns
    // to the row that opened it, or to the page heading once that row is gone.
    if (selectedId !== null || ruleSelection !== null) return
    if (rowRef.current !== null) {
      const target = rowRef.current.isConnected ? rowRef.current : contentRef.current
      target?.focus()
      rowRef.current = null
    }
  }, [selectedId, ruleSelection])

  const openRuleRow = feed.status === 'ready' ? feed.rows.find(row => row.id === ruleSelection?.id) : undefined
  // A rule the feed does not list, such as an unsaved one, is named by its kind.
  const ruleName = ruleSelection === null || source === undefined ? undefined
    : ruleSelection.id === undefined ? source.newLabel() : openRuleRow?.title ?? t('rule.detail')
  const shownId = selected !== undefined ? selected.id : ruleName === undefined ? undefined : `rule:${ruleSelection?.id ?? 'new'}`
  useEffect(() => () => {
    drawerDirty.current = false
    setRefused(false)
  }, [shownId])

  useEffect(() => {
    if (status !== 'ready') return
    if (selectedId !== null && selected === undefined) setSelectedId(null)
    if (confirmId !== null && confirming === undefined) setConfirmId(null)
  }, [status, selectedId, selected, confirmId, confirming])

  useEffect(() => {
    // A provider that unregisters takes its open editor with it.
    setWriteError(null)
    setPendingRules(new Set())
    if (source === undefined) setRuleSelection(null)
  }, [source])

  const setTrashed = async (record: ScheduleCatalogEntry, trashed: boolean): Promise<boolean> => {
    setWriteError(null)
    const stored = await props.onSetScheduleTrashed?.(record, trashed).catch(() => false)
    if (stored !== true) {
      setWriteError(t(trashed ? 'toast.deleteFailed' : 'catalog.restoreFailed'))
      return false
    }
    setUndoTask(trashed ? record : null)
    return true
  }

  const discardDetails = (): void => {
    drawerDirty.current = false
    setRefused(false)
    setSelectedId(null)
    setRuleSelection(null)
  }
  const closeDetails = (): void => {
    if (drawerDirty.current) {
      setRefused(true)
      return
    }
    discardDetails()
  }
  const openRule = (id: string | undefined): void => {
    setSelectedId(null)
    setRuleSelection({ id })
  }
  const toggleSchedule = (
    setPaused: NonNullable<typeof setSchedulePaused>, record: ScheduleCatalogEntry, enabled: boolean,
  ): void => {
    setWriteError(null)
    setPendingSchedules(current => new Set([...current, record.id]))
    void setPaused(record, !enabled).then(setWriteError, () => { setWriteError(t('catalog.scheduleUpdateFailed')) })
      .finally(() => { setPendingSchedules((current) => {
        const next = new Set(current)
        next.delete(record.id)
        return next
      }) })
  }
  const editInSheet = onCreateSchedule !== undefined
  const scheduleSessions = scheduleEditorOpen ? sessions.ids.flatMap((id) => {
    const session = sessions.byId[id]
    return session === undefined || session.origin === 'subagent' || session.blank || id.startsWith('resident-')
      || sessionLinkState(id, sessions, workspaces) !== 'available'
      ? [] : [{ id, title: formatReadableSessionTitle(session.displayTitle, t('catalog.subjectUntitled')) }]
  }) : []
  const taskDetail = selected === undefined ? null : <TaskDetail
    {...detail.props}
    {...props.onSetScheduleTrashed === undefined ? {} : {
      deleteDescription: t('catalog.trashDescription'),
      onDelete: async () => await setTrashed(selected, true) ? 'deleted' as const : 'failed' as const,
    }}
    {...editInSheet ? {
      onCancelEditor: discardDetails,
      onDirtyChange: reportDirty,
      editorControls: <>
        {refused ? <p role="status">{t('drawer.unsaved')}</p> : null}
        {writeError === null ? null : <ErrorBar onDismiss={() => { setWriteError(null) }}>{writeError}</ErrorBar>}
        {!canToggleTask || selected.status !== 'active' ? null : <label className={editorCss.enable}>
          <span>{t('editor.enabled')}</span>
          <Switch label={t('editor.enabled')} checked={selected.paused !== true}
            disabled={pendingSchedules.has(selected.id)} onChange={(enabled) => { toggleSchedule(setSchedulePaused, selected, enabled) }} />
        </label>}
      </>,
    } : { onClose: closeDetails }}
    task={selected}
    authoritative={catalogRecord !== undefined}
    onDeleted={discardDetails}
  />

  return (
    <section
      className={clsx(css.page, !editInSheet && selected !== undefined && css.hasDetails, css.automations)}
      aria-label={t('title')}
      data-testid="task-manager-page"
      onKeyDown={(event) => {
        // A dropdown that closed on this Escape has already consumed the key: the
        // Menu primitive closes from the document capture phase and calls
        // preventDefault there, before React dispatches this handler.
        if (editInSheet || event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event) || confirmId !== null
          || selectedId === null) return
        event.preventDefault()
        event.stopPropagation()
        closeDetails()
      }}
    >
      <div className={css.listPane}>
        <div className={css.pageScroll}>
          <div className={css.pageContent} ref={contentRef} tabIndex={-1}>
            <PageFrame
              title={t('title')}
              width="wide"
              subtitle={!settled ? '\u00a0' : t('catalog.subtitle', { active: activeCount, total: totalCount })}
              actions={
                <div className={css.creationActions}>
                  {source === undefined && onCreateSchedule === undefined
                    ? <Button
                      variant={showEmpty ? 'secondary' : 'primary'}
                      size="sm"
                      icon={<IconPlusOutlineRegular size={14} />}
                      disabled={!creatorReady}
                      onClick={onNewTask}
                    >{t('new.action')}</Button>
                    : <TaskMenu
                      open={newOpen}
                      onClose={() => { setNewOpen(false) }}
                      align="end"
                      portal
                      items={[
                        ...(onCreateSchedule === undefined ? [] : [
                          { id: 'schedule-builder', label: t('new.task'), icon: <IconClockOutlineRegular /> },
                        ]),
                        ...(source === undefined ? [] : [{
                          id: 'rule', label: source.newLabel(), icon: <IconListPenOutlineRegular />,
                        }]),
                        { type: 'separator', id: 'separator' },
                        { id: 'session', label: t('new.session'), disabled: !creatorReady },
                      ]}
                      onSelect={(id) => {
                        setNewOpen(false)
                        if (id === 'session') onNewTask()
                        else if (id === 'schedule-builder') setScheduleEditorOpen(true)
                        else openRule(undefined)
                      }}
                      anchor={<Button
                        variant={showEmpty ? 'secondary' : 'primary'}
                        size="sm"
                        icon={<IconPlusOutlineRegular size={14} />}
                        aria-haspopup="menu"
                        aria-expanded={newOpen}
                        onClick={() => { setNewOpen(open => !open) }}
                      >{t('new.action')}<IconChevronDownOutlineRegular size={14} /></Button>}
                    />}
                </div>
              }
            >
              {!countable || totalCount === 0 ? null : <StatRow className={css.metricsRow} label={t('title')}>
                {successRate === undefined ? null : <StatCard
                  icon={<conceptIcons.task size={16} />}
                  label={t('catalog.success')}
                  parts={[{ value: String(successRate), unit: '%' }]}
                  note={t('catalog.lastResults')}
                />}
                <StatCard
                  icon={<conceptIcons.run size={16} />}
                  label={t('catalog.recentRuns')}
                  parts={[{ value: String(recentRuns) }]}
                  note={t('catalog.lastSevenDays')}
                />
                <StatCard
                  icon={<conceptIcons.automation size={16} />}
                  label={t('catalog.active')}
                  parts={[{ value: String(activeCount), unit: `/ ${totalCount}` }]}
                  note={t('catalog.enabledOfAll')}
                />
                {pendingApprovals === undefined ? null : <StatCard
                  icon={<conceptIcons.approval size={16} />}
                  label={t('catalog.approvals')}
                  parts={[{ value: String(pendingApprovals) }]}
                  note={t('catalog.lastRuleResults')}
                />}
              </StatRow>}
              <div className={css.catalogTools}>
                <div className={css.filters}>
                  {source !== undefined && <div className={css.filterTabs} role="group" aria-label={t('typeFilter.label')}>
                    {([
                      ['all', t('typeFilter.all')], ['tasks', t('typeFilter.tasks')], ['rules', source.label()],
                    ] as const).map(([value, label]) => (
                      <Button
                        key={value}
                        variant={typeFilter === value ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-label={label}
                        aria-pressed={typeFilter === value}
                        onClick={() => { setTypeFilter(value) }}
                      >
                        {label} <span className={css.filterCount}>{value === 'all' ? totalCount : value === 'rules' ? ruleCount : records.length}</span>
                      </Button>
                    ))}
                  </div>}
                </div>
                <div className={css.searchField}>
                  <Input
                    type="search"
                    icon={<IconSearchOutlineRegular />}
                    aria-label={t('search.label')}
                    placeholder={t('search.placeholder')}
                    value={search}
                    onChange={(event) => { setSearch(event.target.value) }}
                  />
                  {search !== '' && <Button size="sm" className={css.searchClear} aria-label={t('search.clear')} onClick={() => { setSearch('') }}>
                    <IconCloseOutlineRegular />
                  </Button>}
                </div>
                <select className={css.statusMenu} aria-label={t('statusFilter.label')} value={statusFilter}
                  onChange={(event) => {
                    const next = event.target.value
                    setStatusFilter(next === 'active' || next === 'inactive' ? next : 'all')
                  }}>
                  <option value="all">{t('catalog.allStatuses')}</option>
                  <option value="active">{t('status.active')}</option>
                  <option value="inactive">{t('catalog.disabled')}</option>
                </select>
              </div>
              <div className={css.list}>
                {writeError === null ? null : <ErrorBar onDismiss={() => { setWriteError(null) }}>{writeError}</ErrorBar>}
                {rows.length === 0 && ruleRows.length === 0 ? null : <div className={css.listHeader} aria-hidden="true">
                  <span>{t('catalog.name')}</span>
                  <span>{t('typeFilter.label')}</span><span>{t('catalog.subject')}</span>
                  <span className={css.historyCell}>{t('catalog.runHistory')}</span>
                  <span>{t('detail.nextRun')}</span>
                  <span>{t('catalog.lastRun')}</span><span>{t('statusFilter.label')}</span>
                </div>}
                {showTasks && selected === undefined
                  && <CatalogFeedback status={status} populated={rows.length > 0} onRetry={onRetry} t={t} />}
                {ruleNotice !== undefined && !rulesOnly && <div className={css.notice}>
                  {ruleNotice.status === 'failed'
                    ? <ErrorBar>{ruleNotice.message()}</ErrorBar>
                    : <p role="status">{ruleNotice.message()}</p>}
                  {ruleNotice.status === 'failed' && source !== undefined
                    && <Button variant="secondary" size="sm" onClick={source.refresh}>{t('list.retry')}</Button>}
                </div>}
                {rulesOnly && (ruleNotice.status === 'failed'
                  ? <ErrorState
                    title={t('rules.failedTitle')}
                    desc={ruleNotice.message()}
                    retryLabel={t('list.retry')}
                    {...source === undefined ? {} : { onRetry: source.refresh }}
                  />
                  : <div role="status">
                    <EmptyState illustration="locked" title={t('rules.lockedTitle')} body={ruleNotice.message()} />
                  </div>)}
                {showEmpty && <div role="status">
                  <EmptyState
                    illustration={emptyView.illustration}
                    title={t(emptyTitle)}
                    body={emptyView.body === undefined ? undefined : t(emptyView.body)}
                    action={emptyView.action}
                    secondary={emptyView.secondary}
                  />
                </div>}
                <ul className={css.listRows} aria-label={t('list.label')} aria-busy={status === 'loading'}>
                  {rows.map((record) => {
                    // One pair per row: the same absolute stamp and distance reach
                    // both halves, from one formatting call.
                    const nextRun = nextRunParts(record.scheduledAt, t('time.locale'), now, t)
                    const subjectId = `${detailId}-schedule-subject-${record.id}`
                    const state = sessionLinkState(record.sessionId, sessions, workspaces)
                    const bound = state === 'available' ? sessionLabel(record.sessionId, sessions) : undefined
                    const subject = bound?.titled === true ? bound.text
                      : t(state === 'available' ? 'catalog.subjectUntitled' : `catalog.subject.${state}`)
                    return (
                      <li key={record.id} className={css.listEntry} data-toggle={canToggleTask && record.status === 'active'}>
                        <Button
                          className={clsx(css.row, selectedId === record.id && css.selectedRow,
                            (record.status === 'inactive' || record.paused === true) && css.endedRow)}
                          aria-label={taskName(record)}
                          aria-describedby={`${detailId}-metadata-${record.id} ${detailId}-next-${record.id} ${subjectId}`}
                          aria-expanded={selectedId === record.id}
                          aria-controls={selectedId === record.id ? detailId : undefined}
                          onClick={(event) => {
                            rowRef.current = event.currentTarget
                            setRuleSelection(null)
                            setSelectedId(record.id)
                            setTab('rule')
                          }}
                        >
                          <IconClockOutlineRegular className={css.rowGlyph} data-kind="schedule" />
                          <span className={css.rowContent}>
                            <span className={css.rowTitle}>{taskName(record)}</span>
                            <span className={css.rowWhen}>
                              <span className={css.rowSummary} id={`${detailId}-metadata-${record.id}`}>{frequency(record)}</span>
                              <span className={css.rowWhat}>→ {scheduleInstructionFields(record.prompt).task}</span>
                            </span>
                          </span>
                          <span className={css.typeCell}>{t('typeFilter.tasks')}</span>
                          <ExecutionSubject id={subjectId} text={subject} t={t} />
                          <RunHistory runs={scheduleRuns(record)} t={t} />
                          <span id={`${detailId}-next-${record.id}`} className={css.nextCell}>
                            {record.status === 'inactive' || record.paused === true ? '–' : <><span className={css.nextPrefix}>{t('list.nextPrefix')}</span><time dateTime={record.scheduledAt}>{nextRun.absolute}</time>
                              {' '}<span className={css.nextRunRelative}>{nextRun.relative}</span></>}
                          </span>
                          <span className={css.lastCell}>{record.lastDelivery === undefined ? t('catalog.neverRun')
                            : <><span className={css.lastResult}>{t('catalog.lastDelivered')}</span>{' '}
                              <time dateTime={record.lastDelivery.deliveredAt}>{nextRunParts(record.lastDelivery.deliveredAt, t('time.locale'), now, t).absolute}</time></>}</span>
                          {canToggleTask && record.status === 'active' ? <span className={css.statusCell} /> :
                            <span className={css.statusCell}><StateDot state={record.status === 'active' && record.paused !== true ? 'done' : 'idle'} size={8} />
                              {t(record.paused === true ? 'catalog.paused' : `status.${record.status}`)}</span>}
                        </Button>
                        {!canToggleTask || record.status !== 'active' ? null : <Switch className={css.rowSwitch}
                          label={t('catalog.scheduleToggle', { title: taskName(record) })} checked={record.paused !== true}
                          disabled={pendingSchedules.has(record.id)}
                          onChange={(enabled) => { toggleSchedule(setSchedulePaused, record, enabled) }} />}
                      </li>
                    )
                  })}
                  {ruleRows.map(row => (
                    <li key={`rule:${row.id}`} className={css.listEntry} data-toggle={row.setEnabled !== undefined}>
                      <Button
                        className={clsx(css.row, ruleSelection?.id === row.id && css.selectedRow, row.inactive && css.endedRow)}
                        aria-label={row.title}
                        aria-describedby={`${detailId}-rule-subject-${row.id}`}
                        aria-expanded={ruleSelection?.id === row.id}
                        aria-controls={ruleSelection?.id === row.id ? ruleDetailId : undefined}
                        onClick={(event) => {
                          rowRef.current = event.currentTarget
                          openRule(row.id)
                        }}
                      >
                        <IconListPenOutlineRegular className={css.rowGlyph} data-kind="rule" />
                        <span className={css.rowContent}>
                          <span className={css.rowTitle}>{row.title}</span>
                          <span className={css.rowSummary}>
                            <span className={css.metadata}>{row.summary()}</span>
                            {row.unsupported === undefined ? null : <Tag tone="warning">{row.unsupported()}</Tag>}
                          </span>
                        </span>
                        <span className={css.typeCell}>{source?.label()}</span>
                        <ExecutionSubject id={`${detailId}-rule-subject-${row.id}`}
                          text={row.executionSubject?.() ?? t('catalog.subjectUnassigned')} t={t} />
                        <RunHistory runs={row.recentRuns ?? []} t={t} />
                        <span className={css.nextCell}>{row.inactive ? '–' : t('catalog.onEvent')}</span>
                        <span className={css.lastCell}>{row.latest?.() ?? '–'}</span>
                        {row.setEnabled === undefined ? <span className={css.statusCell}>
                          <Tag tone={row.inactive ? 'quiet' : 'success'}>{t(row.inactive ? 'status.inactive' : 'status.active')}</Tag>
                        </span> : <span className={css.statusCell} />}
                      </Button>
                      {row.setEnabled === undefined ? null : <Switch className={css.rowSwitch} label={t('catalog.ruleToggle', { title: row.title })}
                        checked={row.unsupported !== undefined || !row.inactive}
                        disabled={pendingRules.has(row.id)} onChange={(enabled) => {
                          const toggle = row.setEnabled
                          if (toggle === undefined) return
                          setWriteError(null)
                          setPendingRules(current => new Set([...current, row.id]))
                          void toggle(enabled).then(setWriteError).finally(() => {
                            setPendingRules((current) => {
                              const next = new Set(current)
                              next.delete(row.id)
                              return next
                            })
                          })
                        }} />}
                    </li>
                  ))}
                </ul>
                {showRules && feed.status === 'ready' && feed.notice !== undefined && <div className={css.notice}>
                  <p role="status">{feed.notice()}</p>
                </div>}
              </div>
            </PageFrame>
          </div>
        </div>
      </div>
      {source !== undefined && ruleSelection !== null && <Sheet open title={t('rule.detail')} className={css.ruleSheet ?? ''}
        closeLabel={t('detail.close')} onClose={closeDetails} contentClassName={css.ruleDetailScroll ?? ''}>
        <div id={ruleDetailId}>
          {refused ? <p role="status">{t('drawer.unsaved')}</p> : null}
          <source.Detail key={ruleSelection.id ?? 'new'} ruleId={ruleSelection.id} onClose={discardDetails}
            onChanged={source.refresh} onDirtyChange={reportDirty} />
        </div>
      </Sheet>}
      {selected !== undefined && editInSheet
        ? <Sheet open title={taskName(selected)} description={t('typeFilter.tasks')} className={editorCss.sheet ?? ''}
          contentClassName={editorCss.editBody ?? ''} closeLabel={t('detail.close')} onClose={closeDetails}>
          <div className={editorCss.editFrame}>{taskDetail}</div>
        </Sheet>
        : taskDetail}
      {scheduleEditorOpen && onCreateSchedule !== undefined && <ScheduleEditor sessions={scheduleSessions}
        onCreate={onCreateSchedule}
        onClose={() => { setScheduleEditorOpen(false) }}
        onCreated={(id) => {
          setScheduleEditorOpen(false)
          setSelectedId(id)
          setTab('rule')
        }}
        {...source === undefined ? {} : { onRule: () => { setScheduleEditorOpen(false); openRule(undefined) } }}
        t={t}
      />}
      {undoTask === null ? null : <Toast key={undoTask.id} tone="success" text={t('catalog.trashed')} holdMs={8000}
        actions={[{ label: t('catalog.undo'), onClick: () => { void setTrashed(undoTask, false) } }]}
        onDone={() => { setUndoTask(null) }} />}
    </section>
  )
}
