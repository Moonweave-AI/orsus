import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  lab, ConfirmDialog, IconCheckOutlineRegular, IconAlarmClockOutlineRegular, IconCloseOutlineRegular, IconInboxOutlineRegular,
  IconSearchOutlineRegular, IconChecklistOutlineRegular, IconCheckCheckOutlineRegular, IconFilterOutlineRegular,
  IconEllipsisOutlineRegular, IconShieldCheckOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { Reading, personName, type InboxActionHandlers } from './Reading.tsx'
import {
  INBOX_KINDS, RISK_TONE, agoLabel, isAck, isBulkDeny, isSnoozed, kindLabel, riskLabel, riskOf, snoozePresets, tabOf,
  type InboxItemKind, type InboxLoadState, type InboxOutcome, type InboxSort, type InboxTab,
  type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'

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
  /** Open the page of agent allowances; the More menu offers it only when given. */
  readonly onOpenAllowances?: (() => void) | undefined
  /** Open the notification settings; the More menu offers it only when given. */
  readonly onOpenNotifications?: (() => void) | undefined
  /** Exact-change cards of sensitive calls in the reading pane. */
  readonly cards?: ApprovalCards | undefined
}

/** Whether a key event comes from a field the member is typing in. */
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
}

/** Text of an item the search matches. */
function searchText(item: InboxEntity, people: ReadonlyMap<string, PersonEntity>): string {
  return `${item.title} ${people.get(item.agent)?.name ?? ''} ${item.consequence ?? ''}`.toLowerCase()
}

/** Wraps the first case-insensitive match of `needle` in a mark. */
function Highlight({ text, needle }: { readonly text: string; readonly needle: string }) {
  const at = needle === '' ? -1 : text.toLowerCase().indexOf(needle)
  if (at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark className={css.mark}>{text.slice(at, at + needle.length)}</mark>{text.slice(at + needle.length)}</>
}

/**
 * The Inbox: requests agents made and updates they posted, decided or acknowledged by the member. A list of four tabs with
 * search and kind filters sits beside a reading pane. Read marks and Later are per member and arrive on the items.
 * @param props - data, load state, selection, and the member's action callbacks.
 * @returns the page.
 */
export function InboxPage(props: InboxPageProps) {
  const { t, status, items, people, now, selectedId, onSelect, onRetry, onRead } = props
  const [tab, setTab] = useState<InboxTab>('needs')
  const [kind, setKind] = useState<InboxItemKind | 'all'>('all')
  const [query, setQuery] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [sort, setSort] = useState<InboxSort>('newest')
  const [checked, setChecked] = useState<readonly string[]>([])
  const [confirmDeny, setConfirmDeny] = useState(false)
  const [notice, setNotice] = useState<string>()
  const needle = query.trim().toLowerCase()
  const searchRef = useRef<HTMLInputElement>(null)
  const byId = useMemo(() => new Map(people.map((person): [string, PersonEntity] => [person.id, person])), [people])
  const tabs = useMemo(() => new Map(items.map(item => [item.id, tabOf(item, now)])), [items, now])
  const list = useMemo(() => {
    const shown = items.filter(item => (needle !== '' || tabs.get(item.id) === tab)
      && (needle === '' || searchText(item, byId).includes(needle)) && (kind === 'all' || item.kind === kind)
      && (!unreadOnly || item.unread))
    const rank = (item: InboxEntity): number => ({ high: 0, medium: 1, low: 2 })[riskOf(item) ?? 'low']
    return [...shown].sort((a, b) => {
      if (tab === 'done') return (b.decidedAt ?? b.at) - (a.decidedAt ?? a.at)
      if (tab === 'later') return (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)
      if (sort === 'oldest') return a.at - b.at
      return sort === 'risk' ? rank(a) - rank(b) || b.at - a.at : b.at - a.at
    })
  }, [items, tabs, tab, kind, needle, byId, unreadOnly, sort])
  const count = (target: InboxTab): number => items.filter(item => tabs.get(item.id) === target && (target !== 'updates' || item.unread)).length
  const kinds = INBOX_KINDS
  const current = status === 'ready' && selectedId !== undefined ? items.find(item => item.id === selectedId) : undefined
  const index = current === undefined ? -1 : list.findIndex(item => item.id === current.id)

  useEffect(() => {
    if (current !== undefined && current.unread && !isAck(current.kind)) void onRead(current.id, true)
  }, [current?.id])
  useEffect(() => {
    const opened = current === undefined ? undefined : tabs.get(current.id)
    if (opened !== undefined && opened !== tab && needle === '' && (opened === 'needs' || opened === 'updates')) setTab(opened)
  }, [current?.id])

  const advance = useCallback((from: string) => {
    const rest = list.filter(item => item.id !== from)
    const after = list.findIndex(item => item.id === from)
    onSelect((rest.find(item => list.indexOf(item) > after) ?? rest[rest.length - 1])?.id)
  }, [list, onSelect])
  const step = useCallback((direction: -1 | 1) => {
    const next = list[Math.min(list.length - 1, Math.max(0, index + direction))]
    if (next !== undefined) onSelect(next.id)
  }, [list, index, onSelect])
  const live = useRef({ current, step, advance, now, t })
  live.current = { current, step, advance, now, t }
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
      else if (open !== undefined && key === 'h' && open.status === 'open' && open.kind !== 'approval' && !isSnoozed(open, live.current.now)) {
        event.preventDefault()
        const firstPreset = snoozePresets(live.current.now, live.current.t)[0]
        if (firstPreset !== undefined) {
          void props.onSnooze(open.id, firstPreset.until)
          live.current.advance(open.id)
        }
      }
      else if (open !== undefined && key === 'u') void props.onRead(open.id, open.unread)
      else if (open !== undefined && key === 'e' && isAck(open.kind) && !open.dismissed) {
        void props.onDismiss(open.id)
        live.current.advance(open.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [props.onRead, props.onDismiss, props.onSnooze])

  const toggle = (id: string): void => { setChecked(now => now.includes(id) ? now.filter(other => other !== id) : [...now, id]) }
  const selected = checked.map(id => items.find(item => item.id === id)).filter((item): item is InboxEntity => item !== undefined)
  const denyTargets = selected.filter(item => isBulkDeny(item.kind) && item.status === 'open')
  const markDone = (): void => {
    const ready = selected.filter(item => isAck(item.kind) && !item.dismissed)
    const remaining = selected.length - ready.length
    if (ready.length === 0) {
      setNotice(remaining > 0 ? t('markedNDoneNeedYou', { done: 0, rest: remaining }) : t('markedNDone', { done: 0 }))
      setChecked([])
      return
    }
    void Promise.all(ready.map(item => Promise.resolve(props.onDismiss(item.id)))).then((outcomes) => {
      const succeeded = outcomes.filter(res => res.ok).length
      const failed = outcomes.find((res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok)
      if (failed !== undefined) {
        setNotice(failed.reason || t('couldNotCompleteThisAction'))
        return
      }
      setNotice(remaining > 0
        ? t('markedNDoneNeedYou', { done: succeeded, rest: remaining })
        : t('markedNDone', { done: succeeded }))
      setChecked([])
    })
  }
  const denySelected = (): void => {
    setConfirmDeny(false)
    void Promise.all(denyTargets.map(item => Promise.resolve(props.onDeny(item.id)))).then((outcomes) => {
      const failed = outcomes.find((res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok)
      if (failed !== undefined) {
        setNotice(failed.reason || t('couldNotCompleteThisAction'))
        return
      }
      setChecked([])
    })
  }
  const waiting = count('needs')
  const filterItems: lab.MenuEntry[] = [
    { type: 'label', label: t('filterByType') },
    { id: 'kind-all', label: t('all'), checked: kind === 'all', onSelect: () => { setKind('all') } },
    ...kinds.map((candidate): lab.MenuEntry => ({ id: `kind-${candidate}`, label: kindLabel(candidate, t), checked: kind === candidate, onSelect: () => { setKind(candidate) } })),
    { type: 'sep' },
    { type: 'label', label: t('sort') },
    ...(['newest', 'oldest', 'risk'] as const).map((candidate): lab.MenuEntry => ({
      id: `sort-${candidate}`, checked: sort === candidate, onSelect: () => { setSort(candidate) },
      label: candidate === 'newest' ? t('newestFirst') : candidate === 'oldest' ? t('oldestFirst') : t('highestRiskFirst'),
    })),
    { type: 'sep' },
    { id: 'unread', label: t('unreadOnly'), checked: unreadOnly, onSelect: () => { setUnreadOnly(!unreadOnly) } },
  ]
  const moreItems: lab.MenuEntry[] = [
    ...props.onOpenAllowances === undefined ? [] : [{ id: 'allowances', label: t('agentAllowances'), icon: IconShieldCheckOutlineRegular, onSelect: props.onOpenAllowances }],
    ...props.onOpenNotifications === undefined ? [] : [{ id: 'notifications', label: t('notificationSettings'), onSelect: props.onOpenNotifications }],
  ]
  const empty = (): React.JSX.Element => {
    if (needle !== '') {
      return <lab.EmptyState icon={IconSearchOutlineRegular} title={t('noResultsFor', { query: query.trim() })}
        desc={t('tryAnotherWordOrSearch')}
        action={<lab.Button size="sm" onClick={() => { setQuery('') }}>{t('clearSearch')}</lab.Button>} />
    }
    if (kind !== 'all' || unreadOnly) {
      return <lab.EmptyState icon={IconChecklistOutlineRegular} title={t('nothingMatchesTheFilter')}
        desc={t('clearTheFilterToSee')}
        action={<lab.Button size="sm" onClick={() => { setKind('all'); setUnreadOnly(false) }}>{t('clearFilter')}</lab.Button>} />
    }
    switch (tab) {
      case 'later': return <lab.EmptyState icon={IconAlarmClockOutlineRegular} title={t('nothingInLater')}
        desc={t('useTheClockToBe')} />
      case 'done': return <lab.EmptyState icon={IconCheckOutlineRegular} title={t('nothingHandledYet')}
        desc={t('handledItemsStayHere')} />
      case 'needs': return <lab.EmptyState icon={IconCheckOutlineRegular} title={t('nothingNeedsYou')}
        desc={t('newRequestsLandHereFirst')} />
      case 'updates': return <lab.EmptyState icon={IconInboxOutlineRegular} title={t('noOtherUpdates')}
        desc={t('finishedWorkAndMentionsShow')} />
    }
  }
  const tabItem = (id: InboxTab, label: string): lab.LabTab => {
    const n = count(id)
    return n > 0 ? { id, label, count: n } : { id, label }
  }
  const tabItems = [
    tabItem('needs', t('needsYou')), tabItem('updates', t('updates')), tabItem('later', t('later')), { id: 'done', label: t('done') },
  ]

  return (
    <div className={css.root} data-state={status}>
      <div className={css.main}><lab.PageFrame width="read" style={{ height: '100%', boxSizing: 'border-box' }}>
        <section className={css.list} aria-label={t('inboxList')}>
          <div className={css.head}>
            <div className={css.headRow}>
              <h1 className={css.heading}>{t('inbox')}</h1>
              <lab.Menu width={232} align="end" label={t('filterAndSort')} items={filterItems}
                trigger={menu => <lab.IconButton ref={menu.ref} icon={IconFilterOutlineRegular} label={t('filterAndSort')}
                  pressed={kind !== 'all' || sort !== 'newest' || unreadOnly} onClick={menu.onClick} />} />
              <lab.IconButton icon={IconCheckCheckOutlineRegular} label={t('markAllRead')}
                onClick={() => {
                  const unread = items.filter(item => item.unread)
                  void Promise.all(unread.map(item => Promise.resolve(onRead(item.id, true)))).then((outcomes) => {
                    const failed = outcomes.find(
                      (res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok,
                    )
                    if (failed !== undefined) setNotice(failed.reason || t('couldNotCompleteThisAction'))
                  })
                }} />
              {moreItems.length > 0 && (
                <lab.Menu width={232} align="end" label={t('more')} items={moreItems}
                  trigger={menu => <lab.IconButton ref={menu.ref} icon={IconEllipsisOutlineRegular} label={t('more')} onClick={menu.onClick} />} />
              )}
            </div>
            <p className={css.sub}>{waiting > 0 ? t('waitingOnYou', { waiting }) : t('nothingIsWaitingOnYou')}</p>
            <lab.Tabs items={tabItems} value={tab} onChange={(id) => { setTab(id as InboxTab); setChecked([]) }} />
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
                <lab.IconButton icon={IconCloseOutlineRegular} label={t('clearSearch')} size="xs"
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
              <lab.Button size="xs" v="secondary" onClick={() => {
                void Promise.all(selected.map(item => Promise.resolve(onRead(item.id, true)))).then((outcomes) => {
                  const failed = outcomes.find((res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok)
                  if (failed !== undefined) { setNotice(failed.reason || t('couldNotCompleteThisAction')); return }
                  setChecked([])
                })
              }}>{t('markRead')}</lab.Button>
              {tab !== 'done' && tab !== 'later' && (
                <>
                  <lab.Button size="xs" v="secondary" onClick={markDone}>{t('markDone')}</lab.Button>
                  <lab.Button size="xs" v="secondary" s={denyTargets.length > 0 ? undefined : 'disabled'} onClick={() => { setConfirmDeny(true) }}>{t('deny')}</lab.Button>
                </>
              )}
              {tab === 'later' && (
                <lab.Button size="xs" v="secondary" onClick={() => {
                  void Promise.all(selected.map(item => Promise.resolve(props.onSnooze(item.id, null)))).then((outcomes) => {
                    const failed = outcomes.find(
                      (res): res is Extract<InboxOutcome, { readonly ok: false }> => !res.ok,
                    )
                    if (failed !== undefined) { setNotice(failed.reason || t('couldNotCompleteThisAction')); return }
                    setChecked([])
                  })
                }}>{t('wakeNow')}</lab.Button>
              )}
              <lab.Button size="xs" v="ghost" onClick={() => { setChecked([]) }}>{t('clear')}</lab.Button>
            </div>
          )}
          {notice !== undefined && <div className={css.banner} data-v="warning" role="status">{notice}</div>}
          <div className={css.toolrow}>
            {kind !== 'all' && <lab.Chip on onClick={() => { setKind('all') }}>{kindLabel(kind, t)}</lab.Chip>}
            {unreadOnly && <lab.Chip on onClick={() => { setUnreadOnly(false) }}>{t('unread')}</lab.Chip>}
            <span className={css.grow} />
            {status === 'ready' && list.length > 1 && checked.length === 0 && tab !== 'done' && (
              <lab.Button size="xs" v="ghost" onClick={() => { setChecked(list.map(item => item.id)) }}>{t('selectAllN', { n: list.length })}</lab.Button>
            )}
          </div>
          <div className={css.scroll}>
            {status === 'loading' && <lab.SkeletonRows n={5} avatar={28} label={t('loadingTheInbox')} />}
            {status === 'error' && (
              <lab.ErrorState title={t('couldNotLoadTheInbox')}
                desc={t('checkTheConnectionAndTry')}
                {...(onRetry === undefined ? {} : { onRetry })} retryLabel={t('retry')} />
            )}
            {status === 'ready' && items.length === 0 && (
              <lab.EmptyState icon={IconInboxOutlineRegular} title={t('inboxZero')}
                desc={t('approvalsAndQuestionsThatNeed')} />
            )}
            {status === 'ready' && items.length > 0 && list.length === 0 && empty()}
            {status === 'ready' && list.map((item) => {
              const agent = byId.get(item.agent)
              const risk = riskOf(item)
              const decider = item.decidedBy === undefined ? undefined : personName(byId, item.decidedBy, t)
              return (
                <div key={item.id} data-row={item.id}>
                  <lab.ListRow selected={current?.id === item.id} unread={item.unread} onClick={() => { onSelect(item.id) }}
                    check={{ checked: checked.includes(item.id), anyChecked: checked.length > 0, onChange: () => { toggle(item.id) }, label: t('select') }}
                    leading={<lab.Avatar kind={agent?.kind ?? 'agent'} name={agent?.name ?? '?'} size={28} />}
                    title={<Highlight text={item.title} needle={needle} />}
                    subtitle={`${personName(byId, item.agent, t)} · ${kindLabel(item.kind, t)}`}
                    meta={agoLabel(item.at, now, t)}
                    badges={
                      <>
                        {item.status === 'open' && risk !== undefined && risk !== 'low' && (
                          <span className={css.st} data-v={RISK_TONE[risk]}>{riskLabel(risk, t)}</span>
                        )}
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
            <lab.KeyHintBar hints={[
              { keys: ['J', 'K'], label: t('hintMove') },
              { keys: ['E'], label: t('hintMarkDone') },
              { keys: ['/'], label: t('hintSearch') },
            ]} />
          </div>
        </section>
      </lab.PageFrame></div>
      {confirmDeny && (
        <ConfirmDialog title={t('denyNRequests', { n: denyTargets.length })} confirmLabel={t('deny')} cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setConfirmDeny(false) }} onConfirm={denySelected}>
          <p>{t('agentsAreToldNo')}</p>
          <ul className={css.confirmList}>{denyTargets.map(item => <li key={item.id}>{item.title}</li>)}</ul>
        </ConfirmDialog>
      )}
      <lab.OverlayPanel open={current !== undefined} onClose={() => { onSelect(undefined) }} dockKey="inbox" width={560} label={t('readingPane')}>
        {current !== undefined && (
          <lab.PeekFrame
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
                  onDone={() => { advance(current.id) }} onClose={() => { onSelect(undefined) }} onStep={step} cards={props.cards} />
              </div>
              <div className={css.peekFoot}>
                <lab.KeyHintBar hints={[
                  ...(current.status === 'open' && current.kind === 'approval'
                    ? [{ keys: ['⌘↵'], label: t('allow') }, { keys: ['D'], label: t('deny'), destructive: true }]
                    : []),
                  { keys: ['J', 'K'], label: t('nextItem') },
                ]} />
              </div>
            </div>
          </lab.PeekFrame>
        )}
      </lab.OverlayPanel>
    </div>
  )
}
