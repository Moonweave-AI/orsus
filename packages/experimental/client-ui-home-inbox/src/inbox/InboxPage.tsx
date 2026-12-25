import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import {
  ConfirmDialog, EntityRichText, kit, IconCloseOutlineRegular, IconSearchOutlineRegular,
  IconCheckCheckOutlineRegular, IconListFilterOutlineRegular, IconEllipsisOutlineRegular,
  IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconShieldCheckOutlineRegular, SkeletonRows, Tabs,
  Toast, type TabItem, Button, EmptyState, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { SenderMark } from '../sender.tsx'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import { Reading, personName, type InboxActionHandlers } from './Reading.tsx'
import {
  INBOX_CATEGORIES, INBOX_KINDS, RISK_TONE, agoLabel, categoryLabel, inboxCategoryOf, isAck, isBulkDeny, isInboxItemDone,
  isSnoozed, kindLabel, needsAnswerForm, nextReminder, reminderLabel, riskLabel, riskOf, tabOf,
  type InboxCategory, type InboxItemKind, type InboxLoadState, type InboxOutcome, type InboxSort, type InboxTab, type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link InboxPage}. Every field is data or a callback: the page reads no store and no Context. */
export interface InboxPageProps extends InboxActionHandlers {
  readonly t: InboxTranslate
  /** Active UI locale, for dates. */
  readonly locale?: string | undefined
  /** The member is a viewer of the Space: they read and mark items read, and every other change is off. */
  readonly viewer?: boolean | undefined
  /** Load state of the `inbox` kind. */
  readonly status: InboxLoadState
  /** Items as the viewing member reads them. */
  readonly items: readonly InboxEntity[]
  /** People the items refer to. */
  readonly people: readonly PersonEntity[]
  /** Epoch milliseconds; snoozed items return when it passes their wake time. */
  readonly now: number
  /** Id of the open item, or undefined when the reading pane is closed. */
  readonly selectedId?: string | undefined
  readonly onSelect: (id: string | undefined) => void
  /** Reload after an error. */
  readonly onRetry?: (() => void) | undefined
  /** Open the notification settings; the More menu offers it only when given. */
  readonly onOpenNotifications?: (() => void) | undefined
}

type Refusal = Extract<InboxOutcome, { readonly ok: false }>

const SORT_LABEL = { newest: 'newestFirst', oldest: 'oldestFirst', risk: 'highestRiskFirst' } as const

/** Whether a key event comes from a field the member is typing in. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
}

/** Text of an item the search matches. */
function searchText(item: InboxEntity, people: ReadonlyMap<string, PersonEntity>): string {
  return `${item.title} ${item.body} ${people.get(item.agent)?.name ?? ''} ${item.consequence ?? ''}`.toLowerCase()
}

/** Rank of an item when the riskiest come first. */
function riskRank(item: InboxEntity): number {
  return { high: 0, medium: 1, low: 2 }[riskOf(item) ?? 'low']
}

/** Wraps the first case-insensitive match of `needle` in a mark, or renders rich entity chips when idle. */
function Highlight({ text, needle }: { readonly text: string; readonly needle: string }) {
  if (needle === '') return <EntityRichText text={text} interactive={false} includeShorthand={false} />
  const readable = stripEntityRefLinksToText(text)
  const at = readable.toLowerCase().indexOf(needle)
  if (at < 0) return <EntityRichText text={text} interactive={false} includeShorthand={false} />
  return (
    <>
      {readable.slice(0, at)}
      <mark className={css.mark}>{readable.slice(at, at + needle.length)}</mark>
      {readable.slice(at + needle.length)}
    </>
  )
}


/** One active filter; pressing it removes the filter, and the label alone is its accessible name. */
function FilterChip({ label, onClear }: { readonly label: string; readonly onClear: () => void }) {
  return (
    <Button size="xs" variant="secondary" onClick={onClear}>{label}<IconCloseOutlineRegular size={12} aria-hidden="true" /></Button>
  )
}

/**
 * The Inbox: what waits for the member (Priority), updates to acknowledge (Other), Snoozed, and Done.
 * @param props - data, load state, selection, and the member's action callbacks.
 * @returns the page.
 */
export function InboxPage(props: InboxPageProps) {
  const { t, locale, status, items, people, now, selectedId, onSelect, onRetry, onRead, onSnooze, onDismiss, onDeny } = props
  const viewer = props.viewer === true
  const [tab, setTab] = useState<InboxTab>('prio')
  const [kindFilter, setKindFilter] = useState<InboxItemKind | 'all'>('all')
  const [category, setCategory] = useState<InboxCategory | 'all'>('all')
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [sort, setSort] = useState<InboxSort>('newest')
  const [checked, setChecked] = useState<readonly string[]>([])
  const [confirmDeny, setConfirmDeny] = useState(false)
  const [notice, setNotice] = useState<{ readonly text: string; readonly tone: 'success' | 'danger' }>()
  const needle = query.trim().toLowerCase()
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const byId = useMemo(() => new Map(people.map((person): [string, PersonEntity] => [person.id, person])), [people])
  const tabs = useMemo(() => new Map(items.map(item => [item.id, tabOf(item, now)])), [items, now])
  const list = useMemo(() => {
    const shown = items.filter(item => (needle !== '' || tabs.get(item.id) === tab)
      && (needle === '' || searchText(item, byId).includes(needle))
      && (kindFilter === 'all' || item.kind === kindFilter)
      && (category === 'all' || inboxCategoryOf(item) === category)
      && (!unreadOnly || item.unread))
    return shown.toSorted((a, b) => {
      if (tab === 'done') return (b.decidedAt ?? b.at) - (a.decidedAt ?? a.at)
      if (tab === 'snoozed') return (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)
      if (sort === 'risk') return riskRank(a) - riskRank(b) || b.at - a.at
      return sort === 'oldest' ? a.at - b.at : b.at - a.at
    })
  }, [items, tabs, tab, kindFilter, category, needle, byId, unreadOnly, sort])
  // Other counts only what the member has not read.
  const countTab = (target: InboxTab): number => items.filter(item => tabs.get(item.id) === target && (target !== 'other' || item.unread)).length
  const current = status === 'ready' && selectedId !== undefined ? items.find(item => item.id === selectedId) : undefined
  const index = current === undefined ? -1 : list.findIndex(item => item.id === current.id)

  const report = useCallback((outcomes: readonly InboxOutcome[], success?: string): boolean => {
    const failed = outcomes.find((outcome): outcome is Refusal => !outcome.ok)
    if (failed !== undefined) setNotice({ text: failed.reason || t('couldNotCompleteThisAction'), tone: 'danger' })
    else if (success !== undefined) setNotice({ text: success, tone: 'success' })
    return failed === undefined
  }, [t])

  useEffect(() => {
    if (current !== undefined && current.unread && !isAck(current.kind)) void onRead(current.id, true)
  }, [current?.id])
  useEffect(() => {
    const opened = current === undefined ? undefined : tabs.get(current.id)
    if (needle === '' && (opened === 'prio' || opened === 'other') && opened !== tab) setTab(opened)
  }, [current?.id])

  // Wake deadlines last seen per item: a deadline that has passed means the reminder fired, not a manual wake.
  const asleep = useRef<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    const woken = items.find(item => item.status === 'open' && !isSnoozed(item, now) && (asleep.current.get(item.id) ?? Infinity) <= now)
    asleep.current = new Map(items.flatMap(item => item.status === 'open' && item.snoozedUntil !== undefined && item.snoozedUntil > now
      ? [[item.id, item.snoozedUntil] as const]
      : []))
    if (woken !== undefined) setNotice({ text: t('backInYourInbox', { title: woken.title }), tone: 'success' })
  }, [items, now, t])

  const advance = useCallback((from: string) => {
    const rest = list.filter(item => item.id !== from && tabs.get(item.id) === tab)
    const at = list.findIndex(item => item.id === from)
    onSelect((rest.find(item => list.indexOf(item) > at) ?? rest[rest.length - 1])?.id)
  }, [list, tabs, tab, onSelect])
  const step = useCallback((direction: -1 | 1) => {
    if (current === undefined) {
      const rows = Array.from((listRef.current as HTMLDivElement).querySelectorAll<HTMLElement>('[data-row] [role=listitem]'))
      const at = rows.findIndex(row => row === document.activeElement)
      rows[Math.min(rows.length - 1, Math.max(0, at + direction))]?.focus()
      return
    }
    const next = list[Math.min(list.length - 1, Math.max(0, index + direction))]
    if (next !== undefined) onSelect(next.id)
  }, [current, list, index, onSelect])

  const live = useRef({ current, tab, step, advance, now, report, viewer })
  live.current = { current, tab, step, advance, now, report, viewer }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event) || document.querySelector('[role=menu],[aria-modal=true]') !== null) return
      if (event.key === 'Escape') {
        if (isTyping(event.target)) (event.target as HTMLElement).blur()
        return
      }
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      const open = live.current.current
      const key = event.key.toLowerCase()
      if (event.key === '/') { event.preventDefault(); searchRef.current?.focus() }
      else if (key === 'j' || event.key === 'ArrowDown') { event.preventDefault(); live.current.step(1) }
      else if (key === 'k' || event.key === 'ArrowUp') { event.preventDefault(); live.current.step(-1) }
      else if (open === undefined) return
      else if (key === 'x') {
        event.preventDefault()
        setChecked(prev => prev.includes(open.id) ? prev.filter(other => other !== open.id) : [...prev, open.id])
      }
      else if (key === 'u') void onRead(open.id, open.unread)
      else if (live.current.viewer) return
      else if (key === 'h' && open.status === 'open' && open.kind !== 'approval') {
        event.preventDefault()
        const snoozed = isSnoozed(open, live.current.now)
        void onSnooze(open.id, nextReminder(live.current.now))
        if (!snoozed) live.current.advance(open.id)
      }
      else if (key === 'e' && isAck(open.kind) && !isInboxItemDone(open)) {
        event.preventDefault()
        void onDismiss(open.id).then((outcome) => { live.current.report([outcome]) })
        live.current.advance(open.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onRead, onSnooze, onDismiss])

  const toggle = (id: string): void => { setChecked(prev => prev.includes(id) ? prev.filter(other => other !== id) : [...prev, id]) }
  const selected = checked.map(id => items.find(item => item.id === id)).filter((item): item is InboxEntity => item !== undefined)
  const denyTargets = selected.filter(item => isBulkDeny(item.kind) && item.status === 'open')
  const batch = (actions: readonly Promise<InboxOutcome>[], success?: string): void => {
    void Promise.all(actions).then((outcomes) => { if (report(outcomes, success)) setChecked([]) })
  }
  const markDone = (): void => {
    const ready = selected.filter(item => isAck(item.kind) && !isInboxItemDone(item))
    const rest = selected.length - ready.length
    batch(ready.map(item => onDismiss(item.id)), rest > 0
      ? t('markedNDoneNeedYou', { done: ready.length, rest })
      : t('markedNDone', { done: ready.length }))
  }
  const waiting = countTab('prio')
  const filterItems: kit.MenuEntry[] = [
    { type: 'label', label: t('filterByType') },
    { id: 'kind-all', label: t('all'), checked: kindFilter === 'all', role: 'menuitemradio', onSelect: () => { setKindFilter('all') } },
    ...INBOX_KINDS.map((kind): kit.MenuEntry => ({
      id: `kind-${kind}`, label: kindLabel(kind, t), checked: kindFilter === kind, role: 'menuitemradio', onSelect: () => { setKindFilter(kind) },
    })),
    { type: 'sep' },
    { type: 'label', label: t('sort') },
    ...(['newest', 'oldest', 'risk'] as const).map((candidate): kit.MenuEntry => ({
      id: `sort-${candidate}`, label: t(SORT_LABEL[candidate]), checked: sort === candidate, role: 'menuitemradio', onSelect: () => { setSort(candidate) },
    })),
    { type: 'sep' },
    { id: 'unread', label: t('unreadOnly'), checked: unreadOnly, onSelect: () => { setUnreadOnly(!unreadOnly) } },
  ]
  const moreItems: kit.MenuEntry[] = [
    ...props.onOpenAgentSettings === undefined
      ? []
      : [{ id: 'allowances', label: t('agentAllowances'), icon: IconShieldCheckOutlineRegular, onSelect: props.onOpenAgentSettings }],
    {
      id: 'all-done', label: t('markAllDone'), disabled: viewer,
      onSelect: () => { batch(items.filter(item => isAck(item.kind) && !isInboxItemDone(item)).map(item => onDismiss(item.id))) },
    },
    ...props.onOpenNotifications === undefined ? [] : [{ id: 'notifications', label: t('notificationSettings'), onSelect: props.onOpenNotifications }],
    {
      type: 'submenu', id: 'area', label: t('filterByCategory'), items: [
        { id: 'area-all', label: t('all'), checked: category === 'all', role: 'menuitemradio', onSelect: () => { setCategory('all') } },
        ...INBOX_CATEGORIES.map((candidate): kit.MenuEntry => ({
          id: `area-${candidate}`, label: categoryLabel(candidate, t), checked: category === candidate, role: 'menuitemradio', onSelect: () => { setCategory(candidate) },
        })),
      ],
    },
  ]
  const filtered = kindFilter !== 'all' || category !== 'all' || unreadOnly
  const clearFilters = (): void => { setKindFilter('all'); setCategory('all'); setUnreadOnly(false) }
  const empty = (): React.JSX.Element => {
    if (needle !== '') {
      return <EmptyState illustration="search-none" title={t('noResultsFor', { query: query.trim() })}
        body={t('tryAnotherWordOrSearch')}
        action={<Button variant="secondary" size="md" onClick={() => { setQuery('') }}>{t('clearSearch')}</Button>} />
    }
    if (items.length === 0 && tab === 'prio') {
      return <EmptyState illustration="inbox-zero" title={t('inboxZero')} body={t('approvalsAndQuestionsThatNeed')} />
    }
    if (filtered && items.length > 0 && tab !== 'snoozed' && tab !== 'done') {
      const hidden = countTab(tab)
      return <EmptyState illustration="search-none" title={t('nothingMatchesTheFilter')}
        {...hidden > 0
          ? {
            filtered: {
              count: t(hidden === 1 ? 'hiddenItems.one' : 'hiddenItems', { n: hidden }), text: t('hiddenByFilter'),
              action: t('clearFilter'), onAction: clearFilters,
            },
          }
          : { action: <Button variant="secondary" size="md" onClick={clearFilters}>{t('clearFilter')}</Button> }} />
    }
    switch (tab) {
      case 'snoozed': return <EmptyState illustration="calendar" title={t('nothingInLater')} body={t('itemsPutOffWaitHere')}
        hint={viewer ? undefined : t('useTheClockToBe')} />
      case 'done': return <EmptyState illustration="history" title={t('nothingHandledYet')} body={t('handledItemsStayHere')} />
      case 'prio': return <EmptyState illustration="inbox-zero" title={t('nothingNeedsYou')} body={t('newRequestsLandHereFirst')} />
      case 'other': return <EmptyState illustration="signals" title={t('noOtherUpdates')} body={t('finishedWorkAndMentionsShow')} />
    }
  }
  const tabItem = (id: InboxTab, label: string): TabItem => {
    const count = countTab(id)
    return count > 0 ? { id, label, count } : { id, label }
  }
  const tabItems = [
    tabItem('prio', t('needsYou')), tabItem('other', t('updates')), tabItem('snoozed', t('later')), tabItem('done', t('done')),
  ]
  const optionEntries: kit.MenuEntry[] = viewer || current === undefined || current.status !== 'open' || current.kind !== 'question'
    || needsAnswerForm(current.questions)
    ? []
    : current.questions.flatMap(question => question.options.map((option): kit.MenuEntry => ({
      id: `option-${question.id}-${option.label}`,
      label: t('answerWith', { option: option.label }),
      onSelect: () => {
        void props.onAnswer(current.id, { choice: option.label }).then((outcome) => { if (report([outcome])) advance(current.id) })
      },
    })))

  return (
    <div className={css.root} data-state={status}>
      <header className={css.pageBar} data-window-drag>
        <div className={css.barTitle}>
          <h1 className={css.heading}>{t('inbox')}</h1>
          <span className={css.headingSub}>{waiting > 0 ? t('waitingOnYou', { waiting }) : t('nothingWaiting')}</span>
        </div>
        <kit.Menu width={232} align="end" label={t('filterAndSort')} items={filterItems}
          trigger={menu => <kit.IconButton ref={menu.ref} icon={IconListFilterOutlineRegular} label={t('filterAndSort')}
            pressed={filtered || sort !== 'newest'} onClick={menu.onClick} />} />
        <kit.IconButton icon={IconCheckCheckOutlineRegular} label={t('markAllRead')}
          onClick={() => { batch(items.filter(item => item.unread).map(item => onRead(item.id, true)), t('allMarkedRead')) }} />
        <kit.Menu width={232} align="end" label={t('more')} items={moreItems}
          trigger={menu => <kit.IconButton ref={menu.ref} icon={IconEllipsisOutlineRegular} label={t('more')} onClick={menu.onClick} />} />
      </header>
      <div className={css.split}>
        <div className={css.main}>
          <section className={css.list} aria-label={t('inboxList')}>
            <div className={css.head}>
              <Tabs ariaLabel={t('inboxList')} tabs={tabItems} value={tab} onChange={(id) => { setTab(id as InboxTab); setChecked([]) }} />
            </div>
            <div className={css.searchRow}>
              <div className={css.search}>
                <IconSearchOutlineRegular size={14} />
                <input ref={searchRef} value={query} placeholder={t('searchInbox')} aria-label={t('searchInbox')}
                  onChange={(event) => { setQuery(event.target.value) }}
                  onKeyDown={(event) => {
                    if (isComposingKey(event)) return
                    if (event.key === 'Escape') { event.preventDefault(); if (query === '') searchRef.current?.blur(); else setQuery('') }
                    else if (event.key === 'ArrowDown') { event.preventDefault(); step(1) }
                    else if (event.key === 'ArrowUp') { event.preventDefault(); step(-1) }
                    else if (event.key === 'Enter') { event.preventDefault(); searchRef.current?.blur(); if (list[0] !== undefined) onSelect(list[0].id) }
                  }} />
                {query !== ''
                  ? (
                    <kit.IconButton icon={IconCloseOutlineRegular} label={t('clearSearch')} size="xs"
                      onClick={() => { setQuery(''); searchRef.current?.focus() }} />
                  )
                  : <span className={css.kbd} aria-hidden="true">/</span>}
              </div>
              {status === 'ready' && list.length > 1 && checked.length === 0 && tab !== 'done' && (
                <Button size="sm" variant="ghost" onClick={() => { setChecked(list.map(item => item.id)) }}>{t('selectAllN', { n: list.length })}</Button>
              )}
            </div>
            {needle !== '' && status === 'ready' && list.length > 0 && (
              <div className={css.count} aria-live="polite">{t(list.length === 1 ? 'results.one' : 'results', { length: list.length })}</div>
            )}
            {checked.length > 0 && (
              <div className={css.bulk} role="toolbar" aria-label={t('bulkActions')}>
                <span className={css.bulkCount}>{t('nSelected', { n: checked.length })}</span><span className={css.grow} />
                <Button size="xs" variant="secondary" onClick={() => { batch(selected.map(item => onRead(item.id, true))) }}>{t('markRead')}</Button>
                {!viewer && tab !== 'done' && tab !== 'snoozed' && (
                  <>
                    <Button size="xs" variant="secondary" onClick={markDone}>{t('markDone')}</Button>
                    <Button size="xs" variant="secondary" disabled={denyTargets.length === 0} onClick={() => { setConfirmDeny(true) }}>{t('deny')}</Button>
                  </>
                )}
                {!viewer && tab === 'snoozed' && (
                  <Button size="xs" variant="secondary" onClick={() => { batch(selected.map(item => onSnooze(item.id, null))) }}>{t('wakeNow')}</Button>
                )}
                <Button size="xs" variant="ghost" onClick={() => { setChecked([]) }}>{t('clear')}</Button>
              </div>
            )}
            {filtered && (
              <div className={css.toolrow}>
                {kindFilter !== 'all' && <FilterChip label={kindLabel(kindFilter, t)} onClear={() => { setKindFilter('all') }} />}
                {category !== 'all' && <FilterChip label={categoryLabel(category, t)} onClear={() => { setCategory('all') }} />}
                {unreadOnly && <FilterChip label={t('unread')} onClear={() => { setUnreadOnly(false) }} />}
              </div>
            )}
            <div className={css.scroll} ref={listRef}>
              {status === 'loading' && <SkeletonRows rows={5} avatar label={t('loadingTheInbox')} />}
              {status === 'error' && (
                <kit.ErrorState illustration="offline" title={t('couldNotLoadTheInbox')}
                  desc={t('checkTheConnectionAndTry')}
                  {...(onRetry === undefined ? {} : { onRetry })} retryLabel={t('retry')} />
              )}
              {status === 'ready' && list.length === 0 && empty()}
              {status === 'ready' && list.map((item) => {
                const agent = byId.get(item.agent)
                const risk = riskOf(item)
                const decider = item.decidedBy === undefined ? undefined : personName(byId, item.decidedBy, t)
                const snoozed = item.status === 'open' && isSnoozed(item, now)
                return (
                  <div key={item.id} data-row={item.id}>
                    <kit.ListRow selected={current?.id === item.id} unread={item.unread} onClick={() => { onSelect(item.id) }}
                      check={{ checked: checked.includes(item.id), anyChecked: checked.length > 0, onChange: () => { toggle(item.id) }, label: t('select') }}
                      leading={<SenderMark id={agent?.id ?? item.agent} kind={agent?.kind ?? 'agent'} name={agent?.name ?? '?'} size={28} />}
                      title={<Highlight text={item.title} needle={needle} />}
                      subtitle={`${personName(byId, item.agent, t)} · ${kindLabel(item.kind, t)}`}
                      meta={<span data-inbox-meta="">{snoozed && item.snoozedUntil !== undefined ? reminderLabel(item.snoozedUntil, locale) : agoLabel(item.at, now, t)}</span>}
                      badges={
                        <span data-inbox-badges="">
                          {item.status === 'open' && risk !== undefined && risk !== 'low' && <span className={css.st} data-v={RISK_TONE[risk]}>{riskLabel(risk, t)}</span>}
                          {item.kind === 'failure' && item.status === 'open' && <span className={css.st} data-v="danger">{t('failed')}</span>}
                          {item.status === 'withdrawn' && <span className={css.st} data-plain="true">{t('withdrawn')}</span>}
                          {(item.status === 'allowed' || item.status === 'denied') && (
                            <span className={css.st} data-plain="true">
                              {item.status === 'allowed' ? t('allowed') : t('denied')}{decider === undefined ? '' : ` · ${decider}`}
                            </span>
                          )}
                          {snoozed && <span className={css.st} data-plain="true">{t('later')}</span>}
                        </span>
                      } />
                  </div>
                )
              })}
            </div>
          </section>
        </div>
        <kit.OverlayPanel open={current !== undefined} onClose={() => { onSelect(undefined) }} dockKey="inbox" width={560} label={t('readingPane')}>
          {current !== undefined && (
            <kit.PeekFrame
              variant="panel"
              title={t('details')}
              items={optionEntries}
              onClose={() => { onSelect(undefined) }}
              actions={(
                <>
                  <span className={css.peekActions}>
                    {index >= 0 && list.length > 1 && <span className={css.caption}>{index + 1} / {list.length}</span>}
                    <Button size="xs" variant="ghost" onClick={() => { void onRead(current.id, current.unread).then((outcome) => { report([outcome]) }) }}>
                      {current.unread ? t('markRead') : t('markUnread')}
                    </Button>
                  </span>
                  <kit.IconButton icon={IconChevronUpOutlineRegular} label={t('previousItem')} kbd="K" onClick={() => { step(-1) }} />
                  <kit.IconButton icon={IconChevronDownOutlineRegular} label={t('nextItem')} kbd="J" onClick={() => { step(1) }} />
                </>
              )}
            >
              <div className={css.peekShell}>
                <div className={css.pane}>
                  <Reading key={current.id} item={current} people={byId} now={now} t={t} locked={viewer}
                    onAllow={props.onAllow} onDeny={onDeny} onAnswer={props.onAnswer} onRead={onRead} onSnooze={onSnooze}
                    onDismiss={onDismiss} onRestore={props.onRestore} onOpenSource={props.onOpenSource}
                    onOpenAgentSettings={props.onOpenAgentSettings} history={props.history} titleOf={props.titleOf} cards={props.cards}
                    allowances={props.allowances} onRevokeAllowance={props.onRevokeAllowance}
                    onRunAgain={props.onRunAgain}
                    onDone={() => {
                      // A write can land after the reader has moved to another list; their place there stays.
                      if (live.current.tab === tab) advance(current.id)
                    }} />
                </div>
              </div>
            </kit.PeekFrame>
          )}
        </kit.OverlayPanel>
      </div>
      {confirmDeny && (
        <ConfirmDialog title={t(denyTargets.length === 1 ? 'denyNRequests.one' : 'denyNRequests', { n: denyTargets.length })}
          confirmLabel={t('deny')} cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setConfirmDeny(false) }}
          onConfirm={() => {
            setConfirmDeny(false)
            void Promise.all(denyTargets.map(item => onDeny(item.id))).then((outcomes) => {
              const denied = outcomes.filter(outcome => outcome.ok).length
              const rest = outcomes.length - denied
              if (denied > 0 && rest > 0) setNotice({ text: t('deniedPartly', { n: denied, rest }), tone: 'danger' })
              else if (!report(outcomes, t('deniedN', { n: denied }))) return
              setChecked([])
            })
          }}>
          <p>{t('agentsAreToldNo')}</p>
          <ul className={css.confirmList}>{denyTargets.map(item => <li key={item.id}>{stripEntityRefLinksToText(item.title)}</li>)}</ul>
        </ConfirmDialog>
      )}
      {notice !== undefined && (
        <Toast key={notice.text} text={notice.text} {...(notice.tone === 'success' ? { tone: 'success' as const } : {})}
          onDone={() => { setNotice(undefined) }} />
      )}
    </div>
  )
}
