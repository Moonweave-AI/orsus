import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Avatar, EmptyState, Illustration, Button, PageHeader, Menu, Toast, Tooltip, IconEllipsisOutlineRegular, IconRefreshOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconQuestionOutlineRegular, IconCheckOutlineRegular, IconClockOutlineRegular, IconUserOutlineRegular, IconArchiveCheckOutlineRegular, IconSearchOutlineRegular, IconPlanOutlineRegular, IconSparkleRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular, IconLinkOutlineRegular, IconSlidersTwoOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import { formatTime } from '../home/format.ts'
import css from './Inbox.module.css'
import { ToolCallDetail } from './ToolCallDetail.tsx'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import { authorityKey, avatarLetter, failureMessage, INBOX_KIND_KEYS, INBOX_SORTS, inboxCsv, isLapsed, kindKey, refusalKey, rowKindKey, settledLabel, sortTabRows, type FailureMessage, type InboxSort, type InboxTranslate } from './model.ts'
import { resolveLongListThreshold, rovingTarget } from './navigation.ts'
import type { InboxPort } from './port.ts'
import type { InboxDecisions, InboxDraft } from './pending-decisions.ts'
import type { InboxKey } from './locales.ts'
import type { ShowDetailCrumb } from '../client/paths.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import {
  INBOX_TABS, accepts, actionsFor, applicableIds, moveFocus, permits, readingKey, tabOf, type InboxDecisionName, type InboxTab,
} from './sections.ts'
import { plainKey, type PlainApproval } from './risk.ts'
import type {
  InboxAllowanceScope, InboxDecisionReport, InboxDecisionRequest, InboxQuestionAnswerItem, InboxRow, InboxSearchResult,
  InboxView, InboxViewer,
} from './types.ts'
import { INBOX_ALLOWANCE_SCOPES } from './types.ts'

/** Port supplied by the registration owner. */
export interface InboxInjected {
  /** The `inbox` Remote namespace. */
  readonly port: InboxPort
  /** Owner of approvals and unsent text that outlive this view. */
  readonly decisions: InboxDecisions
  /** Active UI locale for date and time formats. */
  readonly formatLocale?: FormatLocale | undefined
  /** Consume an item selected from another authorized panel. */
  readonly takeInitialItem?: (() => string | undefined) | undefined
  /** Refresh the sidebar count after a successful change. */
  readonly onInboxChanged?: (() => void) | undefined
  /** Name the open item in the page's header path. */
  readonly showDetailCrumb?: ShowDetailCrumb | undefined
  /** Preview the task a notice is about in the side peek. */
  readonly openTaskPeek?: ((pageId: string) => void) | undefined
  /** Open the page a notice is about; rejection is reported in the detail. */
  readonly openPage?: ((spaceId: string, pageId: string) => Promise<void>) | undefined
  /** Show the Automations page, where a failed run's rule is listed. */
  readonly openAutomations?: (() => void) | undefined
  /** Show the Customize page, where a connector or provider whose sign-in expired is signed in again. */
  readonly openReauth?: (() => void) | undefined
}

/** Props of the Inbox page: the injected port and the translator. */
export interface InboxProps extends InboxInjected {
  /** Current verified Space access, when the page belongs to the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Rows above which off-screen rows skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  /** Translate in the Inbox namespace. */
  readonly t: InboxTranslate
  /** Show only this item's detail, as the body of a side peek. */
  readonly detailItem?: string | undefined
  /** Report the shown item's title to the side peek's heading. */
  readonly onItemTitle?: ((title: string) => void) | undefined
}

type Ready = {
  readonly status: 'ready'
  readonly view: InboxView
  readonly refreshing: boolean
  readonly failure?: FailureMessage
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage; readonly refreshing: boolean }
  | Ready

/** A decision just made, shown as one folded row until the page changes tab or the item opens again. */
interface Resolved {
  readonly id: string
  readonly title: string
  readonly decision: InboxDecisionName
  readonly tab: InboxTab
}

type Feedback = 'later.moved' | 'later.restored' | 'reply.sent' | 'decision.done' | 'decision.reopened'

type InboxLinks = Pick<InboxInjected, 'openTaskPeek' | 'openPage' | 'openAutomations' | 'openReauth'>

interface DetailNavigation {
  readonly hasPrevious: boolean
  readonly hasNext: boolean
  readonly onPrevious: () => void
  readonly onNext: () => void
  readonly onBack: () => void
}

/**
 * Show the member’s queue and selected item, including its body, evidence, and decisions.
 * The list and detail share a wide layout and use separate views on narrow panels.
 * @param props - the Remote port and the translator.
 * @returns the inbox, a loading skeleton, or a retryable first-load error.
 */
export function Inbox({
  port, t, accessSignal, longListThreshold, takeInitialItem, formatLocale, onInboxChanged,
  showDetailCrumb, openTaskPeek, openPage, openAutomations, openReauth, detailItem, onItemTitle, decisions,
}: InboxProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [section, setSection] = useState<InboxTab>('important')
  const requestedItem = useRef<string | undefined>(undefined)
  const [openedFromElsewhere, setOpenedFromElsewhere] = useState(false)
  const [focusId, setFocusId] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [, setDraftRevision] = useState(0)
  const [completionUndo, setCompletionUndo] = useState<string>()
  const [laterUndo, setLaterUndo] = useState<readonly string[]>([])
  const [feedback, setFeedback] = useState<Feedback>()
  const [resolved, setResolved] = useState<readonly Resolved[]>([])
  const titles = useRef(new Map<string, string>())
  const { pending, completed } = useSyncExternalStore(decisions.subscribe, decisions.getSnapshot)
  const seenCompletion = useRef(completed.sequence)
  const [deciding, setDeciding] = useState(false)
  const noticeRef = useRef<FailureMessage | undefined>(undefined)
  const sectionRef = useRef(section)
  const focusRef = useRef(focusId)
  const shownIds = useRef<readonly string[]>([])
  const inFlight = useRef(false)
  const mounted = useRef(true)
  sectionRef.current = section
  focusRef.current = focusId

  const reload = useCallback(() => {
    noticeRef.current = undefined
    setAttempt(value => value + 1)
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (seenCompletion.current === completed.sequence) return
    seenCompletion.current = completed.sequence
    setSelected(current => current.filter(id => !completed.settled.includes(id)))
    fold(completed.settled, 'approved')
    setAttempt(value => value + 1)
  }, [completed])
  const fold = (ids: readonly string[], decision: InboxDecisionName): void => {
    setResolved(current => [
      ...ids.map(id => ({ id, title: titles.current.get(id) ?? '', decision, tab: sectionRef.current })),
      ...current.filter(entry => !ids.includes(entry.id)),
    ].slice(0, 5))
  }
  const nextWake = load.status === 'ready' ? load.view.items.reduce<number | undefined>((soonest, item) =>
    item.snoozedUntil === undefined ? soonest : Math.min(soonest ?? Infinity, item.snoozedUntil), undefined) : undefined
  const viewTime = load.status === 'ready' ? load.view.generatedAt : undefined
  useEffect(() => {
    if (nextWake === undefined || viewTime === undefined) return
    const timer = setTimeout(reload, Math.max(50, nextWake - viewTime + 50))
    return () => { clearTimeout(timer) }
  }, [nextWake, reload, viewTime])

  useEffect(() => {
    requestedItem.current ??= detailItem ?? takeInitialItem?.()
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setLoad((current) => {
      if (current.status === 'ready') return { status: 'ready', view: current.view, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const fail = (message: FailureMessage): void => {
      noticeRef.current = undefined
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', view: current.view, refreshing: false, failure: message }
        : { status: 'failed', message, refreshing: false })
    }
    void port.list(signal).then((result) => {
      if (signal.aborted) return
      if (!result.ok) {
        fail(failureMessage(result.error))
        return
      }
      const view = result.value
      const requested = view.items.find(item => item.id === requestedItem.current)
      requestedItem.current = undefined
      if (requested !== undefined) {
        sectionRef.current = tabOf(requested.section)
        setSection(tabOf(requested.section))
        setOpenedFromElsewhere(true)
      }
      const ids = view.items.filter(item => belongsToSection(item, sectionRef.current)).map(item => item.id)
      const previous = shownIds.current.indexOf(focusRef.current ?? '')
      const successor = previous < 0 ? ids[0] : ids[Math.min(previous, ids.length - 1)]
      const nextFocus = requested?.id ?? (focusRef.current !== undefined && ids.includes(focusRef.current) ? focusRef.current : successor)
      shownIds.current = ids
      setFocusId(nextFocus)
      setSelected(current => current.filter(id => view.items.some(item => item.id === id)))
      const failure = noticeRef.current
      noticeRef.current = undefined
      setLoad({ status: 'ready', view, refreshing: false, ...(failure === undefined ? {} : { failure }) })
    }, () => {
      if (signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal, takeInitialItem, detailItem])

  const peekTitle = load.status === 'ready' ? wordAlerts(load.view, t).items.find(item => item.id === detailItem)?.title : undefined
  useEffect(() => { if (peekTitle !== undefined) onItemTitle?.(peekTitle) }, [peekTitle, onItemTitle])

  const viewer = load.status === 'ready' ? load.view.viewer : undefined
  const shownId = detailItem ?? focusId
  const draft = viewer === undefined || shownId === undefined ? undefined : decisions.draft(viewer, shownId)
  const writeDraft = (author: InboxViewer, id: string, patch: Partial<InboxDraft>): void => {
    decisions.writeDraft(author, id, patch)
    setDraftRevision(value => value + 1)
  }

  /**
   * Send one change. The call is not tied to this view: closing it or a new access revision does not cancel it, and
   * a failure that arrives afterwards is reported by the shell overlay.
   */
  function mutate(
    call: (signal: AbortSignal) => Promise<RemoteResult<InboxDecisionReport>>,
    complete?: (ids: readonly string[], hasFailures: boolean) => void,
  ): void {
    if (inFlight.current || load.status !== 'ready' || load.refreshing) return
    if (accessSignal?.aborted === true) return
    inFlight.current = true
    setDeciding(true)
    setFeedback(undefined)
    setLaterUndo([])
    setCompletionUndo(undefined)
    const gone = (): boolean => !mounted.current || accessSignal?.aborted === true
    void call(new AbortController().signal).then((result) => {
      const settled = result.ok ? result.value.settled : []
      if (settled.length > 0) onInboxChanged?.()
      if (gone()) {
        decisions.report(!result.ok
          ? { kind: 'change-unknown' }
          : result.value.failed.length === 0 ? undefined : { kind: 'change-refused', count: result.value.failed.length }, settled)
        if (result.ok) complete?.(settled, result.value.failed.length !== 0)
        return
      }
      if (result.ok) {
        noticeRef.current = result.value.failed.length === 0
          ? undefined
          : { key: refusalKey(result.value), count: result.value.failed.length }
        setSelected(current => current.filter(id => !settled.includes(id)))
        complete?.(settled, result.value.failed.length !== 0)
      } else {
        noticeRef.current = failureMessage(result.error)
      }
      setAttempt(value => value + 1)
    }, () => {
      if (gone()) {
        decisions.report({ kind: 'change-unknown' }, [])
        return
      }
      noticeRef.current = { key: 'error.generic' }
      setAttempt(value => value + 1)
    }).finally(() => {
      inFlight.current = false
      if (mounted.current) setDeciding(false)
    })
  }

  /** Drop items whose approval is still unanswered; they cannot be changed again until it is. */
  function unheld(ids: readonly string[]): readonly string[] {
    const held = new Set(decisions.getSnapshot().pending.flatMap(approval => approval.ids))
    return ids.filter(id => !held.has(id))
  }

  function submit(requested: readonly string[], decision: InboxDecisionName, withNote: boolean, scope?: InboxAllowanceScope): void {
    const ids = unheld(requested)
    if (ids.length === 0 || load.status !== 'ready') return
    const author = load.view.viewer
    const only = ids.length === 1 ? ids[0] : undefined
    const trimmed = withNote && only !== undefined ? decisions.draft(author, only).note.trim() : ''
    const request: InboxDecisionRequest = {
      ids, decision, ...(trimmed === '' ? {} : { note: trimmed }), ...(scope === undefined || scope === 'once' ? {} : { scope }),
    }
    for (const item of load.view.items) if (ids.includes(item.id)) titles.current.set(item.id, item.title)
    if (decision === 'approved') {
      if (deciding || load.refreshing || accessSignal?.aborted === true) return
      setFeedback(undefined)
      setLaterUndo([])
      setCompletionUndo(undefined)
      decisions.approve({ ...request, viewer: author },
        only === undefined ? undefined : load.view.items.find(item => item.id === only)?.title)
      return
    }
    mutate(signal => port.decide(request, signal), (settled) => {
      fold(settled, decision)
      if (settled.length === ids.length) for (const id of settled) writeDraft(author, id, { note: '' })
      if (decision === 'done' && ids.length === 1 && settled[0] !== undefined && port.reopen !== undefined) {
        setCompletionUndo(settled[0])
        setFeedback('decision.done')
      }
    })
  }

  function moveLater(requested: readonly string[], later: boolean): void {
    const ids = unheld(requested)
    if (port.setLater === undefined || ids.length === 0) return
    const setLater = port.setLater.bind(port)
    mutate(signal => setLater({ ids, later }, signal), (settled) => {
      if (settled.length === 0) return
      setFeedback(later ? 'later.moved' : 'later.restored')
      if (later) setLaterUndo(settled)
    })
  }

  function snooze(requested: readonly string[], until: number): void {
    const ids = unheld(requested)
    if (port.snooze === undefined || ids.length === 0) return
    const snoozeItems = port.snooze.bind(port)
    mutate(signal => snoozeItems({ ids, until }, signal), (settled) => {
      if (settled.length === 0) return
      setFeedback('later.moved')
      setLaterUndo(settled)
    })
  }

  function reopen(item: InboxRow): void {
    /* v8 ignore next -- The reopen control exists only when the port can reopen and the item has a completion. */
    if (port.reopen === undefined || item.completion === undefined) return
    const restore = port.reopen.bind(port)
    const request = { id: item.id, completion: item.completion }
    mutate(signal => restore(request, signal), (settled) => {
      if (settled.length > 0) setFeedback('decision.reopened')
    })
  }

  const answer = port.answer?.bind(port)
  const answerQuestion = answer === undefined ? undefined : (id: string, answers: readonly InboxQuestionAnswerItem[]): void => {
    mutate(signal => answer({ id, answers }, signal), (settled) => { fold(settled, 'done') })
  }

  const act = port.act?.bind(port)
  const runAction = act === undefined ? undefined : (id: string, index: number): void => {
    mutate(signal => act({ id, index }, signal))
  }

  const change = port.setRead?.bind(port)
  const setRead = change === undefined ? undefined : (ids: readonly string[], read: boolean): void => {
    mutate(signal => change({ ids, read }, signal))
  }

  const markAll = port.markAllRead?.bind(port)
  const markAllRead = markAll === undefined ? undefined : (): void => {
    mutate(signal => markAll(signal).then(result => result.ok ? { ok: true as const, value: { settled: [], failed: [] } } : result))
  }

  function sendReply(author: InboxViewer, id: string): void {
    const body = decisions.draft(author, id).reply.trim()
    if (port.reply === undefined || body === '' || body.length > 4000) return
    const send = port.reply.bind(port)
    mutate(signal => send({ id, body }, signal), (settled) => {
      if (settled.length === 0) return
      writeDraft(author, id, { reply: '' })
      setFeedback('reply.sent')
    })
  }

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <PageHeader title={t('page.title')} />
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="split" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <PageHeader title={t('page.title')} />
        <div className={css.loading}>
          <div className={css.failureBlock}>
            <Illustration variant="error" size={144} />
            <p className={css.failure} role="alert">{t(load.message.key, { count: load.message.count ?? 0 })}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  const searchRemote = port.search?.bind(port)
  return (
    <Loaded
      load={{ ...load, view: wordAlerts(load.view, t) }}
      locale={locale}
      detailItem={detailItem}
      showDetailCrumb={showDetailCrumb}
      links={{ openTaskPeek, openPage, openAutomations, openReauth }}
      t={t}
      section={section}
      openedFromElsewhere={openedFromElsewhere}
      focusId={focusId}
      selected={selected}
      note={draft?.note ?? ''}
      reply={draft?.reply ?? ''}
      feedback={feedback}
      cancellable={pending.findLast(approval => approval.phase === 'window')?.key}
      held={pending.flatMap(approval => approval.ids)}
      onUndoApproval={() => { decisions.undo() }}
      laterUndo={laterUndo}
      onFeedbackDone={() => { setFeedback(undefined); setLaterUndo([]); setCompletionUndo(undefined) }}
      resolved={resolved}
      completionUndo={load.view.items.find(item => item.id === completionUndo && item.completion !== undefined)}
      onReopen={port.reopen ? reopen : undefined}
      onSnooze={port.snooze ? snooze : undefined}
      onReplyChange={(author, id, text) => { writeDraft(author, id, { reply: text }) }}
      onReply={port.reply ? sendReply : undefined}
      onLater={port.setLater ? moveLater : undefined}
      deciding={deciding}
      reload={reload}
      threshold={threshold}
      onSection={(next) => {
        setSection(next)
        setSelected([])
        setResolved([])
        const ids = load.view.items.filter(item => belongsToSection(item, next)).map(item => item.id)
        shownIds.current = ids
        setFocusId(ids[0])
      }}
      onToggle={(id) => {
        setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
      }}
      onSelectVisible={(ids) => { setSelected(ids) }}
      onFocus={setFocusId}
      onNote={(author, id, text) => { writeDraft(author, id, { note: text }) }}
      onDecide={submit}
      onAnswer={answerQuestion}
      onAct={runAction}
      onRead={setRead}
      onReadAll={markAllRead}
      onSearch={searchRemote === undefined ? undefined : (query, signal) => searchRemote({ query }, signal)}
    />
  )
}

/** A failed-automation alert carries the rule name as its title; the heading is worded here, in the reader's locale. */
function wordAlerts(view: InboxView, t: InboxTranslate): InboxView {
  return { ...view, items: wordItems(view.items, t) }
}

function wordItems(items: readonly InboxRow[], t: InboxTranslate): InboxRow[] {
  return items.map(item => item.alertSource === 'automations'
    ? { ...item, title: t('alert.automation.title', { rule: item.title }) }
    : item)
}

type GroupKey = ReturnType<typeof kindKey>
const GROUP_KEYS: readonly GroupKey[] = INBOX_KIND_KEYS

/** Wait after the last keystroke before the Host searches rows the list left out. */
const SEARCH_DELAY_MS = 300

const TAB_LABEL: Readonly<Record<InboxTab, InboxKey>> = {
  important: 'section.priority', other: 'section.otherTab', later: 'section.snoozedTab', cleared: 'section.doneTab',
}

/** Empty-tab title and body for each tab. */
const TAB_EMPTY: Readonly<Record<InboxTab, readonly [InboxKey, InboxKey]>> = {
  important: ['section.clear', 'section.clearBody'],
  other: ['section.clear', 'section.clearBody'],
  later: ['section.snoozedEmpty', 'section.snoozedEmptyBody'],
  cleared: ['section.doneEmpty', 'section.doneEmptyBody'],
}

/** Group of a row: rows group by kind inside the tab that holds them. */
function groupKey(item: InboxRow): GroupKey {
  return rowKindKey(item)
}

function belongsToSection(item: InboxRow, tab: InboxTab): boolean {
  return tabOf(item.section) === tab
}

function Loaded({
  load, t, locale, section, openedFromElsewhere, focusId, selected, note, reply, feedback,
  laterUndo, completionUndo, resolved, onReopen, onSnooze, onFeedbackDone, cancellable, onUndoApproval,
  held, deciding, reload, threshold, onSection, onToggle, onSelectVisible, onFocus, onNote, onDecide, onReplyChange, onReply, onLater,
  detailItem, showDetailCrumb, links, onAnswer, onAct, onRead, onReadAll, onSearch,
}: {
  readonly onAnswer: ((id: string, answers: readonly InboxQuestionAnswerItem[]) => void) | undefined
  readonly onAct: ((id: string, index: number) => void) | undefined
  readonly onRead: ((ids: readonly string[], read: boolean) => void) | undefined
  readonly onReadAll: (() => void) | undefined
  readonly onSearch: ((query: string, signal: AbortSignal) => Promise<RemoteResult<InboxSearchResult>>) | undefined
  readonly detailItem: string | undefined
  readonly showDetailCrumb: ShowDetailCrumb | undefined
  readonly links: InboxLinks
  readonly load: Ready
  readonly t: InboxTranslate
  readonly locale: string | undefined
  readonly section: InboxTab
  readonly openedFromElsewhere: boolean
  readonly focusId: string | undefined
  readonly selected: readonly string[]
  readonly note: string
  readonly reply: string
  readonly feedback: Feedback | undefined
  /** Key of the newest approval that can still be undone. */
  readonly cancellable: number | undefined
  readonly onUndoApproval: () => void
  /** Items with an unanswered approval; their own actions are disabled. */
  readonly held: readonly string[]
  readonly onFeedbackDone: () => void
  readonly laterUndo: readonly string[]
  readonly completionUndo: InboxRow | undefined
  readonly resolved: readonly Resolved[]
  readonly onReopen: ((item: InboxRow) => void) | undefined
  readonly onSnooze: ((ids: readonly string[], until: number) => void) | undefined
  readonly onReplyChange: (author: InboxViewer, id: string, text: string) => void
  readonly onReply: ((author: InboxViewer, id: string) => void) | undefined
  readonly onLater: ((ids: readonly string[], later: boolean) => void) | undefined
  readonly deciding: boolean
  readonly reload: () => void
  readonly threshold: number
  readonly onSection: (section: InboxTab) => void
  readonly onToggle: (id: string) => void
  readonly onSelectVisible: (ids: readonly string[]) => void
  readonly onFocus: (id: string | undefined) => void
  readonly onNote: (author: InboxViewer, id: string, note: string) => void
  readonly onDecide: (ids: readonly string[], decision: InboxDecisionName, withNote: boolean, scope?: InboxAllowanceScope) => void
}): ReactNode {
  const { view } = load
  const busy = deciding || load.refreshing
  const [search, setSearch] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [kindFilter, setKindFilter] = useState<GroupKey>()
  const [sort, setSort] = useState<InboxSort>('newest')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [laterMenuOpen, setLaterMenuOpen] = useState(false)
  const columnRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (cancellable === undefined) return
    const focused = document.activeElement
    if (!columnRef.current?.contains(focused) || (focused instanceof HTMLButtonElement && focused.disabled)) columnRef.current?.focus()
  }, [cancellable])
  const query = search.trim().toLocaleLowerCase(locale)
  const asked = search.trim()
  const [found, setFound] = useState<{ readonly query: string; readonly result: InboxSearchResult }>()
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => {
    if (!view.truncated || asked === '' || onSearch === undefined) { setFound(undefined); return }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void onSearch(asked, controller.signal).then((result) => {
        if (!controller.signal.aborted) setFound(result.ok ? { query: asked, result: result.value } : undefined)
      }, () => {
        // A failed server search leaves the rows already loaded in place.
        if (!controller.signal.aborted) setFound(undefined)
      })
    }, SEARCH_DELAY_MS)
    return () => { clearTimeout(timer); controller.abort() }
  }, [view.truncated, asked, onSearch])
  const searched = found?.query === asked ? found.result : undefined
  const searchable = searched === undefined ? view.items : [
    ...view.items,
    ...wordItems(searched.items.filter(item => !view.items.some(known => known.id === item.id)), t),
  ]
  const grouped = new Map<GroupKey, [InboxRow, ...InboxRow[]]>()
  const presentKinds = new Set<GroupKey>()
  for (const item of searchable) {
    if (!belongsToSection(item, section)) continue
    const kind = groupKey(item)
    presentKinds.add(kind)
    if (kindFilter !== undefined && kind !== kindFilter) continue
    if (unreadOnly && item.read) continue
    if (query !== '' && ![item.title, item.body, item.from].some(field => field.toLocaleLowerCase(locale).includes(query))) continue
    const group = grouped.get(kind)
    if (group) group.push(item)
    else grouped.set(kind, [item])
  }
  const groups = GROUP_KEYS.flatMap((kind) => {
    const rows = grouped.get(kind)
    return rows === undefined ? [] : [[kind, sortTabRows(rows, section, sort)] as const]
  })
  const filtering = kindFilter !== undefined || unreadOnly
  const visible = groups.flatMap(([, items]) => items)
  const visibleIds = visible.map(item => item.id)
  const selectedVisible = selected.filter(id => visibleIds.includes(id))
  const all = visible.length > 0 && visible.every(item => selectedVisible.includes(item.id))
  const some = selectedVisible.length > 0
  const peeked = detailItem === undefined ? undefined : view.items.find(item => item.id === detailItem)
  const focused = detailItem === undefined ? visible.find(item => item.id === focusId) : peeked
  const laterSelection = visible.filter(item => selectedVisible.includes(item.id) && item.state === 'open'
    && item.notice === undefined && (item.section !== 'later' || item.deferred)).map(item => item.id)
  const restoring = laterSelection.length > 0 && visible.filter(item => laterSelection.includes(item.id)).every(item => item.section === 'later')
  const counts = new Map(INBOX_TABS.map(id => [id, view.items.filter(item => belongsToSection(item, id)).length]))
  const waiting = view.items.filter(item => belongsToSection(item, 'important')).length

  const [showDetail, setShowDetail] = useState(openedFromElsewhere || detailItem !== undefined)
  const [showHelp, setShowHelp] = useState(false)
  const helpButton = useRef<HTMLButtonElement>(null)
  const focusIndex = visibleIds.indexOf(focusId ?? '')
  const crumbId = detailItem === undefined && showDetail ? focused?.id : undefined
  const crumbTitle = focused?.title
  useEffect(() => {
    if (crumbId === undefined || crumbTitle === undefined) return
    return showDetailCrumb?.({ id: crumbId, label: crumbTitle, close: () => { setShowDetail(false) } })
  }, [crumbId, crumbTitle, showDetailCrumb])
  const move = (direction: -1 | 1): void => {
    if (detailItem !== undefined) return
    const id = showDetail ? moveFocus(visibleIds, focusId, direction) : visibleIds[direction === 1 ? 0 : visibleIds.length - 1]
    onFocus(id)
    if (id !== undefined) setShowDetail(true)
  }
  /** The reading pane is on screen: always in the two-pane layout, after opening an item in the single-pane one. */
  const detailVisible = (): boolean => showDetail || Number(columnRef.current?.clientWidth) > NARROW_PX
  const commands = [
    { keys: ['J', 'K'], label: t('keys.move') },
    { keys: ['1', '2', '3'], label: t('keys.answer') },
    { keys: ['⌘↵'], label: t('action.approve') },
    { keys: ['U'], label: t('keys.read') },
    { keys: ['Esc'], label: t('keys.dismiss') },
    { keys: ['X'], label: t('list.selectMode') },
    ...(onLater === undefined ? [] : [{ keys: ['H'], label: t('later.save') }]),
    { keys: ['Z'], label: t('later.undo') },
  ]
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a'
      && !(event.target instanceof HTMLTextAreaElement) && !ownsEscape(event.target) && visibleIds.length > 0 && !busy) {
      event.preventDefault()
      onSelectVisible(all ? [] : visibleIds)
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === 'Enter'
      && !event.nativeEvent.isComposing && !event.repeat && !busy && detailVisible() && focused !== undefined
      && !(event.target instanceof HTMLElement && event.target.id === 'inbox-reply-text') && accepts(focused, 'approved')) {
      event.preventDefault()
      onDecide([focused.id], 'approved', true)
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Escape') {
      if (showHelp) { setShowHelp(false); helpButton.current?.focus(); return }
      if (event.target instanceof HTMLTextAreaElement) {
        event.preventDefault()
        event.currentTarget.focus()
      } else if (some && !ownsEscape(event.target)) {
        event.preventDefault()
        onSelectVisible([])
      } else if (showDetail && detailItem === undefined && !ownsEscape(event.target)) {
        setShowDetail(false)
      }
      return
    }
    if (event.repeat) return
    if (event.target instanceof HTMLTextAreaElement || ownsEscape(event.target)) return
    if (event.key.toLowerCase() === 'z' && cancellable !== undefined) {
      event.preventDefault()
      onUndoApproval()
      return
    }
    if (event.key === '?' && !ownsEscape(event.target)) { event.preventDefault(); setShowHelp(open => !open); return }
    if (!busy && event.key.toLowerCase() === 'h' && focused?.state === 'open') {
      if (focused.section !== 'later' && onSnooze !== undefined) {
        event.preventDefault()
        setShowDetail(true)
        setLaterMenuOpen(true)
      } else if (onLater !== undefined && (focused.section !== 'later' || focused.deferred)) {
        event.preventDefault()
        onLater([focused.id], focused.section !== 'later')
      }
      return
    }
    if (!busy && event.key.toLowerCase() === 'z') {
      if (laterUndo.length > 0 && onLater !== undefined) {
        event.preventDefault()
        onLater(laterUndo, false)
      } else if (completionUndo !== undefined && onReopen !== undefined) {
        event.preventDefault()
        onReopen(completionUndo)
      }
      return
    }
    if (!busy && event.key.toLowerCase() === 'x' && focused !== undefined) {
      event.preventDefault()
      setSelectMode(true)
      onToggle(focused.id)
      return
    }
    if (event.key === 'Enter' && focused?.canReply && onReply !== undefined && event.target === event.currentTarget) {
      event.preventDefault()
      setShowDetail(true)
      requestAnimationFrame(() => document.getElementById('inbox-reply-text')?.focus())
      return
    }
    const action = readingKey(event.key.toLowerCase())
    if (action === undefined || busy) return
    if (action === 'next' || action === 'prev') {
      event.preventDefault()
      move(action === 'next' ? 1 : -1)
      return
    }
    if (!detailVisible() || focused === undefined) return
    if (action === 'toggle-read') {
      if (focused.state === 'open' && accepts(focused, 'done')) onDecide([focused.id], 'done', false)
      else if (focused.completion !== undefined && onReopen !== undefined) onReopen(focused)
      else return
      event.preventDefault()
      return
    }
    const decision = action.startsWith('choice-') ? actionsFor(focused)[Number(action.slice(-1)) - 1] : action
    if (decision === undefined || !accepts(focused, decision as InboxDecisionName)) return
    event.preventDefault()
    onDecide([focused.id], decision as InboxDecisionName, true)
  }

  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const tabbableId = focused?.id ?? visibleIds[0]
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.target instanceof HTMLTextAreaElement) return
    const target = rovingTarget(event.key, visibleIds.findIndex(id => id === tabbableId), visibleIds.length, 'vertical')
    const id = target === undefined ? undefined : visibleIds[target]
    if (id === undefined) return
    event.preventDefault()
    onFocus(id)
    setShowDetail(true)
    rowButtons.current.get(id)?.focus()
  }
  const onTabsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (deciding || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const target = rovingTarget(event.key, INBOX_TABS.indexOf(section), INBOX_TABS.length, 'horizontal')
    const id = target === undefined ? undefined : INBOX_TABS[target]
    if (id === undefined) return
    event.preventDefault()
    onSection(id)
    setShowDetail(false)
    setLaterMenuOpen(false)
    document.getElementById(`inbox-tab-${id}`)?.focus()
  }

  const failureNotice = (
    <div className={css.notice}>
      <p className={css.failure} role="alert">{t(load.failure?.key ?? 'error.generic', { count: load.failure?.count ?? 0 })}</p>
      <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('page.retry')}</Button>
    </div>
  )
  const toasts = feedback && <Toast
    key={feedback} text={t(feedback)} tone="success" holdMs={8000} onDone={onFeedbackDone}
    {...(!busy && laterUndo.length > 0 && onLater ? {
      actions: [{ label: t('later.undo'), prefix: ' ', onClick: () => { onLater(laterUndo, false) } }],
    } : !busy && completionUndo && onReopen ? {
      actions: [{ label: t('later.undo'), prefix: ' ', onClick: () => { onReopen(completionUndo) } }],
    } : {})} />
  const renderDetail = (item: InboxRow): ReactNode => (
    <Detail
      key={item.id}
      item={item}
      links={links}
      onLeave={detailItem === undefined ? () => { setShowDetail(false) } : undefined}
      day={view.generatedAt} locale={locale}
      t={t}
      note={note}
      reply={reply}
      onReplyChange={(text) => { onReplyChange(view.viewer, item.id, text) }}
      onReply={item.canReply && onReply ? () => { onReply(view.viewer, item.id) } : undefined}
      onLater={onLater && item.notice === undefined && item.state === 'open' && (item.section !== 'later' || item.deferred)
        ? () => { onLater([item.id], item.section !== 'later') } : undefined}
      onSnooze={onSnooze && item.notice === undefined && item.state === 'open' && item.section !== 'later'
        ? (until) => { onSnooze([item.id], until) } : undefined}
      onReopen={onReopen && item.completion !== undefined ? () => { onReopen(item) } : undefined}
      laterMenuOpen={laterMenuOpen}
      setLaterMenuOpen={setLaterMenuOpen}
      laterLabel={t(item.section === 'later' ? 'later.restore' : 'later.save')}
      disabled={busy || held.includes(item.id)}
      onNote={(text) => { onNote(view.viewer, item.id, text) }}
      navigation={detailItem !== undefined ? undefined : {
        hasPrevious: focusIndex > 0,
        hasNext: focusIndex < visible.length - 1,
        onPrevious: () => { move(-1) },
        onNext: () => { move(1) },
        onBack: () => {
          setShowDetail(false)
          requestAnimationFrame(() => rowButtons.current.get(item.id)?.focus())
        },
      }}
      onDecide={(decision, scope) => { onDecide([item.id], decision, true, scope) }}
      onAnswer={onAnswer === undefined ? undefined : (answers) => { onAnswer(item.id, answers) }}
      onAct={onAct === undefined ? undefined : (index) => { onAct(item.id, index) }}
      onRead={onRead === undefined || item.notice !== undefined || item.review !== undefined || item.state !== 'open'
        ? undefined : () => { onRead([item.id], !item.read) }}
    />
  )

  if (detailItem !== undefined) {
    return (
      <article ref={columnRef} className={css.peek} tabIndex={0} onKeyDown={onKeyDown}>
        {load.failure === undefined ? null : failureNotice}
        {toasts}
        {focused === undefined
          ? <EmptyState compact icon={<IconArchiveCheckOutlineRegular size={20} />} title={t('peek.gone')} body={t('peek.goneBody')} />
          : renderDetail(focused)}
      </article>
    )
  }

  const head = (
    <div className={css.head}>
      <PageHeader
        title={t('page.title')}
        subtitle={waiting > 0 ? t('page.waiting', { count: waiting }) : t('page.caughtUp')}
        actions={<>
          <Menu open={filterOpen} portal align="end" autoFocus onClose={() => { setFilterOpen(false) }}
            anchor={<Tooltip label={t('filter.label')}>
              <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('filter.label')} aria-haspopup="menu"
                aria-expanded={filterOpen} aria-pressed={filtering || sort !== 'newest'} onClick={() => { setFilterOpen(open => !open) }}>
                <IconSlidersTwoOutlineRegular size={16} />
              </Button>
            </Tooltip>}
            selectedIds={[kindFilter === undefined ? 'type:all' : `type:${kindFilter}`, `sort:${sort}`, ...unreadOnly ? ['unread'] : []]}
            items={[
              { type: 'label', id: 'type', text: t('filter.type') },
              { id: 'type:all', label: t('filter.all') },
              ...GROUP_KEYS.filter(kind => presentKinds.has(kind)).map(kind => ({ id: `type:${kind}`, label: t(kind) })),
              { type: 'separator', id: 'sep-sort' },
              { type: 'label', id: 'sort', text: t('filter.sort') },
              ...INBOX_SORTS.map(order => ({ id: `sort:${order}`, label: t(`filter.${order}`) })),
              { type: 'separator', id: 'sep-unread' },
              { id: 'unread', label: t('filter.unread') },
            ]}
            onSelect={(id) => {
              setFilterOpen(false)
              onSelectVisible([])
              setShowDetail(false)
              if (id === 'unread') { setUnreadOnly(on => !on); return }
              const order = INBOX_SORTS.find(candidate => `sort:${candidate}` === id)
              if (order !== undefined) { setSort(order); return }
              setKindFilter(GROUP_KEYS.find(kind => `type:${kind}` === id))
            }} />
          <Menu open={moreOpen} portal align="end" autoFocus onClose={() => { setMoreOpen(false) }}
            anchor={<Tooltip label={t('more.label')}>
              <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('more.label')} aria-haspopup="menu"
                aria-expanded={moreOpen} onClick={() => { setMoreOpen(open => !open) }}>
                <IconEllipsisOutlineRegular size={16} />
              </Button>
            </Tooltip>}
            items={[
              { id: 'export', label: t('more.export') },
              ...(links.openReauth === undefined ? [] : [{ id: 'settings', label: t('more.settings') }]),
            ]}
            onSelect={(id) => {
              setMoreOpen(false)
              if (id === 'export') saveCsv(inboxCsv(view.items), view.generatedAt)
              else links.openReauth?.()
            }} />
          {onReadAll !== undefined && view.items.some(item => !item.read && item.notice === undefined) && (
            <Button variant="ghost" size="sm" onClick={onReadAll} disabled={busy}>{t('read.all')}</Button>
          )}
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} title={t('page.refresh')} onClick={reload} disabled={busy}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </>} />
      {load.failure === undefined ? null : failureNotice}
      {toasts}
      <div className={css.queueBar}>
        <div className={css.tabs} role="tablist" aria-label={t('page.title')} onKeyDown={onTabsKeyDown}>
          {INBOX_TABS.map(id => (
            <button
              key={id}
              type="button"
              className={css.tab}
              role="tab"
              id={`inbox-tab-${id}`}
              data-selected={section === id ? 'true' : undefined}
              aria-selected={section === id}
              tabIndex={section === id ? 0 : -1}
              disabled={deciding}
              onClick={() => { onSection(id); setShowDetail(false); setLaterMenuOpen(false) }}
            >
              {t(TAB_LABEL[id])}
              <span className={css.count}>{counts.get(id)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
  const foldedList = (
    resolved.some(entry => entry.tab === section) && <ul className={css.folded} aria-label={t('resolved.label')}>
      {resolved.filter(entry => entry.tab === section
        && view.items.find(item => item.id === entry.id)?.state !== 'open').map((entry) => {
        const settled = view.items.find(item => item.id === entry.id)
        const undo = entry.decision === 'done' && settled?.completion !== undefined && onReopen !== undefined
          ? () => { onReopen(settled) } : undefined
        return <li key={entry.id}>
          <IconCheckOutlineRegular size={14} />
          <span className={css.foldedTitle}>{t(`resolved.${entry.decision}`, { title: entry.title })}</span>
          {undo !== undefined && <Button size="sm" variant="ghost" disabled={busy} onClick={undo}>{t('later.undo')}</Button>}
        </li>
      })}
    </ul>
  )
  return (
    <article ref={columnRef} className={css.column} aria-labelledby={`inbox-tab-${section}`} tabIndex={0} onKeyDown={onKeyDown}>
      {view.items.length === 0 && head}
      {view.items.length === 0 ? <EmptyState className={/* v8 ignore next -- CSS Modules type every class as optional. */ css.inboxEmpty ?? ''}
        icon={<IconArchiveCheckOutlineRegular size={20} />} title={t('section.empty')} body={t('section.emptyBody')} /> :
        <div className={css.panes} data-pane={showDetail && focused ? 'detail' : 'queue'}>
          <div className={css.queue}>
            {head}
            <div className={css.filters}>
              <label className={css.search}>
                <IconSearchOutlineRegular size={16} />
                <input type="search" value={search} aria-label={t('list.search')} placeholder={t('list.search')}
                  onChange={(event) => { setSearch(event.target.value); onSelectVisible([]); setShowDetail(false) }} />
              </label>
              <Button size="sm" variant="ghost" aria-pressed={selectMode} onClick={() => {
                setSelectMode(!selectMode)
                if (selectMode) onSelectVisible([])
              }}>{t('list.selectMode')}</Button>
              <Button ref={helpButton} variant="ghost" size="sm" className={css.iconButton} title={t('keys.help')}
                aria-label={t('keys.help')} aria-expanded={showHelp} aria-controls="inbox-key-help"
                onClick={() => { setShowHelp(open => !open) }}><IconQuestionOutlineRegular size={16} /></Button>
              {showHelp && <div id="inbox-key-help" className={css.keyboardHelp} role="region" aria-label={t('keys.help')}>
                <p>{t('keys.hint')}</p>
              </div>}
            </div>

            {visible.length === 0 ? <>{foldedList}<EmptyState className={/* v8 ignore next -- CSS Modules type every class as optional. */ css.empty ?? ''} compact icon={<IconArchiveCheckOutlineRegular size={20} />}
              title={t(query === '' && !filtering ? TAB_EMPTY[section][0] : 'section.noResults')}
              body={t(query === '' && !filtering ? TAB_EMPTY[section][1] : 'section.noResultsBody')}
              primary={query === '' && !filtering ? undefined : <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setKindFilter(undefined); setUnreadOnly(false) }}>{t(filtering ? 'filter.clear' : 'list.clearSearch')}</Button>} /></> : (
              <>
                {(selectMode || some) && <div className={css.tools}>
                  <input type="checkbox" className={css.selectVisible} aria-label={t('list.selectAll')}
                    title={t('list.selectAll')} ref={(node) => { if (node !== null) node.indeterminate = some && !all }}
                    checked={all} onChange={() => { onSelectVisible(all ? [] : visibleIds) }} />
                  {some && <Batch
                    t={t}
                    items={visible}
                    selected={selectedVisible}
                    disabled={busy}
                    onDecide={(decision) => { onDecide(batchIds(visible, selectedVisible, decision), decision, false) }}
                    onLater={onLater === undefined ? undefined : () => { onLater(laterSelection, !restoring) }}
                    onSnooze={onSnooze === undefined || restoring ? undefined : (until) => { onSnooze(laterSelection, until) }}
                    laterLabel={t(restoring ? 'later.restore' : 'later.save')}
                    laterDisabled={laterSelection.length === 0}
                  />}
                </div>}
                <div
                  className={css.list}
                  role="group"
                  aria-label={t('list.label')}
                  data-long={visible.length > threshold ? 'true' : undefined}
                  onKeyDown={onListKeyDown}
                >
                  {foldedList}
                  {groups.map(([kind, items]) => (
                    <section key={kind} className={css.group}>
                      <h3 className={css.groupHead}><KindIcon kind={items[0].kind} size={14} />{t(kind)}
                        <span className={css.count}>{items.length}</span></h3>
                      <ul className={css.groupRows}>{items.map(item => (
                        <Row
                          key={item.id}
                          item={item}
                          day={view.generatedAt} locale={locale}
                          t={t}
                          current={item.id === focusId}
                          tabbable={item.id === tabbableId}
                          buttons={rowButtons.current}
                          selectable={selectMode || some}
                          checked={selectedVisible.includes(item.id)}
                          onToggle={() => { onToggle(item.id) }}
                          onFocus={() => { onFocus(item.id); setLaterMenuOpen(false); setShowDetail(true) }}
                        />
                      ))}</ul>
                    </section>
                  ))}
                </div>
              </>
            )}
            {view.truncated ? <p className={css.truncated}>{t(searched === undefined ? 'truncated' : searched.truncated ? 'search.limited' : 'search.all')}</p> : null}
            <div className={css.shortcutBar} aria-label={t('keys.help')}>
              {commands.map(({ keys, label }) => <span key={keys[0]}>{keys.map(key => <kbd key={key}>{key}</kbd>)} {label}</span>)}
            </div>
          </div>
          {focused === undefined ? <div className={css.prompt}>
            <EmptyState compact icon={<IconArchiveCheckOutlineRegular size={20} />} title={t('detail.select')} body={t('detail.choose')} />
          </div> : renderDetail(focused)}
        </div>}
      {view.items.length === 0 && view.truncated && <p className={css.truncated}>{t('truncated')}</p>}
    </article>
  )
}

/** Ids a batch can settle. Approving a tool call needs its arguments on screen, which only the item's detail shows. */
function batchIds(items: readonly InboxRow[], selected: readonly string[], decision: InboxDecisionName): string[] {
  return applicableIds(decision === 'approved' ? items.filter(item => item.toolCall === undefined) : items, selected, decision)
}

/** Whether the focused control uses Escape itself: a native select or a text-like input. */
function ownsEscape(target: EventTarget): boolean {
  return target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== 'checkbox')
}

function Batch({
  t, items, selected, disabled, onDecide, onLater, onSnooze, laterLabel, laterDisabled,
}: {
  readonly t: InboxTranslate
  readonly items: readonly InboxRow[]
  readonly selected: readonly string[]
  readonly disabled: boolean
  readonly onLater: (() => void) | undefined
  readonly onSnooze: ((until: number) => void) | undefined
  readonly laterLabel: string
  readonly laterDisabled: boolean
  readonly onDecide: (decision: InboxDecisionName) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const unreviewed = applicableIds(items, selected, 'approved').length - batchIds(items, selected, 'approved').length
  const refused = items.filter(item => selected.includes(item.id) && item.authority?.limit !== undefined).length
  return (
    <span className={css.actions}>
      <span>{t('batch.count', { count: selected.length })}</span>
      {unreviewed > 0 && <span role="status">{t('batch.toolCalls', { count: unreviewed })}</span>}
      {refused > 0 && <span role="status">{t('batch.authority', { count: refused })}</span>}
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || batchIds(items, selected, 'approved').length === 0}
        onClick={() => { onDecide('approved') }}
      >{t('batch.approve')}</Button>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || applicableIds(items, selected, 'rejected').length === 0}
        onClick={() => { onDecide('rejected') }}
      >{t('batch.reject')}</Button>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || applicableIds(items, selected, 'done').length === 0}
        onClick={() => { onDecide('done') }}
      >{t('batch.done')}</Button>
      {onSnooze ? <LaterMenu t={t} disabled={disabled || laterDisabled} open={open} setOpen={setOpen} onPick={onSnooze} /> : onLater && <Button size="sm" variant="ghost" disabled={disabled || laterDisabled} onClick={onLater}
        icon={<IconClockOutlineRegular size={14} />}>{laterLabel}</Button>}
    </span>
  )
}

function Row({
  item, day, locale, t, current, tabbable, buttons, selectable, checked, onToggle, onFocus,
}: {
  readonly item: InboxRow
  readonly day: number
  readonly locale: string | undefined
  readonly t: InboxTranslate
  readonly current: boolean
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly selectable: boolean
  readonly checked: boolean
  readonly onToggle: () => void
  readonly onFocus: () => void
}): ReactNode {
  const state = settledLabel(item.state)
  const lapsed = isLapsed(item, day)
  return (
    <li className={css.item} data-current={current ? 'true' : undefined} data-active={item.state === 'open' ? 'true' : undefined}>
      {selectable && <input
        type="checkbox"
        className={css.check}
        checked={checked}
        tabIndex={tabbable ? 0 : -1}
        aria-label={t('list.select', { title: item.title })}
        onChange={onToggle}
      />}
      <button
        type="button"
        className={css.row}
        tabIndex={tabbable ? 0 : -1}
        ref={(node) => { if (node === null) buttons.delete(item.id); else buttons.set(item.id, node) }}
        data-current={current ? 'true' : undefined}
        aria-current={current ? 'true' : undefined}
        aria-label={item.from === '' ? t('list.openUnsigned', { title: item.title }) : t('list.open', { title: item.title, from: item.from })}
        onClick={onFocus}
      >
        {!selectable && <span className={css.kindTile} data-kind={item.kind}><KindIcon kind={item.kind} size={16} /></span>}
        <span className={css.text}>
          <span className={css.titleLine}>
            {!item.read && <span className={css.unread} role="img" aria-label={t('unread')} />}
            <span className={css.title} title={shownTitle(item, t)}>{shownTitle(item, t)}</span>
            <span className={css.time}>{formatTime(item.createdAt, day, locale)}</span>
          </span>
          <span className={css.summary}>{shownBody(item, t).trim() === '' ? t('list.summaryEmpty') : shownBody(item, t)}</span>
          <span className={css.meta}>
            {item.from !== '' && <>
              <Avatar kind={item.fromAgent ? 'agent' : 'human'} name={item.from} size={20} />
              <span>{item.from}</span>
            </>}
            <span className={css.kindPill} data-kind={item.kind}>{t(rowKindKey(item))}</span>
            {state === undefined ? null : <span>{t(state)}</span>}
            {item.state === 'open' && item.snoozedUntil !== undefined && <span>{t('row.wakes', { time: formatTime(item.snoozedUntil, day, locale) })}</span>}
            {lapsed ? <span className={css.expired}>{t('state.expired')}</span>
              : item.state === 'open' && item.expiresAt !== undefined && <span>{t('row.expires', { time: formatTime(item.expiresAt, day, locale) })}</span>}
          </span>
        </span>
      </button>
    </li>
  )
}

function KindIcon({ kind, size }: { readonly kind: string; readonly size: number }): ReactNode {
  switch (kind) {
    case 'approval': return <IconShieldOutlineRegular size={size} />
    case 'requisition': return <IconUserOutlineRegular size={size} />
    case 'proposal': return <IconPlanOutlineRegular size={size} />
    case 'draft': return <IconSparkleRegular size={size} />
    case 'reminder': return <IconClockOutlineRegular size={size} />
    case 'alert': return <IconWarningTriangleOutlineRegular size={size} />
    case 'mention': return <IconLinkOutlineRegular size={size} />
    case 'assignment': return <IconUserOutlineRegular size={size} />
    default: return <IconArchiveCheckOutlineRegular size={size} />
  }
}

function Detail({
  item, day, locale, t, note, disabled, onNote, onDecide, navigation, links, onLeave,
  reply, onReplyChange, onReply, onLater, onSnooze, onReopen, laterMenuOpen, setLaterMenuOpen, laterLabel, onAnswer, onAct, onRead,
}: {
  readonly item: InboxRow
  readonly day: number
  readonly locale: string | undefined
  readonly t: InboxTranslate
  readonly note: string
  readonly disabled: boolean
  readonly onNote: (note: string) => void
  readonly reply: string
  readonly onReplyChange: (text: string) => void
  readonly onReply: (() => void) | undefined
  readonly onLater: (() => void) | undefined
  readonly onSnooze: ((until: number) => void) | undefined
  readonly onReopen: (() => void) | undefined
  readonly laterMenuOpen: boolean
  readonly setLaterMenuOpen: (open: boolean) => void
  readonly laterLabel: string
  readonly navigation: DetailNavigation | undefined
  readonly links: InboxLinks
  /** Close the page's own detail before another surface opens over it; absent inside the side peek. */
  readonly onLeave: (() => void) | undefined
  readonly onDecide: (decision: InboxDecisionName, scope?: InboxAllowanceScope) => void
  readonly onAnswer: ((answers: readonly InboxQuestionAnswerItem[]) => void) | undefined
  readonly onAct: ((index: number) => void) | undefined
  readonly onRead: (() => void) | undefined
}): ReactNode {
  const actions = actionsFor(item)
  const rowActions = item.actions ?? []
  const limit = actions.length === 0 ? undefined : authorityKey(item.authority)
  const facts = item.basis.facts ?? []
  const state = settledLabel(item.state)
  return (
    <section className={css.detail} aria-labelledby="inbox-detail-title">
      <div className={css.detailBar}>
        {navigation && <Button variant="ghost" size="sm" className={css.backButton} title={t('detail.back')}
          aria-label={t('detail.back')} onClick={navigation.onBack}>
          <IconChevronLeftOutlineRegular size={16} />
        </Button>}
        <span className={css.detailKind}>{t(rowKindKey(item))}</span>
        {item.risk !== undefined && <span className={css.risk} data-risk={item.risk}>{t(`risk.${item.risk}`)}</span>}
        <div className={css.sender}>
          {item.from !== '' && <span className={css.avatar} data-from={item.fromAgent ? 'agent' : 'human'}
            aria-hidden="true">{avatarLetter(item.from)}</span>}
          <p className={css.metaLine}>
            {item.from !== '' && <span>{t('detail.from', { from: item.from })}</span>}
            <span>{formatTime(item.createdAt, day, locale)}</span>
          </p>
        </div>
        {navigation && <div className={css.detailNavigation}>
          <Button variant="ghost" size="sm" className={css.iconButton} title={t('detail.previous')}
            aria-label={t('detail.previous')} disabled={!navigation.hasPrevious} onClick={navigation.onPrevious}>
            <IconChevronUpOutlineRegular size={16} />
          </Button>
          <Button variant="ghost" size="sm" className={css.iconButton} title={t('detail.next')}
            aria-label={t('detail.next')} disabled={!navigation.hasNext} onClick={navigation.onNext}>
            <IconChevronDownOutlineRegular size={16} />
          </Button>
        </div>}
      </div>
      <div className={css.detailScroll}>
        <div className={css.detailContent}>
          <h2 id="inbox-detail-title" className={css.detailTitle}>{shownTitle(item, t)}</h2>
          <div className={css.statusLine}>
            <span className={css.detailStatus} data-state={item.state}>{t(state ?? 'state.open')}</span>
            {item.snoozedUntil !== undefined && <span>{t('later.until', { time: formatTime(item.snoozedUntil, day, locale) })}</span>}
            {isLapsed(item, day) ? <span className={css.expired}>{t('state.expired')}</span>
              : item.expiresAt !== undefined && <span>{t('detail.expires', { time: formatTime(item.expiresAt, day, locale) })}</span>}
            {item.decision !== undefined && <span>{item.decision.scope === undefined
              ? t('decision.byPlain', { name: item.decision.by })
              : t('decision.by', { name: item.decision.by, scope: t(`scope.${item.decision.scope}`) })}</span>}
          </div>
          {item.riskNote !== undefined && <p className={css.field}>{item.riskNote}</p>}
          {item.draft !== undefined && <div className={css.field}>
            <span className={css.fieldName}>{item.draft.to.join(', ')}</span>
            {item.draft.subject === undefined ? null : <strong>{item.draft.subject}</strong>}
            <pre className={css.toolCallArguments}>{item.draft.body}</pre>
          </div>}
          {shownBody(item, t).trim() === '' ? <p className={css.body}>{t('detail.bodyEmpty')}</p> : <p className={css.body}>{shownBody(item, t)}</p>}
          {item.toolCall === undefined || item.plain === undefined ? null
            : <p className={css.preview}>{plainSentence(item, item.plain, t)}</p>}
          {item.plain === undefined && item.toolCall === undefined ? null : <CallDetails item={item} t={t} />}
          <div className={css.basis}>
            <h3 className={css.basisTitle}>{t('basis.title')}</h3>
            {(item.basis.trigger === undefined || item.plain?.autonomy === true) && item.basis.triage === undefined
              && facts.length === 0 && item.basis.diff === undefined
              ? <p className={css.field}>{t('basis.empty')}</p>
              : (
                <>
                  {item.basis.trigger === undefined || item.plain?.autonomy === true ? null : (
                    <p className={css.field}><span className={css.fieldName}>{t('basis.trigger')}</span>{item.basis.trigger}</p>
                  )}
                  {item.basis.triage === undefined ? null : (
                    <p className={css.field}><span className={css.fieldName}>{t('basis.triage')}</span>{item.basis.triage}</p>
                  )}
                  {facts.length === 0 ? null : (
                    <div className={css.field}>
                      <span className={css.fieldName}>{t('basis.facts')}</span>
                      <ul className={css.fact}>{facts.map((fact, index) => <li key={`${fact}-${String(index)}`}>{fact}</li>)}</ul>
                    </div>
                  )}
                  {item.basis.diff === undefined ? null : (
                    <div className={css.field}>
                      <span className={css.fieldName}>{t('basis.diff')}</span>
                      <pre className={css.diff}>{item.basis.diff}</pre>
                    </div>
                  )}
                </>
              )}
          </div>
          <SourceLink item={item} links={links} disabled={disabled} onLeave={onLeave} t={t} />
          <section className={css.timeline} aria-labelledby="inbox-timeline-title">
            <h3 id="inbox-timeline-title" className={css.basisTitle}>{t('detail.timeline')}</h3>
            <div className={css.timelineRow}>
              <IconClockOutlineRegular size={16} />
              <span>{t('detail.received')}</span>
              <time dateTime={new Date(item.createdAt).toISOString()}>{formatTime(item.createdAt, day, locale)}</time>
            </div>
          </section>
          {onReply && <form className={css.reply} onSubmit={(event) => { event.preventDefault(); onReply() }}>
            <label htmlFor="inbox-reply-text">{t('reply.label')}</label>
            <textarea id="inbox-reply-text" className={css.replyInput} rows={3} maxLength={4000}
              value={reply} placeholder={t('reply.placeholder')}
              onChange={(event) => { onReplyChange(event.target.value) }} disabled={disabled}
              onKeyDown={(event) => {
                const shortcut = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
                if (event.key !== 'Enter' || !shortcut || event.nativeEvent.isComposing) return
                event.preventDefault()
                if (!disabled && reply.trim() !== '' && !event.repeat) event.currentTarget.form?.requestSubmit()
              }} />
            <div className={css.replyActions}>
              <span aria-hidden="true">{t('reply.shortcut')}</span>
              <Button type="submit" variant="outline" size="sm" aria-keyshortcuts="Control+Enter Meta+Enter"
                disabled={disabled || reply.trim() === ''}>{t('reply.send')}</Button>
            </div>
          </form>}
          {item.question !== undefined && <QuestionCard question={item.question} open={item.state === 'open'} t={t}
            disabled={disabled || onAnswer === undefined} onAnswer={onAnswer} />}
          {item.mirrored === true && item.state === 'open' && <p className={css.field}>{t('mirrored.note')}</p>}
          {rowActions.length > 0 && <div className={css.reviewLink}>
            {rowActions.map(action => action.kind === 'retry'
              ? onAct !== undefined && <Button key={action.index} variant="outline" size="sm" disabled={disabled}
                onClick={() => { onAct(action.index) }}>{t('action.retry')}</Button>
              : links.openReauth !== undefined && <Button key={action.index} variant="outline" size="sm" disabled={disabled}
                onClick={links.openReauth}>{t('action.reauth', { provider: action.provider })}</Button>)}
          </div>}
          {limit !== undefined && <p id="inbox-authority" className={css.field}>{t(limit)}</p>}
          {actions.length > 0 && <label className={css.noteLabel}>
            {t('note.label')}
            <textarea className={css.note} value={note} disabled={disabled} onChange={(event) => { onNote(event.target.value) }} />
          </label>}
        </div>
      </div>
      {(actions.length > 0 || onLater || onSnooze || onReopen || onRead) && <div className={css.decisionBar}>
        {actions.map(decision => decision === 'approved' && item.toolCall !== undefined
          ? <ApproveMenu key={decision} t={t} scopes={item.toolCall.allowanceScopes ?? INBOX_ALLOWANCE_SCOPES}
            disabled={disabled || !permits(item, decision)}
            describedBy={permits(item, decision) ? undefined : 'inbox-authority'} onApprove={(scope) => { onDecide(decision, scope) }} />
          : <Button key={decision} type="button" size="sm"
            variant={decision === 'rejected' ? 'outline' : 'accent'} disabled={disabled || !permits(item, decision)}
            {...(permits(item, decision) ? {} : { 'aria-describedby': 'inbox-authority' })}
            icon={decision === 'rejected' ? undefined : <IconCheckOutlineRegular size={14} />}
            onClick={() => { onDecide(decision) }}>
            {t(actionKey(decision, item))}
            <kbd aria-hidden="true">{String(actions.indexOf(decision) + 1)}</kbd>
          </Button>)}
        {onRead && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onRead}>
          {t(item.read ? 'read.unmark' : 'read.mark')}</Button>}
        {onReopen && <Button variant="outline" size="sm" disabled={disabled} onClick={onReopen}>{t('decision.reopen')}</Button>}
        {onSnooze ? <LaterMenu t={t} disabled={disabled} open={laterMenuOpen} setOpen={setLaterMenuOpen} onPick={onSnooze} /> : onLater && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onLater}
          icon={<IconClockOutlineRegular size={14} />}>{laterLabel}<kbd aria-hidden="true">H</kbd></Button>}
      </div>}
    </section>
  )
}

/** The sentence that says what the call does, with the agent's name. */
function plainSentence(item: InboxRow, plain: PlainApproval, t: InboxTranslate): string {
  return t(`plain.${plainKey(plain)}`, {
    from: item.from === '' ? t('plain.someone') : item.from,
    target: plain.call.target ?? '',
    tool: plain.toolName,
  })
}

/** An autonomy item is worded from its parsed call; its stored title is technical text. */
function shownTitle(item: InboxRow, t: InboxTranslate): string {
  return item.plain?.autonomy === true ? plainSentence(item, item.plain, t) : item.title
}

/** An autonomy item explains why it waits; its stored body moves under Details. */
function shownBody(item: InboxRow, t: InboxTranslate): string {
  const plain = item.plain
  if (plain?.autonomy !== true) return item.body
  if (plain.ran === true) return t('reason.ran')
  return t(plain.untrusted === true ? 'reason.draftUntrusted' : 'reason.draft')
}

/** The exact tool, arguments, and stored text, collapsed until the reader asks for them. */
function CallDetails({ item, t }: { readonly item: InboxRow; readonly t: InboxTranslate }): ReactNode {
  const plain = item.plain
  return (
    <details className={css.details}>
      <summary>{t('details.title')}</summary>
      {item.toolCall !== undefined || plain === undefined ? null : (
        <>
          <p className={css.field}><span className={css.fieldName}>{t('toolCall.tool')}</span>{plain.toolName}</p>
          {plain.arguments === undefined ? null : (
            <div className={css.field}>
              <span className={css.fieldName}>{t('toolCall.arguments')}</span>
              <pre className={css.toolCallArguments}>{plain.arguments}</pre>
            </div>
          )}
          {plain.session === undefined ? null : (
            <p className={css.field}><span className={css.fieldName}>{t('details.session')}</span>{plain.session}</p>
          )}
          <div className={css.field}>
            <span className={css.fieldName}>{t('details.original')}</span>
            <pre className={css.toolCallArguments}>{item.body}</pre>
          </div>
        </>
      )}
      {item.toolCall === undefined ? null : <ToolCallDetail call={item.toolCall} t={t} />}
    </details>
  )
}

/** Open the record behind an item, in the side peek or on its owning page. */
function SourceLink({ item, links, disabled, onLeave, t }: {
  readonly item: InboxRow
  readonly links: InboxLinks
  readonly disabled: boolean
  readonly onLeave: (() => void) | undefined
  readonly t: InboxTranslate
}): ReactNode {
  const [state, setState] = useState<'idle' | 'opening' | 'failed'>('idle')
  const { openTaskPeek, openPage, openAutomations } = links
  const notice = item.notice
  let target: { readonly label: InboxKey; readonly open: () => Promise<void> | void } | undefined
  if (notice?.task === true && openTaskPeek !== undefined) {
    // One right-hand surface: the page's detail closes before the peek opens over it.
    target = { label: 'link.task', open: () => { onLeave?.(); queueMicrotask(() => { openTaskPeek(notice.pageId) }) } }
  } else if (notice !== undefined && openPage !== undefined) {
    target = { label: 'link.page', open: () => openPage(notice.spaceId, notice.pageId) }
  } else if (item.alertSource === 'automations' && openAutomations !== undefined) {
    target = { label: 'link.automations', open: openAutomations }
  }
  if (target === undefined) return null
  const { label, open } = target
  const follow = async (): Promise<void> => {
    setState('opening')
    try {
      await open()
      setState('idle')
    } catch (_error: unknown) {
      // The owning page refused or failed to open the record; the item stays shown and says so.
      setState('failed')
    }
  }
  return (
    <div className={css.reviewLink}>
      <Button variant="ghost" size="sm" disabled={disabled || state === 'opening'} onClick={() => { void follow() }}>
        {t(label)}
      </Button>
      {state === 'failed' && <p className={css.failure} role="alert">{t('link.failed')}</p>}
    </div>
  )
}

const NARROW_PX = 680
const LATER_PRESETS = ['hour', 'evening', 'tomorrow', 'week'] as const

function LaterMenu({ t, disabled, open, setOpen, onPick }: {
  readonly t: InboxTranslate
  readonly disabled: boolean
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly onPick: (until: number) => void
}): ReactNode {
  return <Menu open={open && !disabled} portal side="top" align="end" autoFocus onClose={() => { setOpen(false) }}
    anchor={<Tooltip label={t('later.save')}>
      <Button variant="ghost" size="sm" aria-label={t('later.save')} aria-haspopup="menu" aria-expanded={open && !disabled}
        disabled={disabled} onClick={() => { setOpen(!open) }}><IconClockOutlineRegular size={16} /></Button>
    </Tooltip>}
    items={[
      { type: 'label', id: 'when', text: t('later.when') },
      ...LATER_PRESETS.map(id => ({ id, label: t(`later.${id}`), icon: <IconClockOutlineRegular size={14} /> })),
    ]}
    onSelect={(id) => {
      setOpen(false)
      const preset = LATER_PRESETS.find(value => value === id)
      /* v8 ignore next -- The menu reports only selectable ids, and every selectable row is a preset. */
      if (preset === undefined) return
      const now = new Date()
      const until = new Date(now)
      if (preset === 'hour') until.setTime(now.getTime() + 60 * 60 * 1000)
      else if (preset === 'evening') {
        until.setHours(18, 0, 0, 0)
        if (until <= now) until.setDate(until.getDate() + 1)
      } else {
        until.setDate(now.getDate() + (preset === 'tomorrow' ? 1 : (8 - now.getDay()) % 7 || 7))
        until.setHours(9, 0, 0, 0)
      }
      onPick(until.getTime())
    }} />
}

function actionKey(
  decision: InboxDecisionName, item: Pick<InboxRow, 'review'>,
): 'action.approve' | 'action.reject' | 'action.done' | 'review.accept' | 'review.rework' {
  const review = item.review !== undefined
  switch (decision) {
    case 'approved': return review ? 'review.accept' : 'action.approve'
    case 'rejected': return review ? 'review.rework' : 'action.reject'
    case 'done': return 'action.done'
  }
}

const SCOPE_KEYS = {
  once: 'allow.once', session: 'allow.session', hour: 'allow.hour', always: 'allow.always',
} as const satisfies Record<InboxAllowanceScope, InboxKey>

/** Approve a tool call this time, with a menu of longer allowances that the Host stores and logs with every use. */
function ApproveMenu({ t, scopes, disabled, describedBy, onApprove }: {
  readonly t: InboxTranslate
  readonly scopes: readonly InboxAllowanceScope[]
  readonly disabled: boolean
  readonly describedBy: string | undefined
  readonly onApprove: (scope: InboxAllowanceScope) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <span className={css.approveGroup}>
      <Button type="button" size="sm" variant="accent" disabled={disabled} aria-describedby={describedBy}
        icon={<IconCheckOutlineRegular size={14} />} onClick={() => { onApprove('once') }}>
        {t('action.approve')}<kbd aria-hidden="true">1</kbd>
      </Button>
      <Menu open={open && !disabled} portal side="top" align="end" autoFocus onClose={() => { setOpen(false) }}
        anchor={<Button type="button" size="sm" variant="accent" aria-label={t('allow.menu')} aria-haspopup="menu"
          aria-expanded={open && !disabled} disabled={disabled} onClick={() => { setOpen(!open) }}>
          <IconChevronDownOutlineRegular size={14} />
        </Button>}
        items={scopes.map(scope => ({ id: scope, label: t(SCOPE_KEYS[scope]) }))}
        onSelect={(id) => {
          setOpen(false)
          const scope = scopes.find(value => value === id)
          /* v8 ignore next -- The menu reports only the ids it was given. */
          if (scope !== undefined) onApprove(scope)
        }} />
    </span>
  )
}

/** One answer field per question: option buttons, and a free-text answer. Sending answers every question once. */
function QuestionCard({ question, open, t, disabled, onAnswer }: {
  readonly question: NonNullable<InboxRow['question']>
  readonly open: boolean
  readonly t: InboxTranslate
  readonly disabled: boolean
  readonly onAnswer: ((answers: readonly InboxQuestionAnswerItem[]) => void) | undefined
}): ReactNode {
  const [chosen, setChosen] = useState<Readonly<Record<string, readonly string[]>>>({})
  const [custom, setCustom] = useState<Readonly<Record<string, string>>>({})
  const answers = question.answers
  if (!open && answers !== undefined) {
    return <div className={css.field}><span className={css.fieldName}>{t('question.answered')}</span>
      <ul>{question.questions.map((entry) => {
        const given = answers.find(answer => answer.id === entry.id)
        const text = [...given?.selected ?? [], ...given?.custom === undefined ? [] : [given.custom]].join(', ')
        return <li key={entry.id}>{entry.question} {t('question.selected', { answer: text })}</li>
      })}</ul></div>
  }
  const ready = question.questions.every(entry => (chosen[entry.id]?.length ?? 0) > 0 || (custom[entry.id] ?? '').trim() !== '')
  return (
    <form className={css.reply} onSubmit={(event) => {
      event.preventDefault()
      if (!ready) return
      onAnswer?.(question.questions.map((entry) => {
        const note = (custom[entry.id] ?? '').trim()
        return { id: entry.id, selected: chosen[entry.id] ?? [], ...(note === '' ? {} : { custom: note }) }
      }))
    }}>
      {question.questions.map(entry => (
        <fieldset key={entry.id} className={css.field} disabled={disabled}>
          <legend>{entry.header === undefined ? entry.question : `${entry.header}: ${entry.question}`}</legend>
          {entry.detail === undefined ? null : <p>{entry.detail}</p>}
          {(entry.options ?? []).map(option => (
            <label key={option.label}>
              <input type={entry.multiSelect === true ? 'checkbox' : 'radio'} name={`inbox-question-${entry.id}`}
                checked={chosen[entry.id]?.includes(option.label) === true}
                onChange={() => {
                  setChosen((current) => {
                    const now = current[entry.id] ?? []
                    const next = entry.multiSelect === true
                      ? now.includes(option.label) ? now.filter(label => label !== option.label) : [...now, option.label]
                      : [option.label]
                    return { ...current, [entry.id]: next }
                  })
                }} />
              {option.label}{option.description === undefined ? null : ` (${option.description})`}
            </label>
          ))}
          <input type="text" aria-label={`${t('question.other')}: ${entry.question}`} value={custom[entry.id] ?? ''}
            placeholder={t('question.other')} onChange={(event) => { setCustom(current => ({ ...current, [entry.id]: event.target.value })) }} />
        </fieldset>
      ))}
      <div className={css.replyActions}>
        <Button type="submit" variant="accent" size="sm" disabled={disabled || !ready}>{t('question.send')}</Button>
      </div>
    </form>
  )
}

/** Offer the rows as a CSV file download. */
function saveCsv(text: string, generatedAt: number): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `inbox-${new Date(generatedAt).toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}
