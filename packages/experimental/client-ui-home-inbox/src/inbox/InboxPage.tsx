import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { stripEntityRefLinksToText } from '@moonweaveai/orsus-entity-ref/types'
import {
  EntityRichText, kit, IconCheckOutlineRegular, IconAlarmClockOutlineRegular, IconCloseOutlineRegular, IconInboxOutlineRegular,
  IconSearchOutlineRegular, IconChecklistOutlineRegular, IconCheckCheckOutlineRegular, IconFilterOutlineRegular,
  IconEllipsisOutlineRegular,
  SkeletonRows, Tabs, type TabItem, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import type { ApprovalCards } from './approval-cards.ts'
import { Reading, personName, type InboxActionHandlers } from './Reading.tsx'
import {
  INBOX_CATEGORIES, agoLabel, categoryLabel, inboxCategoryOf, isAck, isInboxItemDone, isSnoozed, isWorkspaceInboxItem,
  kindLabel, snoozePresets, tabOf, type InboxCategory, type InboxLoadState, type InboxOutcome, type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'

/** Status view tabs of the clean-sheet domain Inbox. */
type InboxStatusTab = 'open' | 'later' | 'done'

/** Props of {@link InboxPage}. Every field is data or a callback: the page reads no store and no Context. */
export interface InboxPageProps extends InboxActionHandlers {
  readonly t: InboxTranslate
  /** Load state of the `inbox` kind. */
  readonly status: InboxLoadState
  /** Items as the viewing member reads them. */
  readonly items: readonly InboxEntity[]
  /** People the items refer to. */
  readonly people: readonly PersonEntity[]
  /** Epoch milliseconds; Later items return when it passes their wake time. */
  readonly now: number
  /** Id of the open item, or undefined when the reading pane is closed. */
  readonly selectedId?: string | undefined
  readonly onSelect: (id: string | undefined) => void
  /** Reload after an error. */
  readonly onRetry?: (() => void) | undefined
  /** Deprecated legacy prop retained for API compatibility; Inbox no longer exposes agent permission settings. */
  readonly onOpenAllowances?: (() => void) | undefined
  /** Open the notification settings; the More menu offers it only when given. */
  readonly onOpenNotifications?: (() => void) | undefined
  /** Deprecated legacy prop retained for API compatibility; runtime permission cards live only inside conversations. */
  readonly cards?: ApprovalCards | undefined
}

/** Whether a key event comes from a field the member is typing in. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
}

/** Text of an item the search matches. */
function searchText(item: InboxEntity, people: ReadonlyMap<string, PersonEntity>): string {
  return `${item.title} ${item.body} ${people.get(item.agent)?.name ?? ''} ${item.consequence ?? ''}`.toLowerCase()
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

function statusTabOf(item: InboxEntity, now: number): InboxStatusTab {
  const legacy = tabOf(item, now)
  if (legacy === 'done') return 'done'
  if (legacy === 'later') return 'later'
  return 'open'
}

/**
 * The workspace Inbox: collects updates and actionable items exclusively across Tasks, Projects, Calendar, and Goals.
 * Runtime permission approvals belong strictly inside their active conversation window and never appear here.
 * @param props - data, load state, selection, and the member's action callbacks.
 * @returns the page.
 */
export function InboxPage(props: InboxPageProps) {
  const { t, status, items, people, now, selectedId, onSelect, onRetry, onRead } = props
  const [tab, setTab] = useState<InboxStatusTab>('open')
  const [category, setCategory] = useState<InboxCategory | 'all'>('all')
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest')
  const [checked, setChecked] = useState<readonly string[]>([])
  const [notice, setNotice] = useState<string>()
  const needle = query.trim().toLowerCase()
  const searchRef = useRef<HTMLInputElement>(null)
  const byId = useMemo(() => new Map(people.map((person): [string, PersonEntity] => [person.id, person])), [people])
  const domainItems = useMemo(() => items.filter(isWorkspaceInboxItem), [items])
  const tabs = useMemo(() => new Map(domainItems.map(item => [item.id, statusTabOf(item, now)])), [domainItems, now])
  const list = useMemo(() => {
    const shown = domainItems.filter(item => (needle !== '' || tabs.get(item.id) === tab)
      && (needle === '' || searchText(item, byId).includes(needle))
      && (category === 'all' || inboxCategoryOf(item) === category)
      && (!unreadOnly || item.unread))
    return [...shown].sort((a, b) => {
      if (tab === 'done') return (b.decidedAt ?? b.at) - (a.decidedAt ?? a.at)
      if (tab === 'later') return (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)
      return sort === 'oldest' ? a.at - b.at : b.at - a.at
    })
  }, [domainItems, tabs, tab, category, needle, byId, unreadOnly, sort])
  const countTab = (target: InboxStatusTab): number => domainItems.filter(item => tabs.get(item.id) === target).length
  const countCategory = (target: InboxCategory | 'all'): number => domainItems.filter(
    item => tabs.get(item.id) === tab && (target === 'all' || inboxCategoryOf(item) === target),
  ).length
  const current = status === 'ready' && selectedId !== undefined ? domainItems.find(item => item.id === selectedId) : undefined
  const index = current === undefined ? -1 : list.findIndex(item => item.id === current.id)

  const settleItem = useCallback((item: InboxEntity): Promise<InboxOutcome> => {
    if (isAck(item.kind) || item.kind === 'failure') return Promise.resolve(props.onDismiss(item.id))
    if (item.kind === 'decision' || item.kind === 'review') return Promise.resolve(props.onAnswer(item.id, { choice: 'approved' }))
    return Promise.resolve({ ok: false, reason: t('couldNotCompleteThisAction') })
  }, [props.onDismiss, props.onAnswer, t])

  const prevSelectedTabRef = useRef<{ readonly id: string; readonly tab: InboxStatusTab } | undefined>(undefined)
  useEffect(() => {
    if (current !== undefined && current.unread && !isAck(current.kind)) void onRead(current.id, true)
  }, [current?.id])
  useEffect(() => {
    const opened = current === undefined ? undefined : tabs.get(current.id)
    if (opened !== undefined && opened !== tab && needle === '' && opened === 'open') setTab(opened)
  }, [current?.id])
  useEffect(() => {
    if (current === undefined || needle !== '') {
      prevSelectedTabRef.current = undefined
      return
    }
    const currentTab = tabs.get(current.id)
    const prev = prevSelectedTabRef.current
    if (prev !== undefined && prev.id === current.id && prev.tab === tab && currentTab !== undefined && currentTab !== tab) {
      prevSelectedTabRef.current = undefined
      onSelect(list[0]?.id)
      return
    }
    prevSelectedTabRef.current = currentTab === undefined ? undefined : { id: current.id, tab: currentTab }
  }, [current, tabs, tab, needle, list, onSelect])

  const advance = useCallback((from: string) => {
    const rest = list.filter(item => item.id !== from)
    const after = list.findIndex(item => item.id === from)
    onSelect((rest.find(item => list.indexOf(item) > after) ?? rest[rest.length - 1])?.id)
  }, [list, onSelect])
  const step = useCallback((direction: -1 | 1) => {
    const next = list[Math.min(list.length - 1, Math.max(0, index + direction))]
    if (next !== undefined) onSelect(next.id)
  }, [list, index, onSelect])
  const live = useRef({ current, step, advance, now, t, settleItem })
  live.current = { current, step, advance, now, t, settleItem }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      const open = live.current.current
      const key = event.key.toLowerCase()
      if (event.key === '/') { event.preventDefault(); searchRef.current?.focus() }
      else if (key === 'j' || event.key === 'ArrowDown') { event.preventDefault(); live.current.step(1) }
      else if (key === 'k' || event.key === 'ArrowUp') { event.preventDefault(); live.current.step(-1) }
      else if (open !== undefined && key === 'x') {
        event.preventDefault()
        setChecked(prev => prev.includes(open.id) ? prev.filter(other => other !== open.id) : [...prev, open.id])
      }
      else if (open !== undefined && key === 'h' && open.status === 'open' && !isSnoozed(open, live.current.now)) {
        event.preventDefault()
        const firstPreset = snoozePresets(live.current.now, live.current.t)[0]
        if (firstPreset !== undefined) {
          void props.onSnooze(open.id, firstPreset.until)
          live.current.advance(open.id)
        }
      }
      else if (open !== undefined && key === 'u') void props.onRead(open.id, open.unread)
      else if (open !== undefined && key === 'e' && !isInboxItemDone(open)) {
        void live.current.settleItem(open)
        live.current.advance(open.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [props.onRead, props.onSnooze])

  const toggle = (id: string): void => { setChecked(prev => prev.includes(id) ? prev.filter(other => other !== id) : [...prev, id]) }
  const selected = checked.map(id => domainItems.find(item => item.id === id)).filter((item): item is InboxEntity => item !== undefined)
  const settleBatch = (targets: readonly InboxEntity[]): void => {
    const ready = targets.filter(item => !isInboxItemDone(item))
    const remaining = targets.length - ready.length
    if (ready.length === 0) {
      setNotice(remaining > 0 ? t('markedNDoneNeedYou', { done: 0, rest: remaining }) : t('markedNDone', { done: 0 }))
      setChecked([])
      return
    }
    void Promise.all(ready.map(item => settleItem(item))).then((outcomes) => {
      const succeeded = outcomes.filter(res => res.ok).length
      const failed = outcomes.find((res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok)
      if (failed !== undefined) {
        setNotice(failed.reason || t('couldNotCompleteThisAction'))
        return
      }
      if (selectedId !== undefined && ready.some(item => item.id === selectedId)) onSelect(undefined)
      setNotice(remaining > 0
        ? t('markedNDoneNeedYou', { done: succeeded, rest: remaining })
        : t('markedNDone', { done: succeeded }))
      setChecked([])
    })
  }
  const markDone = (): void => { settleBatch(selected) }
  const waiting = countTab('open')
  const filterItems: kit.MenuEntry[] = [
    { type: 'label', label: t('filterByCategory') },
    { id: 'cat-all', label: t('all'), checked: category === 'all', onSelect: () => { setCategory('all') } },
    ...INBOX_CATEGORIES.map((candidate): kit.MenuEntry => ({
      id: `cat-${candidate}`, label: categoryLabel(candidate, t), checked: category === candidate, onSelect: () => { setCategory(candidate) },
    })),
    { type: 'sep' },
    { type: 'label', label: t('sort') },
    ...(['newest', 'oldest'] as const).map((candidate): kit.MenuEntry => ({
      id: `sort-${candidate}`, checked: sort === candidate, onSelect: () => { setSort(candidate) },
      label: candidate === 'newest' ? t('newestFirst') : t('oldestFirst'),
    })),
    { type: 'sep' },
    { id: 'unread', label: t('unreadOnly'), checked: unreadOnly, onSelect: () => { setUnreadOnly(!unreadOnly) } },
  ]
  const moreItems: kit.MenuEntry[] = [
    ...props.onOpenNotifications === undefined ? [] : [{ id: 'notifications', label: t('notificationSettings'), onSelect: props.onOpenNotifications }],
  ]
  const empty = (): React.JSX.Element => {
    if (needle !== '') {
      return <EmptyState icon={<IconSearchOutlineRegular size={20} />} title={t('noResultsFor', { query: query.trim() })}
        body={t('tryAnotherWordOrSearch')}
        action={<Button variant="secondary" size="sm" onClick={() => { setQuery('') }}>{t('clearSearch')}</Button>} />
    }
    if (category !== 'all' || unreadOnly) {
      return <EmptyState icon={<IconChecklistOutlineRegular size={20} />} title={t('nothingMatchesTheFilter')}
        body={t('clearTheFilterToSee')}
        action={<Button variant="secondary" size="sm" onClick={() => { setCategory('all'); setUnreadOnly(false) }}>{t('clearFilter')}</Button>} />
    }
    switch (tab) {
      case 'later': return <EmptyState icon={<IconAlarmClockOutlineRegular size={20} />} title={t('nothingInLater')}
        body={t('useTheClockToBe')} />
      case 'done': return <EmptyState icon={<IconCheckOutlineRegular size={20} />} title={t('nothingHandledYet')}
        body={t('handledItemsStayHere')} />
      case 'open': return <EmptyState icon={<IconInboxOutlineRegular size={20} />} title={t('nothingNeedsYou')}
        body={t('approvalsAndQuestionsThatNeed')} />
    }
  }
  const tabItem = (id: InboxStatusTab, label: string, showCount = true): TabItem => {
    const n = showCount ? countTab(id) : 0
    return n > 0 ? { id, label, count: n } : { id, label }
  }
  const tabItems = [
    tabItem('open', t('inboxOpenTab')), tabItem('later', t('later')), tabItem('done', t('done')),
  ]

  return (
    <div className={css.root} data-state={status}>
      <div className={css.main}><kit.PageFrame width="read" style={{ height: '100%', boxSizing: 'border-box' }}>
        <section className={css.list} aria-label={t('inboxList')}>
          <div className={css.head}>
            <div className={css.headRow}>
              <h1 className={css.heading}>{t('inbox')}</h1>
              <kit.Menu width={232} align="end" label={t('filterAndSort')} items={filterItems}
                trigger={menu => <kit.IconButton ref={menu.ref} icon={IconFilterOutlineRegular} label={t('filterAndSort')}
                  pressed={category !== 'all' || sort !== 'newest' || unreadOnly} onClick={menu.onClick} />} />
              {tab === 'open'
                ? (
                  <kit.IconButton icon={IconCheckCheckOutlineRegular} label={t('markAllDone')} disabled={list.length === 0}
                    onClick={() => { settleBatch(list) }} />
                )
                : (
                  <kit.IconButton icon={IconCheckCheckOutlineRegular} label={t('markAllRead')}
                    onClick={() => {
                      const unread = domainItems.filter(item => item.unread)
                      void Promise.all(unread.map(item => Promise.resolve(onRead(item.id, true)))).then((outcomes) => {
                        const failed = outcomes.find(
                          (res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok,
                        )
                        if (failed !== undefined) setNotice(failed.reason || t('couldNotCompleteThisAction'))
                      })
                    }} />
                )}
              {moreItems.length > 0 && (
                <kit.Menu width={232} align="end" label={t('more')} items={moreItems}
                  trigger={menu => <kit.IconButton ref={menu.ref} icon={IconEllipsisOutlineRegular} label={t('more')} onClick={menu.onClick} />} />
              )}
            </div>
            <p className={css.sub}>{waiting > 0 ? t('waitingOnYou', { waiting }) : t('inboxScopeHint')}</p>
            <Tabs ariaLabel={t('inboxList')} tabs={tabItems} value={tab} onChange={(id) => { setTab(id as InboxStatusTab); setChecked([]) }} />
            <div className={css.catBar} role="group" aria-label={t('filterByCategory')}>
              <button
                type="button"
                className={css.catPill}
                aria-pressed={category === 'all'}
                data-inbox-category="all"
                onClick={() => { setCategory('all'); setChecked([]) }}
              >
                <span>{t('all')}</span>
                {countCategory('all') > 0 && <span className={css.catPillCount}>{countCategory('all')}</span>}
              </button>
              {INBOX_CATEGORIES.map((candidate) => {
                const n = countCategory(candidate)
                return (
                  <button
                    key={candidate}
                    type="button"
                    className={css.catPill}
                    aria-pressed={category === candidate}
                    data-inbox-category={candidate}
                    onClick={() => { setCategory(candidate); setChecked([]) }}
                  >
                    <span>{categoryLabel(candidate, t)}</span>
                    {n > 0 && <span className={css.catPillCount}>{n}</span>}
                  </button>
                )
              })}
            </div>
          </div>
          <div className={css.search}>
            <IconSearchOutlineRegular size={14} />
            <input ref={searchRef} value={query} placeholder={t('searchInbox')} aria-label={t('searchInbox')}
              onChange={(event) => { setQuery(event.target.value) }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { event.preventDefault(); if (query === '') searchRef.current?.blur(); else setQuery('') }
                else if (event.key === 'ArrowDown') { event.preventDefault(); step(1) }
                else if (event.key === 'ArrowUp') { event.preventDefault(); step(-1) }
                // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
                else if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); searchRef.current?.blur(); if (list[0] !== undefined) onSelect(list[0].id) }
              }} />
            {query !== ''
              ? (
                <kit.IconButton icon={IconCloseOutlineRegular} label={t('clearSearch')} size="xs"
                  onClick={() => { setQuery(''); searchRef.current?.focus() }} />
              )
              : <span className={css.kbd} aria-hidden="true">/</span>}
          </div>
          {needle !== '' && status === 'ready' && list.length > 0 && (
            <div className={css.count} aria-live="polite">{t('results', { length: list.length })}</div>
          )}
          {checked.length > 0 && (
            <div className={css.bulk} role="toolbar" aria-label={t('bulkActions')}>
              <span className={css.bulkCount}>{t('nSelected', { n: checked.length })}</span><span className={css.grow} />
              <Button size="xs" variant="secondary" onClick={() => {
                void Promise.all(selected.map(item => Promise.resolve(onRead(item.id, true)))).then((outcomes) => {
                  const failed = outcomes.find((res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok)
                  if (failed !== undefined) { setNotice(failed.reason || t('couldNotCompleteThisAction')); return }
                  setChecked([])
                })
              }}>{t('markRead')}</Button>
              {tab === 'open' && (
                <Button size="xs" variant="secondary" onClick={markDone}>{t('markDone')}</Button>
              )}
              {tab === 'later' && (
                <Button size="xs" variant="secondary" onClick={() => {
                  void Promise.all(selected.map(item => Promise.resolve(props.onSnooze(item.id, null)))).then((outcomes) => {
                    const failed = outcomes.find(
                      (res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok,
                    )
                    if (failed !== undefined) { setNotice(failed.reason || t('couldNotCompleteThisAction')); return }
                    setChecked([])
                  })
                }}>{t('wakeNow')}</Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => { setChecked([]) }}>{t('clear')}</Button>
            </div>
          )}
          {notice !== undefined && <div className={css.banner} data-v="warning" role="status">{notice}</div>}
          <div className={css.toolrow}>
            {unreadOnly && <kit.Chip on onClick={() => { setUnreadOnly(false) }}>{t('unread')}</kit.Chip>}
            <span className={css.grow} />
            {status === 'ready' && list.length > 1 && checked.length === 0 && tab !== 'done' && (
              <Button size="xs" variant="ghost" onClick={() => { setChecked(list.map(item => item.id)) }}>{t('selectAllN', { n: list.length })}</Button>
            )}
          </div>
          <div className={css.scroll}>
            {status === 'loading' && <SkeletonRows rows={5} avatar label={t('loadingTheInbox')} />}
            {status === 'error' && (
              <kit.ErrorState title={t('couldNotLoadTheInbox')}
                desc={t('checkTheConnectionAndTry')}
                {...(onRetry === undefined ? {} : { onRetry })} retryLabel={t('retry')} />
            )}
            {status === 'ready' && domainItems.length === 0 && (
              <EmptyState icon={<IconInboxOutlineRegular size={20} />} title={t('inboxZero')}
                body={t('approvalsAndQuestionsThatNeed')} />
            )}
            {status === 'ready' && domainItems.length > 0 && list.length === 0 && empty()}
            {status === 'ready' && list.map((item) => {
              const agent = byId.get(item.agent)
              const itemCategory = inboxCategoryOf(item)
              const decider = item.decidedBy === undefined ? undefined : personName(byId, item.decidedBy, t)
              return (
                <div key={item.id} data-row={item.id}>
                  <kit.ListRow selected={current?.id === item.id} unread={item.unread} onClick={() => { onSelect(item.id) }}
                    check={{ checked: checked.includes(item.id), anyChecked: checked.length > 0, onChange: () => { toggle(item.id) }, label: t('select') }}
                    leading={<kit.PersonAvatar id={agent?.id ?? item.agent} kind={agent?.kind ?? 'agent'} name={agent?.name ?? '?'} size={28} />}
                    title={<Highlight text={item.title} needle={needle} />}
                    subtitle={`${personName(byId, item.agent, t)} · ${itemCategory === undefined ? kindLabel(item.kind, t) : categoryLabel(itemCategory, t)}`}
                    meta={agoLabel(item.at, now, t)}
                    actions={isInboxItemDone(item)
                      ? undefined
                      : (
                        <span onClick={(event) => { event.stopPropagation() }}>
                          <kit.IconButton
                            icon={IconCheckOutlineRegular}
                            size="xs"
                            label={t('completeItem', { title: item.title })}
                            onClick={() => {
                              if (selectedId === item.id) advance(item.id)
                              void settleItem(item).then((res) => {
                                if (!res.ok) setNotice(res.reason || t('couldNotCompleteThisAction'))
                              })
                            }}
                          />
                        </span>
                      )}
                    badges={
                      <>
                        {itemCategory !== undefined && <span className={css.catTag}>{categoryLabel(itemCategory, t)}</span>}
                        {item.kind === 'failure' && item.status === 'open' && <span className={css.st} data-v="danger">{t('failed')}</span>}
                        {item.status === 'withdrawn' && <span className={css.st} data-plain="true">{t('withdrawn')}</span>}
                        {(item.status === 'allowed' || item.status === 'denied') && (
                          <span className={css.st} data-plain="true">
                            {item.status === 'allowed' ? t('allowed') : t('denied')}{decider === undefined ? '' : ` · ${decider}`}
                          </span>
                        )}
                        {item.status === 'open' && isSnoozed(item, now) && <span className={css.st} data-plain="true">{t('later')}</span>}
                      </>
                    } />
                </div>
              )
            })}
          </div>
          {status === 'ready' && current === undefined && list.length > 0 && (
            <p className={css.hint}>{t('selectAnItemToRead')}</p>
          )}
          <div className={css.listFoot}>
            <kit.KeyHintBar hints={[
              { keys: ['J', 'K'], label: t('hintMove') },
              { keys: ['E'], label: t('hintMarkDone') },
              { keys: ['/'], label: t('hintSearch') },
            ]} />
          </div>
        </section>
      </kit.PageFrame></div>
      <kit.OverlayPanel open={current !== undefined} onClose={() => { onSelect(undefined) }} dockKey="inbox" width={560} label={t('readingPane')}>
        {current !== undefined && (
          <kit.PeekFrame
            onClose={() => { onSelect(undefined) }}
            onPrev={index > 0 ? () => { step(-1) } : undefined}
            onNext={index >= 0 && index < list.length - 1 ? () => { step(1) } : undefined}
          >
            <div className={css.peekShell}>
              <div className={css.pane}>
                <Reading key={current.id} item={current} people={byId} now={now} t={t}
                  position={index >= 0 ? [index + 1, list.length] : undefined}
                  onAllow={props.onAllow} onDeny={props.onDeny} onAnswer={props.onAnswer} onRead={onRead} onSnooze={props.onSnooze}
                  onDismiss={props.onDismiss} onRestore={props.onRestore} onOpenSession={props.onOpenSession}
                  onDone={() => { advance(current.id) }} onClose={() => { onSelect(undefined) }} onStep={step} />
              </div>
              <div className={css.peekFoot}>
                <kit.KeyHintBar hints={[
                  { keys: ['J', 'K'], label: t('nextItem') },
                ]} />
              </div>
            </div>
          </kit.PeekFrame>
        )}
      </kit.OverlayPanel>
    </div>
  )
}
