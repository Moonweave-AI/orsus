import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, IconUserOutlineRegular, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { formatTime } from '../home/model.ts'
import css from './Inbox.module.css'
import { avatarLetter, failureMessage, kindKey, settledLabel, type FailureMessage, type InboxTranslate } from './model.ts'
import { resolveLongListThreshold, rovingTarget } from './navigation.ts'
import type { InboxPort } from './port.ts'
import {
  INBOX_SECTIONS, accepts, actionsFor, applicableIds, moveFocus, readingKey, type InboxDecisionName, type InboxSection,
} from './sections.ts'
import type { InboxDecisionRequest, InboxRow, InboxView } from './types.ts'

/** Port supplied by the registration owner. */
export interface InboxInjected {
  /** The `inbox` Remote namespace. */
  readonly port: InboxPort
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
 * Show one member's inbox as a reading column: a section, a list, and the selected item's body, basis, and actions.
 * Decisions go through the Inbox port. The first load centers a spinner. A later failure keeps the column.
 * @param props - the Remote port and the translator.
 * @returns the column, a centered spinner, or the same column with a retry.
 */
export function Inbox({ port, t, accessSignal, longListThreshold }: InboxProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [section, setSection] = useState<InboxSection>('important')
  const [focusId, setFocusId] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [note, setNote] = useState('')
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
      const ids = view.items.filter(item => item.section === sectionRef.current).map(item => item.id)
      const nextFocus = focusRef.current !== undefined && ids.includes(focusRef.current) ? focusRef.current : ids[0]
      if (nextFocus !== focusRef.current) setNote('')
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
  }, [port, attempt, accessSignal])

  const focusOn = (id: string | undefined): void => {
    if (id !== focusId) setNote('')
    setFocusId(id)
  }

  const submit = (ids: readonly string[], decision: InboxDecisionName, withNote: boolean): void => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setDeciding(true)
    decideAbort.current = controller
    const trimmed = note.trim()
    const request: InboxDecisionRequest = {
      ids,
      decision,
      ...(withNote && trimmed !== '' ? { note: trimmed } : {}),
    }
    void port.decide(request, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        noticeRef.current = result.value.failed.length === 0
          ? undefined
          : { key: 'error.decide', count: result.value.failed.length }
        setSelected(current => current.filter(id => !result.value.settled.includes(id)))
        if (result.value.failed.length === 0) setNote('')
      } else {
        noticeRef.current = failureMessage(result.error)
      }
      setAttempt(value => value + 1)
    }, () => {
      if (signal.aborted) return
      noticeRef.current = { key: 'error.generic' }
      setAttempt(value => value + 1)
    }).finally(() => {
      if (!signal.aborted) setDeciding(false)
    })
  }

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <StateDot state="ongoing" />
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
      focusId={focusId}
      selected={selected}
      note={note}
      deciding={deciding}
      reload={reload}
      threshold={threshold}
      onSection={(next) => {
        setSection(next)
        setSelected([])
        const ids = load.view.items.filter(item => item.section === next).map(item => item.id)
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

function Loaded({
  load, t, section, focusId, selected, note, deciding, reload, threshold, onSection, onToggle, onSelectVisible, onFocus, onNote, onDecide,
}: {
  readonly load: Ready
  readonly t: InboxTranslate
  readonly section: InboxSection
  readonly focusId: string | undefined
  readonly selected: readonly string[]
  readonly note: string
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
  const visible = view.items.filter(item => item.section === section)
  const visibleIds = visible.map(item => item.id)
  const selectedVisible = selected.filter(id => visibleIds.includes(id))
  const all = visible.length > 0 && visible.every(item => selectedVisible.includes(item.id))
  const some = selectedVisible.length > 0
  const focused = visible.find(item => item.id === focusId)
  const counts = new Map(INBOX_SECTIONS.map(id => [id, view.items.filter(item => item.section === id).length]))

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === 'Escape') {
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
    if (event.target instanceof HTMLTextAreaElement) return
    const action = readingKey(event.key)
    if (action === undefined || busy) return
    if (action === 'next' || action === 'prev') {
      event.preventDefault()
      onFocus(moveFocus(visibleIds, focusId, action === 'next' ? 1 : -1))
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
      <header className={`${css.heading} ${css.inset}`}>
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
              onClick={() => { onSection(id) }}
            >
              {t(`section.${id}`)}
              <span className={css.count}>{counts.get(id)}</span>
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={busy}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key, { count: load.failure.count ?? 0 })}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('page.retry')}</Button>
        </div>
      )}
      <p className={css.hint}>{t('keys.hint')}</p>
      {section === 'later' ? <p className={css.later}>{t('later.note')}</p> : null}
      {visible.length === 0 ? <p className={css.empty}>{t('section.empty')}</p> : (
        <>
          <div className={css.tools}>
            <label className={css.meta}>
              <input
                type="checkbox"
                ref={(node) => { if (node !== null) node.indeterminate = some && !all }}
                checked={all}
                onChange={() => { onSelectVisible(all ? [] : visibleIds) }}
              />
              {t('list.selectAll')}
            </label>
            {some ? (
              <Batch
                t={t}
                items={visible}
                selected={selectedVisible}
                disabled={busy}
                onDecide={(decision) => { onDecide(applicableIds(visible, selectedVisible, decision), decision, false) }}
              />
            ) : null}
          </div>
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
                onFocus={() => { onFocus(item.id) }}
              />
            ))}
          </ul>
        </>
      )}
      {view.truncated ? <p className={css.truncated}>{t('truncated')}</p> : null}
      {focused === undefined ? null : (
        <Detail
          item={focused}
          day={view.generatedAt}
          t={t}
          note={note}
          disabled={busy}
          onNote={onNote}
          onDecide={(decision) => { onDecide([focused.id], decision, true) }}
        />
      )}
    </article>
  )
}

/** Whether the focused control uses Escape itself: a native select or a text-like input. */
function ownsEscape(target: EventTarget): boolean {
  return target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== 'checkbox')
}

function Batch({
  t, items, selected, disabled, onDecide,
}: {
  readonly t: InboxTranslate
  readonly items: readonly InboxRow[]
  readonly selected: readonly string[]
  readonly disabled: boolean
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
    <li className={css.item}>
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
  item, day, t, note, disabled, onNote, onDecide,
}: {
  readonly item: InboxRow
  readonly day: number
  readonly t: InboxTranslate
  readonly note: string
  readonly disabled: boolean
  readonly onNote: (note: string) => void
  readonly onDecide: (decision: InboxDecisionName) => void
}): ReactNode {
  const actions = actionsFor(item)
  const facts = item.basis.facts ?? []
  const state = settledLabel(item.state)
  return (
    <section className={css.detail} aria-labelledby="inbox-detail-title">
      <h1 id="inbox-detail-title" className={css.detailTitle}>{item.title}</h1>
      <p className={css.metaLine}>
        <span>{t(kindKey(item.kind))}</span>
        <span>{t('detail.from', { from: item.from })}</span>
        <span>{formatTime(item.createdAt, day)}</span>
        {state === undefined ? null : <span>{t(state)}</span>}
        {item.expiresAt === undefined ? null : <span>{t('detail.expires', { time: formatTime(item.expiresAt, day) })}</span>}
      </p>
      {item.body.trim() === '' ? <p className={css.body}>{t('detail.bodyEmpty')}</p> : <p className={css.body}>{item.body}</p>}
      <div className={css.basis}>
        <h2 className={css.basisTitle}>{t('basis.title')}</h2>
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
      {actions.length === 0 ? null : (
        <>
          <label className={css.noteLabel}>
            {t('note.label')}
            <textarea className={css.note} value={note} disabled={disabled} onChange={(event) => { onNote(event.target.value) }} />
          </label>
          <div className={css.actions}>
            {actions.map(decision => (
              <Button key={decision} variant="outline" size="sm" disabled={disabled} onClick={() => { onDecide(decision) }}>
                {t(actionKey(decision))}
              </Button>
            ))}
          </div>
        </>
      )}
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
