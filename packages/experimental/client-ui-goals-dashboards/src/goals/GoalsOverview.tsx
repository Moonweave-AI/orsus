/** Goals Overview container: period bar, Now/Next/Finished tabs, Filter & Search, Hero + Cards grid, and bottom split. */
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Button, EmptyState, IconChevronDownOutlineMedium, IconChevronDownOutlineRegular, IconChevronRightOutlineMedium,
  IconListFilterOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, SearchField, Tabs, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { DEFAULT_LONG_LIST_THRESHOLD, longAttribute } from '../client/long-list.ts'
import type { GoalFields, GoalKeyResultEntity } from './entity.ts'
import {
  type GoalApprovalItem, type GoalProjectInfo, type GoalTaskInfo,
} from './GoalParts.tsx'
import {
  compareGoalsByNeed, daysLeftText, dueKeyResultsOf, goalHealth, goalStageOf, isLive,
  movementsOf, overlapsPeriod, periodOptionsOf, quarterPeriodOf,
  type GoalCardHealth, type GoalPeriodOption, type GoalStageTab, type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import { OverviewBottom } from './OverviewBottom.tsx'
import { HeroGoalCard, SecondaryGoalCard } from './OverviewCards.tsx'
import css from './Goals.module.css'

/** Goal entity with id as served to the Overview. */
export type OverviewGoalRow = GoalFields & { readonly id: string }

/** Sort orders available in the Overview Filter menu. */
export type OverviewSortKey = 'need' | 'due' | 'progress' | 'title'

/** Props of {@link GoalsOverview}. */
export interface GoalsOverviewProps {
  readonly t: GoalsTranslate
  readonly goals: readonly OverviewGoalRow[]
  readonly now: number
  readonly readOnly: boolean
  readonly viewerId?: string | undefined
  readonly peopleMap: ReadonlyMap<string, GoalPersonOption>
  readonly projectMap: ReadonlyMap<string, GoalProjectInfo>
  readonly tasks: readonly GoalTaskInfo[]
  readonly approvals: readonly GoalApprovalItem[]
  readonly goalSessions: Readonly<Record<string, string>>
  readonly searchInputId: string
  readonly searchOpen: boolean
  readonly onSearchOpen: (open: boolean) => void
  readonly query: string
  readonly onQuery: (value: string) => void
  readonly filter: 'all' | GoalCardHealth
  readonly onFilter: (value: 'all' | GoalCardHealth) => void
  readonly mine: boolean
  readonly onMine: (value: boolean) => void
  readonly sort: OverviewSortKey
  readonly onSort: (value: OverviewSortKey) => void
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly fallbackActions?: ReactNode
  readonly onNewGoal: () => void
  readonly onOpenGoal: (goalId: string, focusCheckIn?: boolean) => void
  readonly onPublishDraft: (goalId: string, checkInId: string) => void
  readonly onAdvanceAgent?: ((goal: OverviewGoalRow) => void) | undefined
  readonly onArchiveDone: (ids: readonly string[]) => void
  readonly onQuickCheckIn: (goalId: string, kr: GoalKeyResultEntity, current: number, note?: string) => void
}

/**
 * Render the Goals Overview page: period switcher, stage tabs, Hero card, Goal cards, Moved this week, and Quick Check-in.
 * @param props - filtered/live goals, auxiliary lookups, filter controls, and action callbacks.
 * @returns Overview React element.
 */
export function GoalsOverview({
  t, goals, now, readOnly, viewerId, peopleMap, projectMap, tasks, approvals, goalSessions,
  searchInputId, searchOpen, onSearchOpen, query, onQuery, filter, onFilter, mine, onMine, sort, onSort,
  personOf, nameOf, fallbackActions, onNewGoal, onOpenGoal, onPublishDraft, onAdvanceAgent, onArchiveDone, onQuickCheckIn,
}: GoalsOverviewProps): ReactNode {
  const [stage, setStage] = useState<GoalStageTab>('now')
  const [periodId, setPeriodId] = useState<string>('all')
  const [archOpen, setArchOpen] = useState(false)

  const liveGoals = useMemo(() => goals.filter(isLive), [goals])
  const periods = useMemo(() => periodOptionsOf(liveGoals, now, t), [liveGoals, now, t])
  const currentQuarter = useMemo(() => quarterPeriodOf(now, t, false), [now, t])
  const selectedPeriod: GoalPeriodOption | undefined = periodId === 'all'
    ? undefined
    : periods.find(item => item.id === periodId)

  const periodHeading = selectedPeriod === undefined ? currentQuarter.label : selectedPeriod.label
  const periodRemaining = daysLeftText(selectedPeriod === undefined ? currentQuarter.endsAt : selectedPeriod.endsAt, now, t)

  const matchingGoals = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = goals.filter((goal) => {
      if (!overlapsPeriod(goal, selectedPeriod)) return false
      if (filter !== 'all' && goalHealth(goal) !== filter) return false
      if (mine && (viewerId === undefined || goal.owner !== viewerId)) return false
      if (needle !== '') {
        const ownerText = goal.owner === null ? '' : (peopleMap.get(goal.owner)?.name ?? nameOf(goal.owner))
        const krMatch = goal.krs.some(kr => kr.name.toLowerCase().includes(needle))
        if (!goal.title.toLowerCase().includes(needle) && !ownerText.toLowerCase().includes(needle) && !krMatch) return false
      }
      return true
    })
    return filtered.toSorted((left, right) => {
      if (sort === 'progress') return left.progress - right.progress || left.endsAt - right.endsAt
      if (sort === 'title') return left.title.localeCompare(right.title)
      if (sort === 'due') return left.endsAt - right.endsAt
      return compareGoalsByNeed(left, right, now)
    })
  }, [goals, selectedPeriod, filter, mine, query, sort, viewerId, peopleMap, nameOf, now])

  const liveMatching = matchingGoals.filter(isLive)
  const archivedMatching = matchingGoals.filter(goal => goal.archived === true)
  const nowGoals = liveMatching.filter(goal => goalStageOf(goal, now) === 'now')
  const nextGoals = liveMatching.filter(goal => goalStageOf(goal, now) === 'next')
  const finishedGoals = liveMatching.filter(goal => goalStageOf(goal, now) === 'finished')

  const stageGoals = stage === 'now' ? nowGoals : stage === 'next' ? nextGoals : finishedGoals
  const hasFilters = filter !== 'all' || mine || query.trim() !== '' || periodId !== 'all'
  const activeFilterCount = (filter !== 'all' ? 1 : 0) + (mine ? 1 : 0)
  const countByHealth = (h: GoalCardHealth): number => liveGoals.filter(g => goalHealth(g) === h).length

  const allMovements = useMemo(() => movementsOf(liveGoals, now), [liveGoals, now])
  const dueItems = useMemo(() => dueKeyResultsOf(liveGoals, now), [liveGoals, now])

  const onListKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const key = event.key === 'j' ? 'ArrowDown' : event.key === 'k' ? 'ArrowUp' : event.key
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-goal-row]')]
    const idx = rows.indexOf(document.activeElement as HTMLElement)
    if (idx < 0) return
    event.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, idx + (key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  const hero = stage === 'now' ? stageGoals[0] : undefined
  const gridGoals = hero === undefined ? stageGoals : stageGoals.slice(1)

  return (
    <div className={css.overview}>
      <div className={css.overviewBar} role="toolbar" aria-label={t('filter.label')}>
        <div className={css.periodGroup}>
          <span className={css.periodTitle}>{periodHeading}</span>
          <kit.Dropdown align="start" width={220} label={t('period.select')}
            trigger={({ ref, onClick, open, ...aria }) => (
              <kit.IconButton ref={ref} icon={IconChevronDownOutlineRegular} size="xs" label={t('period.select')} pressed={open} {...aria} onClick={onClick} />
            )}>
            {close => (
              <>
                <button type="button" className={css.menuItem} role="menuitemradio" aria-checked={periodId === 'all'}
                  data-active={periodId === 'all' || undefined} onClick={() => { setPeriodId('all'); close() }}>
                  <span className={css.grow}>{t('period.all')}</span>
                </button>
                <div className={css.menuSep} />
                {periods.map(option => (
                  <button key={option.id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={periodId === option.id}
                    data-active={periodId === option.id || undefined} onClick={() => { setPeriodId(option.id); close() }}>
                    <span className={css.grow}>{option.label}</span>
                  </button>
                ))}
              </>
            )}
          </kit.Dropdown>
          <span className={`${css.periodLeft} ${css.tnum}`}>{periodRemaining}</span>
        </div>

        <span className={css.grow} />

        <Tabs
          ariaLabel={t('tabs.label')}
          value={stage}
          onChange={(id) => { setStage(id as GoalStageTab) }}
          tabs={[
            { id: 'now', label: t('tab.now'), count: nowGoals.length },
            { id: 'next', label: t('tab.next'), count: nextGoals.length },
            { id: 'finished', label: t('tab.finished'), count: finishedGoals.length },
          ]}
        />

        <kit.Dropdown align="end" width={220} label={t('filter.label')}
          trigger={({ ref, onClick, ...aria }) => (
            <Button ref={ref} variant={activeFilterCount > 0 ? 'secondary' : 'ghost'} size="sm"
              icon={<IconListFilterOutlineRegular size={16} />} aria-label={t('filter.label')} {...aria} onClick={onClick}>
              {activeFilterCount > 0 ? `${t('filter.label')} · ${activeFilterCount}` : t('filter.label')}
            </Button>
          )}>
          {close => (
            <>
              <div className={css.menuLabel}>{t('filter.health')}</div>
              {([
                ['all', t('filter.all'), liveGoals.length],
                ['on', t('filter.on'), countByHealth('on')],
                ['risk', t('filter.risk'), countByHealth('risk')],
                ['off', t('filter.off'), countByHealth('off')],
              ] as const).map(([id, label, count]) => (
                <button key={id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={filter === id}
                  data-active={filter === id || undefined} onClick={() => { onFilter(id); close() }}>
                  <span className={css.grow}>{label}</span><span className={`${css.tnum} ${css.metaMuted}`}>{count}</span>
                </button>
              ))}
              <div className={css.menuSep} />
              <button type="button" className={css.menuItem} role="menuitemcheckbox" aria-checked={mine}
                data-active={mine || undefined} onClick={() => { onMine(!mine); close() }}>
                <span className={css.grow}>{t('filter.mine')}</span>
              </button>
              <div className={css.menuSep} />
              <div className={css.menuLabel}>{t('filter.sort')}</div>
              {([
                ['need', t('sort.need')],
                ['due', t('sort.due')],
                ['progress', t('sort.progress')],
                ['title', t('sort.title')],
              ] as const).map(([id, label]) => (
                <button key={id} type="button" className={css.menuItem} role="menuitemradio" aria-checked={sort === id}
                  data-active={sort === id || undefined} onClick={() => { onSort(id); close() }}>
                  <span className={css.grow}>{label}</span>
                </button>
              ))}
            </>
          )}
        </kit.Dropdown>

        {searchOpen || query !== '' ? (
          <div id={searchInputId} className={css.searchFieldWrap}>
            <SearchField value={query} onChange={(val) => { onQuery(val); if (val === '') onSearchOpen(false) }}
              ariaLabel={t('search')} placeholder={t('search.placeholder')} clearLabel={t('search.clear')} />
          </div>
        ) : (
          <kit.IconButton icon={IconSearchOutlineRegular} label={t('search')} onClick={() => { onSearchOpen(true) }} />
        )}

        {fallbackActions}
      </div>

      <div className={css.goalStageArea} role="listbox" data-inline-list="" aria-label={t('panel')} onKeyDown={onListKey}
        data-long={longAttribute(matchingGoals.length, DEFAULT_LONG_LIST_THRESHOLD)}>
        {stageGoals.length === 0 && (hasFilters || (liveMatching.length === 0 && archivedMatching.length > 0)) ? (
          <EmptyState
            illustration="search-none"
            title={t('emptyFiltered')}
            body={t('emptyFiltered.desc')}
            filtered={{
              count: t(goals.length === 1 ? 'hidden.countOne' : 'hidden.count', { count: goals.length }),
              text: t('hidden.text'),
              action: t('clearFilter'),
              onAction: () => { onFilter('all'); onMine(false); onQuery(''); setPeriodId('all') },
            }}
          />
        ) : stageGoals.length === 0 ? (
          <EmptyState
            compact
            illustration="goals"
            title={t(`tab.${stage}.empty`)}
            body={t(`tab.${stage}.emptyDesc`)}
            action={readOnly ? undefined : (
              <Button variant="primary" size="md" icon={<IconPlusOutlineRegular size={16} />} onClick={onNewGoal}>{t('newGoal')}</Button>
            )}
          />
        ) : null}

        {hero !== undefined && (
          <HeroGoalCard
            t={t} goal={hero} now={now} readOnly={readOnly} peopleMap={peopleMap} approvals={approvals}
            goalSessions={goalSessions} personOf={personOf} nameOf={nameOf} onOpenGoal={onOpenGoal}
            onPublishDraft={onPublishDraft} onAdvanceAgent={onAdvanceAgent}
          />
        )}

        {stage === 'finished' && finishedGoals.length > 0 && !readOnly && (
          <div className={css.stageSectionHead}>
            <span className={css.sectionTitle}>{t('group.done')} <span className={`${css.metaMuted} ${css.tnum}`}>{finishedGoals.length}</span></span>
            <Button variant="ghost" size="sm" onClick={() => { onArchiveDone(finishedGoals.map(g => g.id)) }}>{t('archiveAll')}</Button>
          </div>
        )}

        {gridGoals.length > 0 && (
          <div className={css.cardsGrid}>
            {gridGoals.map(goal => (
              <SecondaryGoalCard key={goal.id} t={t} goal={goal} now={now} projectMap={projectMap} tasks={tasks}
                personOf={personOf} nameOf={nameOf} onOpenGoal={onOpenGoal} />
            ))}
          </div>
        )}

        {archivedMatching.length > 0 && (
          <div className={css.archivedBlock}>
            <button type="button" className={css.archivedToggle} aria-expanded={archOpen} onClick={() => { setArchOpen(open => !open) }}>
              {archOpen ? <IconChevronDownOutlineMedium size={12} /> : <IconChevronRightOutlineMedium size={12} />}
              <span>{t('group.archived')}</span>
              <span className={`${css.metaMuted} ${css.tnum}`}>{archivedMatching.length}</span>
            </button>
            {archOpen && (
              <div className={css.cardsGrid}>
                {archivedMatching.map(goal => (
                  <SecondaryGoalCard key={goal.id} t={t} goal={goal} now={now} projectMap={projectMap} tasks={tasks}
                    personOf={personOf} nameOf={nameOf} onOpenGoal={onOpenGoal} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <OverviewBottom
        t={t} now={now} readOnly={readOnly} allMovements={allMovements} dueItems={dueItems}
        personOf={personOf} nameOf={nameOf} onOpenGoal={onOpenGoal} onQuickCheckIn={onQuickCheckIn}
      />
    </div>
  )
}
