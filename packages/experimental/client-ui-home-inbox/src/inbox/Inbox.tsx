import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular, IconChevronDownOutlineRegular, IconQuestionOutlineRegular, IconCheckOutlineRegular, IconClockOutlineRegular, IconUserOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { formatTime } from '../home/model.ts'
import css from './Inbox.module.css'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import { avatarLetter, failureMessage, kindKey, settledLabel, type FailureMessage, type InboxTranslate } from './model.ts'
import { resolveLongListThreshold, rovingTarget } from './navigation.ts'
import type { InboxPort } from './port.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import {
  INBOX_SECTIONS, accepts, actionsFor, applicableIds, moveFocus, readingKey, type InboxDecisionName, type InboxSection,
} from './sections.ts'
import type { InboxDecisionReport, InboxDecisionRequest, InboxRow, InboxView } from './types.ts'

/** Port supplied by the registration owner. */
export interface InboxInjected {
  /** The `inbox` Remote namespace. */
  readonly port: InboxPort
  /** Consume an item selected from another authorized panel. */
  readonly takeInitialItem?: (() => string | undefined) | undefined
}

/** Props of the Inbox page: the injected port and the translator. */
export interface InboxProps extends InboxInjected {
  /** Current verified Space access, when the page belongs to the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Rows above which off-screen rows skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  /** Translate in the Inbox namespace. */
  readonly t: InboxTranslate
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

/**
 * Show the member’s queue and selected item, including its body, evidence, and decisions.
 * The list and detail share a wide layout and use separate views on narrow panels.
 * @param props - the Remote port and the translator.
 * @returns the inbox, a loading skeleton, or a retryable first-load error.
 */
export function Inbox({ port, t, accessSignal, longListThreshold, takeInitialItem }: InboxProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [section, setSection] = useState<InboxSection>('important')
  const requestedItem = useRef<string | undefined>(undefined)
  const [openedFromElsewhere, setOpenedFromElsewhere] = useState(false)
  const [focusId, setFocusId] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [note, setNote] = useState('')
  const [reply, setReply] = useState('')
  const [laterUndo, setLaterUndo] = useState<readonly string[]>([])
  const [feedback, setFeedback] = useState<'later.moved' | 'later.restored' | 'reply.sent'>()
  const [deciding, setDeciding] = useState(false)
  const noticeRef = useRef<FailureMessage | undefined>(undefined)
  const sectionRef = useRef(section)
  const focusRef = useRef(focusId)
  const decideAbort = useRef<AbortController | undefined>(undefined)
  sectionRef.current = section
  focusRef.current = focusId

  const reload = useCallback(() => {
    noticeRef.current = undefined
    setAttempt(value => value + 1)
  }, [])

  useEffect(() => () => { decideAbort.current?.abort() }, [])

  useEffect(() => {
    requestedItem.current ??= takeInitialItem?.()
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
      if (nextFocus !== focusRef.current) { setNote(''); setReply('') }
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
  }, [port, attempt, accessSignal, takeInitialItem])

  const focusOn = (id: string | undefined): void => {
    if (id !== focusId) { setNote(''); setReply('') }
    setFocusId(id)
  }

  function mutate(
    call: (signal: AbortSignal) => Promise<RemoteResult<InboxDecisionReport>>,
    complete?: (ids: readonly string[]) => void,
  ): void {
    if (decideAbort.current !== undefined || load.status !== 'ready' || load.refreshing) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setDeciding(true)
    setFeedback(undefined)
    setLaterUndo([])
    decideAbort.current = controller
    void call(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        noticeRef.current = result.value.failed.length === 0
          ? undefined
          : { key: 'error.decide', count: result.value.failed.length }
        setSelected(current => current.filter(id => !result.value.settled.includes(id)))
        complete?.(result.value.settled)
      } else {
        noticeRef.current = failureMessage(result.error)
      }
      setAttempt(value => value + 1)
    }, () => {
      if (signal.aborted) return
      noticeRef.current = { key: 'error.generic' }
      setAttempt(value => value + 1)
    }).finally(() => {
      decideAbort.current = undefined
      if (!signal.aborted) setDeciding(false)
    })
  }

  function submit(ids: readonly string[], decision: InboxDecisionName, withNote: boolean): void {
    const trimmed = note.trim()
    const request: InboxDecisionRequest = {
      ids, decision, ...(withNote && trimmed !== '' ? { note: trimmed } : {}),
    }
    mutate(signal => port.decide(request, signal), (settled) => {
      if (settled.length === ids.length) setNote('')
    })
  }

  function moveLater(ids: readonly string[], later: boolean): void {
    if (port.setLater === undefined || ids.length === 0) return
    const setLater = port.setLater.bind(port)
    mutate(signal => setLater({ ids, later }, signal), (settled) => {
      if (settled.length === 0) return
      setFeedback(later ? 'later.moved' : 'later.restored')
      if (later) setLaterUndo(settled)
    })
  }

  function sendReply(id: string): void {
    const body = reply.trim()
    if (port.reply === undefined || body === '' || body.length > 4000) return
    const send = port.reply.bind(port)
    mutate(signal => send({ id, body }, signal), (settled) => {
      if (settled.length === 0) return
      setReply('')
      setFeedback('reply.sent')
    })
  }

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="split" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.message.key, { count: load.message.count ?? 0 })}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  return (
    <Loaded
      load={load}
      t={t}
      section={section}
      openedFromElsewhere={openedFromElsewhere}
      focusId={focusId}
      selected={selected}
      note={note}
      reply={reply}
      feedback={feedback}
      laterUndo={laterUndo}
      onReplyChange={setReply}
      onReply={port.reply ? sendReply : undefined}
      onLater={port.setLater ? moveLater : undefined}
      deciding={deciding}
      reload={reload}
      threshold={threshold}
      onSection={(next) => {
        setSection(next)
        setSelected([])
        const ids = load.view.items.filter(item => belongsToSection(item, next)).map(item => item.id)
        focusOn(ids[0])
      }}
      onToggle={(id) => {
        setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
      }}
      onSelectVisible={(ids) => { setSelected(ids) }}
      onFocus={focusOn}
      onNote={setNote}
      onDecide={submit}
    />
  )
}

function belongsToSection(item: InboxRow, section: InboxSection): boolean {
  return item.section === section || (section === 'other' && item.section === 'important')
}

function Loaded({
  load, t, section, openedFromElsewhere, focusId, selected, note, reply, feedback, laterUndo,
  deciding, reload, threshold, onSection, onToggle, onSelectVisible, onFocus, onNote, onDecide, onReplyChange, onReply, onLater,
}: {
  readonly load: Ready
  readonly t: InboxTranslate
  readonly section: InboxSection
  readonly openedFromElsewhere: boolean
  readonly focusId: string | undefined
  readonly selected: readonly string[]
  readonly note: string
  readonly reply: string
  readonly feedback: 'later.moved' | 'later.restored' | 'reply.sent' | undefined
  readonly laterUndo: readonly string[]
  readonly onReplyChange: (text: string) => void
  readonly onReply: ((id: string) => void) | undefined
  readonly onLater: ((ids: readonly string[], later: boolean) => void) | undefined
  readonly deciding: boolean
  readonly reload: () => void
  readonly threshold: number
  readonly onSection: (section: InboxSection) => void
  readonly onToggle: (id: string) => void
  readonly onSelectVisible: (ids: readonly string[]) => void
  readonly onFocus: (id: string | undefined) => void
  readonly onNote: (note: string) => void
  readonly onDecide: (ids: readonly string[], decision: InboxDecisionName, withNote: boolean) => void
}): ReactNode {
  const { view } = load
  const busy = deciding || load.refreshing
  const visible = view.items.filter(item => belongsToSection(item, section))
  const visibleIds = visible.map(item => item.id)
  const selectedVisible = selected.filter(id => visibleIds.includes(id))
  const all = visible.length > 0 && visible.every(item => selectedVisible.includes(item.id))
  const some = selectedVisible.length > 0
  const focused = visible.find(item => item.id === focusId)
  const laterSelection = visible.filter(item => selectedVisible.includes(item.id) && item.state === 'open'
    && (section !== 'later' || item.deferred)).map(item => item.id)
  const counts = new Map(INBOX_SECTIONS.map(id => [id, view.items.filter(item => belongsToSection(item, id)).length]))

  const [showDetail, setShowDetail] = useState(openedFromElsewhere)
  const [showHelp, setShowHelp] = useState(false)
  const helpButton = useRef<HTMLButtonElement>(null)
  const focusIndex = visibleIds.indexOf(focusId ?? '')
  const move = (direction: -1 | 1) => onFocus(moveFocus(visibleIds, focusId, direction))
  const commands = [
    { keys: ['J', 'K'], label: t('keys.move') },
    { keys: ['A'], label: t('action.approve') },
    { keys: ['R'], label: t('action.reject') },
    { keys: ['E'], label: t('action.done') },
    ...(onLater === undefined ? [] : [{ keys: ['H'], label: t('later.save') }, { keys: ['Z'], label: t('later.undo') }]),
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
    if (event.key === '?' && !ownsEscape(event.target)) { event.preventDefault(); setShowHelp(open => !open); return }
    if (!busy && onLater !== undefined && event.key.toLowerCase() === 'h' && focused?.state === 'open'
      && (section !== 'later' || focused.deferred)) {
      event.preventDefault()
      onLater([focused.id], section !== 'later')
      return
    }
    if (!busy && onLater !== undefined && event.key.toLowerCase() === 'z' && laterUndo.length > 0) {
      event.preventDefault()
      onLater(laterUndo, false)
      return
    }
    const action = readingKey(event.key)
    if (action === undefined || busy) return
    if (action === 'next' || action === 'prev') {
      event.preventDefault()
      move(action === 'next' ? 1 : -1)
      return
    }
    if (focused === undefined || !accepts(focused, action)) return
    event.preventDefault()
    onDecide([focused.id], action, true)
  }

  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const tabbableId = focused?.id ?? visibleIds[0]
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.target instanceof HTMLTextAreaElement) return
    const target = rovingTarget(event.key, visibleIds.findIndex(id => id === tabbableId), visibleIds.length, 'vertical')
    const id = target === undefined ? undefined : visibleIds[target]
    if (id === undefined) return
    event.preventDefault()
    onFocus(id)
    rowButtons.current.get(id)?.focus()
  }
  const onTabsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (deciding || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    const target = rovingTarget(event.key, INBOX_SECTIONS.indexOf(section), INBOX_SECTIONS.length, 'horizontal')
    const id = target === undefined ? undefined : INBOX_SECTIONS[target]
    if (id === undefined) return
    event.preventDefault()
    onSection(id)
    document.getElementById(`inbox-tab-${id}`)?.focus()
  }

  return (
    <article className={css.column} aria-labelledby={`inbox-tab-${section}`} tabIndex={0} onKeyDown={onKeyDown}>
      <header className={css.appBar}>
        <h1 className={css.pageTitle}>{t('page.title')}</h1>
        <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} title={t('page.refresh')} onClick={reload} disabled={busy}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key, { count: load.failure.count ?? 0 })}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('page.retry')}</Button>
        </div>
      )}
      {feedback && <div className={css.feedback}>
        <p role="status">{t(feedback)}</p>
        {laterUndo.length > 0 && onLater && <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => onLater(laterUndo, false)}>{t('later.undo')}</Button>}
      </div>}
      <div className={css.panes} data-pane={showDetail && focused ? 'detail' : 'queue'}>
        <div className={css.queue}>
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
                  onClick={() => { onSection(id); setShowDetail(false) }}
                >
                  {t(`section.${id}`)}
                  <span className={css.count}>{counts.get(id)}</span>
                </button>
              ))}
            </div>
            {visible.length > 0 && <input type="checkbox" className={css.selectVisible} aria-label={t('list.selectAll')}
              title={t('list.selectAll')} ref={(node) => { if (node !== null) node.indeterminate = some && !all }}
              checked={all} onChange={() => onSelectVisible(all ? [] : visibleIds)} />}
            <Button ref={helpButton} variant="ghost" size="sm" className={css.iconButton} title={t('keys.help')}
              aria-label={t('keys.help')} aria-expanded={showHelp} aria-controls="inbox-key-help"
              onClick={() => setShowHelp(open => !open)}><IconQuestionOutlineRegular size={16} /></Button>
            {showHelp && <div id="inbox-key-help" className={css.keyboardHelp} role="region" aria-label={t('keys.help')}>
              <p>{t('keys.hint')}</p>
            </div>}
          </div>
          {section === 'later' ? <p className={css.later}>{t('later.note')}</p> : null}
          {visible.length === 0 ? <p className={css.empty}>{t('section.empty')}</p> : (
            <>
              {some && <div className={css.tools}>
                <Batch
                  t={t}
                  items={visible}
                  selected={selectedVisible}
                  disabled={busy}
                  onDecide={(decision) => { onDecide(applicableIds(visible, selectedVisible, decision), decision, false) }}
                  onLater={onLater === undefined ? undefined : () => onLater(laterSelection, section !== 'later')}
                  laterLabel={t(section === 'later' ? 'later.restore' : 'later.save')}
                  laterDisabled={laterSelection.length === 0}
                />
              </div>}
              <ul
                className={css.list}
                aria-label={t('list.label')}
                data-long={visible.length > threshold ? 'true' : undefined}
                onKeyDown={onListKeyDown}
              >
                {visible.map(item => (
                  <Row
                    key={item.id}
                    item={item}
                    day={view.generatedAt}
                    t={t}
                    current={item.id === focusId}
                    tabbable={item.id === tabbableId}
                    buttons={rowButtons.current}
                    checked={selectedVisible.includes(item.id)}
                    onToggle={() => { onToggle(item.id) }}
                    onFocus={() => { onFocus(item.id); setShowDetail(true) }}
                  />
                ))}
              </ul>
            </>
          )}
          {view.truncated ? <p className={css.truncated}>{t('truncated')}</p> : null}
          <div className={css.shortcutBar} aria-label={t('keys.help')}>
            {commands.map(({ keys, label }) => <span key={keys[0]}>{keys.map(key => <kbd key={key}>{key}</kbd>)} {label}</span>)}
          </div>
        </div>
        {focused === undefined ? <p className={css.prompt}>{t('detail.choose')}</p> : (
          <Detail
            item={focused}
            day={view.generatedAt}
            t={t}
            note={note}
            reply={reply}
            onReplyChange={onReplyChange}
            onReply={focused.canReply && onReply ? () => onReply(focused.id) : undefined}
            onLater={onLater && focused.state === 'open' && (section !== 'later' || focused.deferred)
              ? () => onLater([focused.id], section !== 'later') : undefined}
            laterLabel={t(section === 'later' ? 'later.restore' : 'later.save')}
            disabled={busy}
            onNote={onNote}
            hasPrevious={focusIndex > 0}
            hasNext={focusIndex < visible.length - 1}
            onPrevious={() => move(-1)}
            onNext={() => move(1)}
            onBack={() => {
              setShowDetail(false)
              requestAnimationFrame(() => rowButtons.current.get(focused.id)?.focus())
            }}
            onDecide={(decision) => { onDecide([focused.id], decision, true) }}
          />
        )}
      </div>
    </article>
  )
}

/** Whether the focused control uses Escape itself: a native select or a text-like input. */
function ownsEscape(target: EventTarget): boolean {
  return target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== 'checkbox')
}

function Batch({
  t, items, selected, disabled, onDecide, onLater, laterLabel, laterDisabled,
}: {
  readonly t: InboxTranslate
  readonly items: readonly InboxRow[]
  readonly selected: readonly string[]
  readonly disabled: boolean
  readonly onLater: (() => void) | undefined
  readonly laterLabel: string
  readonly laterDisabled: boolean
  readonly onDecide: (decision: InboxDecisionName) => void
}): ReactNode {
  return (
    <span className={css.actions}>
      <span>{t('batch.count', { count: selected.length })}</span>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || applicableIds(items, selected, 'approved').length === 0}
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
      {onLater && <Button size="sm" variant="ghost" disabled={disabled || laterDisabled} onClick={onLater}
        icon={<IconClockOutlineRegular size={14} />}>{laterLabel}</Button>}
    </span>
  )
}

function Row({
  item, day, t, current, tabbable, buttons, checked, onToggle, onFocus,
}: {
  readonly item: InboxRow
  readonly day: number
  readonly t: InboxTranslate
  readonly current: boolean
  readonly tabbable: boolean
  readonly buttons: Map<string, HTMLButtonElement>
  readonly checked: boolean
  readonly onToggle: () => void
  readonly onFocus: () => void
}): ReactNode {
  const letter = avatarLetter(item.from)
  const state = settledLabel(item.state)
  return (
    <li className={css.item} data-current={current ? 'true' : undefined} data-active={item.state === 'open' ? 'true' : undefined}>
      <input
        type="checkbox"
        className={css.check}
        checked={checked}
        tabIndex={tabbable ? 0 : -1}
        aria-label={t('list.select', { title: item.title })}
        onChange={onToggle}
      />
      <button
        type="button"
        className={css.row}
        tabIndex={tabbable ? 0 : -1}
        ref={(node) => { if (node === null) buttons.delete(item.id); else buttons.set(item.id, node) }}
        data-current={current ? 'true' : undefined}
        aria-current={current ? 'true' : undefined}
        aria-label={t('list.open', { title: item.title, from: item.from })}
        onClick={onFocus}
      >
        <span className={css.avatar} data-from={item.fromAgent ? 'agent' : 'human'} aria-hidden="true">
          {letter === '' ? <IconUserOutlineRegular size={14} /> : letter}
        </span>
        <span className={css.text}>
          <span className={css.titleLine}>
            <span className={css.title} title={item.title}>{item.title}</span>
            <span className={css.time}>{formatTime(item.createdAt, day)}</span>
          </span>
          <span className={css.summary}>{item.body.trim() === '' ? t('list.summaryEmpty') : item.body}</span>
          <span className={css.meta}>
            <span>{t(kindKey(item.kind))}</span>
            {state === undefined ? null : <span>{t(state)}</span>}
          </span>
        </span>
      </button>
    </li>
  )
}

function Detail({
  item, day, t, note, disabled, onNote, onDecide, hasPrevious, hasNext, onPrevious, onNext, onBack,
  reply, onReplyChange, onReply, onLater, laterLabel,
}: {
  readonly item: InboxRow
  readonly day: number
  readonly t: InboxTranslate
  readonly note: string
  readonly disabled: boolean
  readonly onNote: (note: string) => void
  readonly reply: string
  readonly onReplyChange: (text: string) => void
  readonly onReply: (() => void) | undefined
  readonly onLater: (() => void) | undefined
  readonly laterLabel: string
  readonly hasPrevious: boolean
  readonly hasNext: boolean
  readonly onPrevious: () => void
  readonly onNext: () => void
  readonly onBack: () => void
  readonly onDecide: (decision: InboxDecisionName) => void
}): ReactNode {
  const actions = actionsFor(item)
  const facts = item.basis.facts ?? []
  const state = settledLabel(item.state)
  return (
    <section className={css.detail} aria-labelledby="inbox-detail-title">
      <div className={css.detailBar}>
        <Button variant="ghost" size="sm" className={css.backButton} title={t('detail.back')} aria-label={t('detail.back')} onClick={onBack}>
          <IconChevronLeftOutlineRegular size={16} />
        </Button>
        <span className={css.detailKind}>{t(kindKey(item.kind))}</span>
        <Button variant="ghost" size="sm" className={css.iconButton} title={t('detail.previous')} aria-label={t('detail.previous')} disabled={!hasPrevious} onClick={onPrevious}>
          <IconChevronUpOutlineRegular size={16} />
        </Button>
        <Button variant="ghost" size="sm" className={css.iconButton} title={t('detail.next')} aria-label={t('detail.next')} disabled={!hasNext} onClick={onNext}>
          <IconChevronDownOutlineRegular size={16} />
        </Button>
      </div>
      <div className={css.detailScroll}>
        <div className={css.detailContent}>
          <div className={css.sender}>
            <span className={css.avatar} data-from={item.fromAgent ? 'agent' : 'human'} aria-hidden="true">{avatarLetter(item.from)}</span>
            <p className={css.metaLine}>
              <span>{t('detail.from', { from: item.from })}</span>
              <span>{formatTime(item.createdAt, day)}</span>
              {state === undefined ? null : <span>{t(state)}</span>}
              {item.expiresAt === undefined ? null : <span>{t('detail.expires', { time: formatTime(item.expiresAt, day) })}</span>}
            </p>
          </div>
          <h2 id="inbox-detail-title" className={css.detailTitle}>{item.title}</h2>
          {item.body.trim() === '' ? <p className={css.body}>{t('detail.bodyEmpty')}</p> : <p className={css.body}>{item.body}</p>}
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
          <section className={css.timeline} aria-labelledby="inbox-timeline-title">
            <h3 id="inbox-timeline-title" className={css.basisTitle}>{t('detail.timeline')}</h3>
            <div className={css.timelineRow}>
              <IconClockOutlineRegular size={16} />
              <span>{t('detail.received')}</span>
              <time dateTime={new Date(item.createdAt).toISOString()}>{formatTime(item.createdAt, day)}</time>
            </div>
          </section>
          {onReply && <form className={css.reply} onSubmit={(event) => { event.preventDefault(); onReply() }}>
            <label htmlFor="inbox-reply-text">{t('reply.label')}</label>
            <input id="inbox-reply-text" className={css.replyInput} maxLength={4000} value={reply} placeholder={t('reply.placeholder')}
              onChange={event => onReplyChange(event.target.value)} disabled={disabled} />
            <Button type="submit" variant="outline" size="sm" disabled={disabled || reply.trim() === ''}>{t('reply.send')}</Button>
          </form>}
          {actions.length > 0 && <label className={css.noteLabel}>
            {t('note.label')}
            <textarea className={css.note} value={note} disabled={disabled} onChange={(event) => { onNote(event.target.value) }} />
          </label>}
        </div>
      </div>
      {(actions.length > 0 || onLater) && <div className={css.decisionBar}>
        {actions.map(decision => <Button key={decision} type="button" size="sm"
          variant={decision === 'rejected' ? 'outline' : 'primary'} disabled={disabled}
          icon={decision === 'rejected' ? undefined : <IconCheckOutlineRegular size={14} />}
          onClick={() => onDecide(decision)}>
          {t(actionKey(decision))}
          <kbd aria-hidden="true">{decision === 'approved' ? 'A' : decision === 'rejected' ? 'R' : 'E'}</kbd>
        </Button>)}
        {onLater && <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onLater}
          icon={<IconClockOutlineRegular size={14} />}>{laterLabel}<kbd aria-hidden="true">H</kbd></Button>}
      </div>}
    </section>
  )
}

function actionKey(decision: InboxDecisionName): 'action.approve' | 'action.reject' | 'action.done' {
  switch (decision) {
    case 'approved': return 'action.approve'
    case 'rejected': return 'action.reject'
    case 'done': return 'action.done'
  }
}
