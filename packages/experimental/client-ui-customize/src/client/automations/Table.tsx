/**
 * The rules view: the view bar, the recorded overview figures, an optional template strip, and the grouped table.
 * Without rules it shows what is passed as children under the same bar.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArrowDown, ArrowUp, Building2, ChevronDown, ChevronRight, ListFilter, Ellipsis, Play, Plus, SlidersHorizontal,
} from 'lucide-react'
import {
  Button, Dialog, IconButton, IconTile, SearchField, Spark, StatCard, StatRow, Tabs, conceptIcons, isComposingKey, kit,
  type FigurePart,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { AutomationItem } from '../controller.ts'
import type { CustomizeT } from '../locales.ts'
import { formatShortTime } from './format.ts'
import {
  FILTERS, actionFormOf, actionWords, factsOf, filterValueOf, sentenceStart, triggerFormOf, triggerWords, visibleRules,
  type FilterName, type Filters, type ListGroup, type ListOrder, type Names,
} from './model.ts'
import {
  Spans, aggregateDailyRuns, formatDailyPointDate, lastRunWords, markOf, nextRuleFire, toneOf,
} from './summary.tsx'
import css from '../Automations.module.css'

const { Chip, Menu } = kit

type Scope = 'mine' | 'all'

/** Actions of one rule. */
export interface RowCommands {
  readonly toggle: (item: AutomationItem) => void
  readonly runNow: (item: AutomationItem) => void
  readonly copy: (item: AutomationItem) => void
  readonly rename: (item: AutomationItem, title: string) => void
  readonly remove: (item: AutomationItem) => void
  readonly setAll: (on: boolean) => void
}

/**
 * The menu of one rule with its rename and delete questions, used by the table and the rule page.
 * @param props - rule, copy, permissions, and commands.
 * @returns the menu button and any open question.
 */
export function RuleMenu({ t, item, readOnly, locked, commands }: {
  readonly t: Names['t']
  readonly item: AutomationItem
  readonly readOnly: boolean
  readonly locked: boolean
  readonly commands: RowCommands
}): ReactNode {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const rename = (): void => {
    if (renaming === null || renaming.trim() === '') return
    commands.rename(item, renaming.trim())
    setRenaming(null)
  }
  return (
    <>
      <Menu
        align="end"
        items={[
          { id: 'run', label: t('runNow'), disabled: locked, onSelect: () => { commands.runNow(item) } },
          { id: 'toggle', label: t(item.on ? 'au.turnOff' : 'au.turnOn'), disabled: locked, onSelect: () => { commands.toggle(item) } },
          { id: 'copy', label: t('au.copy'), disabled: readOnly, onSelect: () => { commands.copy(item) } },
          { id: 'rename', label: t('au.rename'), disabled: locked, onSelect: () => { setRenaming(item.title) } },
          { type: 'sep' },
          { id: 'delete', label: t('delete'), danger: true, disabled: locked, onSelect: () => { setRemoving(true) } },
        ]}
        trigger={props => (
          <Button {...props} variant="ghost" size="xs" aria-label={t('au.rowMenu', { name: item.title })} icon={<Ellipsis size={16} />} />
        )}
      />
      {renaming !== null && (
        <Dialog
          soft
          title={t('au.renameTitle')}
          size="sm"
          closeLabel={t('close')}
          onClose={() => { setRenaming(null) }}
          footer={(
            <>
              <Button variant="ghost" onClick={() => { setRenaming(null) }}>{t('cancel')}</Button>
              <Button variant="primary" disabled={renaming.trim() === ''} onClick={rename}>{t('au.rename')}</Button>
            </>
          )}
        >
          <input
            className={css.input}
            aria-label={t('au.name')}
            autoFocus
            value={renaming}
            onChange={(event) => { setRenaming(event.target.value) }}
            onKeyDown={(event) => { if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) rename() }}
          />
        </Dialog>
      )}
      {removing && (
        <Dialog
          soft
          title={t('deleteAutomation', { name: item.title })}
          size="sm"
          closeLabel={t('close')}
          onClose={() => { setRemoving(false) }}
          footer={(
            <>
              <Button variant="ghost" onClick={() => { setRemoving(false) }}>{t('cancel')}</Button>
              <Button variant="danger-solid" onClick={() => { commands.remove(item); setRemoving(false) }}>{t('delete')}</Button>
            </>
          )}
        >
          <p className={css.note}>{t('deleteAutomationConfirm')}</p>
        </Dialog>
      )}
    </>
  )
}

function nameOf(people: readonly { readonly id: string; readonly name: string }[], names: Names, id: string): string {
  return people.find(person => person.id === id)?.name ?? names.agents.find(agent => agent.id === id)?.name ?? id
}

/**
 * A person or an agent with their picture and name.
 * @param props - identity, display name, kind, and avatar URL.
 * @returns inline identity pill.
 */
export function Who({ id, name, agent, avatar }: {
  readonly id: string
  readonly name: string
  readonly agent?: boolean | undefined
  readonly avatar?: string | undefined
}): ReactNode {
  return (
    <span className={css.who}>
      <span className={css.avatar} aria-hidden="true">
        <kit.PersonAvatar id={id} name={name} kind={agent === true ? 'agent' : 'human'} avatar={avatar} size={20} />
      </span>
      <span className={css.trunc}>{name}</span>
    </span>
  )
}

/** The owner of a rule: an agent with its figure, or a member. */
function OwnerCell({ id, people, names }: {
  readonly id: string
  readonly people: readonly { readonly id: string; readonly name: string }[]
  readonly names: Names
}): ReactNode {
  const agent = names.agents.find(candidate => candidate.id === id)
  return <Who id={id} name={nameOf(people, names, id)} agent={agent !== undefined} avatar={agent?.avatar} />
}

/** One line that says what a rule does. */
function descriptionOf(item: AutomationItem, names: Names): string {
  const instruction = item.instruction?.trim() ?? ''
  if (instruction !== '' && instruction !== item.title.trim()) return instruction
  return sentenceStart((item.actions ?? []).map(action => actionWords(actionFormOf(action), names)).join(` ${names.t('au.w.then')} `))
}

function countdownParts(diffMs: number, t: CustomizeT, amount: Intl.NumberFormat): FigurePart[] {
  const ms = Math.max(0, diffMs)
  if (ms < 60_000) return [{ value: '<1', unit: t('au.unit.min') }]
  if (ms < 3_600_000) return [{ value: amount.format(Math.floor(ms / 60_000)), unit: t('au.unit.min') }]
  if (ms < 86_400_000) {
    const hours = Math.floor(ms / 3_600_000)
    const minutes = Math.floor((ms % 3_600_000) / 60_000)
    return minutes === 0
      ? [{ value: amount.format(hours), unit: t('au.unit.hr') }]
      : [{ value: amount.format(hours), unit: t('au.unit.hr') }, { value: amount.format(minutes), unit: t('au.unit.min') }]
  }
  const days = Math.floor(ms / 86_400_000)
  const hours = Math.floor((ms % 86_400_000) / 3_600_000)
  return hours === 0
    ? [{ value: amount.format(days), unit: t('au.unit.day') }]
    : [{ value: amount.format(days), unit: t('au.unit.day') }, { value: amount.format(hours), unit: t('au.unit.hr') }]
}

function OverviewRow({ items, t, now, onOpen }: {
  readonly items: readonly AutomationItem[]
  readonly t: CustomizeT
  readonly now: number
  readonly onOpen: (id: string) => void
}): ReactNode {
  if (items.length === 0) return null
  const lang = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(lang)
  const totalRuns = items.reduce((sum, rule) => sum + factsOf(rule, now).runs30d, 0)
  const daily = aggregateDailyRuns(items, now)
  const firstDay = daily?.[0]

  const finished = items.flatMap(rule => rule.history.filter((run) => {
    const outcome = run.outcome ?? (run.status === 'ok' ? 'succeeded' : 'failed')
    return outcome === 'succeeded' || outcome === 'failed' || outcome === 'partial' || outcome === 'denied'
  }))
  const succeeded = finished.filter(run => toneOf(run.outcome ?? run.status) === 'success').length

  const waiting = items.reduce((sum, rule) => {
    const fromHistory = rule.history.filter(run => run.outcome === 'pending-approval').length
    if (fromHistory > 0) return sum + fromHistory
    return rule.history.length === 0 && rule.lastRun?.outcome === 'pending-approval' ? sum + 1 : sum
  }, 0)

  // Named only when one of several rules that ran stands above the others.
  const ran = items.map(rule => ({ title: rule.title, runs: factsOf(rule, now).runs30d }))
    .filter(rule => rule.runs > 0).sort((a, b) => b.runs - a.runs)
  const busiest = ran.length > 1 && (ran[0]?.runs ?? 0) > (ran[1]?.runs ?? 0) ? ran[0] : undefined

  let earliest: { readonly rule: AutomationItem; readonly at: number } | undefined
  for (const rule of items) {
    const at = nextRuleFire(rule, now)
    if (at !== undefined && (earliest === undefined || at < earliest.at)) earliest = { rule, at }
  }

  return (
    <StatRow className={css.statsRow} label={t('au.statsLabel')}>
      <StatCard
        icon={<conceptIcons.run size={16} />}
        label={t('au.stat.runs')}
        parts={[{ value: amount.format(totalRuns), unit: t('au.runsUnit') }]}
        {...busiest === undefined ? {} : { note: t('au.busiest', { name: busiest.title, n: amount.format(busiest.runs) }) }}
        picture="beside"
      >
        {daily !== undefined && firstDay !== undefined
          ? (
            <Spark
              label={t('au.runsByDay')}
              from={formatDailyPointDate(firstDay, lang)}
              to={t('au.today')}
              points={daily.map(day => ({
                value: day.count,
                text: t(day.failed === 0 ? 'au.spanRuns' : 'au.spanFailed', {
                  date: formatDailyPointDate(day, lang),
                  n: day.count,
                  failed: day.failed,
                }),
              }))}
            />
          )
          : undefined}
      </StatCard>
      {finished.length > 0 && (
        <StatCard
          icon={<conceptIcons.task size={16} />}
          label={t('au.stat.succeeded')}
          parts={[{ value: `${String(Math.round((succeeded / finished.length) * 100))}%` }]}
          note={t('au.ofRecordedRuns', { ok: amount.format(succeeded), n: amount.format(finished.length) })}
        />
      )}
      <StatCard
        icon={<conceptIcons.approval size={16} />}
        label={t('au.stat.approvals')}
        parts={[{ value: amount.format(waiting) }]}
        {...waiting > 0 ? { note: t('au.decideInInbox'), openLabel: t('au.seeInbox'), onOpen: () => { window.location.hash = '#/inbox' } } : {}}
      />
      {earliest !== undefined && (
        <StatCard
          icon={<conceptIcons.time size={16} />}
          label={t('au.stat.nextRun')}
          parts={countdownParts(earliest.at - now, t, amount)}
          note={`${earliest.rule.title} · ${formatShortTime(earliest.at)}`}
          openLabel={t('au.openRule', { name: earliest.rule.title })}
          onOpen={() => { onOpen(earliest.rule.id) }}
        />
      )}
    </StatRow>
  )
}

/**
 * Render the view bar and, when there are rules, the recorded overview row, template strip, and table.
 * @param props - rules, names, the signed-in member, permissions, the strip above the table, and actions.
 * @returns the view.
 */
export function RulesView({
  items, names, people, selfId, readOnly, query, onQuery, commands, onOpen, onNew, now, strip, stripShown, onStrip, children,
}: {
  readonly items: readonly AutomationItem[]
  readonly names: Names
  readonly people: readonly { readonly id: string; readonly name: string }[]
  readonly selfId: string | undefined
  readonly readOnly: boolean
  readonly query: string
  readonly onQuery: (query: string) => void
  readonly commands: RowCommands
  readonly onOpen: (id: string) => void
  /** Absent for a member who may only read. */
  readonly onNew?: (() => void) | undefined
  readonly now: number
  readonly strip?: ReactNode | undefined
  readonly stripShown: boolean
  readonly onStrip: (shown: boolean) => void
  /** Shown instead of the table when there is no rule. */
  readonly children?: ReactNode | undefined
}): ReactNode {
  const { t } = names
  const lang = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(lang)
  const mine = items.filter(item =>
    selfId === undefined || item.authorizer === undefined || item.authorizer === selfId || item.owner === selfId)
  const [scope, setScope] = useState<Scope | null>(null)
  const active: Scope = scope ?? (mine.length > 0 || items.length === 0 ? 'mine' : 'all')
  const [filters, setFilters] = useState<Filters>({})
  const [order, setOrder] = useState<ListOrder>('name')
  const [group, setGroup] = useState<ListGroup>('team')
  const [closed, setClosed] = useState<readonly string[]>([])
  const [showOff, setShowOff] = useState(true)
  const root = useRef<HTMLDivElement>(null)
  const filterBox = useRef<HTMLSpanElement>(null)
  const inScope = active === 'mine' ? mine : items
  const rows = visibleRules(inScope, { filters, order, showOff, query }, now)

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'f' && event.key !== '/') return
      if (event.metaKey || event.ctrlKey || event.altKey || isComposingKey(event)) return
      if (document.querySelector('[role="dialog"], [role="menu"]') !== null) return
      const el = event.target as HTMLElement | null
      if (el !== null && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      event.preventDefault()
      if (event.key === 'f') filterBox.current?.querySelector('button')?.click()
      else root.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])

  const valueLabel = (filter: FilterName, value: string): string => {
    if (filter === 'team') return value === '' ? t('au.noTeam') : value
    if (filter === 'owner') return nameOf(people, names, value)
    if (filter === 'starts') return t(`au.starts.${value as ReturnType<typeof factsOf>['starts']}`)
    if (filter === 'last') return t(`au.last.${value as 'ok' | 'failed' | 'never'}`)
    return t(value === '0' ? 'au.runs.zero' : value === '1-9' ? 'au.runs.few' : 'au.runs.many')
  }
  const valuesOf = (filter: FilterName): readonly string[] => {
    if (filter === 'last') return ['ok', 'failed', 'never']
    if (filter === 'runs') return ['0', '1-9', '10+']
    return [...new Set(inScope.map(item => filterValueOf(factsOf(item, now), filter)))]
  }
  const toggleFilter = (filter: FilterName, value: string): void => {
    setFilters((current) => {
      if (current[filter] !== value) return { ...current, [filter]: value }
      const { [filter]: _off, ...rest } = current
      return rest
    })
  }
  const groupLabel = (item: AutomationItem): string => {
    if (group === 'team') return item.team ?? t('au.thisSpace')
    if (group === 'owner') return nameOf(people, names, item.owner)
    if (group === 'starts') return t(`au.starts.${factsOf(item, now).starts}`)
    return t(item.on ? 'au.on' : 'au.off')
  }
  const groups: readonly { readonly label: string; readonly rows: readonly AutomationItem[] }[] = group === 'none'
    ? [{ label: '', rows }]
    : [...new Set(rows.map(groupLabel))].map(label => ({ label, rows: rows.filter(item => groupLabel(item) === label) }))

  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const titles = [...root.current?.querySelectorAll<HTMLButtonElement>('[data-rule-open]') ?? []]
    const at = titles.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    event.preventDefault()
    titles[Math.min(titles.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  const chosen = FILTERS.filter(filter => filters[filter] !== undefined)
  return (
    <div ref={root} className={css.view}>
      <div className={css.viewBar}>
        <Tabs
          ariaLabel={t('au.tabs')}
          value={active}
          onChange={(id) => { setScope(id === 'mine' ? 'mine' : 'all') }}
          tabs={[{ id: 'mine', label: t('au.myAutomations') }, { id: 'all', label: t('au.all') }]}
        />
        {items.length > 0 && (
          <SearchField
            className={css.search}
            value={query}
            onChange={onQuery}
            ariaLabel={t('search')}
            placeholder={t('au.find')}
            clearLabel={t('clearSearch')}
          />
        )}
        <span className={css.grow} />
        <span ref={filterBox}>
          <Menu
            align="end"
            items={[
              { type: 'label', label: t('au.filterBy') },
              ...FILTERS.map(filter => ({
                type: 'submenu' as const, id: filter, label: t(`au.f.${filter}`),
                items: valuesOf(filter).map(value => ({
                  id: `${filter}:${value}`, label: valueLabel(filter, value),
                  checked: filters[filter] === value, role: 'menuitemradio' as const,
                  onSelect: () => { toggleFilter(filter, value) },
                })),
              })),
            ]}
            trigger={props => (
              <Button {...props} variant="ghost" size="sm" aria-label={t('au.filter')} title={t('au.filter')} icon={<ListFilter size={16} />} />
            )}
          />
        </span>
        <Menu
          align="end"
          items={[
            { type: 'label', label: t('au.orderBy') },
            ...(['name', 'created', 'last', 'runs'] as const).map(id => ({
              id: `order-${id}`, label: t(`au.order.${id}`), checked: order === id,
              role: 'menuitemradio' as const, onSelect: () => { setOrder(id) },
            })),
            { type: 'sep' },
            { type: 'label', label: t('au.groupBy') },
            ...(['team', 'owner', 'starts', 'state', 'none'] as const).map(id => ({
              id: `group-${id}`, label: t(`au.group.${id}`), checked: group === id,
              role: 'menuitemradio' as const, onSelect: () => { setGroup(id) },
            })),
            { type: 'sep' },
            { id: 'show-off', label: t('au.showOff'), checked: showOff, onSelect: () => { setShowOff(!showOff) } },
            ...(readOnly ? [] : [
              { id: 'show-templates', label: t('au.showTemplates'), checked: stripShown, onSelect: () => { onStrip(!stripShown) } },
              { type: 'sep' as const },
              { id: 'pause-all', label: t('pauseAll'), onSelect: () => { commands.setAll(false) } },
              { id: 'resume-all', label: t('resumeAll'), onSelect: () => { commands.setAll(true) } },
            ]),
          ]}
          trigger={props => (
            <Button {...props} variant="ghost" size="sm" aria-label={t('au.display')} title={t('au.display')} icon={<SlidersHorizontal size={16} />} />
          )}
        />
        {onNew !== undefined && items.length > 0 && (
          <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={onNew}>{t('newAutomation')}</Button>
        )}
      </div>
      {chosen.length > 0 && (
        <div className={css.filterRow}>
          {chosen.map((filter) => {
            const name = `${t(`au.f.${filter}`)}: ${valueLabel(filter, filters[filter] ?? '')}`
            return (
              <Chip
                key={filter}
                on
                onX
                removeLabel={t('au.removeFilter', { name })}
                onRemove={() => { toggleFilter(filter, filters[filter] ?? '') }}
              >
                {name}
              </Chip>
            )
          })}
          <Button variant="ghost" size="xs" onClick={() => { setFilters({}) }}>{t('au.clearFilters')}</Button>
        </div>
      )}
      {items.length === 0 ? children : (
        <>
          <OverviewRow items={inScope} t={t} now={now} onOpen={onOpen} />
          {strip}
          {rows.length === 0 ? (
            <div className={css.none}>
              <span>
                {query.trim() !== ''
                  ? t('noAutomationsMatch', { q: query.trim() })
                  : chosen.length > 0 || !showOff
                    ? `${t('au.hiddenCount', { n: inScope.length })} ${t('au.hidden')}`
                    : t('au.nothingMine')}
              </span>
              {(chosen.length > 0 || !showOff) && (
                <Button variant="secondary" size="sm" onClick={() => { setFilters({}); setShowOff(true) }}>
                  {t('au.clearFilters')}
                </Button>
              )}
              {chosen.length === 0 && showOff && query.trim() === '' && onNew !== undefined && (
                <Button variant="secondary" size="sm" onClick={onNew}>{t('newAutomation')}</Button>
              )}
            </div>
          ) : (
            <div role="table" aria-label={t('au.listLabel')} className={css.table} onKeyDown={move}>
              <div role="row" className={css.headRow}>
                <span role="columnheader" aria-sort={order === 'name' ? 'ascending' : order === 'name-desc' ? 'descending' : 'none'}>
                  <button type="button" className={css.sort} onClick={() => { setOrder(order === 'name' ? 'name-desc' : 'name') }}>
                    {t('au.col.name')}
                    {order === 'name-desc'
                      ? <ArrowUp size={12} aria-hidden="true" />
                      : <ArrowDown size={12} aria-hidden="true" data-idle={order !== 'name' || undefined} />}
                  </button>
                </span>
                <span role="columnheader" data-col="starts">{t('au.col.starts')}</span>
                <span role="columnheader" data-col="owner">{t('au.col.owner')}</span>
                <span role="columnheader" data-col="runs">{t('au.col.runs')}</span>
                <span role="columnheader" data-col="last">{t('au.col.last')}</span>
                <span role="columnheader" aria-label={t('moreActions')} />
              </div>
              {groups.map((section) => {
                const open = !closed.includes(section.label)
                return (
                  <div key={section.label} role="rowgroup" aria-label={section.label === '' ? undefined : section.label}>
                    {section.label !== '' && (
                      <div className={css.group}>
                        <button
                          type="button"
                          className={css.groupToggle}
                          aria-expanded={open}
                          onClick={() => {
                            setClosed(open ? [...closed, section.label] : closed.filter(label => label !== section.label))
                          }}
                        >
                          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                          {group === 'team' && <Building2 size={16} aria-hidden="true" />}
                          <span className={css.strong}>{section.label}</span>
                          <span className={css.meta}>{section.rows.length}</span>
                        </button>
                        {onNew !== undefined && (
                          <IconButton icon={Plus} label={t('au.newInGroup', { group: section.label })} onClick={onNew} />
                        )}
                      </div>
                    )}
                    {open && section.rows.map((item) => {
                      const facts = factsOf(item, now)
                      const neverRan = facts.runs30d === 0 && facts.last === undefined && item.history.length === 0
                      const trigger = triggerFormOf(item.triggerSpec, item.cadence)
                      const [Mark, hue] = markOf(trigger.type)
                      const last = lastRunWords(item, t, now)
                      const locked = readOnly || (selfId !== undefined && item.authorizer !== undefined && item.authorizer !== selfId)
                      return (
                        <div
                          key={item.id}
                          role="row"
                          className={css.row}
                          data-off={!item.on || undefined}
                          onClick={(event) => {
                            if (!(event.target as HTMLElement).closest('button, [role="menu"], [role="dialog"]')) onOpen(item.id)
                          }}
                        >
                          <span role="cell" className={css.name}>
                            <IconTile icon={<Mark size={16} />} hue={hue} size={28} />
                            <span className={css.nameText}>
                              <span className={css.titleLine}>
                                <button type="button" data-rule-open className={css.open} onClick={() => { onOpen(item.id) }}>
                                  {item.title}
                                </button>
                                {!item.on && <span className={css.tag}>{t('au.offTag')}</span>}
                              </span>
                              <span className={css.description}>
                                {item.unavailable === undefined ? descriptionOf(item, names) : t('au.unavailable', { reason: item.unavailable })}
                              </span>
                            </span>
                          </span>
                          <span role="cell" data-col="starts" className={css.cell}>
                            <span className={css.trunc}>
                              {item.triggerSpec === undefined ? item.cadence : triggerWords(trigger, names)}
                            </span>
                          </span>
                          <span role="cell" data-col="owner" className={css.cell}>
                            <OwnerCell id={item.owner} people={people} names={names} />
                          </span>
                          <span role="cell" data-col="runs" className={css.runsCell}>
                            {!neverRan && (
                              <>
                                <span className={css.count}>{amount.format(facts.runs30d)}</span>
                                <Spans rule={item} t={t} now={now} />
                              </>
                            )}
                          </span>
                          <span role="cell" data-col="last" className={css.cell} data-tone={last.tone}>
                            {last.tone === 'danger' && <span className={css.dot} data-tone="danger" />}
                            <span className={css.trunc}>{last.text}</span>
                          </span>
                          <span role="cell" className={css.actions}>
                            <IconButton
                              icon={Play}
                              label={t('au.runRow', { name: item.title })}
                              disabled={locked}
                              onClick={() => { commands.runNow(item) }}
                            />
                            <RuleMenu t={t} item={item} readOnly={readOnly} locked={locked} commands={commands} />
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
