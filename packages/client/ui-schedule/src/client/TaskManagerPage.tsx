/** Cross-session retained reminders with local search and selection. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import clsx from 'clsx'
import {
  Button, IconClockOutlineRegular, IconCloseOutlineRegular, IconListPenOutlineRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, Input, StateDot, Switch, Tag,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type { ScheduleCatalogEntry, ScheduleId } from '@moonweaveai/dsh-schedule/client'
import {
  AutomationRuleRegistry, type AutomationRuleFeed, type AutomationRuleRow, type AutomationRuleSource,
} from './automation-rules.ts'
import type { CatalogSnapshot } from './catalog-source.ts'
import { CatalogFeedback } from './CatalogFeedback.tsx'
import { TaskDetail, useTaskDetail, type TaskDetailInjected } from './TaskDetail.tsx'
import { useRelativeClock } from './relative-clock.ts'
import { formatScheduleFrequency, nextRunParts, taskName, zoneLabel } from './schedule-format.ts'
import type { FrequencyZone } from './schedule-format.ts'
import { TaskMenu } from './TaskMenu.tsx'
import css from './TaskManagerPage.module.css'

/** Injected catalog and task actions for the management page. */
export interface TaskManagerInjected extends TaskDetailInjected {
  /** Host task catalog with its query and deletion state. */
  readonly hooks: { readonly catalog: HostObservable<CatalogSnapshot<ScheduleCatalogEntry>> }
  /**
   * Start a new Session, where a reminder is created by asking the model to
   * schedule it. The page deliberately has no creation form of its own.
   */
  readonly onNewTask: () => void
  /**
   * Registry that may hold a rule provider. With a provider the page lists its
   * rules beside the tasks behind a type filter and offers both kinds in one
   * create menu; without one it lists tasks only. Defaults to an empty registry.
   */
  readonly rules?: AutomationRuleRegistry
}

/** Root-scoped task catalog props derived from the framework and injected actions. */
export type TaskManagerPageProps = PropsRuntime<'main'>
  & InjectFace<TaskManagerInjected>
  & PropsLocale<'schedule.manager'>

type StatusFilter = 'all' | ScheduleCatalogEntry['status']
type TypeFilter = 'all' | 'tasks' | 'rules'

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

/**
 * Render retained tasks with authoritative deletion and timing-only edits.
 * @param props - framework catalog snapshot, localized copy, and action callbacks.
 * @returns the searchable task list beside the selected task's detail.
 */
export function TaskManagerPage(props: TaskManagerPageProps) {
  const { useCatalog, onNewTask, onRetry, rules = NO_RULES, t } = props
  const catalog = useCatalog(snapshot => snapshot)
  const { records, status } = catalog
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [selectedId, setSelectedId] = useState<ScheduleId | null>(null)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [newOpen, setNewOpen] = useState(false)
  const [ruleError, setRuleError] = useState<string | null>(null)
  const [pendingRules, setPendingRules] = useState<ReadonlySet<string>>(new Set())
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
  const headingRef = useRef<HTMLHeadingElement>(null)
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
      (statusFilter === 'all' || record.status === statusFilter)
      && (record.prompt.toLowerCase().includes(query)
        || record.sessionId.toLowerCase().includes(query)
        || taskName(record).toLowerCase().includes(query))
    )).toSorted((left, right) =>
      Date.parse(left.scheduledAt) - Date.parse(right.scheduledAt))
  }, [records, query, statusFilter, showTasks])
  const ruleCount = source !== undefined && feed.status === 'ready' ? feed.rows.length : 0
  const ruleNotice = showRules && (feed.status === 'failed' || feed.status === 'locked') ? feed : undefined
  const settled = (!showTasks || status === 'ready') && (!showRules || feed.status === 'ready')
  const ruleDetailId = `${detailId}-rule`
  const showEmpty = settled && ruleNotice === undefined && rows.length === 0 && ruleRows.length === 0

  // An inactive-only filter is its own empty state: no task is inactive, rather than no task matched.
  let emptyTitle: 'list.emptyInactive' | 'list.emptyRules' | 'list.empty' | 'list.noMatches' = 'list.noMatches'
  if (statusFilter === 'inactive' && query === '') emptyTitle = 'list.emptyInactive'
  else if (typeFilter === 'rules' && ruleCount === 0) emptyTitle = 'list.emptyRules'
  else if (records.length === 0 && ruleCount === 0) emptyTitle = 'list.empty'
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
      const target = rowRef.current.isConnected ? rowRef.current : headingRef.current
      target?.focus()
      rowRef.current = null
    }
  }, [selectedId, ruleSelection])

  useEffect(() => {
    if (status !== 'ready') return
    if (selectedId !== null && selected === undefined) setSelectedId(null)
    if (confirmId !== null && confirming === undefined) setConfirmId(null)
  }, [status, selectedId, selected, confirmId, confirming])

  useEffect(() => {
    // A provider that unregisters takes its open editor with it.
    setRuleError(null)
    setPendingRules(new Set())
    if (source === undefined) setRuleSelection(null)
  }, [source])

  const closeDetails = (): void => {
    setSelectedId(null)
    setRuleSelection(null)
  }
  const openRule = (id: string | undefined): void => {
    setSelectedId(null)
    setRuleSelection({ id })
  }

  return (
    <section
      className={clsx(css.page, (selected !== undefined || ruleSelection !== null) && css.hasDetails)}
      aria-label={t('title')}
      data-testid="task-manager-page"
      onKeyDown={(event) => {
        // A dropdown that closed on this Escape has already consumed the key: the
        // Menu primitive closes from the document capture phase and calls
        // preventDefault there, before React dispatches this handler.
        if (event.key !== 'Escape' || event.defaultPrevented || confirmId !== null
          || (selectedId === null && ruleSelection === null)) return
        event.preventDefault()
        event.stopPropagation()
        closeDetails()
      }}
    >
      <div className={css.listPane}>
        <div className={css.pageScroll}>
          <div className={css.pageContent}>
            <div className={css.pageHeading}>
              <h1 ref={headingRef} tabIndex={-1}>{t('title')}</h1>
              <div className={css.creationActions}>
                {source === undefined
                  ? <Button
                    variant="primary"
                    size="sm"
                    className={css.newButton}
                    icon={<IconPlusOutlineRegular size={13} />}
                    onClick={onNewTask}
                  >{t('new.action')}</Button>
                  : <TaskMenu
                    open={newOpen}
                    onClose={() => { setNewOpen(false) }}
                    align="end"
                    portal
                    items={[
                      { id: 'task', label: t('new.task'), icon: <IconClockOutlineRegular /> },
                      { id: 'rule', label: source.newLabel(), icon: <IconListPenOutlineRegular /> },
                    ]}
                    onSelect={(id) => {
                      setNewOpen(false)
                      if (id === 'task') onNewTask()
                      else openRule(undefined)
                    }}
                    anchor={<Button
                      variant="primary"
                      size="sm"
                      className={css.newButton}
                      icon={<IconPlusOutlineRegular size={13} />}
                      aria-haspopup="menu"
                      aria-expanded={newOpen}
                      onClick={() => { setNewOpen(open => !open) }}
                    >{t('new.action')}</Button>}
                  />}
              </div>
            </div>
            <div className={css.catalogTools}>
              <div className={css.filters}>
                <div className={css.filterTabs} role="group" aria-label={t('statusFilter.label')}>
                  {(['all', 'active', 'inactive'] as const).map(value => (
                    <button
                      key={value}
                      type="button"
                      className={clsx(css.filterTab, statusFilter === value && css.filterTabActive)}
                      aria-pressed={statusFilter === value}
                      onClick={() => { setStatusFilter(value) }}
                    >
                      {t(value === 'all' ? 'statusFilter.all' : `status.${value}`)}
                    </button>
                  ))}
                </div>
                {source !== undefined && <div className={css.filterTabs} role="group" aria-label={t('typeFilter.label')}>
                  {([
                    ['all', t('typeFilter.all')], ['tasks', t('typeFilter.tasks')], ['rules', source.label()],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={clsx(css.filterTab, typeFilter === value && css.filterTabActive)}
                      aria-pressed={typeFilter === value}
                      onClick={() => { setTypeFilter(value) }}
                    >
                      {label}
                    </button>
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
            </div>
            <div className={css.list}>
              {ruleError === null ? null : <p className={css.notice} role="alert">{ruleError}</p>}
              {rows.length === 0 && ruleRows.length === 0 ? null : <div className={css.listHeader} aria-hidden="true">
                <span>{t('catalog.name')}</span><span>{t('detail.nextRun')}</span>
                <span>{t('catalog.lastRun')}</span><span>{t('statusFilter.label')}</span>
              </div>}
              {showTasks && selected === undefined
                && <CatalogFeedback status={status} populated={rows.length > 0} onRetry={onRetry} t={t} />}
              {ruleNotice !== undefined && <div className={css.notice}>
                <p role={ruleNotice.status === 'failed' ? 'alert' : 'status'}>{ruleNotice.message()}</p>
                {ruleNotice.status === 'failed' && source !== undefined
                  && <Button variant="outline" size="sm" onClick={source.refresh}>{t('list.retry')}</Button>}
              </div>}
              {showEmpty && <div className={css.empty} role="status">
                <IconClockOutlineRegular size={24} className={css.emptyGlyph} />
                <h2>{t(emptyTitle)}</h2>
                <Button
                  variant="outline"
                  className={css.emptyAction}
                  onClick={typeFilter === 'rules' ? () => { openRule(undefined) } : onNewTask}
                >
                  {typeFilter === 'rules' && source !== undefined ? source.newLabel() : t('empty.action')}
                </Button>
              </div>}
              <ul className={css.listRows} aria-label={t('list.label')} aria-busy={status === 'loading'}>
                {rows.map((record) => {
                  // One pair per row: the same absolute stamp and distance reach
                  // both halves, from one formatting call.
                  const nextRun = nextRunParts(record.scheduledAt, t('time.locale'), now, t)
                  return (
                    <li key={record.id} className={css.listEntry}>
                      <Button
                        className={clsx(css.row, selectedId === record.id && css.selectedRow,
                          record.status === 'inactive' && css.endedRow)}
                        aria-label={taskName(record)}
                        aria-describedby={`${detailId}-metadata-${record.id} ${detailId}-next-${record.id}`}
                        aria-expanded={selectedId === record.id}
                        aria-controls={selectedId === record.id ? detailId : undefined}
                        onClick={(event) => {
                          rowRef.current = event.currentTarget
                          setRuleSelection(null)
                          setSelectedId(record.id)
                          setTab('rule')
                        }}
                      >
                        <IconClockOutlineRegular className={css.rowGlyph} />
                        <span className={css.rowContent}>
                          <span className={css.rowTitle}>{taskName(record)}</span>
                          <span className={css.rowSummary} id={`${detailId}-metadata-${record.id}`}>{frequency(record)}</span>
                        </span>
                        <span id={`${detailId}-next-${record.id}`} className={css.nextCell}>
                          {record.status === 'inactive' ? '–' : <><span className={css.nextPrefix}>{t('list.nextPrefix')}</span><time dateTime={record.scheduledAt}>{nextRun.absolute}</time>
                            {' '}<span className={css.nextRunRelative}>{nextRun.relative}</span></>}
                        </span>
                        <span className={css.lastCell}>{record.lastDelivery === undefined ? '–'
                          : <time dateTime={record.lastDelivery.deliveredAt}>{nextRunParts(record.lastDelivery.deliveredAt, t('time.locale'), now, t).absolute}</time>}</span>
                        <span className={css.statusCell}><StateDot state={record.status === 'active' ? 'done' : 'idle'} size={8} />
                          {t(`status.${record.status}`)}</span>
                      </Button>
                    </li>
                  )
                })}
                {ruleRows.map(row => (
                  <li key={`rule:${row.id}`} className={css.listEntry} data-toggle={row.setEnabled !== undefined}>
                    <Button
                      className={clsx(css.row, ruleSelection?.id === row.id && css.selectedRow, row.inactive && css.endedRow)}
                      aria-label={row.title}
                      aria-expanded={ruleSelection?.id === row.id}
                      aria-controls={ruleSelection?.id === row.id ? ruleDetailId : undefined}
                      onClick={(event) => {
                        rowRef.current = event.currentTarget
                        openRule(row.id)
                      }}
                    >
                      <IconListPenOutlineRegular className={css.rowGlyph} />
                      <span className={css.rowContent}>
                        <span className={css.rowTitle}>{row.title}</span>
                        <span className={css.rowSummary}>
                          <span className={css.metadata}>{row.summary()}</span>
                        </span>
                      </span>
                      <span className={css.nextCell}>–</span>
                      <span className={css.lastCell}>{row.latest?.() ?? '–'}</span>
                      {row.setEnabled === undefined ? <span className={css.statusCell}>
                        <Tag tone={row.inactive ? 'quiet' : 'success'}>{t(row.inactive ? 'status.inactive' : 'status.active')}</Tag>
                      </span> : <span className={css.statusCell} />}
                    </Button>
                    {row.setEnabled === undefined ? null : <Switch className={css.rowSwitch} label={t('catalog.ruleToggle', { title: row.title })}
                      checked={!row.inactive} disabled={pendingRules.has(row.id)} onChange={(enabled) => {
                        const toggle = row.setEnabled
                        if (toggle === undefined) return
                        setRuleError(null)
                        setPendingRules(current => new Set([...current, row.id]))
                        void toggle(enabled).then(setRuleError).finally(() => {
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
          </div>
        </div>
      </div>
      {source !== undefined && ruleSelection !== null && <aside
        className={css.detail}
        id={ruleDetailId}
        tabIndex={-1}
        aria-label={t('rule.detail')}
      >
        <div className={css.ruleDetailBar}>
          <Button size="sm" className={css.detailIconButton} aria-label={t('detail.close')} onClick={closeDetails}>
            <IconCloseOutlineRegular />
          </Button>
        </div>
        <div className={css.ruleDetailScroll}>
          <source.Detail key={ruleSelection.id ?? 'new'} ruleId={ruleSelection.id} onClose={closeDetails} onChanged={source.refresh} />
        </div>
      </aside>}
      {selected !== undefined && <TaskDetail
        {...detail.props}
        task={selected}
        authoritative={catalogRecord !== undefined}
        onDeleted={closeDetails}
        onClose={closeDetails}
      />}
    </section>
  )
}
