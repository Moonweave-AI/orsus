/**
 * Board layout: one foldable, independently scrollable, virtualized column per status;
 * supports server-backed counts, page-by-page loading on scroll, drag-and-drop into open or folded columns,
 * and keyboard navigation and movement across columns.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react'
import { CalendarDays, ChevronsRightLeft, ListChecks, ShieldAlert } from 'lucide-react'
import { Button, kit, isComposingKey, useRowWindow } from '@moonweaveai/orsus-client-ui-primitives'
import { useBoardFoldState } from './board-fold.ts'
import { canMove, doneByAgent, dueTone, statusLabel, useDueText } from './cells.tsx'
import type { Ops } from './ListView.tsx'
import { LabelDot, PrioIcon, StatusIcon, Who } from './parts.tsx'
import { useName, usePersonOf, useT, useWork, type Status, type Task } from './model.tsx'
import { G } from './icons.tsx'
import type { BoardPagerController } from './use-board-pager.ts'
import css from './projects.module.css'

const { cx } = kit
const PRIMARY_COLS: readonly Status[] = ['backlog', 'todo', 'progress', 'review', 'done']
const CARD_HEIGHT = 108
const SCROLL_LOAD_THRESHOLD_PX = 600
const KEY_LOAD_AHEAD = 8

interface DragSnapshot {
  readonly id: string
  readonly status: Status
  readonly by?: string | undefined
  readonly byAgent?: boolean | undefined
  readonly lastBy?: string | undefined
  readonly lastByAgent?: boolean | undefined
}

function findCardElement(root: HTMLElement | null, taskId: string): HTMLElement | undefined {
  if (root === null) return undefined
  for (const el of root.querySelectorAll<HTMLElement>('[data-row]')) {
    if (el.dataset['row'] === taskId) return el
  }
  return undefined
}

/** Virtualized cards of one open column; draws only rows near the scroll window plus pinned dragged/focused cards. */
function ColumnCards({
  status,
  tasks,
  totalCount,
  dragged,
  focusedId,
  revealMapRef,
  before,
  after,
  children,
}: {
  readonly status: Status
  readonly tasks: readonly Task[]
  readonly totalCount: number
  readonly dragged: string | null
  readonly focusedId: string | null
  readonly revealMapRef: MutableRefObject<Map<Status, (key: string) => boolean>>
  readonly before: ReactNode
  readonly after: ReactNode
  readonly children: (task: Task) => ReactNode
}) {
  const rows = useRowWindow({
    keys: tasks.map(x => x.id),
    estimate: CARD_HEIGHT,
    pinned: [dragged, focusedId],
    threshold: 20,
  })
  useEffect(() => {
    const map = revealMapRef.current
    map.set(status, rows.reveal)
    return () => { map.delete(status) }
  }, [status, revealMapRef, rows.reveal])

  const useListRole = rows.windowed || totalCount > tasks.length
  return (
    <div className={css['pj-bcards']} ref={rows.ref} role={useListRole ? 'list' : undefined}>
      {before}
      {rows.segments.map((segment) => {
        if (segment.index === undefined) {
          return <div key={segment.key} aria-hidden="true" style={{ height: segment.space, flex: 'none' }} />
        }
        const item = tasks[segment.index] as Task
        if (!useListRole) return children(item)
        const baseProps = rows.row(segment.index)
        return (
          <div
            key={item.id}
            role="listitem"
            {...baseProps}
            aria-setsize={totalCount}
            aria-posinset={segment.index + 1}
          >
            {children(item)}
          </div>
        )
      })}
      {after}
    </div>
  )
}

/** Props of {@link BoardView}. */
export interface BoardViewProps {
  readonly tasks: readonly Task[]
  readonly ops: Ops
  readonly peekId: string | null
  readonly composing: string | null
  readonly setComposing: (k: string | null) => void
  readonly boardKey?: string | undefined
  readonly foldState?: ReturnType<typeof useBoardFoldState> | undefined
  readonly pager?: BoardPagerController | undefined
}

/**
 * The board view.
 * @param props - tasks (or server-paged slices), operations, peeked task, quick-create state, and fold persistence.
 * @returns the board element.
 */
export function BoardView({
  tasks,
  ops,
  peekId,
  composing,
  setComposing,
  boardKey = 'all',
  foldState,
  pager,
}: BoardViewProps) {
  const t = useT()
  const dueText = useDueText()
  const name = useName()
  const personOf = usePersonOf()
  const work = useWork()
  const localFold = useBoardFoldState(work.actor, boardKey)
  const fold = foldState ?? localFold

  const [dragTask, setDragTask] = useState<DragSnapshot | null>(null)
  const dragRef = useRef<DragSnapshot | null>(null)
  const [over, setOver] = useState<Status | null>(null)
  const [draft, setDraft] = useState('')
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const boardRef = useRef<HTMLDivElement | null>(null)
  const revealByStatusRef = useRef(new Map<Status, (key: string) => boolean>())

  const countOf = useCallback(
    (status: Status): number => pager?.counts?.[status] ?? tasks.filter(x => x.status === status).length,
    [pager?.counts, tasks],
  )
  const itemsOf = useCallback(
    (status: Status): readonly Task[] => (
      pager !== undefined ? pager.columns[status].items : tasks.filter(x => x.status === status)
    ),
    [pager, tasks],
  )

  const canceledCount = countOf('canceled')
  const showCanceled = canceledCount > 0 || !fold.isFolded('canceled', canceledCount)
  const visibleStatuses: readonly Status[] = showCanceled ? [...PRIMARY_COLS, 'canceled'] : PRIMARY_COLS

  const hold = pager?.hold
  const setDragged = (next: DragSnapshot | null): void => {
    dragRef.current = next
    setDragTask(next)
    hold?.(next !== null)
  }
  useEffect(() => () => { hold?.(false) }, [hold])

  // A card that moves to another column is a new element; keyboard focus follows it.
  const focusedEl = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const lost = focusedEl.current
    if (lost === null || lost.isConnected || document.activeElement !== document.body) return
    const id = lost.dataset['row'] as string
    const card = findCardElement(boardRef.current, id)
    if (card !== undefined) {
      card.focus()
      return
    }
    const status = visibleStatuses.find(col => itemsOf(col).some(task => task.id === id))
      ?? (lost.dataset['moved'] as Status | undefined)
    if (status !== undefined) {
      boardRef.current?.querySelector<HTMLElement>(`[data-col-unfold="${status}"],[data-col-fold="${status}"]`)?.focus()
    }
  })

  const accepts = (status: Status): boolean => {
    const active = dragRef.current ?? dragTask
    if (active === null) return false
    const byAgent = active.lastByAgent === true
      || (active.lastBy !== undefined && work.people.find(p => p.id === active.lastBy)?.kind === 'agent')
      || (active.lastBy === undefined && (
        active.byAgent === true || (active.by !== undefined && work.people.find(p => p.id === active.by)?.kind === 'agent')
      ))
    return canMove(active.status, status, byAgent)
  }

  const focusCard = useCallback((status: Status, taskId: string): void => {
    setFocusedId(taskId)
    revealByStatusRef.current.get(status)?.(taskId)
    const immediate = findCardElement(boardRef.current, taskId)
    if (immediate !== undefined) {
      immediate.focus()
      return
    }
    requestAnimationFrame(() => {
      findCardElement(boardRef.current, taskId)?.focus()
    })
  }, [])

  const focusColumnEntry = useCallback((status: Status, preferredIndex = 0): void => {
    const root = boardRef.current
    if (root === null) return
    const count = countOf(status)
    if (!fold.isFolded(status, count)) {
      const colItems = itemsOf(status)
      const target = colItems[Math.min(preferredIndex, colItems.length - 1)]
      if (target !== undefined) {
        focusCard(status, target.id)
        return
      }
      root.querySelector<HTMLElement>(`[data-col-fold="${status}"]`)?.focus()
      return
    }
    root.querySelector<HTMLElement>(`[data-col-unfold="${status}"]`)?.focus()
  }, [countOf, fold, focusCard, itemsOf])

  const handleBoardKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(e) || e.metaKey || e.ctrlKey || e.altKey) return
    const target = e.target instanceof HTMLElement ? e.target : null
    if (target === null) return
    if (target.closest('textarea,input,select,[contenteditable]') !== null) return

    const cardEl = target.closest<HTMLElement>('[data-row]')
    if (cardEl !== null) {
      const rowId = cardEl.dataset['row']
      if (rowId === undefined) return
      let foundStatus: Status | undefined
      let foundIndex = -1
      let foundTask: Task | undefined
      for (const status of visibleStatuses) {
        const list = itemsOf(status)
        const idx = list.findIndex(item => item.id === rowId)
        if (idx >= 0) {
          foundStatus = status
          foundIndex = idx
          foundTask = list[idx]
          break
        }
      }
      if (foundStatus === undefined || foundTask === undefined) return
      const colIdx = visibleStatuses.indexOf(foundStatus)
      const list = itemsOf(foundStatus)

      if ((e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) || e.key === '[' || e.key === ']') {
        if (work.readOnly) return
        const dir = e.key === 'ArrowLeft' || e.key === '[' ? -1 : 1
        for (let step = colIdx + dir; step >= 0 && step < visibleStatuses.length; step += dir) {
          const dest = visibleStatuses[step]
          if (dest !== undefined && canMove(foundTask.status, dest, doneByAgent(foundTask, work.people))) {
            e.preventDefault()
            cardEl.dataset['moved'] = dest
            ops.patch(foundTask.id, { status: dest })
            return
          }
        }
        return
      }

      if (e.shiftKey) return

      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        if (foundIndex + 1 < list.length) {
          const next = list[foundIndex + 1]
          if (next !== undefined) focusCard(foundStatus, next.id)
          if (foundIndex + 1 >= list.length - KEY_LOAD_AHEAD) pager?.loadMore(foundStatus)
        } else {
          pager?.loadMore(foundStatus)
        }
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        if (foundIndex > 0) {
          const prev = list[foundIndex - 1]
          if (prev !== undefined) focusCard(foundStatus, prev.id)
        }
        return
      }
      if (e.key === 'Home') {
        e.preventDefault()
        const first = list[0]
        if (first !== undefined) focusCard(foundStatus, first.id)
        return
      }
      if (e.key === 'End') {
        e.preventDefault()
        const last = list.at(-1)
        if (last !== undefined) focusCard(foundStatus, last.id)
        pager?.loadMore(foundStatus)
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        const adj = visibleStatuses[colIdx + dir]
        if (adj !== undefined) {
          e.preventDefault()
          focusColumnEntry(adj, foundIndex)
        }
        return
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        ops.open(foundTask.id)
      }
      return
    }

    const colAttr = target.closest<HTMLElement>('[data-col-unfold],[data-col-fold]')
    const headerStatus = (colAttr?.dataset['colUnfold'] ?? colAttr?.dataset['colFold']) as Status | undefined
    if (headerStatus !== undefined) {
      const colIdx = visibleStatuses.indexOf(headerStatus)
      if (colIdx < 0) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        const adj = visibleStatuses[colIdx + dir]
        if (adj !== undefined) {
          e.preventDefault()
          focusColumnEntry(adj, 0)
        }
      } else if (e.key === 'ArrowDown') {
        const list = itemsOf(headerStatus)
        const first = list[0]
        if (first !== undefined && !fold.isFolded(headerStatus, countOf(headerStatus))) {
          e.preventDefault()
          focusCard(headerStatus, first.id)
        }
      }
    }
  }

  return (
    <div
      ref={boardRef}
      className={css['pj-board']}
      onKeyDown={handleBoardKeyDown}
      onFocus={(e) => { focusedEl.current = e.target instanceof HTMLElement && e.target.dataset['row'] !== undefined ? e.target : null }}
      onBlur={(e) => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) focusedEl.current = null }}
    >
      {visibleStatuses.map((status) => {
        const count = countOf(status)
        const folded = fold.isFolded(status, count)
        const colLabel = statusLabel(t, status)
        const isOver = over === status && dragTask !== null

        if (folded) {
          return (
            <div
              key={status}
              className={css['pj-bcol-collapsed']}
              role="group"
              aria-label={colLabel}
              data-column={status}
              data-folded="true"
              data-over={isOver ? 'true' : undefined}
              onDragOver={(e) => {
                if ((dragRef.current ?? dragTask) !== null && !accepts(status)) return
                e.preventDefault()
                setOver(status)
              }}
              onDragLeave={(e) => {
                if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
                setOver(o => (o === status ? null : o))
              }}
              onDrop={(e) => {
                e.preventDefault()
                const active = dragRef.current ?? dragTask
                if (active !== null && accepts(status)) ops.patch(active.id, { status })
                setDragged(null)
                setOver(null)
              }}
            >
              <button
                type="button"
                className={css['pj-bcol-unfold']}
                data-col-unfold={status}
                aria-expanded={false}
                aria-label={t('board.unfoldColumn', { name: colLabel, count })}
                title={t('board.unfoldColumn', { name: colLabel, count })}
                onClick={() => { fold.setFolded(status, false) }}
              >
                <StatusIcon status={status} size={14} />
                <span className={cx(css['t-ui'], css['c2'], css['pj-bcol-vname'])}>{colLabel}</span>
                <span data-testid={`board-count-${status}`} className={cx(css['t-ui-reg'], css['c3'], css['tnum'])}>
                  {count}
                </span>
              </button>
            </div>
          )
        }

        const list = itemsOf(status)
        const slice = pager?.columns[status]
        return (
          <div
            key={status}
            className={cx(css['bcol'], css['pj-bcol'])}
            data-column={status}
            data-over={isOver ? 'true' : undefined}
            role="group"
            aria-label={colLabel}
            onDragOver={(e) => {
              if ((dragRef.current ?? dragTask) !== null && !accepts(status)) return
              e.preventDefault()
              setOver(status)
            }}
            onDragLeave={(e) => {
              if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
              setOver(o => (o === status ? null : o))
            }}
            onDrop={(e) => {
              e.preventDefault()
              const active = dragRef.current ?? dragTask
              if (active !== null && accepts(status)) ops.patch(active.id, { status })
              setDragged(null)
              setOver(null)
            }}
          >
            <div className={css['bcol-h']}>
              <StatusIcon status={status} size={14} />
              <span className={cx(css['grow'], css['trunc'])}>{colLabel}</span>
              <span data-testid={`board-count-${status}`} className={cx(css['t-ui-reg'], css['c3'], css['tnum'])}>
                {count}
              </span>
              <kit.IconButton
                icon={ChevronsRightLeft}
                size="xs"
                aria-expanded={true}
                data-col-fold={status}
                label={t('board.foldColumn', { name: colLabel })}
                onClick={() => { fold.setFolded(status, true) }}
              />
              {!work.readOnly && status !== 'canceled' && (
                <kit.IconButton icon={G.plus} size="xs" label={t('newTask')} onClick={() => { setComposing(status) }} />
              )}
            </div>
            <div
              className={css['pj-bcol-scroll']}
              data-board-scroll={status}
              onScroll={(e) => {
                if (pager === undefined) return
                const el = e.currentTarget
                if (el.scrollHeight - (el.scrollTop + el.clientHeight) <= SCROLL_LOAD_THRESHOLD_PX) {
                  pager.loadMore(status)
                }
              }}
            >
              <ColumnCards
                status={status}
                tasks={list}
                totalCount={count}
                dragged={dragTask?.id ?? null}
                focusedId={focusedId}
                revealMapRef={revealByStatusRef}
                before={composing === status && (
                  <div className={css['bcard']} data-s="selected">
                    <textarea
                      autoFocus
                      className={css['pj-boardin']}
                      rows={2}
                      value={draft}
                      placeholder={t('taskTitleEnterToCreate')}
                      aria-label={t('newTaskTitle')}
                      onChange={(e) => { setDraft(e.target.value) }}
                      onKeyDown={(e) => {
                        if (isComposingKey(e)) return
                        if (e.key === 'Enter' && !e.shiftKey && draft.trim() !== '') {
                          e.preventDefault()
                          ops.add(draft.trim(), { status })
                          setDraft('')
                        } else if (e.key === 'Escape') {
                          e.stopPropagation()
                          setComposing(null)
                        }
                      }}
                    />
                  </div>
                )}
                after={slice !== undefined && slice.failed !== null ? (
                  <div className={css['pj-boardnote']} role="alert">
                    <span>{t('board.columnFailed')}</span>
                    <Button variant="ghost" size="sm" onClick={() => { pager?.retryColumn(status) }}>{t('retry')}</Button>
                  </div>
                ) : slice?.loading === true && (!slice.loaded || slice.items.length < count) ? (
                  <div className={css['pj-boardnote']} role="status">{t('loading.label')}</div>
                ) : list.length === 0 && count === 0 && composing !== status && !work.readOnly && (
                  <div className={css['pj-emptyLine']}>
                    <span className={cx(css['t-caption'], css['c3'])}>{t('dropTasksHere')}</span>
                  </div>
                )}
              >
                {(x) => {
                  const person = personOf(x.assignee)
                  const tone = dueTone(x.due, x.status)
                  const isDragging = dragTask?.id === x.id
                  return (
                    <button
                      key={x.id}
                      type="button"
                      data-row={x.id}
                      className={cx(css['bcard'], css['pj-bcard'], css['drag-lift'])}
                      draggable={!work.readOnly}
                      data-dragging={isDragging}
                      data-s={isDragging ? 'dragging' : (x.blocked === true && x.status !== 'done' && x.status !== 'canceled') ? 'blocked' : peekId === x.id ? 'selected' : undefined}
                      onFocus={() => { setFocusedId(x.id) }}
                      onDragStart={(e) => {
                        setDragged({
                          id: x.id,
                          status: x.status,
                          by: x.by,
                          byAgent: x.byAgent,
                          lastBy: x.lastBy,
                          lastByAgent: x.lastByAgent,
                        })
                        e.dataTransfer.effectAllowed = 'move'
                        try {
                          e.dataTransfer.setData('text/plain', x.id)
                        } catch (error) {
                          void error /* jsdom synthetic drag events omit setData */
                        }
                      }}
                      onDragEnd={() => {
                        setDragged(null)
                        setOver(null)
                      }}
                      onClick={() => { ops.open(x.id) }}
                    >
                      <span className={cx(css['row'], css['gap2'])}>
                        <span className={cx(css['mono'], css['c3'], css['tnum'])}>{x.id}</span>
                        <span className={css['grow']} />
                        <PrioIcon prio={x.prio} size={14} />
                        {x.blocked === true && x.status !== 'done' && x.status !== 'canceled' && (
                          <kit.Badge v="danger"><ShieldAlert size={12} />{t('blocked')}</kit.Badge>
                        )}
                      </span>
                      <span className={cx(css['t-ui'], css['c1'], css['pj-clamp'])}>{x.title[0]}</span>
                      <span className={css['bcard-foot']}>
                        {x.labels
                          .slice(0, 2)
                          .map(id => work.labels.find(y => y.id === id))
                          .filter(label => label !== undefined)
                          .map(label => (
                            <span key={label.id} className={css['pj-label']}>
                              <LabelDot color={label.hue} />
                              {label.name[0]}
                            </span>
                          ))}
                        {x.subs !== undefined && x.subs.length > 0 && (
                          <span className={css['pj-subquiet']}>
                            <ListChecks size={12} aria-hidden="true" />
                            {x.subs.filter(s => s.done).length}/{x.subs.length}
                          </span>
                        )}
                        <span className={css['grow']} />
                        {x.due !== null && (
                          <span className={cx(css['pj-due-chip'], css['tnum'])} data-tone={tone}>
                            <CalendarDays size={12} />
                            {dueText(x.due)}
                          </span>
                        )}
                        <Who id={x.assignee} size={20} />
                        {person !== undefined && <span className={css['sr']}>{name(person)}</span>}
                      </span>
                    </button>
                  )
                }}
              </ColumnCards>
            </div>
          </div>
        )
      })}
    </div>
  )
}
