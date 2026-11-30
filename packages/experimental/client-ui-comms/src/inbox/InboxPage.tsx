import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  lab, IconCheckOutlineRegular, IconAlarmClockOutlineRegular, IconCloseOutlineRegular, IconInboxOutlineRegular,
  IconSearchOutlineRegular, IconChecklistOutlineRegular, IconSlidersTwoOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../kinds.ts'
import { Reading, personName } from './Reading.tsx'
import {
  INBOX_KINDS, RISK_TONE, agoLabel, isAck, isSnoozed, kindLabel, riskLabel, riskOf, tabOf,
  type AllowScope, type InboxAnswer, type InboxItemKind, type InboxLoadState, type InboxOutcome, type InboxTab, type InboxTranslate,
} from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link InboxPage}. Every field is data or a callback: the page reads no store and no Context. */
export interface InboxPageProps {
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
  readonly onAllow: (id: string, scope: AllowScope) => Promise<InboxOutcome>
  readonly onDeny: (id: string) => Promise<InboxOutcome>
  readonly onAnswer: (id: string, answer: InboxAnswer) => Promise<InboxOutcome>
  /** Mark an item read (`true`) or unread (`false`) for the viewer. */
  readonly onRead: (id: string, read: boolean) => Promise<InboxOutcome>
  /** Put an item in Later until an instant, or wake it with `null`. */
  readonly onSnooze: (id: string, until: number | null) => Promise<InboxOutcome>
  readonly onDismiss: (id: string) => Promise<InboxOutcome>
  readonly onRestore: (id: string, completion: number | undefined) => Promise<InboxOutcome>
  /** Open the work session of a failed run. */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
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
  const needle = query.trim().toLowerCase()
  const searchRef = useRef<HTMLInputElement>(null)
  const byId = useMemo(() => new Map(people.map((person): [string, PersonEntity] => [person.id, person])), [people])
  const tabs = useMemo(() => new Map(items.map(item => [item.id, tabOf(item, now)])), [items, now])
  const list = useMemo(() => {
    const shown = items.filter(item => (needle !== '' || tabs.get(item.id) === tab)
      && (needle === '' || searchText(item, byId).includes(needle)) && (kind === 'all' || item.kind === kind)
      && (!unreadOnly || item.unread))
    const when = (item: InboxEntity): number => tab === 'done' ? item.decidedAt ?? item.at : tab === 'later' ? item.snoozedUntil ?? 0 : item.at
    return [...shown].sort((a, b) => tab === 'later' && needle === '' ? when(a) - when(b) : when(b) - when(a))
  }, [items, tabs, tab, kind, needle, byId, unreadOnly])
  const count = (target: InboxTab): number => items.filter(item => tabs.get(item.id) === target).length
  const kinds = INBOX_KINDS.filter(candidate => items.some(item => item.kind === candidate))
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
  const live = useRef({ current, step, advance })
  live.current = { current, step, advance }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      const open = live.current.current
      const key = event.key.toLowerCase()
      if (event.key === '/') { event.preventDefault(); searchRef.current?.focus() }
      else if (key === 'j') live.current.step(1)
      else if (key === 'k') live.current.step(-1)
      else if (open !== undefined && key === 'u') void props.onRead(open.id, open.unread)
      else if (open !== undefined && key === 'e' && isAck(open.kind) && !open.dismissed) {
        void props.onDismiss(open.id)
        live.current.advance(open.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [props.onRead, props.onDismiss])

  const waiting = count('needs')
  const filterItems: lab.MenuEntry[] = [
    { type: 'label', label: t('filterByType') },
    { id: 'kind-all', label: t('all'), checked: kind === 'all', onSelect: () => { setKind('all') } },
    ...kinds.map((candidate): lab.MenuEntry => ({ id: `kind-${candidate}`, label: kindLabel(candidate, t), checked: kind === candidate, onSelect: () => { setKind(candidate) } })),
    { type: 'sep' },
    { id: 'unread', label: t('unreadOnly'), checked: unreadOnly, onSelect: () => { setUnreadOnly(!unreadOnly) } },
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
    tabItem('needs', t('needsYou')), tabItem('updates', t('updates')), tabItem('later', t('later')), tabItem('done', t('done')),
  ]

  return (
    <div className={css.root} data-state={status}>
      <div className={css.main}><lab.PageFrame width="read">
        <section className={css.list} aria-label={t('inboxList')}>
          <div className={css.head}>
            <div className={css.headRow}>
              <h1 className={css.heading}>{t('inbox')}</h1>
              <lab.Menu width={232} align="end" label={t('filterByType')} items={filterItems}
                trigger={menu => <lab.IconButton ref={menu.ref} icon={IconSlidersTwoOutlineRegular} label={t('filterByType')}
                  pressed={kind !== 'all' || unreadOnly} onClick={menu.onClick} />} />
              <lab.IconButton icon={IconChecklistOutlineRegular} label={t('markAllRead')}
                onClick={() => { for (const item of items) if (item.unread) void onRead(item.id, true) }} />
            </div>
            <p className={css.sub}>{waiting > 0 ? t('waitingOnYou', { waiting }) : t('nothingIsWaitingOnYou')}</p>
            <lab.Tabs items={tabItems} value={tab} onChange={(id) => { setTab(id as InboxTab) }} />
          </div>
          <div className={css.search}>
            <IconSearchOutlineRegular size={14} />
            <input ref={searchRef} value={query} placeholder={t('searchInbox')} aria-label={t('searchInbox')}
              onChange={(event) => { setQuery(event.target.value) }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { event.preventDefault(); if (query === '') searchRef.current?.blur(); else setQuery('') }
                else if (event.key === 'Enter') { event.preventDefault(); searchRef.current?.blur(); if (list[0] !== undefined) onSelect(list[0].id) }
              }} />
            {query !== '' && (
              <lab.IconButton icon={IconCloseOutlineRegular} label={t('clearSearch')} size="xs"
                onClick={() => { setQuery(''); searchRef.current?.focus() }} />
            )}
          </div>
          {needle !== '' && status === 'ready' && list.length > 0 && (
            <div className={css.count} aria-live="polite">{t('results', { length: list.length })}</div>
          )}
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
        </section>
      </lab.PageFrame></div>
      <lab.OverlayPanel open={current !== undefined} onClose={() => { onSelect(undefined) }} dockKey="inbox" width={560} label={t('readingPane')}>
        {current !== undefined && (
          <aside className={css.pane} aria-label={t('readingPane')}>
            <Reading key={current.id} item={current} people={byId} now={now} t={t}
              position={index >= 0 ? [index + 1, list.length] : undefined}
              onAllow={props.onAllow} onDeny={props.onDeny} onAnswer={props.onAnswer} onRead={onRead} onSnooze={props.onSnooze}
              onDismiss={props.onDismiss} onRestore={props.onRestore} onOpenSession={props.onOpenSession}
              onDone={() => { advance(current.id) }} onClose={() => { onSelect(undefined) }} onStep={step} />
          </aside>
        )}
      </lab.OverlayPanel>
    </div>
  )
}
