import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Avatar, EmptyState, Illustration, Button, Menu, Toast, Tooltip, IconRefreshOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconQuestionOutlineRegular, IconCheckOutlineRegular, IconClockOutlineRegular, IconUserOutlineRegular, IconArchiveCheckOutlineRegular, IconSearchOutlineRegular, IconPlanOutlineRegular, IconSparkleRegular, IconShieldOutlineRegular, IconWarningTriangleOutlineRegular, IconLinkOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import { formatTime } from '../home/model.ts'
import css from './Inbox.module.css'
import { ToolCallDetail } from './ToolCallDetail.tsx'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import { avatarLetter, failureMessage, INBOX_KIND_KEYS, kindKey, rowKindKey, settledLabel, type FailureMessage, type InboxTranslate } from './model.ts'
import { resolveLongListThreshold, rovingTarget } from './navigation.ts'
import type { InboxPort } from './port.ts'
import type { InboxDecisions, InboxDraft } from './pending-decisions.ts'
import type { InboxKey } from './locales.ts'
import type { ShowDetailCrumb } from '../client/paths.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import {
  INBOX_SECTIONS, accepts, actionsFor, applicableIds, moveFocus, readingKey, type InboxDecisionName, type InboxSection,
} from './sections.ts'
import type { InboxDecisionReport, InboxDecisionRequest, InboxRow, InboxView, InboxViewer } from './types.ts'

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
  /** Open an authorized requisition's review conversation while preserving Inbox. */
  readonly openRequisitionReview?: ((id: string) => Promise<boolean>) | undefined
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

type Feedback = 'later.moved' | 'later.restored' | 'reply.sent' | 'decision.done' | 'decision.reopened'

type InboxLinks = Pick<InboxInjected, 'openTaskPeek' | 'openPage' | 'openAutomations'>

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
  port, t, accessSignal, longListThreshold, takeInitialItem, formatLocale, openRequisitionReview, onInboxChanged,
  showDetailCrumb, openTaskPeek, openPage, openAutomations, detailItem, onItemTitle, decisions,
}: InboxProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [section, setSection] = useState<InboxSection>('important')
  const requestedItem = useRef<string | undefined>(undefined)
  const [openedFromElsewhere, setOpenedFromElsewhere] = useState(false)
  const [focusId, setFocusId] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [, setDraftRevision] = useState(0)
  const [completionUndo, setCompletionUndo] = useState<string>()
  const [laterUndo, setLaterUndo] = useState<readonly string[]>([])
  const [feedback, setFeedback] = useState<Feedback>()
  const { pending, completed } = useSyncExternalStore(decisions.subscribe, decisions.getSnapshot)
  const seenCompletion = useRef(completed.sequence)
  const [deciding, setDeciding] = useState(false)
  const noticeRef = useRef<FailureMessage | undefined>(undefined)
  const sectionRef = useRef(section)
  const focusRef = useRef(focusId)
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
    setAttempt(value => value + 1)
  }, [completed])
  const nextWake = load.status === 'ready' ? load.view.items.reduce<number | undefined>((soonest, item) =>
    item.snoozedUntil === undefined ? soonest : Math.min(soonest ?? Infinity, item.snoozedUntil), undefined) : undefined
  const viewTime = load.status === 'ready' ? load.view.generatedAt : undefined
  useEffect(() => {
    if (nextWake === undefined || viewTime === undefined) return
    const timer = setTimeout(reload, Math.max(50, nextWake - viewTime + 50))
    return () => clearTimeout(timer)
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
        sectionRef.current = requested.section
        setSection(requested.section)
        setOpenedFromElsewhere(true)
      }
      const ids = view.items.filter(item => belongsToSection(item, sectionRef.current)).map(item => item.id)
      const nextFocus = requested?.id ?? (focusRef.current !== undefined && ids.includes(focusRef.current) ? focusRef.current : ids[0])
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
          : { key: 'error.decide', count: result.value.failed.length }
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

  function submit(requested: readonly string[], decision: InboxDecisionName, withNote: boolean): void {
    const ids = unheld(requested)
    if (ids.length === 0 || load.status !== 'ready') return
    const author = load.view.viewer
    const only = ids.length === 1 ? ids[0] : undefined
    const trimmed = withNote && only !== undefined ? decisions.draft(author, only).note.trim() : ''
    const request: InboxDecisionRequest = { ids, decision, ...(trimmed === '' ? {} : { note: trimmed }) }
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
    if (port.reopen === undefined || item.completion === undefined) return
    const restore = port.reopen.bind(port)
    const request = { id: item.id, completion: item.completion }
    mutate(signal => restore(request, signal), (settled) => {
      if (settled.length > 0) setFeedback('decision.reopened')
    })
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
        <header className={css.appBar}><p className={css.pageTitle}>{t('page.title')}</p></header>
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="split" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <header className={css.appBar}><p className={css.pageTitle}>{t('page.title')}</p></header>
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
  return (
    <Loaded
      load={{ ...load, view: wordAlerts(load.view, t) }}
      locale={locale}
      detailItem={detailItem}
      showDetailCrumb={showDetailCrumb}
      links={{ openTaskPeek, openPage, openAutomations }}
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
      completionUndo={load.view.items.find(item => item.id === completionUndo && item.completion !== undefined)}
      onReopen={port.reopen ? reopen : undefined}
      openRequisitionReview={openRequisitionReview}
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
        const ids = load.view.items.filter(item => belongsToSection(item, next)).map(item => item.id)
        setFocusId(ids[0])
      }}
      onToggle={(id) => {
        setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
      }}
      onSelectVisible={(ids) => { setSelected(ids) }}
      onFocus={setFocusId}
      onNote={(author, id, text) => { writeDraft(author, id, { note: text }) }}
      onDecide={submit}
    />
  )
}

/** A failed-automation alert carries the rule name as its title; the heading is worded here, in the reader's locale. */
function wordAlerts(view: InboxView, t: InboxTranslate): InboxView {
  return {
    ...view,
    items: view.items.map(item => item.alertSource === 'automations'
      ? { ...item, title: t('alert.automation.title', { rule: item.title }) }
      : item),
  }
}

function belongsToSection(item: InboxRow, section: InboxSection): boolean {
  return item.section === section || (section === 'other' && item.section === 'important')
}

function Loaded({
  load, t, locale, section, openedFromElsewhere, focusId, selected, note, reply, feedback,
  laterUndo, completionUndo, onReopen, onSnooze, onFeedbackDone, openRequisitionReview, cancellable, onUndoApproval,
  held, deciding, reload, threshold, onSection, onToggle, onSelectVisible, onFocus, onNote, onDecide, onReplyChange, onReply, onLater,
  detailItem, showDetailCrumb, links,
}: {
  readonly detailItem: string | undefined
  readonly showDetailCrumb: ShowDetailCrumb | undefined
  readonly links: InboxLinks
  readonly load: Ready
  readonly t: InboxTranslate
  readonly locale: string | undefined
  readonly section: InboxSection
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
  readonly openRequisitionReview: ((id: string) => Promise<boolean>) | undefined
  readonly laterUndo: readonly string[]
  readonly completionUndo: InboxRow | undefined
  readonly onReopen: ((item: InboxRow) => void) | undefined
  readonly onSnooze: ((ids: readonly string[], until: number) => void) | undefined
  readonly onReplyChange: (author: InboxViewer, id: string, text: string) => void
  readonly onReply: ((author: InboxViewer, id: string) => void) | undefined
  readonly onLater: ((ids: readonly string[], later: boolean) => void) | undefined
  readonly deciding: boolean
  readonly reload: () => void
  readonly threshold: number
  readonly onSection: (section: InboxSection) => void
  readonly onToggle: (id: string) => void
  readonly onSelectVisible: (ids: readonly string[]) => void
  readonly onFocus: (id: string | undefined) => void
  readonly onNote: (author: InboxViewer, id: string, note: string) => void
  readonly onDecide: (ids: readonly string[], decision: InboxDecisionName, withNote: boolean) => void
}): ReactNode {
  const { view } = load
  const busy = deciding || load.refreshing
  const [search, setSearch] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [laterMenuOpen, setLaterMenuOpen] = useState(false)
  const columnRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (cancellable === undefined) return
    const focused = document.activeElement
    if (!columnRef.current?.contains(focused) || (focused instanceof HTMLButtonElement && focused.disabled)) columnRef.current?.focus()
  }, [cancellable])
  const query = search.trim().toLocaleLowerCase(locale)
  const grouped = new Map<ReturnType<typeof kindKey>, InboxRow[]>()
  for (const item of view.items) {
    if (!belongsToSection(item, section)) continue
    if (query !== '' && ![item.title, item.body, item.from].some(field => field.toLocaleLowerCase(locale).includes(query))) continue
    const kind = rowKindKey(item)
    const group = grouped.get(kind)
    if (group) group.push(item)
    else grouped.set(kind, [item])
  }
  const groups = INBOX_KIND_KEYS.flatMap((kind) => {
    const rows = grouped.get(kind)
    return rows === undefined ? [] : [[kind, rows] as const]
  })
  const visible = groups.flatMap(([, items]) => items)
  const visibleIds = visible.map(item => item.id)
  const selectedVisible = selected.filter(id => visibleIds.includes(id))
  const all = visible.length > 0 && visible.every(item => selectedVisible.includes(item.id))
  const some = selectedVisible.length > 0
  const peeked = detailItem === undefined ? undefined : view.items.find(item => item.id === detailItem)
  const focused = detailItem === undefined ? visible.find(item => item.id === focusId) : peeked
  const laterSelection = visible.filter(item => selectedVisible.includes(item.id) && item.state === 'open'
    && (section !== 'later' || item.deferred)).map(item => item.id)
  const counts = new Map(INBOX_SECTIONS.map(id => [id, view.items.filter(item => belongsToSection(item, id)).length]))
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
  const commands = [
    { keys: ['J', 'K'], label: t('keys.move') },
    { keys: ['A'], label: t('action.approve') },
    { keys: ['R'], label: t('action.reject') },
    { keys: ['E'], label: t('action.done') },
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
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Escape') {
      if (showHelp) { setShowHelp(false); helpButton.current?.focus(); return }
      if (event.target instanceof HTMLTextAreaElement) {
        event.preventDefault()
        event.currentTarget.focus()
      } else if (some && !ownsEscape(event.target)) {
        event.preventDefault()
        onSelectVisible([])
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
      if (section !== 'later' && onSnooze !== undefined) {
        event.preventDefault()
        setShowDetail(true)
        setLaterMenuOpen(true)
      } else if (onLater !== undefined && (section !== 'later' || focused.deferred)) {
        event.preventDefault()
        onLater([focused.id], section !== 'later')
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
    if (!showDetail || focused === undefined || !accepts(focused, action)) return
    event.preventDefault()
    onDecide([focused.id], action, true)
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
    const target = rovingTarget(event.key, INBOX_SECTIONS.indexOf(section), INBOX_SECTIONS.length, 'horizontal')
    const id = target === undefined ? undefined : INBOX_SECTIONS[target]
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
      openRequisitionReview={item.kind === 'requisition' ? openRequisitionReview : undefined}
      day={view.generatedAt} locale={locale}
      t={t}
      note={note}
      reply={reply}
      onReplyChange={(text) => { onReplyChange(view.viewer, item.id, text) }}
      onReply={item.canReply && onReply ? () => { onReply(view.viewer, item.id) } : undefined}
      onLater={onLater && item.notice === undefined && item.state === 'open' && (section !== 'later' || item.deferred)
        ? () => { onLater([item.id], section !== 'later') } : undefined}
      onSnooze={onSnooze && item.notice === undefined && item.state === 'open' && section !== 'later'
        ? (until) => { onSnooze([item.id], until) } : undefined}
      onReopen={onReopen && item.completion !== undefined ? () => { onReopen(item) } : undefined}
      laterMenuOpen={laterMenuOpen}
      setLaterMenuOpen={setLaterMenuOpen}
      laterLabel={t(section === 'later' ? 'later.restore' : 'later.save')}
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
      onDecide={(decision) => { onDecide([item.id], decision, true) }}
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

  return (
    <article ref={columnRef} className={css.column} aria-labelledby={`inbox-tab-${section}`} tabIndex={0} onKeyDown={onKeyDown}>
      <header className={css.appBar}>
        <div>
          <h1 className={css.pageTitle}>{t('page.title')}</h1>
          <p>{waiting > 0 ? t('page.waiting', { count: waiting }) : t('page.caughtUp')}</p>
        </div>
        <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} title={t('page.refresh')} onClick={reload} disabled={busy}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </header>
      {load.failure === undefined ? null : failureNotice}
      {toasts}
      <div className={css.queueBar}>
        <div className={css.tabs} role="tablist" aria-label={t('page.title')} onKeyDown={onTabsKeyDown}>
          {INBOX_SECTIONS.map(id => (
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
              {t(`section.${id}`)}
              <span className={css.count}>{counts.get(id)}</span>
            </button>
          ))}
        </div>
      </div>
      {view.items.length === 0 ? <EmptyState className={css.inboxEmpty ?? ''}
        icon={<IconArchiveCheckOutlineRegular size={20} />} title={t('section.empty')} body={t('section.emptyBody')} /> :
        <div className={css.panes} data-pane={showDetail && focused ? 'detail' : 'queue'}>
          <div className={css.queue}>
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
                onClick={() => setShowHelp(open => !open)}><IconQuestionOutlineRegular size={16} /></Button>
              {showHelp && <div id="inbox-key-help" className={css.keyboardHelp} role="region" aria-label={t('keys.help')}>
                <p>{t('keys.hint')}</p>
              </div>}
            </div>
            {section === 'later' ? <p className={css.later}>{t('later.note')}</p> : null}
            {visible.length === 0 ? <EmptyState className={css.empty ?? ''} compact icon={<IconArchiveCheckOutlineRegular size={20} />}
              title={t(query === '' ? 'section.clear' : 'section.noResults')}
              body={t(query === '' ? 'section.clearBody' : 'section.noResultsBody')}
              primary={query === '' ? undefined : <Button variant="ghost" size="sm" onClick={() => setSearch('')}>{t('list.clearSearch')}</Button>} /> : (
              <>
                {(selectMode || some) && <div className={css.tools}>
                  <input type="checkbox" className={css.selectVisible} aria-label={t('list.selectAll')}
                    title={t('list.selectAll')} ref={(node) => { if (node !== null) node.indeterminate = some && !all }}
                    checked={all} onChange={() => onSelectVisible(all ? [] : visibleIds)} />
                  {some && <Batch
                    t={t}
                    items={visible}
                    selected={selectedVisible}
                    disabled={busy}
                    onDecide={(decision) => { onDecide(batchIds(visible, selectedVisible, decision), decision, false) }}
                    onLater={onLater === undefined ? undefined : () => onLater(laterSelection, section !== 'later')}
                    onSnooze={onSnooze === undefined || section === 'later' ? undefined : until => onSnooze(laterSelection, until)}
                    laterLabel={t(section === 'later' ? 'later.restore' : 'later.save')}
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
                  {groups.map(([kind, items]) => (
                    <section key={kind} className={css.group}>
                      <h3 className={css.groupHead}><KindIcon kind={items[0]?.kind ?? ''} size={14} />{t(kind)}
                        <span className={css.count}>{items.length}</span></h3>
                      <ul className={css.groupRows}>{items.map(item => (
                        <Row
                          key={item.id}
                          item={item}
                          day={view.generatedAt} locale={locale}
                          t={t}
                          current={showDetail && item.id === focusId}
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
            {view.truncated ? <p className={css.truncated}>{t('truncated')}</p> : null}
            <div className={css.shortcutBar} aria-label={t('keys.help')}>
              {commands.map(({ keys, label }) => <span key={keys[0]}>{keys.map(key => <kbd key={key}>{key}</kbd>)} {label}</span>)}
            </div>
          </div>
          {focused === undefined || !showDetail ? <div className={css.prompt}>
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
  return (
    <span className={css.actions}>
      <span>{t('batch.count', { count: selected.length })}</span>
      {unreviewed > 0 && <span role="status">{t('batch.toolCalls', { count: unreviewed })}</span>}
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
            {item.section === 'important' && <span className={css.unread} aria-hidden="true" />}
            <span className={css.title} title={item.title}>{item.title}</span>
            <span className={css.time}>{formatTime(item.createdAt, day, locale)}</span>
          </span>
          <span className={css.summary}>{item.body.trim() === '' ? t('list.summaryEmpty') : item.body}</span>
          <span className={css.meta}>
            {item.from !== '' && <>
              <Avatar kind={item.fromAgent ? 'agent' : 'human'} name={item.from} size={20} />
              <span>{item.from}</span>
            </>}
            <span className={css.kindPill} data-kind={item.kind}>{t(rowKindKey(item))}</span>
            {state === undefined ? null : <span>{t(state)}</span>}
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
  reply, onReplyChange, onReply, onLater, onSnooze, onReopen, laterMenuOpen, setLaterMenuOpen, laterLabel, openRequisitionReview,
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
  readonly openRequisitionReview: ((id: string) => Promise<boolean>) | undefined
  readonly laterMenuOpen: boolean
  readonly setLaterMenuOpen: (open: boolean) => void
  readonly laterLabel: string
  readonly navigation: DetailNavigation | undefined
  readonly links: InboxLinks
  /** Close the page's own detail before another surface opens over it; absent inside the side peek. */
  readonly onLeave: (() => void) | undefined
  readonly onDecide: (decision: InboxDecisionName) => void
}): ReactNode {
  const actions = actionsFor(item)
  const [review, setReview] = useState<'idle' | 'opening' | 'failed'>('idle')
  const openReview = async () => {
    if (openRequisitionReview === undefined || review === 'opening') return
    setReview('opening')
    try { setReview(await openRequisitionReview(item.id) ? 'idle' : 'failed') }
    catch { setReview('failed') }
  }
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
          <h2 id="inbox-detail-title" className={css.detailTitle}>{item.title}</h2>
          <div className={css.statusLine}>
            <span className={css.detailStatus} data-state={item.state}>{t(state ?? 'state.open')}</span>
            {item.snoozedUntil !== undefined && <span>{t('later.until', { time: formatTime(item.snoozedUntil, day, locale) })}</span>}
            {item.expiresAt !== undefined && <span>{t('detail.expires', { time: formatTime(item.expiresAt, day, locale) })}</span>}
          </div>
          {item.body.trim() === '' ? <p className={css.body}>{t('detail.bodyEmpty')}</p> : <p className={css.body}>{item.body}</p>}
          {item.toolCall === undefined ? null : <ToolCallDetail call={item.toolCall} t={t} />}
          <div className={css.basis}>
            <h3 className={css.basisTitle}>{t('basis.title')}</h3>
            {item.basis.trigger === undefined && item.basis.triage === undefined && facts.length === 0 && item.basis.diff === undefined
              ? <p className={css.field}>{t('basis.empty')}</p>
              : (
                <>
                  {item.basis.trigger === undefined ? null : (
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
          {openRequisitionReview && <div className={css.reviewLink}>
            <Button variant="ghost" size="sm" disabled={disabled || review === 'opening'} onClick={() => { void openReview() }}>
              {t('review.open')}
            </Button>
            {review === 'failed' && <p className={css.failure} role="alert">{t('review.failed')}</p>}
          </div>}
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
              onChange={event => onReplyChange(event.target.value)} disabled={disabled}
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
          {actions.length > 0 && <label className={css.noteLabel}>
            {t('note.label')}
            <textarea className={css.note} value={note} disabled={disabled} onChange={(event) => { onNote(event.target.value) }} />
          </label>}
        </div>
      </div>
      {(actions.length > 0 || onLater || onSnooze || onReopen) && <div className={css.decisionBar}>
        {actions.map(decision => <Button key={decision} type="button" size="sm"
          variant={decision === 'rejected' ? 'outline' : 'accent'} disabled={disabled}
          icon={decision === 'rejected' ? undefined : <IconCheckOutlineRegular size={14} />}
          onClick={() => onDecide(decision)}>
          {t(actionKey(decision))}
          <kbd aria-hidden="true">{decision === 'approved' ? 'A' : decision === 'rejected' ? 'R' : 'E'}</kbd>
        </Button>)}
        {onReopen && <Button variant="outline" size="sm" disabled={disabled} onClick={onReopen}>{t('decision.reopen')}</Button>}
        {onSnooze ? <LaterMenu t={t} disabled={disabled} open={laterMenuOpen} setOpen={setLaterMenuOpen} onPick={onSnooze} /> : onLater && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onLater}
          icon={<IconClockOutlineRegular size={14} />}>{laterLabel}<kbd aria-hidden="true">H</kbd></Button>}
      </div>}
    </section>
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

const LATER_PRESETS = ['hour', 'evening', 'tomorrow', 'week'] as const

function LaterMenu({ t, disabled, open, setOpen, onPick }: {
  readonly t: InboxTranslate
  readonly disabled: boolean
  readonly open: boolean
  readonly setOpen: (open: boolean) => void
  readonly onPick: (until: number) => void
}): ReactNode {
  return <Menu open={open && !disabled} portal side="top" align="end" autoFocus onClose={() => setOpen(false)}
    anchor={<Tooltip label={t('later.save')}>
      <Button variant="ghost" size="sm" aria-label={t('later.save')} aria-haspopup="menu" aria-expanded={open && !disabled}
        disabled={disabled} onClick={() => setOpen(!open)}><IconClockOutlineRegular size={16} /></Button>
    </Tooltip>}
    items={[
      { type: 'label', id: 'when', text: t('later.when') },
      ...LATER_PRESETS.map(id => ({ id, label: t(`later.${id}`), icon: <IconClockOutlineRegular size={14} /> })),
    ]}
    onSelect={(id) => {
      setOpen(false)
      const preset = LATER_PRESETS.find(value => value === id)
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

function actionKey(decision: InboxDecisionName): 'action.approve' | 'action.reject' | 'action.done' {
  switch (decision) {
    case 'approved': return 'action.approve'
    case 'rejected': return 'action.reject'
    case 'done': return 'action.done'
  }
}
